// Themagic's pure engine: geometry, camera, the map model, placement, rules and motion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dsin, dcos, hashIds, codeFrame, chipWidth, bubbleRadius, circleRectPush, rectPush } from '../app/js/themagic/geometry.js';
import { toWorld, toScreen, zoomAt, fit } from '../app/js/themagic/camera.js';
import { buildModel, familyOf, pathName } from '../app/js/themagic/model.js';
import { layout, settle, storedPos, restOutside, bounds } from '../app/js/themagic/placement.js';
import { codeDrop, themeDrop, stringGap, RULES } from '../app/js/themagic/rules.js';
import { createSprings, sag } from '../app/js/themagic/motion.js';

const g = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const code = (n, name = `Code ${n}`, extra = {}) => ({ id: g(n), name, color: '#E63946', parentId: null, ...extra });
const theme = (n, name, codeIds, extra = {}) => ({ id: g(n), name, color: '#8B5CF6', codeIds, ...extra });

function project({ codes = 12, themes = 3, shared = 2 } = {}) {
  const cs = Array.from({ length: codes }, (_, i) => code(i + 1, `Code number ${i + 1}`));
  const ts = Array.from({ length: themes }, (_, k) => theme(100 + k, `Theme ${k + 1}`, cs.filter((_, i) => i % themes === k).map(c => c.id)));
  // A few codes in two themes.
  for (let s = 0; s < shared && ts.length > 1; s++) { const c = cs[(s * themes) % codes]; const t = ts[(s % (themes - 1)) + 1]; if (!t.codeIds.includes(c.id)) t.codeIds.push(c.id); }
  return { codes: cs, themes: ts };
}

// ── Geometry ──
test('our sine matches Math.sin closely, and hashes are stable', () => {
  for (let x = -20; x <= 20; x += 0.37) {
    assert.ok(Math.abs(dsin(x) - Math.sin(x)) < 1e-10, `sin ${x}`);
    assert.ok(Math.abs(dcos(x) - Math.cos(x)) < 1e-10, `cos ${x}`);
  }
  assert.equal(hashIds(['b', 'a']), hashIds(['b', 'a']));
  assert.notEqual(hashIds(['a', 'b']), hashIds(['a', 'c']));
  assert.equal(codeFrame(['y', 'x']), codeFrame(['x', 'y']), 'order of themes doesn’t matter');
  assert.equal(codeFrame([]), '');
  assert.ok(chipWidth('x') >= 74 && chipWidth('x'.repeat(200)) <= 248);
  assert.ok(bubbleRadius('A', 0, 1) < bubbleRadius('A', 0, 0));
});

test('pushes never come out NaN, even for things exactly on top of each other', () => {
  const p = { x: 10, y: 10 };
  for (const v of [rectPush(p, 80, 30, p, 80, 30), circleRectPush(p, 50, p, 80, 30), circleRectPush({ x: 0, y: 0 }, 50, { x: 0, y: 0 }, 10, 10)]) {
    assert.ok(v && Number.isFinite(v.x) && Number.isFinite(v.y) && (v.x || v.y));
  }
});

// ── Camera ──
test('camera: screen and world convert both ways; zooming keeps the point under the pointer', () => {
  const cam = { x: 120, y: -40, k: 1.5 };
  const w = toWorld(cam, 300, 200);
  const s = toScreen(cam, w.x, w.y);
  assert.ok(Math.abs(s.x - 300) < 1e-9 && Math.abs(s.y - 200) < 1e-9);
  const z = zoomAt(cam, 1.7, 300, 200);
  const w2 = toWorld(z, 300, 200);
  assert.ok(Math.abs(w2.x - w.x) < 1e-9 && Math.abs(w2.y - w.y) < 1e-9);
  const f = fit({ x0: -500, y0: -100, x1: 500, y1: 100 }, 1000, 600, 50);
  const tl = toScreen(f, -500, -100), br = toScreen(f, 500, 100);
  assert.ok(tl.x >= 49 && br.x <= 951 && tl.y >= 0 && br.y <= 600);
});

// ── Model ──
test('model: subthemes, depth, roll-up codes, loops broken, frames', () => {
  const cs = [code(1), code(2), code(3), code(4)];
  const ts = [
    theme(10, 'Money', [g(1)]),
    theme(11, 'Debt', [g(2)], { parentId: g(10) }),
    theme(12, 'Loans', [g(3)], { parentId: g(11) }),
    theme(13, 'A', [], { parentId: g(14) }), theme(14, 'B', [], { parentId: g(13) }), // a loop
    theme(15, 'Orphan', [], { parentId: g(99) }),
  ];
  const m = buildModel({ codes: cs, themes: ts, themeMap: { themes: {}, codes: { [g(4)]: { x: 5, y: 6 } } } });
  const t = (n) => m.themeById.get(g(n));
  assert.equal(t(12).depth, 2);
  assert.deepEqual(t(10).allCodeIds.sort(), [g(1), g(2), g(3)]);
  assert.ok(!t(13).parentId || !t(14).parentId, 'a loop is broken');
  assert.equal(t(15).parentId, null, 'a missing parent means top level');
  assert.equal(pathName(m, g(12)), 'Money › Debt › Loans');
  assert.deepEqual(familyOf(m, g(10)).sort(), [g(10), g(11), g(12)]);
  assert.equal(m.codeById.get(g(4)).loose, true, 'a code with a position and no themes is loose');
  assert.equal(m.codeById.get(g(4)).onMap, true);
  assert.equal(m.strings.length, 3);
  assert.equal(m.branches.length, 3, 'Debt, Loans, and one side of the broken loop');
});

test('model: a stored position whose frame no longer matches is ignored (the item is placed again)', () => {
  const cs = [code(1)];
  const ts = [theme(10, 'A', [g(1)]), theme(11, 'B', [])];
  const good = buildModel({ codes: cs, themes: ts, themeMap: { themes: {}, codes: { [g(1)]: { x: 40, y: 0, f: codeFrame([g(10)]) } } } });
  assert.deepEqual(good.codeById.get(g(1)).stored, { x: 40, y: 0 });
  ts[1].codeIds.push(g(1)); // tied to B elsewhere
  const stale = buildModel({ codes: cs, themes: ts, themeMap: { themes: {}, codes: { [g(1)]: { x: 40, y: 0, f: codeFrame([g(10)]) } } } });
  assert.equal(stale.codeById.get(g(1)).stored, null);
  const sub = buildModel({ codes: [], themes: [theme(10, 'A', []), theme(11, 'B', [], { parentId: g(10) })], themeMap: { themes: { [g(11)]: { x: 1, y: 2 } }, codes: {} } });
  assert.equal(sub.themeById.get(g(11)).stored, null, 'a subtheme position needs its parent frame');
});

// ── Placement ──
const overlaps = (m, lay) => {
  const out = [];
  const chips = m.codes.filter(c => lay.codes.has(c.id));
  for (let i = 0; i < chips.length; i++) for (let j = i + 1; j < chips.length; j++) {
    const v = rectPush(lay.codes.get(chips[i].id), chips[i].w, chips[i].h, lay.codes.get(chips[j].id), chips[j].w, chips[j].h);
    if (v && Math.abs(v.x) + Math.abs(v.y) > 1) out.push([chips[i].name, chips[j].name]);
  }
  for (const c of chips) for (const t of m.themes) {
    const v = circleRectPush(lay.themes.get(t.id), t.r, lay.codes.get(c.id), c.w, c.h);
    if (v && Math.abs(v.x) + Math.abs(v.y) > 1) out.push([c.name, t.name]);
  }
  return out;
};

test('automatic layout: the same every time, and nothing overlaps', () => {
  const p = project({ codes: 40, themes: 5, shared: 4 });
  const m = buildModel(p);
  const a = layout(m), b = layout(buildModel(project({ codes: 40, themes: 5, shared: 4 })));
  assert.deepEqual([...a.themes], [...b.themes]);
  assert.deepEqual([...a.codes], [...b.codes]);
  assert.deepEqual(overlaps(m, a), []);
  assert.equal(a.codes.size, 40);
  for (const p2 of [...a.themes.values(), ...a.codes.values()]) assert.ok(Number.isInteger(p2.x) && Number.isInteger(p2.y));
});

test('stored positions are kept exactly; new things are placed around them without moving them', () => {
  const p = project({ codes: 10, themes: 2, shared: 0 });
  const m1 = buildModel(p);
  const l1 = layout(m1);
  const themeMap = { themes: {}, codes: {} };
  for (const t of m1.themes) themeMap.themes[t.id] = l1.themes.get(t.id);
  for (const c of m1.codes) {
    const o = l1.themes.get(c.themeIds[0]);
    const q = l1.codes.get(c.id);
    themeMap.codes[c.id] = { x: q.x - o.x, y: q.y - o.y, f: codeFrame(c.themeIds) };
  }
  // A teammate adds a theme with new codes.
  p.codes.push(code(50, 'Brand new'), code(51, 'Another new'));
  p.themes.push(theme(150, 'Fresh theme', [g(50), g(51)]));
  const m2 = buildModel({ ...p, themeMap });
  const l2 = layout(m2);
  for (const t of m1.themes) assert.deepEqual(l2.themes.get(t.id), l1.themes.get(t.id));
  for (const c of m1.codes) assert.deepEqual(l2.codes.get(c.id), l1.codes.get(c.id));
  assert.deepEqual(overlaps(m2, l2), []);
  assert.ok(l2.auto.themes.has(g(150)) && !l2.auto.themes.has(p.themes[0].id));
});

test('subthemes hang below their parent and move with it', () => {
  const cs = [code(1), code(2)];
  const ts = [theme(10, 'Money', [g(1)]), theme(11, 'Debt', [g(2)], { parentId: g(10) })];
  const m = buildModel({ codes: cs, themes: ts, themeMap: { themes: { [g(10)]: { x: 1000, y: 500 }, [g(11)]: { x: 30, y: 260, f: `t:${g(10)}` } }, codes: {} } });
  const l = layout(m);
  assert.deepEqual(l.themes.get(g(11)), { x: 1030, y: 760 });
  const m2 = buildModel({ codes: cs, themes: ts });
  const l2 = layout(m2);
  assert.ok(l2.themes.get(g(11)).y > l2.themes.get(g(10)).y, 'placed below');
});

test('arranging: themes that share codes sit closer than unrelated ones, the map is wide, nothing overlaps', () => {
  const cs = Array.from({ length: 40 }, (_, i) => code(i + 1, `A code called ${i + 1}`));
  const ids = (from, to) => cs.slice(from, to).map(c => c.id);
  const ts = [
    theme(101, 'Money', [...ids(0, 5), g(36)]), theme(102, 'Time', [...ids(5, 10), g(36), g(37)]), theme(103, 'Rules', [...ids(10, 14), g(37)]),
    theme(104, 'Home', [...ids(14, 18), g(38)]), theme(105, 'Family', [...ids(18, 22), g(38)]),
    theme(106, 'Growth', ids(22, 26)), theme(107, 'Voice', ids(26, 29), { parentId: g(106) }), theme(108, 'Alone', ids(29, 33)), theme(109, 'Also alone', ids(33, 36)),
  ];
  const m = buildModel({ codes: cs, themes: ts });
  const l = layout(m, { held: false });
  const d = (a, b) => Math.hypot(l.themes.get(g(a)).x - l.themes.get(g(b)).x, l.themes.get(g(a)).y - l.themes.get(g(b)).y);
  assert.ok(d(101, 102) < d(101, 108) && d(101, 102) < d(101, 109), 'Money is next to Time, not the unrelated ones');
  assert.ok(d(104, 105) < d(104, 108) && d(104, 105) < d(104, 106), 'Home is next to Family');
  const b = bounds(m, l);
  assert.ok(b.x1 - b.x0 > b.y1 - b.y0, `wider than tall: ${Math.round(b.x1 - b.x0)} x ${Math.round(b.y1 - b.y0)}`);
  // Compact: on a typical map area (1190 x 700, 80 px margins) Fit shows it at 43% or more (the old layout: 36%).
  const fitK = Math.min((1190 - 160) / (b.x1 - b.x0), (700 - 160) / (b.y1 - b.y0));
  assert.ok(fitK >= 0.43, `fits at ${fitK.toFixed(2)}`);
  assert.deepEqual(overlaps(m, l), []);
  for (const t of ts) for (const u of ts) {
    if (t.id >= u.id || t.parentId || u.parentId) continue;
    const r = m.themeById.get(t.id).r + m.themeById.get(u.id).r;
    assert.ok(Math.hypot(l.themes.get(t.id).x - l.themes.get(u.id).x, l.themes.get(t.id).y - l.themes.get(u.id).y) > r + 40, `${t.name} and ${u.name} keep apart`);
  }
});

test('layout is quick at 300 codes and 40 themes', () => {
  const p = project({ codes: 300, themes: 40, shared: 30 });
  const m = buildModel(p);
  const t0 = performance.now();
  const l = layout(m);
  const ms = performance.now() - t0;
  assert.equal(l.codes.size, 300);
  assert.ok(ms < 150, `layout took ${ms.toFixed(1)} ms`); // budget 30 ms; generous for slow CI
  assert.deepEqual(overlaps(m, l), []);
});

test('settle: dropped chips stay put, neighbours move out of the way, nothing NaN', () => {
  const p = project({ codes: 12, themes: 2, shared: 0 });
  const m = buildModel(p);
  const l = layout(m);
  const target = m.codes[0], other = m.codes[1];
  // Drop the first chip exactly on top of the second.
  const codes = new Map(l.codes);
  codes.set(target.id, { ...l.codes.get(other.id) });
  const out = settle(m, { themes: l.themes, codes }, { fixedCodes: new Set([target.id]) });
  assert.ok(!out.codes.has(target.id), 'the dropped chip isn’t moved');
  assert.ok(out.codes.has(other.id), 'the chip underneath moves');
  for (const q of out.codes.values()) assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y));
  const after = new Map(codes);
  for (const [id, q] of out.codes) after.set(id, q);
  assert.deepEqual(overlaps(m, { themes: l.themes, codes: after }), []);
});

test('a chip dropped on a bubble comes to rest just outside it, on that side', () => {
  const o = { x: 0, y: 0 };
  const p = restOutside(o, 60, { x: 10, y: 0 }, 100, 30);
  assert.ok(p.x > 60 + 50 && Math.abs(p.y) < 1e-9);
  const c = restOutside(o, 60, o, 100, 30);
  assert.ok(Number.isFinite(c.x) && c.y > 60);
});

test('stored positions are relative to their frame and turn back into the same place', () => {
  const themePos = new Map([[g(1), { x: 100, y: 0 }], [g(2), { x: 300, y: 0 }], [g(3), { x: 120, y: 260 }]]);
  const ctx = { themePos, parentOf: new Map([[g(3), g(1)]]), themesOf: new Map([[g(9), [g(2), g(1)]]]) };
  assert.deepEqual(storedPos('theme', g(1), { x: 100.4, y: 0 }, ctx), { x: 100, y: 0 });
  assert.deepEqual(storedPos('theme', g(3), { x: 120, y: 260 }, ctx), { x: 20, y: 260, f: `t:${g(1)}` });
  const s = storedPos('code', g(9), { x: 210, y: 50 }, ctx);
  assert.deepEqual(s, { x: 10, y: 50, f: codeFrame([g(1), g(2)]) });
  assert.deepEqual(storedPos('code', g(8), { x: 7, y: 8 }, ctx), { x: 7, y: 8 }, 'a loose code is absolute');
});

// ── Rules ──
const T = (id, x, y, r = 70, codeIds = []) => ({ id, p: { x, y }, r, codeIds });
const chip = (themeIds, extra = {}) => ({ id: 'c', themeIds, loose: !themeIds.length, w: 110, h: 30, ...extra });

test('rules: a code ties on to the theme under the pointer, and only that one', () => {
  const themes = [T('a', 0, 0), T('b', 400, 0)];
  const r = codeDrop({ code: chip([]), from: { x: 200, y: 300 }, at: { x: 380, y: 10 }, pointer: { x: 380, y: 10 }, themes });
  assert.equal(r.tie, 'b');
  assert.equal(r.outcome, 'add');
  assert.match(r.label, /Add to/);
});

test('rules: dragging never unties a code, however far it goes', () => {
  const a = T('a', 0, 0);
  const code = chip(['a']);
  for (const far of [{ x: 600, y: 0 }, { x: 5000, y: -3000 }]) {
    const r = codeDrop({ code, from: { x: 160, y: 0 }, at: far, pointer: far, themes: [a] });
    assert.deepEqual(r.untie, []); assert.equal(r.tie, null); assert.equal(r.outcome, 'none');
  }
});

test('rules: dropping on another theme adds it there and keeps the others, near or far; Shift moves', () => {
  const a = T('a', 0, 0), b = T('b', 1400, 0), c = T('c', 300, 0);
  const code = chip(['a']);
  const from = { x: 150, y: 0 };
  const far = codeDrop({ code, from, at: { x: 1300, y: 0 }, pointer: { x: 1300, y: 0 }, themes: [a, b, c] });
  assert.equal(far.outcome, 'add'); assert.equal(far.tie, 'b'); assert.deepEqual(far.untie, []); assert.match(far.label, /also in/);
  const close = codeDrop({ code, from, at: { x: 250, y: 0 }, pointer: { x: 250, y: 0 }, themes: [a, b, c] });
  assert.equal(close.outcome, 'add'); assert.deepEqual(close.untie, []);
  const shift = codeDrop({ code, from, at: { x: 250, y: 0 }, pointer: { x: 250, y: 0 }, themes: [a, b, c], shift: true });
  assert.equal(shift.outcome, 'move'); assert.deepEqual(shift.untie, ['a']); assert.equal(shift.tie, 'c');
  const same = codeDrop({ code, from, at: { x: 40, y: 90 }, pointer: { x: 40, y: 50 }, themes: [a, b, c] });
  assert.equal(same.outcome, 'already');
});

test('rules: a move of under 20px never changes membership, whatever the state (property test)', () => {
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let n = 0; n < 2000; n++) {
    const themes = Array.from({ length: 4 }, (_, i) => T(`t${i}`, rand() * 2000 - 1000, rand() * 2000 - 1000, 50 + rand() * 60));
    const ids = themes.filter(() => rand() < 0.4).map(t => t.id);
    const code = chip(ids);
    const from = { x: rand() * 2000 - 1000, y: rand() * 2000 - 1000 };
    const a = rand() * 6.28, d = rand() * 19.9;
    const at = { x: from.x + d * Math.cos(a), y: from.y + d * Math.sin(a) };
    const r = codeDrop({ code, from, at, pointer: at, themes, inReach: new Set(ids), alt: rand() < 0.2, shift: rand() < 0.3, partner: rand() < 0.3 ? 'p' : null });
    assert.equal(r.tie, null); assert.deepEqual(r.untie, []); assert.equal(r.newThemeWith, null);
    const tr = themeDrop({ theme: { id: 'x', parentId: rand() < 0.5 ? 't0' : null, r: 60 }, from, at, pointer: at, themes, family: new Set(['x']), parent: themes[0], nestOn: rand() < 0.5 ? 't1' : null });
    assert.equal(tr.nest, null); assert.equal(tr.unnest, false);
  }
});

test('rules: nesting needs a rest inside the bubble; never into its own subtheme; pulling far un-nests', () => {
  const money = T('money', 0, 0, 90), debt = T('debt', 0, 300, 60), other = T('other', 800, 0, 80);
  const themes = [money, debt, other];
  const base = { theme: { id: 'money', parentId: null, r: 90 }, from: { x: 0, y: 0 }, themes, family: new Set(['money', 'debt']) };
  assert.equal(themeDrop({ ...base, at: { x: 0, y: 290 }, pointer: { x: 0, y: 300 } }).outcome, 'refused');
  const hover = themeDrop({ ...base, at: { x: 790, y: 0 }, pointer: { x: 800, y: 0 } });
  assert.equal(hover.nest, null, 'not without resting there');
  const nest = themeDrop({ ...base, at: { x: 790, y: 0 }, pointer: { x: 800, y: 0 }, nestOn: 'other' });
  assert.equal(nest.nest, 'other');
  const sub = { theme: { id: 'debt', parentId: 'money', r: 60 }, from: { x: 0, y: 300 }, themes, family: new Set(['debt']), parent: money };
  const far = { x: -900, y: 600 };
  assert.equal(themeDrop({ ...sub, at: far, pointer: far }).unnest, true);
  assert.equal(themeDrop({ ...sub, at: far, pointer: far, alt: true }).unnest, false);
  assert.equal(themeDrop({ ...sub, at: { x: 0, y: 420 }, pointer: { x: 0, y: 420 } }).unnest, false, 'a short pull keeps it');
});

test('rules: dropping a loose code on another starts a theme', () => {
  const r = codeDrop({ code: chip([]), from: { x: 0, y: 0 }, at: { x: 300, y: 0 }, pointer: { x: 300, y: 0 }, themes: [], partner: 'p' });
  assert.equal(r.outcome, 'new-theme'); assert.equal(r.newThemeWith, 'p');
});

// ── Motion ──
test('springs reach their target and stop; reduced motion gets there at once', () => {
  const s = createSprings();
  s.place('a', 0, 0); s.target('a', 100, 50);
  for (let i = 0; i < 240 && s.busy(); i++) s.step(1 / 60);
  assert.ok(!s.busy());
  assert.ok(Math.abs(s.get('a').x - 100) < 0.1);
  const r = createSprings({ reduced: () => true });
  r.place('a', 0, 0); r.target('a', 100, 0);
  let n = 0;
  while (r.busy() && n < 200) { r.step(1 / 60); n++; }
  assert.ok(n < 40, `reduced motion settled in ${n} frames`);
  assert.equal(sag(100, 140), 0, 'a taut string doesn’t sag');
  assert.ok(sag(100, 60) > 12, 'a slack one does');
  assert.ok(sag(100, 10) < 4, 'a short one barely droops');
});

test('rules and geometry agree on string length', () => {
  assert.ok(stringGap({ x: 0, y: 0 }, 50, { x: 200, y: 0 }, 100, 30) === 100);
  assert.ok(RULES.smallMove === 20);
});

test('bounds cover everything placed', () => {
  const m = buildModel(project({ codes: 6, themes: 2 }));
  const l = layout(m);
  const b = bounds(m, l);
  for (const p of l.codes.values()) assert.ok(p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1);
});
