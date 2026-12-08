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
  // As the session wires it: undo and redo keep subtheme loops broken the way they're shown.
  const history = createHistory(engine, { beforeWrite: (changes) => ops.guardLoops(changes) });
  const ops = createOps(engine, {
    view,
    onRecord: (rec, meta) => { if (!meta.history && !meta.noUndo) history.push(rec); },
    onSettle: (rec, overOf) => history.adopt(rec.changes, (x, c) => x.key === c.key && x.field === 'apos' && x.after?.over === overOf.get(c.key)),
  });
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

// ── Third round ──
const tick = () => new Promise(r => setTimeout(r, 3)); // so a later write has a later clock
const shownTree = (r) => Object.fromEntries(r.view().themes.themes.map(t => [t.name, parentName(r, t.name)]));
const storedLinks = (r) => r.view().themes.themes.filter(t => r.engine.store.value(`theme:${t.id}`, 'parentId')).length;

test('deleting the middle theme of a three-theme loop keeps the tree the way it was shown', async () => {
  for (const bobFirst of [false, true]) {
    const a = replica(ANN), b = replica(BOB);
    const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' }), C = a.ops.createTheme({ name: 'C' });
    share(a, b);
    // Bob closes the loop before Ann's links reach him; either side can be the newer.
    if (bobFirst) { b.ops.setThemeParent(C, A); await tick(); }
    assert.ok(a.ops.setThemeParent(A, B) && a.ops.setThemeParent(B, C));
    if (!bobFirst) { await tick(); assert.ok(b.ops.setThemeParent(C, A)); }
    share(a, b); share(b, a);
    assert.equal(storedLinks(a), 3, 'a real loop is stored');
    const before = shownTree(a);
    assert.equal(Object.values(before).filter(Boolean).length, 2, 'one link of the loop is hidden');
    // The middle of the shown chain: has a parent and a child.
    const mid = Object.keys(before).find(n => before[n] && Object.values(before).includes(n));
    const child = Object.keys(before).find(n => before[n] === mid);
    a.ops.deleteTheme(theme(a, mid).id); // keeps its subtheme: it moves up into mid's parent
    share(a, b);
    const want = { ...before, [child]: before[mid] };
    delete want[mid];
    for (const r of [a, b]) assert.deepEqual(shownTree(r), want, `${bobFirst ? 'Bob' : 'Ann'} wrote first`);
  }
});

test('undoing or restoring the deletion of a theme in a loop brings back what was shown', async () => {
  const a = replica(ANN), b = replica(BOB);
  const X = a.ops.createTheme({ name: 'X' }), M = a.ops.createTheme({ name: 'M' });
  share(a, b);
  a.ops.setThemeParent(X, M);
  await tick();
  b.ops.setThemeParent(M, X);
  share(a, b); share(b, a);
  const before = shownTree(a);
  const parent = before.X ? 'M' : 'X', child = before.X ? 'X' : 'M';
  a.history.clear();
  a.ops.deleteTheme(theme(a, parent).id);
  assert.deepEqual(shownTree(a), { [child]: null });
  a.history.undo();
  assert.deepEqual(shownTree(a), before, 'undo: as before the delete');
  a.history.redo();
  const id = a.view().themes.themes.length === 1 ? null : theme(a, parent)?.id;
  assert.equal(id, null);
  a.ops.restoreTheme(parent === 'M' ? M : X);
  assert.deepEqual(shownTree(a), { [child]: null, [parent]: null }, 'restore: both at the top, nothing upside down');
});

test('Ctrl+Z on your own nesting that won a loop leaves both at the top, as the menu would', async () => {
  const a = replica(ANN), b = replica(BOB);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' });
  share(a, b);
  a.history.clear();
  a.ops.setThemeParent(A, B); // older: wins the loop
  await tick();
  b.ops.setThemeParent(B, A); // newer: hidden
  share(a, b); share(b, a);
  assert.deepEqual(shownTree(a), { A: 'B', B: null });
  a.history.undo();
  share(a, b);
  for (const r of [a, b]) assert.deepEqual(shownTree(r), { A: null, B: null });
  a.history.redo();
  assert.deepEqual(shownTree(a), { A: 'B', B: null }, 'redo nests it again');
});

test('switching off a hidden link never beats a teammate re-nesting that theme meanwhile', async () => {
  const a = replica(ANN), b = replica(BOB);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' }), C = a.ops.createTheme({ name: 'C' });
  share(a, b);
  a.ops.setThemeParent(A, B);
  await tick();
  b.ops.setThemeParent(B, A); // newer: hidden on Ann's screen
  share(b, a);
  assert.deepEqual(shownTree(a), { A: 'B', B: null, C: null });
  b.ops.setThemeParent(B, C); // Bob (who still sees B under A) moves B under C
  await tick();
  a.ops.setThemeParent(A, null); // a moment later Ann breaks the loop: B's hidden link is switched off
  share(a, b); share(b, a);
  for (const r of [a, b]) assert.deepEqual(shownTree(r), { A: null, B: 'C', C: null }, 'Bob’s nesting stands');
});

test('a link that was switched off can be made again on purpose', async () => {
  const a = replica(ANN), b = replica(BOB);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' });
  share(a, b);
  a.ops.setThemeParent(A, B);
  await tick();
  b.ops.setThemeParent(B, A);
  share(b, a);
  a.ops.setThemeParent(A, null);
  assert.deepEqual(shownTree(a), { A: null, B: null });
  assert.ok(a.ops.setThemeParent(B, A), 'B under A again (the same value as the switched-off link)');
  assert.deepEqual(shownTree(a), { A: null, B: 'A' });
  assert.ok(a.ops.updateTheme(B, { parentId: null }) && a.ops.updateTheme(B, { parentId: A }));
  assert.deepEqual(shownTree(a), { A: null, B: 'A' }, 'through the Themes tab too');
});

test('undoing a move of a nudged chip puts it back where it was shown, not under what pushed it', () => {
  const a = replica(ANN);
  const kin = a.ops.createCode({ name: 'Kin' });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 100, y: 100 } }] });
  const clock = a.engine.store.field(`code:${kin}`, 'pos').h;
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, auto: true, pos: { x: 100, y: 60, over: clock } }] }); // nudged
  a.history.clear();
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 500, y: 500 } }] });
  assert.deepEqual(where(a).codes.get(kin), { x: 500, y: 500 });
  a.history.undo();
  assert.deepEqual(where(a).codes.get(kin), { x: 100, y: 60 }, 'back at its nudged place');
});

test('a chosen place equal to the one a nudge moved away from still takes effect', () => {
  const a = replica(ANN);
  const kin = a.ops.createCode({ name: 'Kin' });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 100, y: 100 } }] }); // say, Arrange
  const clock = a.engine.store.field(`code:${kin}`, 'pos').h;
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, auto: true, pos: { x: 100, y: 60, over: clock } }] });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 100, y: 100 } }] }); // Arrange again: same spot
  assert.deepEqual(where(a).codes.get(kin), { x: 100, y: 100 });
});

test('a nudge only stands over a chosen place in the same frame', () => {
  const a = replica(ANN);
  const kin = a.ops.createCode({ name: 'Kin' });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: -300, y: 250 } }] }); // a loose code: no frame
  const clock = a.engine.store.field(`code:${kin}`, 'pos').h;
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, auto: true, pos: { x: 118, y: -81, f: 'c:0000beef', over: clock } }] }); // nudged while in themes
  assert.deepEqual(a.view().themeMap.codes[kin], { x: -300, y: 250 }, 'out of those themes again, its chosen place stands');
});

test('deleting a theme from the Themes tab keeps a kept subtheme where a teammate just put it', () => {
  const a = replica(ANN), b = replica(BOB);
  const M = a.ops.createTheme({ name: 'M' }), S = a.ops.createTheme({ name: 'S' });
  a.ops.setThemeParent(S, M);
  a.ops.editMap({ moves: [{ kind: 'theme', id: M, pos: { x: 0, y: 0 } }, { kind: 'theme', id: S, pos: { x: 0, y: 300, f: `t:${M}` } }] });
  share(a, b);
  const frozen = a.view(); // Ann's menu is open: her screen is held back
  const lagging = createOps(a.engine, { view: () => frozen });
  b.ops.editMap({ moves: [{ kind: 'theme', id: S, pos: { x: 500, y: 300, f: `t:${M}` } }] });
  share(b, a);
  lagging.deleteTheme(M);
  share(a, b);
  for (const r of [a, b]) assert.deepEqual(where(r).themes.get(S), { x: 500, y: 300 }, 'where Bob put it');
});

// ── Fourth round ──
test('a chip whose automatic place was undone can still be moved, taken off the map and arranged', () => {
  const a = replica(ANN);
  const kin = a.ops.createCode({ name: 'Kin' });
  const T = a.ops.createTheme({ name: 'T', codeIds: [kin] });
  void T;
  a.history.clear();
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, auto: true, pos: { x: 10, y: 20, f: 'c:x', over: 'nothing' } }], label: 'Drop' }); // a nudge with nothing under it
  a.history.undo(); // apos := null
  assert.equal(a.engine.store.value(`code:${kin}`, 'apos'), null);
  assert.ok(a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 5, y: 5, f: 'c:x' } }] })?.rec, 'moved');
  assert.ok(a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: null }] })?.rec, 'taken off');
});

test('undoing a new parent for a theme whose loop link was switched off puts it back at the top, as shown', async () => {
  const a = replica(ANN), b = replica(BOB);
  const A = a.ops.createTheme({ name: 'A' }), B = a.ops.createTheme({ name: 'B' }), C = a.ops.createTheme({ name: 'C' });
  share(a, b);
  a.ops.setThemeParent(A, B);
  await tick();
  b.ops.setThemeParent(B, A); // hidden
  share(b, a);
  a.ops.setThemeParent(A, null); // B's hidden link is switched off
  assert.deepEqual(shownTree(a), { A: null, B: null, C: null });
  a.history.clear();
  a.ops.setThemeParent(B, C);
  assert.deepEqual(shownTree(a), { A: null, B: 'C', C: null });
  a.history.undo();
  share(a, b);
  for (const r of [a, b]) assert.deepEqual(shownTree(r), { A: null, B: null, C: null }, 'B back at the top, not under A');
  a.history.redo();
  assert.deepEqual(shownTree(a), { A: null, B: 'C', C: null });
  a.history.undo();
  assert.ok(a.ops.updateTheme(B, { parentId: A }), 'and B can still go under A on purpose');
  assert.deepEqual(shownTree(a), { A: null, B: 'A', C: null });
});

test('undoing back past the drop that nudged a chip puts the chip back where it started', () => {
  const a = replica(ANN);
  const kin = a.ops.createCode({ name: 'Kin' }), care = a.ops.createCode({ name: 'Care' });
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 0, y: 0 } }] });
  a.history.clear();
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 100, y: 100 } }], label: 'Move Kin' }); // step 0
  const clock = a.engine.store.field(`code:${kin}`, 'pos').h;
  a.ops.editMap({ moves: [{ kind: 'code', id: care, pos: { x: 100, y: 100 } }, { kind: 'code', id: kin, auto: true, pos: { x: 100, y: 60, over: clock } }], label: 'Drop Care' }); // step 1: Kin nudged
  a.ops.editMap({ moves: [{ kind: 'code', id: kin, pos: { x: 500, y: 500 } }], label: 'Move Kin away' }); // step 2
  const at = () => where(a).codes.get(kin);
  a.history.undo();
  assert.deepEqual(at(), { x: 100, y: 60 }, 'undo step 2: the nudged place');
  a.history.undo();
  assert.deepEqual(at(), { x: 100, y: 100 }, 'undo step 1: where it was before the drop');
  assert.equal(where(a).codes.get(care), undefined, 'and Care is off the map again');
  const r = a.history.undo();
  assert.equal(r.skipped.length, 0, 'nothing skipped as if a teammate had changed it');
  assert.deepEqual(at(), { x: 0, y: 0 }, 'undo step 0: where it started');
  a.history.redo(); a.history.redo(); a.history.redo();
  assert.deepEqual(at(), { x: 500, y: 500 }, 'and redo all the way forward');
});
