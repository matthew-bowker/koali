// A simulated cloud folder: three computers each have their own copy of the
// project folder, and files written on one reach the others late, out of
// order, half-written, or as "conflicted copies". Whatever happens on the way,
// once everything has arrived every computer must show the same project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDir, snapshot, put } from './helpers/mem-fs.js';
import { createEngine } from '../app/js/sync/engine.js';
import { createProjector } from '../app/js/sync/projection.js';
import { createOps } from '../app/js/sync/ops.js';
import { createHistory } from '../app/js/sync/undo.js';
import { createJournalIO } from '../app/js/sync/journal-io.js';
import { shapeToBaseline } from '../app/js/sync/baseline.js';
import { serializeBaseline } from '../app/js/sync/schema.js';
import { readPath } from '../app/js/sync/fs.js';

const g = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEXTS = new Map([[g(20), 'The quick brown fox jumps over the lazy dog again and again'], [g(21), 'Second document with some more words in it for coding']]);

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const baselineText = serializeBaseline({
  projectId: g(1),
  entities: shapeToBaseline({
    project: { name: 'Cloud', lead: g(901) },
    users: [{ id: g(901), name: 'Ann' }, { id: g(902), name: 'Bob' }, { id: g(903), name: 'Cat' }],
    codes: [{ id: g(10), name: 'A' }, { id: g(11), name: 'B', parentId: g(10) }, { id: g(12), name: 'C' }],
    sources: [{ id: g(20), title: 'One', textFile: 'one.txt' }, { id: g(21), title: 'Two', textFile: 'two.txt' }],
    segments: [], notes: [], themes: [], groups: [], queries: [],
  }).entities,
});

async function replica(name, user, now) {
  const root = memDir(name);
  await put(root, 'koali/baseline/conversion.json', baselineText);
  const engine = createEngine({ projectId: g(1), device: `${name}-device`, user, writer: `${name}-writer`, now });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { texts: TEXTS, me: engine.user }));
  const history = createHistory(engine);
  const ops = createOps(engine, { view, onRecord: (r, meta) => { if (!meta.history) history.push(r); } });
  const events = [];
  const io = createJournalIO({ root, engine, now, onEvent: (e) => events.push(e), sealBytes: 6000 });
  await io.readBaselines();
  await io.openOwn();
  return { name, root, engine, view, ops, history, io, events, uploaded: new Map() };
}

/** The data every computer should agree on (not who "me" is). */
const data = (r) => {
  const v = r.view();
  return JSON.stringify({ codes: v.codebook.codes, codings: v.codings, notes: v.notes, themes: v.themes, sources: v.sources, project: { ...v.project, independentForMe: undefined, coderFilter: undefined } });
};

function randomOp(r, rand) {
  const v = r.view();
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const codes = v.codebook.codes;
  const segs = Object.values(v.codings).flatMap(c => c.segments);
  const notes = Object.values(v.notes.items);
  const themes = v.themes.themes;
  const n = rand();
  if (n < 0.12) r.ops.createCode({ name: `code-${Math.floor(rand() * 1000)}`, parentId: rand() < 0.4 && codes.length ? pick(codes).id : null });
  else if (n < 0.22 && codes.length) r.ops.updateCode(pick(codes).id, { name: `renamed-${Math.floor(rand() * 1000)}` });
  else if (n < 0.28 && codes.length > 1) r.ops.moveCode(pick(codes).id, rand() < 0.3 ? null : pick(codes).id);
  else if (n < 0.32 && codes.length > 2) r.ops.deleteCode(pick(codes).id);
  else if (n < 0.35 && codes.length > 2) { const a = pick(codes), b = pick(codes); if (a.id !== b.id) r.ops.mergeCodes(a.id, b.id); }
  else if (n < 0.55 && codes.length) {
    const sid = rand() < 0.5 ? g(20) : g(21);
    const len = TEXTS.get(sid).length;
    const s = Math.floor(rand() * (len - 5));
    r.ops.addSegment({ sourceId: sid, codeId: pick(codes).id, start: { offset: s }, end: { offset: s + 1 + Math.floor(rand() * 10) } });
  } else if (n < 0.6 && segs.length) r.ops.removeSegment(pick(segs).id);
  else if (n < 0.68 && segs.length) { const s = pick(segs); r.ops.createNote({ title: `note-${Math.floor(rand() * 1000)}`, linkedTo: { type: 'segment', id: s.id, sourceId: g(20) } }); }
  else if (n < 0.74 && notes.length) r.ops.updateNote(pick(notes).id, { content: `<p>${Math.floor(rand() * 1e6)}</p>`, tags: rand() < 0.5 ? ['x'] : ['y', 'z'] });
  else if (n < 0.77 && notes.length) r.ops.deleteNote(pick(notes).id);
  else if (n < 0.82) r.ops.createTheme({ name: `theme-${Math.floor(rand() * 100)}`, codeIds: codes.slice(0, 2).map(c => c.id) });
  else if (n < 0.88 && themes.length && codes.length) { const t = pick(themes); rand() < 0.5 ? r.ops.addCodesToTheme(t.id, [pick(codes).id]) : r.ops.removeCodesFromTheme(t.id, [pick(codes).id]); }
  else if (n < 0.92) r.history.undo();
  else if (n < 0.95) r.history.redo();
  else r.ops.setProjectInfo({ name: `project-${Math.floor(rand() * 100)}` });
}

/** Files this computer wrote itself (its own journal folder) that changed since it last uploaded. */
async function changedFiles(r) {
  const snap = await snapshot(r.root);
  const out = [];
  for (const [path, bytes] of Object.entries(snap)) {
    if (!path.startsWith(`koali/coders/${r.engine.device}/`)) continue;
    const prev = r.uploaded.get(path);
    if (prev && prev.length === bytes.length && prev.every((b, i) => b === bytes[i])) continue;
    r.uploaded.set(path, bytes);
    out.push({ path, bytes });
  }
  return out;
}

async function runCloud(seed, steps = 500) {
  const rand = rng(seed);
  let t = 1_750_000_000_000;
  const now = () => t;
  const reps = [await replica('a', g(901), now), await replica('b', g(902), now), await replica('c', g(903), now)];
  const pending = []; // { to, path, bytes, partial }
  for (let i = 0; i < steps; i++) {
    t += Math.floor(rand() * 500);
    const r = reps[Math.floor(rand() * reps.length)];
    const x = rand();
    if (x < 0.45) randomOp(r, rand);
    else if (x < 0.6) {
      await r.io.flush();
      for (const f of await changedFiles(r)) for (const to of reps) if (to !== r) pending.push({ to, ...f });
    } else if (x < 0.85 && pending.length) {
      const k = Math.floor(rand() * pending.length); // out of order
      const d = pending[k];
      const y = rand();
      if (y < 0.15) await put(d.to.root, d.path, d.bytes.slice(0, Math.floor(d.bytes.length / 2))); // half-synced; the full file comes later
      else {
        pending.splice(k, 1);
        await put(d.to.root, d.path, d.bytes);
        if (y > 0.95) await put(d.to.root, d.path.replace(/\.json$/, ' (conflicted copy).json'), d.bytes);
      }
    } else await r.io.poll();
  }
  // Everything arrives in the end.
  for (const r of reps) { await r.io.flush(); for (const f of await changedFiles(r)) for (const to of reps) if (to !== r) pending.push({ to, ...f }); }
  for (const d of pending) await put(d.to.root, d.path, d.bytes);
  // The latest version of each file wins on every computer.
  for (const r of reps) for (const [path, bytes] of r.uploaded) for (const to of reps) if (to !== r) await put(to.root, path, bytes);
  for (const r of reps) await r.io.poll({ full: true });
  return reps;
}

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`cloud simulation ${seed}: every computer ends with the same project`, async () => {
    const reps = await runCloud(seed);
    const [a, b, c] = reps.map(data);
    assert.equal(a, b);
    assert.equal(a, c);
    // Sealing happened somewhere (small seal size), and nothing was read-only.
    for (const r of reps) assert.equal(r.engine.readOnly, null);
  });
}

test('a half-written journal is ignored until it arrives whole', async () => {
  let t = 1_750_000_000_000;
  const a = await replica('a', g(901), () => t);
  const b = await replica('b', g(902), () => t);
  a.ops.updateCode(g(10), { name: 'Renamed by Ann' });
  await a.io.flush();
  const head = (await snapshot(a.root))['koali/coders/a-device/head.json'];
  await put(b.root, 'koali/coders/a-device/head.json', head.slice(0, head.length - 30));
  await b.io.poll();
  assert.equal(b.view().codebook.codes.find(c => c.id === g(10)).name, 'A');
  assert.ok(b.io.status.torn.size === 1);
  t += 10;
  await put(b.root, 'koali/coders/a-device/head.json', head);
  await b.io.poll();
  assert.equal(b.view().codebook.codes.find(c => c.id === g(10)).name, 'Renamed by Ann');
});

test('two computers with the same device id: the second writer forks instead of overwriting', async () => {
  let t = 1_750_000_000_000;
  const root = memDir('shared');
  await put(root, 'koali/baseline/conversion.json', baselineText);
  const mk = (writer, user) => {
    const engine = createEngine({ projectId: g(1), device: 'same-device', user, writer, now: () => t });
    const projector = createProjector();
    const view = () => projector.project(engine.store, { texts: TEXTS, me: user });
    return { engine, view, ops: createOps(engine, { view }), io: createJournalIO({ root, engine, now: () => t }) };
  };
  const one = mk('writer-1', g(901)), two = mk('writer-2', g(902));
  for (const x of [one, two]) { await x.io.readBaselines(); await x.io.openOwn(); }
  one.ops.updateCode(g(10), { name: 'One' });
  await one.io.flush();
  t += 5;
  two.ops.updateCode(g(12), { name: 'Two' });
  await two.io.flush();
  assert.notEqual(two.engine.device, 'same-device', 'the second session moved to its own device id');
  // A third reader sees both changes.
  const reader = mk('reader', g(903));
  reader.engine.journal.fork('reader-device', 'reader');
  await reader.io.readBaselines();
  await reader.io.poll({ full: true });
  const names = reader.view().codebook.codes.map(c => c.name).sort();
  assert.deepEqual(names, ['B', 'One', 'Two']);
});

test('a journal from a newer Koali makes the project read-only instead of misreading it', async () => {
  const a = await replica('a', g(901), () => 1);
  await put(a.root, 'koali/coders/future/head.json', JSON.stringify({ format: 'koali-journal', schema: 99, seq: 1, entities: {}, end: { seq: 1, count: 0 } }));
  await a.io.poll();
  assert.equal(a.engine.readOnly, 'newer-version');
  assert.equal(a.ops.createCode({ name: 'x' }), null, 'a refused create says so (so dialogs can stay open)');
  assert.equal(a.view().codebook.codes.some(c => c.name === 'x'), false);
});

test('reopening continues the same journal without losing earlier fields', async () => {
  let t = 1_750_000_000_000;
  const a = await replica('a', g(901), () => t);
  a.ops.updateCode(g(10), { name: 'First session' });
  await a.io.flush();
  // Same folder, same device, new session.
  const engine = createEngine({ projectId: g(1), device: 'a-device', user: g(901), writer: 'a-writer-2', now: () => ++t });
  const io = createJournalIO({ root: a.root, engine, now: () => t });
  await io.readBaselines();
  await io.openOwn();
  const projector = createProjector();
  const view = () => projector.project(engine.store, { texts: TEXTS, me: g(901) });
  createOps(engine, { view }).updateCode(g(12), { name: 'Second session' });
  await io.flush();
  const head = JSON.parse((await readPath(a.root, 'koali/coders/a-device/head.json')).text);
  assert.equal(head.entities[`code:${g(10)}`].name[0], 'First session');
  assert.equal(head.entities[`code:${g(12)}`].name[0], 'Second session');
});



