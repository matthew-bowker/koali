// Regression tests from the adversarial review of Themagic (data, sync, export,
// and the parts of the interface that run without a browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { createEngine } from '../app/js/sync/engine.js';
import { createProjector } from '../app/js/sync/projection.js';
import { createOps } from '../app/js/sync/ops.js';
import { serializeBaseline } from '../app/js/sync/schema.js';
import { shapeToBaseline } from '../app/js/sync/baseline.js';
import { openSession } from '../app/js/sync/session.js';
import { createJournalIO } from '../app/js/sync/journal-io.js';
import { memDir, put } from './helpers/mem-fs.js';
import { buildModel } from '../app/js/themagic/model.js';
import { layout } from '../app/js/themagic/placement.js';
import { mapToSvg } from '../app/js/themagic/export-image.js';
import { createLoop } from '../app/js/themagic/motion.js';
import { bubblePaint, THEME_COLORS } from '../app/js/models/theme.js';
import { themesToCSV } from '../app/js/utils/export.js';
import { koaliToRefi } from '../app/js/refi/koali-mapping.js';
import { toQde } from '../app/js/refi/serialize.js';
import { packQdpx, unpackQdpx } from '../app/js/refi/qdpx.js';
import { fromQde } from '../app/js/refi/parse.js';
import { refiToKoali } from '../app/js/refi/refi-to-koali.js';

const g = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ANN = g(901), BOB = g(902);

function replica(user) {
  const engine = createEngine({ projectId: g(1), device: `${user}-dev`, user, writer: `${user}-w` });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { me: engine.user }));
  return { engine, view, ops: createOps(engine, { view }) };
}
const share = (from, to) => to.engine.mergeFile(from.engine.journal.entities, { device: from.engine.device, user: from.engine.user });
const theme = (r, name) => r.view().themes.themes.find(t => t.name === name);

test('Koali’s automatic placements never beat a place a teammate chose, whatever the timing', () => {
  const a = replica(ANN), b = replica(BOB);
  const money = a.ops.createTheme({ name: 'Money' });
  const work = a.ops.createTheme({ name: 'Work' });
  share(a, b);
  // Ann puts Money somewhere on purpose; Bob hasn't seen it yet and fixes his automatic layout afterwards (newer clock).
  a.ops.editMap({ moves: [{ kind: 'theme', id: money, pos: { x: 900, y: 900 } }] });
  b.ops.editMap({ moves: [{ kind: 'theme', id: money, auto: true, pos: { x: 0, y: 0 } }, { kind: 'theme', id: work, auto: true, pos: { x: 400, y: 0 } }], noUndo: true });
  share(a, b); share(b, a);
  for (const r of [a, b]) {
    const v = r.view();
    const lay = layout(buildModel({ codes: v.codebook.codes, themes: v.themes.themes, themeMap: v.themeMap }));
    assert.deepEqual(lay.themes.get(money), { x: 900, y: 900 }, 'Ann’s place stands');
    assert.deepEqual(lay.themes.get(work), { x: 400, y: 0 }, 'the automatic one is used where nobody chose');
  }
});

test('a subtheme link hidden to break a loop doesn’t come back when parents change', () => {
  const a = replica(ANN), b = replica(BOB);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' });
  share(a, b);
  a.ops.setThemeParent(A, B);
  b.ops.setThemeParent(B, A);
  share(a, b); share(b, a);
  const before = a.view().themes.themes.map(t => [t.name, t.parentId]).sort();
  assert.equal(before.filter(([, p]) => p).length, 1, 'one link stands');
  const child = theme(a, 'A').parentId ? 'A' : 'B';
  a.ops.setThemeParent(theme(a, child).id, null); // move it to the top level
  share(a, b);
  for (const r of [a, b]) assert.deepEqual(r.view().themes.themes.map(t => t.parentId), [null, null], 'nothing re-nested by itself');
});

test('deleting a middle theme moves its subthemes up a level, not to the top', () => {
  const a = replica(ANN);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' }), C = a.ops.createTheme({ name: 'C' });
  a.ops.setThemeParent(B, A);
  a.ops.setThemeParent(C, B);
  a.ops.deleteTheme(B);
  assert.equal(theme(a, 'C').parentId, A);
});

function fakeState() {
  const data = {};
  let sets = 0;
  return {
    get: (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data),
    set: (p, v) => { sets++; const ks = p.split('.'); let o = data; for (const k of ks.slice(0, -1)) o = (o[k] ||= {}); o[ks.at(-1)] = v; },
    batch: (fn) => fn(),
    get sets() { return sets; },
  };
}

test('a closed project never pushes its data onto the screen afterwards', async () => {
  const root = memDir('team');
  const { entities } = shapeToBaseline({ project: { name: 'Team', lead: ANN }, users: [], codes: [], sources: [], segments: [], notes: [], themes: [{ id: g(50), name: 'Money', codeIds: [] }], groups: [], queries: [] });
  await put(root, 'koali/baseline/import.json', serializeBaseline({ projectId: g(1), entities }));
  const state = fakeState();
  const ann = await openSession({ root, state, format: { projectId: g(1), files: [] }, user: { id: ANN } });
  ann.hold(40);
  const bobEngine = createEngine({ projectId: g(1), device: 'bob-dev', user: BOB, writer: 'bob-w' });
  const bobIO = createJournalIO({ root, engine: bobEngine });
  await bobIO.readBaselines(); await bobIO.poll({ full: true });
  bobEngine.write([{ key: `theme:${g(50)}`, field: 'name', value: 'Changed' }]);
  await bobIO.flush();
  await ann.poll({ full: true });
  await ann.close();
  const sets = state.sets;
  await new Promise(r => setTimeout(r, 120));
  assert.equal(state.sets, sets, 'nothing set after closing');
  assert.equal(state.get('themes').themes[0].name, 'Money');
});

const roundTrip = (input) => {
  const ex = koaliToRefi(input, { origin: 'Koali' });
  const pkg = unpackQdpx(packQdpx({ qde: toQde(ex.model), files: ex.files }));
  return refiToKoali({ model: fromQde(pkg.qde, { DOMParser }).model, readText: pkg.readText, readBytes: pkg.readBytes, readKoali: pkg.readKoali }, { userId: ANN, now: '2026-12-08T00:00:00.000Z', projectId: g(2) });
};

test('importing a file with a subtheme loop breaks only the loop', () => {
  const r = roundTrip({ project: { projectId: g(1), name: 'P' }, codes: [], sources: [], notes: [], codings: {}, themes: [
    { id: g(10), name: 'C', codeIds: [], parentId: g(11) },
    { id: g(11), name: 'A', codeIds: [], parentId: g(12) },
    { id: g(12), name: 'B', codeIds: [], parentId: g(11) },
  ] });
  const by = new Map(r.themes.themes.map(t => [t.name, t]));
  assert.equal(by.get('C').parentId, g(11), 'C stays under A: its link isn’t part of the loop');
  assert.equal([by.get('A').parentId, by.get('B').parentId].filter(Boolean).length, 1, 'one side of the loop goes');
});

test('the Themes CSV keeps its old columns in place and adds the new ones at the end', () => {
  const themes = [{ id: 't1', name: 'Money', codeIds: ['c1'], allCodeIds: ['c1', 'c2'], childIds: ['t2'] }, { id: 't2', name: 'Debt', codeIds: ['c2'], parentId: 't1' }];
  const codes = [{ id: 'c1', name: 'Pay' }, { id: 'c2', name: 'Loans' }];
  const codings = { s: { segments: [{ codeId: 'c1' }, { codeId: 'c2' }, { codeId: 'c2' }] } };
  const [head, money, debt] = themesToCSV(themes, codes, codings).split('\n');
  assert.equal(head, 'Theme ID,Name,Description,Color,Code Count,Segment Count,Codes,Created By,Created,Modified By,Modified,Parent Theme,Parent Theme ID,Codes incl. Subthemes,Segment Count incl. Subthemes');
  const m = money.split(','), d = debt.split(',');
  assert.equal(m[5], '1', 'Segment Count stays the theme’s own');
  assert.equal(m.at(-1), '3', 'the new column counts subthemes too');
  assert.equal(d[11], 'Money'); assert.equal(d[12], 't1');
});

test('names with control characters still make a well-formed SVG', () => {
  const m = buildModel({ codes: [{ id: 'c', name: 'Soft\u000Bbreak\u0007 and \uD800 lone' }], themes: [{ id: 't', name: 'Bell\u0007 theme', codeIds: ['c'] }] });
  const lay = layout(m);
  const { svg } = mapToSvg(m, (k) => (k.startsWith('t:') ? lay.themes.get(k.slice(2)) : lay.codes.get(k.slice(2))));
  const errors = [];
  new DOMParser({ onError: (level, msg) => { if (level !== 'warning') errors.push(msg); } }).parseFromString(svg, 'image/svg+xml');
  assert.deepEqual(errors, []);
  assert.ok(/Softbreak/.test(svg) && /Bell theme/.test(svg));
});

test('every theme colour gets a bubble face its name reads on at WCAG AA', () => {
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = (h) => { const n = parseInt(h.slice(1), 16); return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
  for (const c of [...THEME_COLORS, '#FFFFFF', '#000000', '#7F7F7F', 'nonsense']) {
    const { ink, fill } = bubblePaint(c);
    const r = (Math.max(L(ink), L(fill)) + 0.05) / (Math.min(L(ink), L(fill)) + 0.05);
    assert.ok(r >= 4.5, `${c}: ${r.toFixed(2)}`);
  }
});

test('one failing animation frame doesn’t stop the map animating', async () => {
  const queue = [];
  globalThis.requestAnimationFrame = (fn) => { queue.push(fn); return queue.length; };
  globalThis.cancelAnimationFrame = () => {};
  const errorLog = console.error;
  console.error = () => {};
  try {
    let calls = 0;
    const loop = createLoop(() => { calls++; if (calls === 1) throw new Error('boom'); return calls < 3; });
    loop.wake();
    for (let i = 0; i < 5 && queue.length; i++) queue.shift()(i * 16);
    assert.equal(calls, 3, 'frames carried on after the failure');
    loop.wake();
    assert.equal(queue.length, 1, 'and it can be woken again');
  } finally {
    console.error = errorLog;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
