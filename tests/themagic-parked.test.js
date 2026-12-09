// Selection, group moves and collapsing on the Themagic map: the pure parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { buildModel, hiddenBy } from '../app/js/themagic/model.js';
import { layout, groupPlaces, frameImplied } from '../app/js/themagic/placement.js';
import { groupDrop, RULES } from '../app/js/themagic/rules.js';
import { pointInPolygon } from '../app/js/themagic/geometry.js';
import { foldModel, mapToSvg } from '../app/js/themagic/export-image.js';

const c = (id) => ({ id, name: id });
const t = (id, codeIds, parentId = null) => ({ id, name: id, codeIds, parentId });
const map = () => buildModel({
  codes: ['pay', 'debt', 'rent', 'kin', 'loose', 'wage'].map(c),
  themes: [t('money', ['pay', 'rent']), t('debts', ['debt', 'pay', 'wage'], 'money'), t('work', ['pay']), t('family', ['kin'])],
  themeMap: { themes: {}, codes: { loose: { x: 900, y: 900 } } },
});

test('collapsing: subthemes and codes only in folded themes hide; shared and loose codes stay; strings move to the holder', () => {
  const m = map();
  const v = hiddenBy(m, new Set(['money']));
  assert.deepEqual([...v.hidden].sort(), ['c:debt', 'c:rent', 'c:wage', 't:debts']);
  assert.equal(v.holder.get('c:debt'), 'money');
  assert.equal(v.holder.get('t:debts'), 'money');
  assert.deepEqual(v.inside.get('money'), { codes: 3, subthemes: 1 });
  assert.deepEqual([...v.insideStrings], [['debts|pay', 'money']], 'Pay (also in Work) hangs a string on Money for Debts');
  assert.ok(!v.hidden.has('c:loose') && !v.hidden.has('c:pay') && !v.hidden.has('c:kin'));
  // Collapsing only the subtheme: its own codes hide into it, Money stays open.
  const v2 = hiddenBy(m, new Set(['debts']));
  assert.deepEqual([...v2.hidden].sort(), ['c:debt', 'c:wage']);
  assert.equal(v2.holder.get('c:debt'), 'debts');
  // Both collapsed: everything folds into the top-most one.
  const v3 = hiddenBy(m, new Set(['money', 'debts']));
  assert.equal(v3.holder.get('c:debt'), 'money');
  assert.deepEqual(hiddenBy(m, new Set(['gone'])).collapsed, new Set(), 'a theme that went is dropped');
});

test('a moved group: selected items move by the offset, subthemes and codes on strings follow their themes', () => {
  const m = map();
  const lay = layout(m);
  const from = (k) => (k.startsWith('t:') ? lay.themes.get(k.slice(2)) : lay.codes.get(k.slice(2)));
  const delta = { x: 120, y: -40 };
  const g = groupPlaces(m, lay, ['t:money', 'c:kin', 'c:loose'].map(key => ({ key, from: from(key) })), delta);
  const moved = (id) => ({ x: lay.themes.get(id).x + delta.x, y: lay.themes.get(id).y + delta.y });
  assert.deepEqual(g.themes.get('money'), moved('money'));
  assert.deepEqual(g.themes.get('debts'), moved('debts'), 'the subtheme comes along');
  assert.deepEqual(g.themes.get('work'), lay.themes.get('work'), 'others stay');
  assert.deepEqual(g.tops, ['money']);
  assert.deepEqual(g.codes.get('kin'), { x: lay.codes.get('kin').x + delta.x, y: lay.codes.get('kin').y + delta.y });
  assert.deepEqual(g.codes.get('rent'), { x: lay.codes.get('rent').x + delta.x, y: lay.codes.get('rent').y + delta.y }, 'a code only on moving themes moves fully');
  const pay = m.codeById.get('pay'); // on Money, Debts (both moving) and Work (still)
  const p0 = lay.codes.get('pay'), p1 = g.codes.get('pay');
  assert.ok(Math.abs(p1.x - (p0.x + delta.x * 2 / 3)) < 1e-9 && Math.abs(p1.y - (p0.y + delta.y * 2 / 3)) < 1e-9, 'a shared code moves part of the way');
  assert.deepEqual(frameImplied(pay, lay, g.themes), p1);
  // A selected subtheme under a selected parent isn't moved twice.
  const g2 = groupPlaces(m, lay, ['t:money', 't:debts'].map(key => ({ key, from: from(key) })), delta);
  assert.deepEqual(g2.tops, ['money']);
  assert.deepEqual(g2.themes.get('debts'), moved('debts'));
});

test('group drops: codes join only inside a bubble; Alt moves them; anything else only moves; under 20px nothing changes', () => {
  const themes = [{ id: 'money', r: 60, p: { x: 0, y: 0 } }, { id: 'work', r: 60, p: { x: 500, y: 0 } }];
  const codes = [{ id: 'pay', themeIds: ['work'] }, { id: 'rent', themeIds: ['money'] }, { id: 'kin', themeIds: [] }];
  const base = { codes, from: { x: 250, y: 300 }, themes, nameOf: (id) => id };
  const inside = groupDrop({ ...base, at: { x: 10, y: 10 }, pointer: { x: 10, y: 10 } });
  assert.equal(inside.tie, 'money'); assert.deepEqual(inside.adds, ['pay', 'kin']); assert.deepEqual(inside.unties, []);
  assert.match(inside.label, /Add 2 of 3 codes to “money” \(1 already in it\)/);
  const edge = groupDrop({ ...base, at: { x: 85, y: 0 }, pointer: { x: 85, y: 0 } });
  assert.equal(edge.tie, null, 'just outside the bubble (where a single code would catch) a group only moves');
  const alt = groupDrop({ ...base, at: { x: 10, y: 10 }, pointer: { x: 10, y: 10 }, move: true });
  assert.equal(alt.outcome, 'regroup'); assert.deepEqual(alt.unties, [{ themeId: 'work', codeId: 'pay' }]); assert.match(alt.label, /out of “work”/);
  const mixed = groupDrop({ ...base, themeCount: 1, at: { x: 10, y: 10 }, pointer: { x: 10, y: 10 } });
  assert.equal(mixed.tie, null); assert.match(mixed.label, /select only codes/);
  // Property: a move under 20px never ties or unties anything, wherever it starts.
  let seed = 3;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 2000; i++) {
    const from = { x: rand() * 600 - 50, y: rand() * 200 - 100 }, a = rand() * 6.28, d = rand() * (RULES.smallMove - 0.01);
    const at = { x: from.x + d * Math.cos(a), y: from.y + d * Math.sin(a) };
    const r = groupDrop({ ...base, from, at, pointer: at, move: rand() < 0.5 });
    assert.equal(r.tie, null); assert.deepEqual(r.unties, []);
  }
});

test('the lasso: points inside, outside, and on a concave edge', () => {
  const L = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 50, y: 40 }, { x: 0, y: 100 }];
  assert.ok(pointInPolygon({ x: 20, y: 20 }, L));
  assert.ok(pointInPolygon({ x: 90, y: 80 }, L));
  assert.ok(!pointInPolygon({ x: 50, y: 80 }, L), 'in the notch');
  assert.ok(!pointInPolygon({ x: 150, y: 50 }, L));
  assert.ok(!pointInPolygon({ x: 1, y: 1 }, L.slice(0, 2)), 'not a polygon');
});

test('saving the image as on screen: collapsed themes say what they hold, and nothing hidden is drawn', () => {
  const m = map();
  const lay = layout(m);
  const f = foldModel(m, hiddenBy(m, new Set(['money'])));
  assert.deepEqual(f.themes.map(x => x.id).sort(), ['family', 'money', 'work']);
  assert.equal(f.themeById.get('money').note, '3 codes, 1 subtheme not shown');
  assert.deepEqual(f.strings.filter(s => s.codeId === 'pay').map(s => s.themeId).sort(), ['money', 'work'], 'one string from Pay to Money, not two');
  const pos = (k) => (k.startsWith('t:') ? lay.themes.get(k.slice(2)) : lay.codes.get(k.slice(2)));
  const { svg } = mapToSvg(f, pos, { desc: '1 theme is shown collapsed' });
  assert.ok(svg.includes('not shown') && svg.includes('<desc>') && !/>debt</.test(svg) && />pay</.test(svg));
  new DOMParser().parseFromString(svg, 'image/svg+xml');
});

test('arranging nested subthemes: no bubble lands on another, at any depth or width', () => {
  for (const [kids, grand] of [[2, 2], [3, 3], [4, 4], [16, 0], [24, 0], [5, 5]]) {
    const themes = [t('root', [])];
    for (let i = 0; i < kids; i++) {
      themes.push(t(`k${i}`, [], 'root'));
      for (let j = 0; j < grand; j++) themes.push(t(`k${i}g${j}`, [], `k${i}`));
    }
    const m = buildModel({ codes: [], themes });
    const lay = layout(m, { held: false });
    const list = m.themes;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = lay.themes.get(list[i].id), b = lay.themes.get(list[j].id);
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= list[i].r + list[j].r, `${kids}x${grand}: ${list[i].id} on ${list[j].id}`);
    }
  }
});

test('a group never offers to drop into a theme it is carrying', () => {
  const themes = [{ id: 'carried', r: 60, p: { x: 0, y: 0 } }, { id: 'other', r: 60, p: { x: 400, y: 0 } }];
  const codes = [{ id: 'kin', themeIds: [] }];
  const r = groupDrop({ codes, themeCount: 1, from: { x: 0, y: 200 }, at: { x: 0, y: 0 }, pointer: { x: 0, y: 0 }, themes, exclude: new Set(['carried']), nameOf: (id) => id });
  assert.equal(r.outcome, 'move');
  assert.ok(!/select only codes/.test(r.label), r.label);
});
