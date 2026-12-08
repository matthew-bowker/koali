// Regression tests from the second review of Themagic: the fixes for the first
// review, checked again, and what a fresh read found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { createEngine } from '../app/js/sync/engine.js';
import { createProjector } from '../app/js/sync/projection.js';
import { createOps } from '../app/js/sync/ops.js';
import { createHistory } from '../app/js/sync/undo.js';
import { buildModel } from '../app/js/themagic/model.js';
import { layout, clearSpot } from '../app/js/themagic/placement.js';
import { mapToSvg } from '../app/js/themagic/export-image.js';
import { createLoop } from '../app/js/themagic/motion.js';

const g = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ANN = g(901), BOB = g(902);

function replica(user) {
  const engine = createEngine({ projectId: g(1), device: `${user}-dev`, user, writer: `${user}-w` });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { me: engine.user }));
  const history = createHistory(engine);
  const ops = createOps(engine, { view, onRecord: (rec, meta) => { if (!meta.history && !meta.noUndo) history.push(rec); } });
  return { engine, view, ops, history };
}
const share = (from, to) => to.engine.mergeFile(from.engine.journal.entities, { device: from.engine.device, user: from.engine.user });
const theme = (r, name) => r.view().themes.themes.find(t => t.name === name);
const parentName = (r, name) => { const p = theme(r, name).parentId; return p ? r.view().themes.themes.find(t => t.id === p).name : null; };
const where = (r) => {
  const v = r.view();
  return layout(buildModel({ codes: v.codebook.codes, themes: v.themes.themes, themeMap: v.themeMap }));
};

test('changing a parent while the screen lags behind doesn’t undo a teammate’s nesting', () => {
  const a = replica(ANN), b = replica(BOB);
  const X = a.ops.createTheme({ name: 'X' }), Y = a.ops.createTheme({ name: 'Y' });
  const P = a.ops.createTheme({ name: 'P' }), Q = a.ops.createTheme({ name: 'Q' });
  void Y; void Q;
  share(a, b);
  // Ann has a dialog open: what she sees is held back, but Bob's work reaches her store.
  const frozen = a.view();
  const lagging = createOps(a.engine, { view: () => frozen });
  b.ops.setThemeParent(X, P);
  share(b, a);
  lagging.updateTheme(theme(a, 'Y').id, { parentId: theme(a, 'Q').id });
  share(a, b);
  for (const r of [a, b]) {
    assert.equal(parentName(r, 'X'), 'P', 'Bob’s nesting stands');
    assert.equal(parentName(r, 'Y'), 'Q', 'and Ann’s change is made');
  }
});

test('undoing a change that broke a subtheme loop brings back what was shown, not the hidden link', () => {
  const a = replica(ANN), b = replica(BOB);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' });
  share(a, b);
  a.ops.setThemeParent(A, B); // A under B
  b.ops.setThemeParent(B, A); // B under A, at the same time: a loop, broken by hiding the newer link
  share(b, a); share(a, b);
  const shown = [parentName(a, 'A'), parentName(a, 'B')];
  assert.equal(shown.filter(Boolean).length, 1);
  const child = shown[0] ? 'A' : 'B';
  const parent = child === 'A' ? 'B' : 'A';
  a.history.clear();
  a.ops.setThemeParent(theme(a, child).id, null);
  assert.deepEqual([parentName(a, 'A'), parentName(a, 'B')], [null, null]);
  a.history.undo();
  assert.equal(parentName(a, child), parent, 'the nesting comes back the way it was shown');
  assert.equal(parentName(a, parent), null, 'not upside down');
});

test('deleting a middle theme of a loop doesn’t bring a hidden link back', () => {
  const a = replica(ANN), b = replica(BOB);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' }), C = a.ops.createTheme({ name: 'C' });
  share(a, b);
  a.ops.setThemeParent(A, B);
  a.ops.setThemeParent(B, C);
  share(a, b);
  b.ops.setThemeParent(C, A); // closes the loop A→B→C→A; the newest link (C under A) is hidden
  share(b, a);
  assert.equal(parentName(a, 'C'), null);
  a.ops.deleteTheme(B); // A moves up into C
  assert.equal(parentName(a, 'A'), 'C');
  assert.equal(parentName(a, 'C'), null, 'C stays at the top');
});

test('a chip nudged out of the way never beats a teammate placing it meanwhile', () => {
  const a = replica(ANN), b = replica(BOB);
  const kin = a.ops.createCode({ name: 'Kin' });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 100, y: 100 } }] });
  share(a, b);
  const clock = a.engine.store.field(`code:${kin}`, 'pos').h;
  // Bob places Kin on purpose; Ann (not yet seeing that) drops something and Kin is nudged aside.
  b.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 600, y: 0 } }] });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, auto: true, pos: { x: 120, y: -118, over: clock } }] });
  assert.deepEqual(where(a).codes.get(kin), { x: 120, y: -118 }, 'the nudge shows on Ann’s screen');
  share(a, b); share(b, a);
  for (const r of [a, b]) assert.deepEqual(where(r).codes.get(kin), { x: 600, y: 0 }, 'Bob’s place wins on both');
});

test('a nudge stands until someone places the chip again', () => {
  const a = replica(ANN), b = replica(BOB);
  const kin = a.ops.createCode({ name: 'Kin' });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 100, y: 100 } }] });
  const clock = a.engine.store.field(`code:${kin}`, 'pos').h;
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, auto: true, pos: { x: 140, y: 160, over: clock } }] });
  share(a, b);
  assert.deepEqual(where(b).codes.get(kin), { x: 140, y: 160 }, 'a teammate sees the nudge too');
  b.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: -50, y: 20 } }] });
  share(b, a);
  assert.deepEqual(where(a).codes.get(kin), { x: -50, y: 20 });
});

test('deleting a theme but keeping its subthemes leaves them where they were', () => {
  const a = replica(ANN);
  const top = a.ops.createTheme({ name: 'Top' }), mid = a.ops.createTheme({ name: 'Mid' }), sub = a.ops.createTheme({ name: 'Sub' });
  a.ops.setThemeParent(mid, top);
  a.ops.setThemeParent(sub, mid);
  a.ops.editMap({ moves: [
    { kind: 'theme', id: top, pos: { x: 0, y: 0 } },
    { kind: 'theme', id: mid, pos: { x: 300, y: 40, f: `t:${top}` } },
    { kind: 'theme', id: sub, pos: { x: 20, y: 260, f: `t:${mid}` } },
  ] });
  const before = where(a).themes.get(sub);
  assert.deepEqual(before, { x: 320, y: 300 });
  a.ops.deleteTheme(mid); // keeps Sub: it moves up into Top
  assert.equal(parentName(a, 'Sub'), 'Top');
  assert.deepEqual(where(a).themes.get(sub), before, 'it hasn’t moved');
  assert.deepEqual(a.view().themeMap.themes[sub], { x: 320, y: 300, f: `t:${top}` });
});

test('a new bubble from a menu finds a clear spot, never on top of another', () => {
  const others = [{ p: { x: 0, y: 0 }, r: 70 }, { p: { x: 200, y: 0 }, r: 60 }];
  const p = clearSpot({ x: 0, y: 0 }, 50, others);
  for (const o of others) assert.ok(Math.hypot(o.p.x - p.x, o.p.y - p.y) >= o.r + 50 + 28, JSON.stringify(p));
  assert.deepEqual(clearSpot({ x: 900, y: 900 }, 50, others), { x: 900, y: 900 }, 'a clear spot stays as it is');
  // Subthemes go round their parent, clear of each other.
  const parent = { p: { x: 0, y: 0 }, r: 70 };
  const placed = [parent];
  for (let i = 0; i < 5; i++) {
    const q = clearSpot({ x: 0, y: 1 }, 46, placed, { around: { p: parent.p, dist: 70 + 46 + 60 } });
    for (const o of placed) assert.ok(Math.hypot(o.p.x - q.x, o.p.y - q.y) >= o.r + 46 + 28 - 1, `subtheme ${i} overlaps`);
    placed.push({ p: q, r: 46 });
  }
});

test('an exported map holds no character XML forbids, even where a name had one', () => {
  const m = buildModel({ codes: [{ id: 'c', name: 'Soft\u000Bbreak\u0007 and \uD800 lone \uDC00 too' }], themes: [{ id: 't', name: 'Bell\u0007 😀 theme', codeIds: ['c'] }] });
  const lay = layout(m);
  const { svg } = mapToSvg(m, (k) => (k.startsWith('t:') ? lay.themes.get(k.slice(2)) : lay.codes.get(k.slice(2))));
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/.test(svg), 'no forbidden control characters');
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(svg), 'no lone surrogates');
  assert.ok(svg.includes('😀'), 'a real emoji survives');
  new DOMParser().parseFromString(svg, 'image/svg+xml');
});

test('waking the animation loop from inside a frame never runs two frames at once', () => {
  const queue = [];
  globalThis.requestAnimationFrame = (fn) => { queue.push(fn); return queue.length; };
  globalThis.cancelAnimationFrame = () => {};
  try {
    let calls = 0;
    const loop = createLoop(() => { calls++; loop.wake(); return calls < 20; }); // e.g. an edge-pan moving the drag preview
    loop.wake();
    for (let frameNo = 0; frameNo < 10; frameNo++) {
      const due = queue.splice(0);
      assert.ok(due.length <= 1, `frame ${frameNo}: ${due.length} callbacks queued`);
      for (const fn of due) fn(frameNo * 16);
    }
    assert.equal(calls, 10, 'one frame per frame');
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
