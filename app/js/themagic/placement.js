/**
 * Where everything sits on the map.
 *
 *  - layout(): world positions for every theme and code on the map. Stored
 *    positions are kept (they're relative to their frame: a subtheme to its
 *    parent, a code to the middle of its themes); everything else is placed
 *    automatically, identically on every computer.
 *  - settle(): after a drop, nudge chips out of each other's way.
 *  - storedPos(): turn a world position back into what's saved.
 *
 * Pure and deterministic: only +, −, ×, ÷, sqrt and our own sine; every loop
 * runs in a fixed order.
 */
import { dsin, dcos, codeFrame, themeFrame, circleRectPush, rectPush, circlePush, createGrid } from './geometry.js';

const GOLDEN = 2.399963229728653; // radians
const SPIRAL = 92;
const RING_GAP = 42, RING_STEP = 42, CHIP_GAP = 8, BUBBLE_GAP = 12;
const DROP_GAP = 30; // a chip dropped on a bubble comes to rest this far outside it
const ids = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const r0 = (n) => Math.round(n) + 0; // never -0
export const round = (p) => ({ x: r0(p.x), y: r0(p.y) });

/** Roughly how far a theme's family reaches from its centre (for spacing whole families apart). */
function reach(model, t, memo = new Map()) {
  if (memo.has(t.id)) return memo.get(t.id);
  memo.set(t.id, t.r); // guards loops
  const n = t.codeIds.length;
  let out = t.r + (n ? RING_GAP + 60 + RING_STEP * Math.ceil(n / Math.max(6, t.r / 9)) : 24);
  for (const ch of t.childIds) {
    const c = model.themeById.get(ch);
    if (c) out = Math.max(out, t.r + c.r + 150 + reach(model, c, memo));
  }
  memo.set(t.id, out);
  return out;
}

const centroid = (pts) => {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / pts.length, y: y / pts.length };
};

/**
 * World positions for the whole map.
 * @param model   from buildModel
 * @param opts.held  keep stored positions (false: arrange everything afresh)
 * @returns { themes: Map id→{x,y}, codes: Map id→{x,y}, auto: { themes: Set, codes: Set } }
 */
export function layout(model, { held = true } = {}) {
  const themes = new Map();
  const codes = new Map();
  const auto = { themes: new Set(), codes: new Set() };
  const memo = new Map();

  // ── Top-level themes ──
  const tops = model.themesByDepth.filter(t => !t.parentId);
  const fixedTops = held ? tops.filter(t => t.stored) : [];
  for (const t of fixedTops) themes.set(t.id, { x: t.stored.x, y: t.stored.y });
  const placedTops = [...fixedTops];
  const todo = tops.filter(t => !themes.has(t.id));
  // Related themes (sharing codes) go next to each other: take the most connected first.
  const shared = (a, b) => { const s = new Set(a.allCodeIds); let n = 0; for (const c of b.allCodeIds) if (s.has(c)) n++; return n; };
  const remaining = todo.slice();
  const anchorAll = placedTops.length ? centroid(placedTops.map(t => themes.get(t.id))) : { x: 0, y: 0 };
  while (remaining.length) {
    let best = 0, bestScore = -1, bestNear = null;
    for (let i = 0; i < remaining.length; i++) {
      const t = remaining[i];
      let score = 0, near = null, nearScore = 0;
      for (const p of placedTops) { const s = shared(t, p); score += s; if (s > nearScore) { nearScore = s; near = p; } }
      const key = score * 10000 + t.allCodeIds.length;
      if (key > bestScore) { bestScore = key; best = i; bestNear = near; }
    }
    const t = remaining.splice(best, 1)[0];
    const anchor = bestNear ? themes.get(bestNear.id) : anchorAll;
    const rt = reach(model, t, memo);
    let pos = null;
    for (let k = placedTops.length ? 1 : 0; k < 6000 && !pos; k++) {
      const a = k * GOLDEN, rad = SPIRAL * Math.sqrt(k);
      const c = { x: anchor.x + rad * dcos(a), y: anchor.y + rad * dsin(a) };
      let ok = true;
      for (const p of placedTops) {
        const q = themes.get(p.id);
        const need = rt + reach(model, p, memo) + 30;
        if ((q.x - c.x) ** 2 + (q.y - c.y) ** 2 < need * need) { ok = false; break; }
      }
      if (ok) pos = c;
    }
    if (!pos) pos = { x: anchor.x + 400 * placedTops.length, y: anchor.y };
    themes.set(t.id, round(pos));
    auto.themes.add(t.id);
    placedTops.push(t);
  }

  // ── Subthemes hang below their parent ──
  for (const t of model.themesByDepth) {
    if (!t.parentId) continue;
    const parent = themes.get(t.parentId);
    if (!parent) continue; // (can't happen: parents come first)
    if (held && t.stored) { themes.set(t.id, { x: parent.x + t.stored.x, y: parent.y + t.stored.y }); continue; }
    const p = model.themeById.get(t.parentId);
    const sibs = p.childIds.map(id => model.themeById.get(id)).filter(Boolean).sort((a, b) => a.created - b.created || ids(a.id, b.id));
    const n = sibs.length, i = sibs.findIndex(s => s.id === t.id);
    const spread = Math.min(0.95, (2 * Math.PI) / Math.max(n, 1));
    const a = Math.PI / 2 + (i - (n - 1) / 2) * spread;
    const d = p.r + t.r + 150 + 0.35 * reach(model, t, memo);
    themes.set(t.id, round({ x: parent.x + d * dcos(a), y: parent.y + d * dsin(a) }));
    auto.themes.add(t.id);
  }

  // ── Codes ──
  const grid = createGrid(96);
  const bubbles = model.themes.map(t => ({ id: t.id, r: t.r, p: themes.get(t.id) })).filter(b => b.p);
  const hitsBubble = (p, w, h) => {
    for (const b of bubbles) {
      const lim = b.r + BUBBLE_GAP + (w + h) / 2;
      if (Math.abs(b.p.x - p.x) > lim || Math.abs(b.p.y - p.y) > lim) continue;
      if (circleRectPush(b.p, b.r, p, w, h, BUBBLE_GAP)) return true;
    }
    return false;
  };
  const free = (p, c) => !hitsBubble(p, c.w, c.h) && grid.hits(p, c.w, c.h, CHIP_GAP).length === 0;
  const frameCentre = (c) => centroid(c.themeIds.map(id => themes.get(id)).filter(Boolean));

  const onMap = model.codes.filter(c => c.onMap);
  // Stored positions first (they're fixed), then the rest in a fixed order.
  for (const c of onMap) {
    if (c.loose) { codes.set(c.id, { x: c.stored.x, y: c.stored.y }); grid.add(c.id, codes.get(c.id), c.w, c.h); continue; }
    if (held && c.stored && c.themeIds.length) {
      const o = frameCentre(c);
      codes.set(c.id, { x: o.x + c.stored.x, y: o.y + c.stored.y });
      grid.add(c.id, codes.get(c.id), c.w, c.h);
    }
  }
  const rest = onMap.filter(c => !codes.has(c.id))
    .sort((a, b) => a.themeIds.length - b.themeIds.length || ids(a.frame, b.frame) || a.order - b.order || ids(a.id, b.id));
  for (const c of rest) {
    let pos = null;
    if (c.themeIds.length === 1) {
      const t = model.themeById.get(c.themeIds[0]);
      const o = themes.get(t.id);
      // Spread round the bubble: angles from a golden-angle sequence fill the
      // ring evenly whatever the count, starting at the top right.
      for (let j = 0; j < 40 && !pos; j++) {
        const tries = Math.ceil((2 * Math.PI * (t.r + RING_GAP + j * RING_STEP)) / 30) + 8;
        for (let k = 0; k < tries && !pos; k++) {
          const a = -0.6 + k * GOLDEN;
          const ca = dcos(a), sa = dsin(a);
          const R = t.r + RING_GAP + Math.abs(ca) * c.w / 2 + Math.abs(sa) * c.h / 2 + j * RING_STEP;
          const p = { x: o.x + R * ca, y: o.y + R * sa };
          if (free(p, c)) pos = p;
        }
      }
      if (!pos) pos = { x: o.x + t.r + 60, y: o.y };
    } else {
      const o = frameCentre(c);
      if (free(o, c)) pos = o;
      for (let j = 1; j < 40 && !pos; j++) {
        const R = j * 38;
        for (let a = -Math.PI / 2; a < 1.5 * Math.PI - 1e-9 && !pos; a += Math.max(0.08, (c.w * 0.6) / R)) {
          const p = { x: o.x + R * dcos(a), y: o.y + R * dsin(a) };
          if (free(p, c)) pos = p;
        }
      }
      if (!pos) pos = o;
    }
    pos = round(pos);
    codes.set(c.id, pos);
    grid.add(c.id, pos, c.w, c.h);
    auto.codes.add(c.id);
  }
  return { themes, codes, auto };
}

/** World bounds of everything on the map (for "Fit"). */
export function bounds(model, lay) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const t of model.themes) {
    const p = lay.themes.get(t.id);
    if (!p) continue;
    x0 = Math.min(x0, p.x - t.r); y0 = Math.min(y0, p.y - t.r); x1 = Math.max(x1, p.x + t.r); y1 = Math.max(y1, p.y + t.r);
  }
  for (const c of model.codes) {
    const p = lay.codes.get(c.id);
    if (!p) continue;
    x0 = Math.min(x0, p.x - c.w / 2); y0 = Math.min(y0, p.y - c.h / 2); x1 = Math.max(x1, p.x + c.w / 2); y1 = Math.max(y1, p.y + c.h / 2);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

/**
 * Where a chip dropped at `p` onto theme `t` (centre `o`) comes to rest: just
 * outside the bubble, on the side it was dropped.
 */
export function restOutside(o, r, p, w, h) {
  let dx = p.x - o.x, dy = p.y - o.y;
  let d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1e-6) { dx = 0; dy = 1; d = 1; }
  const ca = dx / d, sa = dy / d;
  const R = r + DROP_GAP + Math.abs(ca) * w / 2 + Math.abs(sa) * h / 2;
  return d >= R ? { x: p.x, y: p.y } : { x: o.x + R * ca, y: o.y + R * sa };
}

/**
 * After a drop: push chips that overlap bubbles or other chips apart.
 * Only chips not in `fixed` move; the dropped things stay where they were put.
 * A dropped bubble that overlaps another bubble moves (with its family) instead.
 * @returns { codes: Map id→{x,y} (moved chips only), themes: Map id→{x,y} (moved bubbles only) }
 */
export function settle(model, lay, { fixedCodes = new Set(), movedThemes = new Set(), near = 520, iterations = 48 } = {}) {
  const codes = new Map(lay.codes);
  const themes = new Map(lay.themes);
  const outThemes = new Map();

  // 1. A dropped bubble overlapping another bubble moves away (its family and codes with it).
  if (movedThemes.size) {
    const fam = movedThemes;
    for (let it = 0; it < 24; it++) {
      let push = null;
      for (const t of model.themes) {
        if (!fam.has(t.id)) continue;
        const p = themes.get(t.id);
        for (const o of model.themes) {
          if (fam.has(o.id)) continue;
          const q = themes.get(o.id);
          const v = q && p && circlePush(q, o.r, p, t.r, 24);
          if (v) { push = v; break; }
        }
        if (push) break;
      }
      if (!push) break;
      const m = Math.sqrt(push.x * push.x + push.y * push.y);
      const k = m > 60 ? 60 / m : 1;
      for (const id of fam) { const p = themes.get(id); if (p) themes.set(id, { x: p.x + push.x * k, y: p.y + push.y * k }); }
      for (const c of model.codes) {
        if (!c.themeIds.length || !c.themeIds.every(t => fam.has(t))) continue;
        const p = codes.get(c.id);
        if (p) codes.set(c.id, { x: p.x + push.x * k, y: p.y + push.y * k });
      }
    }
    for (const id of fam) if (themes.get(id) !== lay.themes.get(id)) outThemes.set(id, round(themes.get(id)));
  }

  // 2. Chips near what was dropped get out of the way.
  const anchors = [];
  for (const id of fixedCodes) { const p = codes.get(id); if (p) anchors.push(p); }
  for (const id of movedThemes) { const p = themes.get(id); if (p) anchors.push(p); }
  const isNear = (p) => anchors.some(a => Math.abs(a.x - p.x) < near && Math.abs(a.y - p.y) < near);
  const famCodes = new Set(model.codes.filter(c => c.themeIds.length && c.themeIds.every(t => movedThemes.has(t))).map(c => c.id));
  const movable = model.codes.filter(c => codes.has(c.id) && !fixedCodes.has(c.id) && !famCodes.has(c.id) && isNear(codes.get(c.id)))
    .sort((a, b) => ids(a.id, b.id));
  const movableIds = new Set(movable.map(c => c.id));
  const chips = model.codes.filter(c => codes.has(c.id) && isNear(codes.get(c.id)));
  const bubbles = model.themes.map(t => ({ t, p: themes.get(t.id) })).filter(b => b.p && isNear(b.p));
  const start = new Map(movable.map(c => [c.id, codes.get(c.id)]));
  for (let it = 0; it < iterations; it++) {
    let any = false;
    for (const c of movable) {
      const p = codes.get(c.id);
      let px = 0, py = 0;
      for (const b of bubbles) {
        const v = circleRectPush(b.p, b.t.r, p, c.w, c.h, BUBBLE_GAP);
        if (v) { px += v.x; py += v.y; }
      }
      for (const o of chips) {
        if (o.id === c.id) continue;
        const v = rectPush(codes.get(o.id), o.w, o.h, p, c.w, c.h, CHIP_GAP);
        if (!v) continue;
        // Two movable chips share the push; a fixed one doesn't budge.
        const share = movableIds.has(o.id) ? 0.5 : 1;
        // Coincident chips: the later id moves (rectPush already picked +x / +y).
        px += v.x * share; py += v.y * share;
      }
      if (px || py) {
        const m = Math.sqrt(px * px + py * py);
        const k = m > 28 ? 28 / m : 1;
        codes.set(c.id, { x: p.x + px * k, y: p.y + py * k });
        any = true;
      }
    }
    if (!any) break;
  }
  const outCodes = new Map();
  for (const c of movable) {
    const a = start.get(c.id), b = codes.get(c.id);
    if (Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5) outCodes.set(c.id, round(b));
  }
  return { codes: outCodes, themes: outThemes };
}

/**
 * What to save for a theme or code at world position `p`, given where its
 * frame is: a top-level theme and a loose code are absolute; a subtheme is
 * relative to its parent; a code to the middle of its themes.
 * @param ctx.themePos  id → world position of themes (after the change)
 * @param ctx.parentOf  theme id → parent id (after the change)
 * @param ctx.themesOf  code id → its theme ids (after the change)
 */
export function storedPos(kind, id, p, ctx) {
  const q = round(p);
  if (kind === 'theme') {
    const parent = ctx.parentOf.get(id) || null;
    if (!parent) return q;
    const o = ctx.themePos.get(parent);
    return { x: r0(p.x - o.x), y: r0(p.y - o.y), f: themeFrame(parent) };
  }
  const themeIds = (ctx.themesOf.get(id) || []).slice().sort();
  if (!themeIds.length) return q;
  const o = centroid(themeIds.map(t => ctx.themePos.get(t)));
  return { x: r0(p.x - o.x), y: r0(p.y - o.y), f: codeFrame(themeIds) };
}

/**
 * The nearest spot to `want` where a bubble of radius `r` clears every other
 * bubble by `gap`: for a theme made from a menu or the keyboard, which nobody
 * aimed between the others. With `around` ({ p, dist }), a subtheme: it
 * looks on rings round its parent first, starting from the side of `want`.
 * @param others  [{ p, r }] the bubbles already there
 */
export function clearSpot(want, r, others, { gap = 28, around = null } = {}) {
  const fits = (q) => others.every(o => Math.hypot(o.p.x - q.x, o.p.y - q.y) >= o.r + r + gap);
  if (!around && fits(want)) return round(want);
  if (around) {
    const base = Math.atan2(want.y - around.p.y, want.x - around.p.x);
    for (let ring = 0; ring < 6; ring++) {
      const d = around.dist + ring * (r + gap);
      for (let k = 0; k < 24; k++) {
        const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
        const q = { x: around.p.x + d * dcos(a), y: around.p.y + d * dsin(a) };
        if (fits(q)) return round(q);
      }
    }
  }
  for (let k = 1; k < 600; k++) {
    const a = k * GOLDEN, d = Math.sqrt(k) * (r + gap) * 0.6;
    const q = { x: want.x + d * dcos(a), y: want.y + d * dsin(a) };
    if (fits(q)) return round(q);
  }
  return round(want);
}
