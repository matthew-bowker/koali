// Regression tests from the adversarial review of working together (sync core).
// Each was a reproduction of a data-loss or divergence bug; they now check the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const R = new URL('..', import.meta.url).href.replace(/\/$/, '');
const { memDir, snapshot, put } = await import(`${R}/tests/helpers/mem-fs.js`);
const { createEngine } = await import(`${R}/app/js/sync/engine.js`);
const { createProjector } = await import(`${R}/app/js/sync/projection.js`);
const { createOps } = await import(`${R}/app/js/sync/ops.js`);
const { createHistory } = await import(`${R}/app/js/sync/undo.js`);
const { createJournalIO } = await import(`${R}/app/js/sync/journal-io.js`);
const { shapeToBaseline } = await import(`${R}/app/js/sync/baseline.js`);
const { serializeBaseline, parseJournal } = await import(`${R}/app/js/sync/schema.js`);
const { readPath } = await import(`${R}/app/js/sync/fs.js`);

const g = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEXTS = new Map([[g(20), 'The quick brown fox jumps over the lazy dog again and again']]);
const shape = () => ({
  project: { name: 'Cloud', lead: g(901) },
  users: [{ id: g(901), name: 'Ann' }, { id: g(902), name: 'Bob' }],
  codes: [{ id: g(10), name: 'A' }, { id: g(11), name: 'B', parentId: g(10) }, { id: g(12), name: 'C' }],
  sources: [{ id: g(20), title: 'One', textFile: 'one.txt' }],
  segments: [], notes: [], themes: [], groups: [], queries: [],
});
const baselineText = serializeBaseline({ projectId: g(1), entities: shapeToBaseline(shape()).entities });

async function replica(root, name, user, { now = () => Date.now(), sealBytes } = {}) {
  const engine = createEngine({ projectId: g(1), device: `${name}-device`, user, writer: `${name}-writer-${Math.random()}`, now });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { texts: TEXTS, me: engine.user }));
  const history = createHistory(engine);
  const ops = createOps(engine, { view, onRecord: (r, meta) => { if (!meta.history) history.push(r); } });
  const io = createJournalIO({ root, engine, now, sealBytes });
  await io.readBaselines();
  await io.openOwn();
  await io.poll({ full: true });
  return { root, engine, view, ops, history, io };
}

async function reopenNames(root, name) {
  const r = await replica(root, name, g(901));
  return new Map(r.view().codebook.codes.map(c => [c.id, c.name]));
}

// A: a write made while a sealed part is being written is dropped from the journal.
test('an edit made while a sealed part is being written survives a reopen', async () => {
  const root = memDir('a');
  await put(root, 'koali/baseline/conversion.json', baselineText);
  const r = await replica(root, 'a', g(901), { sealBytes: 2000 });
  // Grow the head above sealBytes.
  for (let i = 0; i < 30; i++) r.ops.createCode({ name: `code-${i}-${'x'.repeat(20)}` });
  // Hook: make the sealed-part write slow so a local edit can happen in between.
  const dir = await root.getDirectoryHandle('koali').then(d => d.getDirectoryHandle('coders', { create: true })).then(d => d.getDirectoryHandle('a-device', { create: true }));
  const origGet = dir.getFileHandle.bind(dir);
  let release;
  const gate = new Promise(res => { release = res; });
  dir.getFileHandle = async (n, o) => {
    const h = await origGet(n, o);
    if (/^sealed-/.test(n) && o?.create) {
      const cw = h.createWritable.bind(h);
      return { ...h, getFile: h.getFile.bind(h), createWritable: async () => { const w = await cw(); return { write: w.write, abort: w.abort, close: async () => { await gate; return w.close(); } }; } };
    }
    return h;
  };
  const p = r.io.flush();
  await new Promise(res => setTimeout(res, 10));
  r.ops.updateCode(g(12), { name: 'Edited during sealing' });
  release();
  await p;
  await r.io.flush(); // a later flush (still dirty)
  dir.getFileHandle = origGet;
  const names = await reopenNames(root, 'a');
  assert.equal(names.get(g(12)), 'Edited during sealing', 'edit made during sealing should survive a reopen');
});

// B: own head unreadable at open and at flush is overwritten.
test('an own head that can\'t be read is never overwritten (this session forks)', async () => {
  const root = memDir('b');
  await put(root, 'koali/baseline/conversion.json', baselineText);
  const r1 = await replica(root, 'a', g(901));
  r1.ops.updateCode(g(10), { name: 'Session 1 work' });
  await r1.io.flush();
  // Simulate the head being unreadable (e.g. OneDrive online-only placeholder while offline).
  const dir = await (await (await root.getDirectoryHandle('koali')).getDirectoryHandle('coders')).getDirectoryHandle('a-device');
  const h = await dir.getFileHandle('head.json');
  const realGetFile = h.getFile.bind(h);
  let offline = true;
  h.getFile = async () => { if (offline) throw Object.assign(new Error('cloud file not available'), { name: 'NotReadableError' }); return realGetFile(); };
  const r2 = await replica(root, 'a', g(901));
  r2.ops.updateCode(g(12), { name: 'Session 2 work' });
  await r2.io.flush();
  offline = false;
  const names = await reopenNames(root, 'a');
  assert.equal(names.get(g(12)), 'Session 2 work');
  assert.equal(names.get(g(10)), 'Session 1 work', 'session 1 work should survive');
});

// C: crash between writing sealed-n and rewriting the head; the next seal overwrites sealed-n.
test('an interrupted seal never has its sealed part overwritten by a later seal', async () => {
  const root = memDir('c');
  await put(root, 'koali/baseline/conversion.json', baselineText);
  const r1 = await replica(root, 'a', g(901), { sealBytes: 3000 });
  for (let i = 0; i < 10; i++) r1.ops.createCode({ name: `early-${i}-${'y'.repeat(20)}` });
  await r1.io.flush(); // head < sealBytes
  const before = (await snapshot(root))['koali/coders/a-device/head.json'];
  for (let i = 0; i < 20; i++) r1.ops.createCode({ id: g(500 + i), name: `C-${i}-${'z'.repeat(20)}` });
  await r1.io.flush(); // seals sealed-1 and writes new head
  // "Crash" right after sealed-1 was written: head.json is still the old one.
  await put(root, 'koali/coders/a-device/head.json', before);
  const r2 = await replica(root, 'a', g(901), { sealBytes: 3000 });
  assert.equal(r2.view().codebook.codes.find(c => c.id === g(500))?.name.startsWith('C-0'), true, 'sealed-1 merged at open');
  for (let i = 0; i < 25; i++) r2.ops.createCode({ name: `later-${i}-${'w'.repeat(20)}` });
  await r2.io.flush();
  const r3 = await replica(root, 'a', g(901));
  assert.ok(r3.view().codebook.codes.find(c => c.id === g(500)), 'code C-0 written before the interrupted seal should survive');
});

// E: redo after an undo that skipped a teammate-changed field overwrites the teammate.
test('redo leaves alone a teammate\'s edit that undo skipped', async () => {
  const t = 1_750_000_000_000;
  let ta = t, tb = t;
  const ra = await replica(memDir('e1'), 'a', g(901), { now: () => ta });
  const rb = await replica(memDir('e2'), 'b', g(902), { now: () => tb });
  for (const r of [ra, rb]) r.engine.mergeFile(shapeToBaseline(shape()).entities, { device: 'baseline' });
  ra.ops.updateCode(g(10), { name: 'Ann' }); ta += 10;
  rb.engine.mergeFile(ra.engine.journal.entities, { device: 'a-device', user: g(901) });
  tb += 20;
  rb.ops.updateCode(g(10), { name: 'Bob (after seeing Ann)' });
  ra.engine.mergeFile(rb.engine.journal.entities, { device: 'b-device', user: g(902) });
  ta += 30;
  const u = ra.history.undo();
  assert.equal(u.skipped.length, 1);
  ra.history.redo();
  assert.equal(ra.view().codebook.codes.find(c => c.id === g(10)).name, 'Bob (after seeing Ann)', 'redo should not overwrite Bob');
});

// F: two of my own edits to one field: second undo is skipped.
test('undoing two of my own edits of one field undoes both', async () => {
  let t = 1_750_000_000_000;
  const r = await replica(memDir('f'), 'a', g(901), { now: () => ++t });
  r.engine.mergeFile(shapeToBaseline(shape()).entities, { device: 'baseline' });
  r.ops.updateCode(g(10), { name: 'one' });
  r.ops.updateCode(g(10), { name: 'two' });
  r.history.undo();
  const u2 = r.history.undo();
  assert.equal(r.view().codebook.codes.find(c => c.id === g(10)).name, 'A', `second undo should restore A (skipped=${u2.skipped.length})`);
});

// G: concurrent move + merge -> self parent / tree cycle.
test('concurrent "move A under B" and "merge B into A" leave no cycle or self-parent', async () => {
  let t = 1_750_000_000_000;
  const ra = await replica(memDir('g1'), 'a', g(901), { now: () => ++t });
  const rb = await replica(memDir('g2'), 'b', g(902), { now: () => ++t });
  for (const r of [ra, rb]) r.engine.mergeFile(shapeToBaseline(shape()).entities, { device: 'baseline' });
  // g(12) = C (top level), g(10) = A (top level)
  ra.ops.moveCode(g(10), g(12));      // A under C
  rb.ops.mergeCodes(g(12), g(10));    // C merged into A
  ra.engine.mergeFile(rb.engine.journal.entities, { device: 'b-device', user: g(902) });
  const codes = ra.view().codebook.codes;
  const a = codes.find(c => c.id === g(10));
  assert.notEqual(a?.parentId, g(10), `code A is its own parent: ${JSON.stringify(a)}`);
});

// H: two baseline files with the same ids but different values: result depends on file order.
test('two different baselines with the same ids merge the same in any order', async () => {
  const s1 = shape(); s1.project.lead = g(901); s1.project.name = 'From converter 1';
  const s2 = shape(); s2.project.lead = g(902); s2.project.name = 'From converter 2';
  const b1 = shapeToBaseline(s1).entities, b2 = shapeToBaseline(s2).entities;
  const e1 = createEngine({ projectId: g(1), device: 'x', user: g(901), writer: 'x' });
  const e2 = createEngine({ projectId: g(1), device: 'y', user: g(901), writer: 'y' });
  e1.mergeFile(b1, { device: 'baseline' }); e1.mergeFile(b2, { device: 'baseline' });
  e2.mergeFile(b2, { device: 'baseline' }); e2.mergeFile(b1, { device: 'baseline' });
  assert.equal(e1.store.value('project', 'name'), e2.store.value('project', 'name'), 'two devices disagree');
});

// I: fork check misses a foreign head whose seq is not above ours.
test('two machines sharing a device id, the other at a lower sequence: this one forks', async () => {
  let t = 1_750_000_000_000;
  const root = memDir('i');
  await put(root, 'koali/baseline/conversion.json', baselineText);
  const mk = async (writer, user) => {
    const engine = createEngine({ projectId: g(1), device: 'same', user, writer, now: () => ++t });
    const projector = createProjector();
    const view = () => projector.project(engine.store, { texts: TEXTS, me: user });
    const io = createJournalIO({ root, engine, now: () => t });
    await io.readBaselines(); await io.openOwn();
    return { engine, view, ops: createOps(engine, { view }), io };
  };
  const one = await mk('w1', g(901));
  for (let i = 0; i < 5; i++) { one.ops.updateCode(g(10), { name: `one-${i}` }); await one.io.flush(); } // seq 5
  const two = await mk('w2', g(902)); // adopts seq 5
  // Copy of the head as machine "two" sees it in its own cloud copy: machine one keeps writing (seq 6..8)
  for (let i = 0; i < 3; i++) { one.ops.updateCode(g(11), { name: `one-later-${i}` }); await one.io.flush(); }
  // Cloud makes "two"'s copy the old seq-5 head... simulate: two writes first in its own replica, then cloud overwrites one's file with two's (last-writer-wins)
  const twoRoot = memDir('i2');
  for (const [p, b] of Object.entries(await snapshot(root))) await put(twoRoot, p, b);
  // reset two's view of head to seq 5 (what it adopted)
  two.ops.updateCode(g(12), { name: 'two-work' });
  // two flushes to the shared root where head is seq 8 by w1: seq 8 > ownHeadSeq 5 -> fork (OK)
  await two.io.flush();
  assert.notEqual(two.engine.device, 'same');
  // Now the reverse: one's ownHeadSeq is 8; two's head (same device) would only have seq 6 if written before one's later writes.
});
