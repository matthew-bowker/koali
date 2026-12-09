import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClock, formatHlc, parseHlc, BASELINE_HLC } from '../app/js/sync/hlc.js';
import { createStore } from '../app/js/sync/store.js';
import { createEngine } from '../app/js/sync/engine.js';
import { createProjector } from '../app/js/sync/projection.js';
import { createOps } from '../app/js/sync/ops.js';
import { createHistory } from '../app/js/sync/undo.js';
import { shapeToBaseline } from '../app/js/sync/baseline.js';
import { parseJournal, serializeJournal, keyOf } from '../app/js/sync/schema.js';

const g = (n) => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ANN = g(901), BOB = g(902), CAT = g(903);

/** One "device": engine + projector + ops + history, with an optional fake clock. */
function device({ id, user, now, texts = new Map() }) {
  const engine = createEngine({ projectId: g(1), device: id, user, writer: `w-${id}`, now });
  const projector = createProjector();
  let current = null;
  const view = () => current || (current = projector.project(engine.store, { texts, me: engine.user }));
  engine.onChange(() => { current = null; });
  const history = createHistory(engine, { usedByOthers: (key) => usedByOthers(engine, view, key) });
  const ops = createOps(engine, { view, onRecord: (rec, meta) => { if (!meta.history) history.push(rec); } });
  return { engine, ops, history, view, texts };
}

function usedByOthers(engine, view, key) {
  const v = view();
  const me = v.canon(engine.user);
  const [kind, id] = key.split(':');
  const segs = Object.values(v.codingsAll).flatMap(c => c.segments);
  if (kind === 'code') return segs.some(s => s.codeId === id && s.createdBy !== me);
  if (kind === 'source') return (v.codingsAll[id]?.segments || []).some(s => s.createdBy !== me);
  return false;
}

/** Exchange everything each device has written (all journals, both ways). */
function sync(...devs) {
  for (const a of devs) for (const b of devs) if (a !== b) b.engine.mergeFile(a.engine.journal.entities, { device: a.engine.device, user: a.engine.user });
}

const baseShape = () => ({
  project: { name: 'Study', lead: ANN },
  users: [{ id: ANN, name: 'Ann' }, { id: BOB, name: 'Bob' }],
  codes: [{ id: g(10), name: 'Feelings', color: '#E63946' }, { id: g(11), name: 'Joy', parentId: g(10) }],
  sources: [{ id: g(20), title: 'Interview', type: 'text', textFile: `${g(20)}.txt` }],
  segments: [], notes: [], themes: [], groups: [], queries: [],
});
const TEXT = 'Alpha beta gamma delta epsilon zeta eta theta';
function withBaseline(dev) { dev.engine.mergeFile(shapeToBaseline(baseShape()).entities, { device: 'baseline' }); dev.texts.set(g(20), TEXT); return dev; }

// ── Clocks ──

test('clock: strictly increasing, beats any floor, counter overflow moves the millisecond', () => {
  let t = 1000;
  const c = createClock('dev', () => t);
  const a = c.next(), b = c.next();
  assert.ok(b > a);
  const future = formatHlc(5_000_000, 3, 'zzz');
  const x = c.next(future);
  assert.ok(x > future, 'a write beats the value it replaces, even from a fast clock');
  assert.ok(c.next() > x);
  const full = formatHlc(9000, 9999, 'other');
  t = 9000;
  const y = createClock('d', () => t).next(full);
  assert.deepEqual(parseHlc(y), { ms: 9001, counter: 0, device: 'd' });
  assert.ok(BASELINE_HLC < a);
});

// ── Store ──

test('store: highest clock wins, in any order; creation data: lowest creation clock wins', () => {
  const writes = [['code:x', 'name', ['A', formatHlc(1, 0, 'a'), null]], ['code:x', 'name', ['B', formatHlc(2, 0, 'b'), null]], ['code:x', 'name', ['C', formatHlc(1, 5, 'c'), null]]];
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
    const s = createStore();
    for (const i of order) s.mergeField(writes[i][0], writes[i][1], writes[i][2], writes[i][2][1].slice(-1));
    assert.equal(s.value('code:x', 'name'), 'B');
  }
  const s = createStore();
  s.mergeCreation('seg:1', { codeId: 'late' }, formatHlc(5, 0, 'b'));
  s.mergeCreation('seg:1', { codeId: 'early' }, formatHlc(3, 0, 'a'));
  s.mergeCreation('seg:1', { codeId: 'later' }, formatHlc(9, 0, 'c'));
  assert.equal(s.get('seg:1').i.codeId, 'early');
});

test('store: a concurrent loser is kept as another version; a deliberate overwrite is not', () => {
  const s = createStore();
  const h1 = formatHlc(1, 0, 'a'), h2 = formatHlc(2, 0, 'b'), h3 = formatHlc(3, 0, 'a');
  s.mergeField('note:n', 'content', ['mine', h1, null], 'a');
  s.mergeField('note:n', 'content', ['theirs', h2, null], 'b'); // b didn't see a's write
  assert.equal(s.value('note:n', 'content'), 'theirs');
  assert.deepEqual(s.field('note:n', 'content').alts.map(a => a.v), ['mine']);
  s.mergeField('note:n', 'content', ['merged', h3, h2], 'a'); // a saw b's and replaced it
  assert.equal(s.field('note:n', 'content').alts, undefined);
});

// ── Projection rules ──

test('projection: deleted ancestors hide, merges redirect, cycles are broken, badges derive from notes', () => {
  const a = withBaseline(device({ id: 'A', user: ANN }));
  const seg = a.ops.addSegment({ sourceId: g(20), codeId: g(11), start: { offset: 6 }, end: { offset: 10 } });
  assert.equal(a.view().codings[g(20)].segments[0].text, 'beta');
  // A note linked to the passage gives it its badge.
  const n1 = a.ops.createNote({ title: 'About beta', linkedTo: { type: 'segment', id: seg, sourceId: g(20) } });
  assert.equal(a.view().codings[g(20)].segments[0].noteId, n1);
  a.ops.deleteNote(n1);
  assert.equal(a.view().codings[g(20)].segments[0].noteId, null, 'deleting a note removes its badge');
  // Deleting the parent hides the child and its passages; restoring brings them back.
  a.ops.deleteCode(g(10));
  assert.deepEqual(a.view().codebook.codes.map(c => c.name), []);
  assert.equal(a.view().codings[g(20)].segments.length, 0);
  a.ops.restoreCode(g(10));
  assert.equal(a.view().codings[g(20)].segments.length, 1);
  // Merge: passages show under the target.
  const other = a.ops.createCode({ name: 'Happiness' });
  a.ops.mergeCodes(g(11), other);
  assert.equal(a.view().codings[g(20)].segments[0].codeId, other);
  assert.ok(!a.view().codebook.codes.some(c => c.id === g(11)));
});

test('projection: concurrent cross-merge keeps one code live; concurrent parent cycle is broken', () => {
  const a = withBaseline(device({ id: 'A', user: ANN }));
  const b = withBaseline(device({ id: 'B', user: BOB }));
  const x = 'aaaaaaaa-0000-4000-8000-00000000000x'.replace('x', '1');
  a.ops.createCode({ id: g(12), name: 'X' });
  sync(a, b);
  a.ops.mergeCodes(g(12), g(10));   // X into Feelings
  b.ops.mergeCodes(g(10), g(12));   // Feelings into X (didn't see a's)
  sync(a, b);
  for (const d of [a, b]) {
    const names = d.view().codebook.codes.map(c => c.name).sort();
    assert.ok(names.includes('X') || names.includes('Feelings'), 'one of the two stays');
    assert.ok(!(names.includes('X') && names.includes('Feelings')), 'and the other is merged into it');
  }
  assert.deepEqual(a.view().codebook.codes, b.view().codebook.codes);
  // Parent cycle: A moves Feelings under X while B moves X under Feelings.
  const c = withBaseline(device({ id: 'C', user: CAT }));
  c.ops.createCode({ id: g(13), name: 'Y' });
  const d = withBaseline(device({ id: 'D', user: BOB }));
  sync(c, d);
  c.ops.moveCode(g(10), g(13));
  d.ops.moveCode(g(13), g(10));
  sync(c, d);
  const tree = c.view().codebook.codes;
  assert.equal(tree.length, 3);
  assert.ok(tree.some(k => k.parentId === null), 'something is at the top level');
  assert.deepEqual(c.view().codebook.codes, d.view().codebook.codes);
  void x;
});

test('projection: independent coding shows non-leads only their own passages, and locks the filter', () => {
  const a = withBaseline(device({ id: 'A', user: ANN })); // lead
  const b = withBaseline(device({ id: 'B', user: BOB }));
  const sa = a.ops.addSegment({ sourceId: g(20), codeId: g(10), start: { offset: 0 }, end: { offset: 5 } });
  b.ops.addSegment({ sourceId: g(20), codeId: g(10), start: { offset: 6 }, end: { offset: 10 } });
  a.ops.createNote({ title: 'Ann on alpha', linkedTo: { type: 'segment', id: sa, sourceId: g(20) } });
  sync(a, b);
  assert.equal(b.ops.setIndependentCoding(true), null, 'only the lead switches it');
  a.ops.setIndependentCoding(true);
  sync(a, b);
  assert.equal(b.view().codings[g(20)].segments.length, 1);
  assert.equal(b.view().codings[g(20)].segments[0].createdBy, BOB);
  assert.deepEqual(Object.values(b.view().notes.items).map(n => n.title), [], 'notes on hidden passages are hidden');
  assert.equal(b.view().project.coderFilter, 'me');
  assert.equal(a.view().codings[g(20)].segments.length, 2, 'the lead sees everyone');
  assert.equal(b.ops.deleteCode(g(10)), null, 'non-leads can’t delete codes meanwhile');
  // Anyone can take over as lead.
  b.ops.takeLead();
  assert.equal(b.view().codings[g(20)].segments.length, 2);
});

test('projection: "same person as" joins two coder identities', () => {
  const a = withBaseline(device({ id: 'A', user: ANN }));
  a.ops.addSegment({ sourceId: g(20), codeId: g(10), start: { offset: 0 }, end: { offset: 5 } });
  const b = withBaseline(device({ id: 'B', user: CAT })); // Ann on another browser, as a different id
  b.ops.addSegment({ sourceId: g(20), codeId: g(10), start: { offset: 6 }, end: { offset: 10 } });
  sync(a, b);
  a.ops.setSameAs(CAT, ANN);
  sync(a, b);
  const v = b.view();
  assert.deepEqual([...new Set(v.codings[g(20)].segments.map(s => s.createdBy))], [ANN]);
  assert.equal(v.coders.find(c => c.id === ANN).segments, 2);
});

// ── Ops validation ──

test('ops: no moving a code under its own sub-code; themes only take real codes', () => {
  const a = withBaseline(device({ id: 'A', user: ANN }));
  assert.equal(a.ops.moveCode(g(10), g(11)), null);
  const t = a.ops.createTheme({ name: 'T', codeIds: [g(10), 'not-a-code'] });
  assert.deepEqual(a.view().themes.themes.find(x => x.id === t).codeIds, [g(10)]);
  assert.equal(a.ops.addCodesToTheme(t, ['nope']), null);
});

// ── Clocks across devices ──

test('a teammate 30 hours fast can’t make my later rename lose', () => {
  let t = 1_000_000_000_000;
  const a = withBaseline(device({ id: 'A', user: ANN, now: () => t }));
  const b = withBaseline(device({ id: 'B', user: BOB, now: () => t + 30 * 3600 * 1000 }));
  b.ops.updateCode(g(10), { name: 'From fast clock' });
  sync(a, b);
  t += 1000;
  a.ops.updateCode(g(10), { name: 'My later rename' });
  sync(a, b);
  assert.equal(a.view().codebook.codes.find(c => c.id === g(10)).name, 'My later rename');
  assert.equal(b.view().codebook.codes.find(c => c.id === g(10)).name, 'My later rename');
});

// ── Undo ──

test('undo: reverts my change, skips a field a teammate changed since, refuses removing what others used', () => {
  const a = withBaseline(device({ id: 'A', user: ANN }));
  const b = withBaseline(device({ id: 'B', user: BOB }));
  a.ops.updateCode(g(10), { name: 'Renamed', description: 'mine' });
  sync(a, b);
  b.ops.updateCode(g(10), { name: 'Bob’s name' });
  sync(a, b);
  const r = a.history.undo();
  assert.equal(r.skipped.length, 1, 'the name Bob changed is skipped');
  const code = a.view().codebook.codes.find(c => c.id === g(10));
  assert.equal(code.name, 'Bob’s name');
  assert.equal(code.description, '', 'my description change was undone');
  // Creating a code that Bob then uses can't be undone away.
  const c = a.ops.createCode({ name: 'New' });
  sync(a, b);
  b.ops.addSegment({ sourceId: g(20), codeId: c, start: { offset: 0 }, end: { offset: 5 } });
  sync(a, b);
  const r2 = a.history.undo();
  assert.deepEqual(r2.refused, [keyOf('code', c)]);
  assert.ok(a.view().codebook.codes.some(x => x.id === c));
  // Redo works after undo.
  const d = a.ops.createCode({ name: 'Temp' });
  a.history.undo();
  assert.ok(!a.view().codebook.codes.some(x => x.id === d));
  a.history.redo();
  assert.ok(a.view().codebook.codes.some(x => x.id === d));
  a.history.undo();
  assert.ok(!a.view().codebook.codes.some(x => x.id === d), 'undo after redo still works');
});

// ── Baseline ──

test('baseline: orphan codes move to the top, order kept, passage notes become note links, duplicates dropped', () => {
  const shape = {
    project: { name: 'Old', lead: ANN },
    users: [],
    codes: [
      { id: 'c1', name: 'Gone', deleted: true }, { id: 'c2', name: 'Orphan', parentId: 'c1' },
      { id: 'c3', name: 'Lost parent', parentId: 'missing' }, { id: 'c4', name: 'Third' }, { id: 'c4', name: 'Dup' },
    ],
    sources: [{ id: 's1', title: 'Doc', textFile: 's1.txt' }],
    segments: [{ id: 'g1', sourceId: 's1', codeId: 'c4', start: { offset: 0 }, end: { offset: 5 }, noteId: 'n1' }],
    notes: [{ id: 'n1', title: 'On g1', linkedTo: null }],
    themes: [], groups: [], queries: [],
  };
  const { entities, report } = shapeToBaseline(shape);
  assert.equal(report.duplicates, 1);
  assert.equal(report.orphanCodes, 2);
  assert.equal(report.noteLinksMoved, 1);
  const a = device({ id: 'A', user: ANN });
  a.engine.mergeFile(entities, { device: 'baseline' });
  a.texts.set('s1', 'Hello world');
  const v = a.view();
  assert.deepEqual(v.codebook.codes.map(c => [c.name, c.parentId]), [['Orphan', null], ['Lost parent', null], ['Third', null]]);
  assert.equal(v.codings.s1.segments[0].noteId, 'n1');
  assert.equal(v.codings.s1.segments[0].text, 'Hello');
});

// ── Journals ──

test('journal files: torn or newer files are refused; good ones round-trip', () => {
  const text = serializeJournal({ projectId: 'p', device: 'd', writer: 'w', user: 'u', seq: 3, entities: { 'code:x': { name: ['N', formatHlc(1, 0, 'd'), null] } } });
  const ok = parseJournal(text);
  assert.ok(ok.ok);
  assert.equal(ok.journal.entities['code:x'].name[0], 'N');
  assert.equal(parseJournal(text.slice(0, -20)).reason, 'torn');
  const j = JSON.parse(text); j.end.count = 5;
  assert.equal(parseJournal(JSON.stringify(j)).reason, 'torn');
  j.end.count = 1; j.schema = 99;
  assert.equal(parseJournal(JSON.stringify(j)).reason, 'newer');
  j.schema = 1; j.entities['bogus:1'] = { x: 1 }; j.end.count = 2;
  assert.equal(parseJournal(JSON.stringify(j)).dropped, 1);
});

test('undoing the creation of a theme, group or saved query removes it', () => {
  const a = withBaseline(device({ id: 'A', user: ANN }));
  a.ops.createTheme({ name: 'T', codeIds: [g(10)] });
  a.history.undo();
  assert.deepEqual(a.view().themes.themes, []);
  a.ops.createGroup({ name: 'G', sourceIds: [g(20)] });
  a.history.undo();
  assert.deepEqual(a.view().sources.groups, []);
  a.ops.saveQuery({ name: 'Q', query: { codes: [g(10)] } });
  a.history.undo();
  assert.deepEqual(a.view().queries.saved, []);
});

test('the notes list names every note (the Workspace list, linked notes and REFI-QDA export all read it)', () => {
  const engine = createEngine({ projectId: g(1), device: 'dev-n', user: g(900), writer: 'w-n' });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { me: engine.user }));
  const ops = createOps(engine, { view });
  const a = ops.createNote({ title: 'Collegiality memo', content: '<p>x</p>' });
  const b = ops.createNote({ title: 'Second thoughts' });
  const ids = view().notes.manifest.map(r => r.id);
  assert.deepEqual(ids.slice().sort(), [a, b].sort());
  for (const id of ids) assert.ok(view().notes.items[id], 'each listed note exists');
});
