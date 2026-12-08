// Themagic's data: map positions, subthemes, the one map operation, and holding
// teammates' changes back during a drag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../app/js/sync/engine.js';
import { createProjector } from '../app/js/sync/projection.js';
import { createOps } from '../app/js/sync/ops.js';
import { createHistory } from '../app/js/sync/undo.js';
import { createStore } from '../app/js/sync/store.js';
import { serializeJournal, parseJournal, validField, serializeBaseline } from '../app/js/sync/schema.js';
import { parseJournal as oldParseJournal } from './fixtures/old-koali/schema.js';
import { createProjector as oldProjector } from './fixtures/old-koali/projection.js';
import { shapeToBaseline } from '../app/js/sync/baseline.js';
import { openSession } from '../app/js/sync/session.js';
import { createJournalIO } from '../app/js/sync/journal-io.js';
import { memDir, put } from './helpers/mem-fs.js';

const g = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ANN = g(901), BOB = g(902);

function replica(user, { history = false } = {}) {
  const engine = createEngine({ projectId: g(1), device: `${user}-dev`, user, writer: `${user}-w` });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { me: engine.user }));
  const h = history ? createHistory(engine) : null;
  const ops = createOps(engine, { view, onRecord: (rec, meta) => { if (h && !meta.history && !meta.noUndo) h.push(rec); } });
  return { engine, view, ops, history: h };
}
const share = (from, to) => to.engine.mergeFile(from.engine.journal.entities, { device: from.engine.device, user: from.engine.user });
const theme = (r, name) => r.view().themes.themes.find(t => t.name === name);

test('pos: whole positions with an optional frame; anything else is refused', () => {
  assert.ok(validField('pos', { x: 1, y: -2 }));
  assert.ok(validField('pos', { x: 1, y: 2, f: 't:abc' }));
  assert.ok(validField('pos', null));
  for (const bad of [{ x: 1 }, { x: NaN, y: 1 }, { x: 1, y: 2e7 }, { x: 1, y: 2, f: 3 }, [1, 2], 'x']) assert.ok(!validField('pos', bad), JSON.stringify(bad));
  assert.doesNotThrow(() => validField('valueOf', 1));
  assert.ok(validField('valueOf', 1), 'an unknown field still passes');
  assert.ok(validField('toString', 'x'));
});

test('an older Koali keeps the map fields and shows subthemes as ordinary themes', () => {
  const a = replica(ANN);
  const pay = a.ops.createCode({ name: 'Pay' });
  const money = a.ops.createTheme({ name: 'Money', codeIds: [pay] });
  const debt = a.ops.createTheme({ name: 'Debt' });
  a.ops.editMap({ parents: [{ themeId: debt, parentId: money }], moves: [{ kind: 'theme', id: money, pos: { x: 10, y: 20 } }, { kind: 'code', id: pay, pos: { x: 5, y: 6, f: 'c:12345678' } }] });
  const text = serializeJournal({ projectId: g(1), device: 'ann-dev', writer: 'w', user: ANN, seq: 1, entities: a.engine.journal.entities });
  const old = oldParseJournal(text);
  assert.equal(old.ok, true);
  assert.equal(old.dropped, 0, 'nothing dropped by the older version');
  assert.deepEqual(old.journal.entities[`theme:${money}`].pos[0], { x: 10, y: 20 });
  const store = createStore();
  store.mergeEntities(old.journal.entities, { device: 'ann-dev', user: ANN });
  const ov = oldProjector().project(store, { me: ANN });
  assert.deepEqual(ov.themes.themes.map(t => t.name).sort(), ['Debt', 'Money'], 'both themes show, side by side');
  assert.ok(ov.codebook.codes.some(c => c.name === 'Pay'));
  assert.equal(parseJournal(text).dropped, 0);
});

test('subthemes: roll-up codes, depth, a deleted parent means top level', () => {
  const a = replica(ANN);
  const [c1, c2, c3] = ['Pay', 'Rent', 'Loans'].map(name => a.ops.createCode({ name }));
  const money = a.ops.createTheme({ name: 'Money', codeIds: [c1] });
  const debt = a.ops.createTheme({ name: 'Debt', codeIds: [c2] });
  const loans = a.ops.createTheme({ name: 'Loans', codeIds: [c3] });
  a.ops.setThemeParent(debt, money);
  a.ops.setThemeParent(loans, debt);
  const v = a.view();
  assert.equal(theme(a, 'Loans').depth, 2);
  assert.deepEqual(theme(a, 'Money').childIds, [debt]);
  assert.deepEqual(new Set(theme(a, 'Money').allCodeIds), new Set([c1, c2, c3]));
  assert.deepEqual(theme(a, 'Money').codeIds, [c1], 'direct membership is unchanged');
  assert.equal(a.ops.setThemeParent(money, loans), null, 'a theme can’t go inside its own subtheme');
  assert.equal(theme(a, 'Money').parentId, null);
  a.ops.deleteTheme(money); // keeps its subthemes, which move to the top level
  assert.equal(theme(a, 'Debt').parentId, null);
  assert.ok(theme(a, 'Debt') && theme(a, 'Loans'));
  void v;
});

test('two people nesting themes inside each other at the same time: the loop is broken the same way for both', () => {
  const a = replica(ANN), b = replica(BOB);
  const x = a.ops.createTheme({ name: 'X' }), y = a.ops.createTheme({ name: 'Y' });
  share(a, b);
  a.ops.setThemeParent(x, y);
  b.ops.setThemeParent(y, x);
  share(a, b); share(b, a);
  const pa = a.view().themes.themes.map(t => [t.name, t.parentId]);
  const pb = b.view().themes.themes.map(t => [t.name, t.parentId]);
  assert.deepEqual(pa, pb);
  assert.equal(pa.filter(([, p]) => p).length, 1, 'one of the two nestings stands');
});

test('moving something on the map doesn’t change its "modified", and lands in themeMap', () => {
  const a = replica(ANN);
  const t = a.ops.createTheme({ name: 'Money' });
  const before = theme(a, 'Money').modified;
  const themesBefore = a.view().themes.themes;
  a.ops.editMap({ moves: [{ kind: 'theme', id: t, pos: { x: 100.4, y: -3.6 } }] });
  assert.equal(theme(a, 'Money').modified, before);
  assert.equal(a.view().themes.themes, themesBefore, 'the themes list is reused: nothing re-renders');
  assert.deepEqual(a.view().themeMap.themes[t], { x: 100, y: -4 });
});

test('editMap: one undo step for the whole gesture, and undo puts everything back', () => {
  const a = replica(ANN, { history: true });
  const pay = a.ops.createCode({ name: 'Pay' });
  const money = a.ops.createTheme({ name: 'Money', codeIds: [pay] });
  const work = a.ops.createTheme({ name: 'Work' });
  const steps = () => a.history.canUndo;
  void steps;
  const r = a.ops.editMap({
    ties: [{ themeId: work, codeId: pay }], unties: [{ themeId: money, codeId: pay }],
    moves: [{ kind: 'code', id: pay, pos: { x: 12, y: 0, f: 'c:aaaa' } }, { kind: 'theme', id: work, pos: { x: 400, y: 0 } }],
    label: 'Move “Pay” to “Work”',
  });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(theme(a, 'Work').codeIds, [pay]);
  assert.deepEqual(theme(a, 'Money').codeIds, []);
  const u = a.history.undo();
  assert.equal(u.label, 'Move “Pay” to “Work”');
  assert.deepEqual(theme(a, 'Money').codeIds, [pay]);
  assert.deepEqual(theme(a, 'Work').codeIds, []);
  assert.equal(a.view().themeMap.codes[pay], undefined);
  assert.equal(a.view().themeMap.themes[work], undefined);
});

test('editMap: housekeeping writes (noUndo) never become undo steps', () => {
  const a = replica(ANN, { history: true });
  const t = a.ops.createTheme({ name: 'Money' });
  a.history.clear();
  a.ops.editMap({ moves: [{ kind: 'theme', id: t, pos: { x: 1, y: 1 } }], noUndo: true });
  assert.equal(a.history.canUndo, false);
});

test('editMap: parts that no longer apply (a teammate just deleted the theme) are left out and reported', () => {
  const a = replica(ANN), b = replica(BOB);
  const pay = a.ops.createCode({ name: 'Pay' });
  const money = a.ops.createTheme({ name: 'Money' });
  share(a, b);
  b.ops.deleteTheme(money);
  share(b, a);
  const r = a.ops.editMap({ ties: [{ themeId: money, codeId: pay }], moves: [{ kind: 'code', id: pay, pos: { x: 3, y: 4 } }] });
  assert.deepEqual(r.dropped.map(d => [d.kind, d.reason]), [['tie', 'gone']]);
  assert.ok(!a.engine.store.field(`theme:${money}`, `m.${pay}`), 'nothing written into the deleted theme');
  assert.deepEqual(a.view().themeMap.codes[pay], { x: 3, y: 4 }, 'the rest still applies');
  const bad = a.ops.editMap({ moves: [{ kind: 'code', id: pay, pos: { x: NaN, y: 1 } }] });
  assert.deepEqual(bad.dropped.map(d => d.reason), ['bad']);
});

test('deleting a theme with its subthemes writes each one, and undo brings them all back', () => {
  const a = replica(ANN, { history: true });
  const money = a.ops.createTheme({ name: 'Money' });
  const debt = a.ops.createTheme({ name: 'Debt' });
  a.ops.setThemeParent(debt, money);
  a.ops.deleteTheme(money, { withSubthemes: true });
  assert.equal(a.view().themes.themes.length, 0);
  assert.equal(a.engine.store.field(`theme:${debt}`, 'deleted').v, true, 'the subtheme itself is marked deleted');
  a.history.undo();
  assert.deepEqual(a.view().themes.themes.map(t => [t.name, t.parentId]).sort(), [['Debt', money], ['Money', null]]);
});

function fakeState() {
  const data = {};
  return {
    get: (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data),
    set: (p, v) => { const ks = p.split('.'); let o = data; for (const k of ks.slice(0, -1)) o = (o[k] ||= {}); o[ks.at(-1)] = v; },
    batch: (fn) => fn(),
  };
}

async function teamFolder() {
  const root = memDir('team');
  const { entities } = shapeToBaseline({ project: { name: 'Team', lead: ANN }, users: [{ id: ANN, name: 'Ann' }, { id: BOB, name: 'Bob' }], codes: [{ id: g(10), name: 'Pay' }], sources: [], segments: [], notes: [], themes: [{ id: g(50), name: 'Money', codeIds: [] }], groups: [], queries: [] });
  await put(root, 'koali/baseline/import.json', serializeBaseline({ projectId: g(1), entities }));
  return root;
}

test('a theme your teammates have used can’t be removed by undoing its creation', async () => {
  const root = await teamFolder();
  const state = fakeState();
  const ann = await openSession({ root, state, format: { projectId: g(1), files: [] }, user: { id: ANN } });
  try {
    const t = ann.ops.createTheme({ name: 'Morale' });
    await ann.flush();
    // Bob ties a code to it on his computer.
    const bobEngine = createEngine({ projectId: g(1), device: 'bob-dev', user: BOB, writer: 'bob-w' });
    const bobIO = createJournalIO({ root, engine: bobEngine });
    await bobIO.readBaselines(); await bobIO.poll({ full: true });
    bobEngine.write([{ key: `theme:${t}`, field: `m.${g(10)}`, value: true }]);
    await bobIO.flush();
    await ann.poll({ full: true });
    ann.refreshNow();
    const r = ann.history.undo();
    assert.equal(r.refused.length, 1);
    assert.ok(ann.view.themes.themes.some(x => x.id === t), 'the theme stays');
  } finally { await ann.close(); }
});

test('while the map holds them back, teammates’ changes wait; refreshNow brings them in', async () => {
  const root = await teamFolder();
  const state = fakeState();
  const ann = await openSession({ root, state, format: { projectId: g(1), files: [] }, user: { id: ANN } });
  try {
    const release = ann.hold();
    assert.equal(ann.held, true);
    const bobEngine = createEngine({ projectId: g(1), device: 'bob-dev', user: BOB, writer: 'bob-w' });
    const bobIO = createJournalIO({ root, engine: bobEngine });
    await bobIO.readBaselines(); await bobIO.poll({ full: true });
    bobEngine.write([{ key: `theme:${g(50)}`, field: 'name', value: 'Money worries' }]);
    await bobIO.flush();
    await ann.poll({ full: true });
    assert.equal(state.get('themes').themes[0].name, 'Money', 'held back during the drag');
    assert.equal(ann.waiting, true);
    const v = ann.refreshNow();
    assert.equal(v.themes.themes[0].name, 'Money worries', 'brought in before the drop is decided');
    assert.equal(state.get('themes').themes[0].name, 'Money worries');
    release();
    assert.equal(ann.held, false);
    // A hold that's never released ends by itself.
    const r2 = ann.hold(30);
    await new Promise(res => setTimeout(res, 60));
    assert.equal(ann.held, false);
    r2();
  } finally { await ann.close(); }
});
