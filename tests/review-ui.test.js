// Regression tests from the adversarial review of the working-together UI
// (the parts that can be checked without a browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDir, put } from './helpers/mem-fs.js';
import { createEngine } from '../app/js/sync/engine.js';
import { createProjector } from '../app/js/sync/projection.js';
import { createOps } from '../app/js/sync/ops.js';
import { createStore } from '../app/js/sync/store.js';
import { createJournalIO } from '../app/js/sync/journal-io.js';
import { shapeToBaseline } from '../app/js/sync/baseline.js';
import { serializeBaseline, serializeJournal, parseJournal, parseBaseline } from '../app/js/sync/schema.js';
import { openSession } from '../app/js/sync/session.js';
import { csvEscape } from '../app/js/utils/csv.js';
import { KoaliState } from '../app/js/state.js';

const g = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ANN = g(901), BOB = g(902);
const TEXT = 'Pay was low and workload high, morale dropped over the year.';
const shape = (over = {}) => ({
  project: { name: 'Team', lead: ANN, independentCoding: false },
  users: [{ id: ANN, name: 'Ann' }, { id: BOB, name: 'Bob' }],
  codes: [{ id: g(10), name: 'Pay' }, { id: g(11), name: 'Workload' }],
  sources: [{ id: g(20), title: 'Interview', textFile: `${g(20)}.txt` }],
  segments: [], notes: [], themes: [], groups: [], queries: [],
  ...over,
});
const texts = new Map([[g(20), TEXT]]);

function replica(user, base = shape()) {
  const engine = createEngine({ projectId: g(1), device: `${user}-dev`, user, writer: `${user}-w` });
  engine.mergeFile(shapeToBaseline(base).entities, { device: 'baseline' });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { texts, me: engine.user }));
  return { engine, view, ops: createOps(engine, { view }) };
}
const share = (from, to) => to.engine.mergeFile(from.engine.journal.entities, { device: from.engine.device, user: from.engine.user });

test('a malformed value in a teammate’s journal is set aside; the project still opens', () => {
  const text = serializeJournal({
    projectId: g(1), device: 'x', writer: 'w', user: BOB, seq: 1, entities: {
      [`seg:${g(30)}`]: { _i: { sourceId: g(20), codeId: g(10), unplaced: true, legacyText: {} }, _ic: '1750000000000:0000:x', deleted: [false, '1750000000000:0001:x', null] },
      [`code:${g(10)}`]: { name: [42, '1750000000000:0002:x', null] },
      [`note:${g(40)}`]: { linkedTo: ['segment', '1750000000000:0003:x', null] },
      [`code:${g(11)}`]: { order: [1, 'not-a-clock', null] },
    },
  });
  const p = parseJournal(text);
  assert.equal(p.ok, true);
  assert.equal(p.dropped, 4);
  const a = replica(ANN);
  a.engine.mergeFile(p.journal.entities, { device: 'x', user: BOB });
  const v = a.view();
  assert.equal(v.codebook.codes.find(c => c.id === g(10)).name, 'Pay', 'the bad name never replaced the good one');
});

test('a bad entity that slips past the checks is skipped, not fatal', () => {
  const store = createStore();
  store.mergeEntities(shapeToBaseline(shape()).entities, { device: 'baseline' });
  store.mergeCreation(`source:${g(21)}`, { textFile: null, get originalName() { throw new Error('boom'); } }, '1750000000000:0000:x');
  const v = createProjector().project(store, { texts, me: ANN });
  assert.equal(v.pending.skipped, 1);
  assert.equal(v.sources.manifest.length, 1);
});

test('Koali never writes a value its teammates would set aside', () => {
  const a = replica(ANN);
  const before = JSON.stringify(a.engine.journal.entities);
  assert.throws(() => a.engine.write([{ key: `code:${g(10)}`, field: 'name', value: 'Fine' }, { key: `code:${g(10)}`, field: 'order', value: 'first' }]), TypeError);
  assert.equal(JSON.stringify(a.engine.journal.entities), before, 'nothing written, not even the valid part');
  assert.throws(() => a.engine.write([{ key: `seg:${g(31)}`, create: { sourceId: g(20), codeId: null } }]), TypeError);
});

test('old projects with numbers where text belongs convert without anything set aside', () => {
  const { entities } = shapeToBaseline(shape({
    codes: [{ id: 7, name: 2024, description: 5, color: null, order: '3' }],
    notes: [{ id: g(40), title: 12, content: null, linkedTo: { type: 'code', id: 7 }, tags: ['x', 3] }],
    segments: [{ id: g(30), sourceId: g(20), codeId: 7, start: { offset: 0 }, end: { offset: 3 } }, { id: g(31), sourceId: g(20), codeId: null }],
  }));
  const p = parseBaseline(serializeBaseline({ projectId: g(1), entities }));
  assert.equal(p.ok, true);
  assert.equal(p.dropped, 0);
  assert.equal(entities['code:7'].name[0], '2024');
  assert.ok(!entities[`seg:${g(31)}`], 'a passage with no code is left out (and counted)');
});

test('independent coding: Needs checking, coder counts and notes show only your own', () => {
  const base = shape({
    project: { name: 'Team', lead: ANN, independentCoding: true },
    segments: [
      { id: g(30), sourceId: g(20), codeId: g(10), unplaced: true, legacyText: 'ANN PRIVATE', createdBy: ANN },
      { id: g(31), sourceId: g(20), codeId: g(10), unplaced: true, legacyText: 'bob unplaced', createdBy: BOB },
      { id: g(32), sourceId: g(20), codeId: g(10), start: { offset: 0 }, end: { offset: 3 }, status: 'ambiguous', createdBy: ANN },
    ],
    notes: [{ id: g(40), title: 'Bob on his own passage', linkedTo: { type: 'segment', id: g(31), sourceId: g(20) }, createdBy: BOB }],
  });
  const bob = replica(BOB, base);
  const v = bob.view();
  assert.deepEqual(v.review.unplaced.map(r => r.segment.legacyText), ['bob unplaced']);
  assert.deepEqual(v.review.toCheck, []);
  assert.equal(v.coders.find(c => c.id === ANN).segments, 0, 'the lead’s count isn’t shown to Bob');
  assert.ok(v.notes.items[g(40)], 'Bob’s note on his own unplaced passage is shown');
  const ann = replica(ANN, base);
  assert.equal(ann.view().review.unplaced.length, 2, 'the lead sees everyone’s');
});

test('a code merged into another can be taken out of a theme', () => {
  const a = replica(ANN, shape({ themes: [{ id: g(50), name: 'Money', codeIds: [g(10)] }] }));
  a.ops.mergeCodes(g(10), g(11)); // Pay → Workload: the theme now shows Workload
  assert.deepEqual(a.view().themes.themes[0].codeIds, [g(11)]);
  a.ops.removeCodesFromTheme(g(50), [g(11)]);
  assert.deepEqual(a.view().themes.themes[0].codeIds, []);
  a.ops.addCodesToTheme(g(50), [g(11)]);
  a.ops.updateTheme(g(50), { codeIds: [] });
  assert.deepEqual(a.view().themes.themes[0].codeIds, []);
});

test('two different users’ orders and aliases come out the same on every computer', () => {
  const a = replica(ANN), b = replica(BOB);
  a.ops.setUserName(g(903), 'Cat'); b.ops.setUserName(g(904), 'Dan');
  a.ops.setSameAs(g(903), ANN); b.ops.setSameAs(g(904), ANN);
  share(a, b); share(b, a);
  assert.deepEqual(a.view().project.users, b.view().project.users);
  assert.deepEqual(a.view().coders, b.view().coders);
  assert.deepEqual(a.view().coders.find(c => c.id === ANN).aliases, [g(903), g(904)]);
});

function fakeState() {
  const data = {};
  return {
    get: (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data),
    set: (p, v) => { const ks = p.split('.'); let o = data; for (const k of ks.slice(0, -1)) o = (o[k] ||= {}); o[ks.at(-1)] = v; },
    batch: (fn) => fn(),
  };
}

test('independent coding: Recent changes leaves out others’ notes, and codes only the lead can restore', async () => {
  const root = memDir('team');
  const base = shape({
    project: { name: 'Team', lead: ANN, independentCoding: true },
    segments: [{ id: g(30), sourceId: g(20), codeId: g(10), start: { offset: 0 }, end: { offset: 3 }, createdBy: ANN }],
    notes: [{ id: g(40), title: 'Ann private memo', linkedTo: { type: 'segment', id: g(30), sourceId: g(20) }, createdBy: ANN }, { id: g(41), title: 'Project memo', createdBy: ANN }],
  });
  await put(root, 'koali/baseline/import.json', serializeBaseline({ projectId: g(1), entities: shapeToBaseline(base).entities }));
  await put(root, `sources/${g(20)}.txt`, TEXT);
  // Ann (the lead) deletes her memo, a project memo and a code.
  const annEngine = createEngine({ projectId: g(1), device: 'ann-dev', user: ANN, writer: 'ann-w' });
  const annIO = createJournalIO({ root, engine: annEngine });
  await annIO.readBaselines();
  annEngine.write([{ key: `note:${g(40)}`, field: 'deleted', value: true }, { key: `note:${g(41)}`, field: 'deleted', value: true }, { key: `code:${g(11)}`, field: 'deleted', value: true }]);
  await annIO.flush();
  const format = { projectId: g(1), created: null, baseline: null, files: [] };
  const bob = await openSession({ root, state: fakeState(), format, user: { id: BOB } });
  try {
    const labels = bob.recentlyDeleted().map(d => d.label);
    assert.deepEqual(labels, ['the note “Project memo”']);
    assert.equal(bob.ops.useVersion(`code:${g(11)}`, 'deleted', false), null);
    assert.equal(bob.ops.restoreCode(g(11)), null);
  } finally { await bob.close(); }
});

test('CSV cells that a spreadsheet would run as a formula are made plain text', () => {
  assert.equal(csvEscape('=HYPERLINK("http://x")'), '"\'=HYPERLINK(""http://x"")"');
  assert.equal(csvEscape('+1'), '"\'+1"');
  assert.equal(csvEscape('-cmd'), '"\'-cmd"');
  assert.equal(csvEscape('@SUM(A1)'), '"\'@SUM(A1)"');
  assert.equal(csvEscape('Plain, with comma'), '"Plain, with comma"');
  assert.equal(csvEscape('Plain'), 'Plain');
  assert.equal(csvEscape(null), '');
});

test('a subscription to ui.modal isn’t told about ui.modalLocked', () => {
  const state = new KoaliState();
  const seen = [];
  state.subscribe('ui.modal', (_v, _o, path) => seen.push(path));
  state.set('ui.modalLocked', true, { trackDirty: false });
  state.set('ui.modal', 'x', { trackDirty: false });
  assert.deepEqual(seen, ['ui.modal']);
  const inside = [];
  state.subscribe('codings', (_v, _o, path) => inside.push(path));
  state.set('codings.abc', { segments: [] }, { trackDirty: false });
  state.set('codingsX', 1, { trackDirty: false });
  assert.deepEqual(inside, ['codings.abc']);
});
