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
import { familyOf } from './model.js';

const GOLDEN = 2.399963229728653; // radians
const SPIRAL = 92;
const RING_GAP = 42, RING_STEP = 42, CHIP_GAP = 8, BUBBLE_GAP = 12;
const DROP_GAP = 30; // a chip dropped on a bubble comes to rest this far outside it
const ids = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const r0 = (n) => Math.round(n) + 0; // never -0
export const round = (p) => ({ x: r0(p.x), y: r0(p.y) });

const FAMILY_GAP = 36; // between the discs of neighbouring theme families

/** How many chips fit on ring `j` round a bubble of radius `r`. */
const ringCapacity = (r, j, w, h) => Math.max(3, Math.floor((2 * Math.PI * (r + RING_GAP + (w + h) / 4 + j * RING_STEP)) / ((w + h) / 2 + 22)));

/** How far a theme's family reaches from its centre: its own codes in rings round it, and its subthemes. */
function reach(model, t, memo = new Map()) {
  if (memo.has(t.id)) return memo.get(t.id);
  memo.set(t.id, t.r); // guards loops
  const own = t.codeIds.map(id => model.codeById.get(id)).filter(c => c && c.onMap && c.themeIds.length === 1);
  let out = t.r + 24;
  if (own.length) {
    let w = 0, h = 0;
    for (const c of own) { w = Math.max(w, c.w); h = Math.max(h, c.h); }
    let left = own.length, j = 0;
    while (left > 0) { left -= ringCapacity(t.r, j, w, h); j++; }
    // Chips stick out further at the sides (their width) than above and below (their height): an average of the two.
    out = t.r + RING_GAP + (j - 1) * RING_STEP + 0.6 * w + 0.4 * h + 6;
  }
  for (const ch of t.childIds) {
    const c = model.themeById.get(ch);
    if (c) { const rc = reach(model, c, memo); out = Math.max(out, t.r + c.r + 100 + 0.3 * rc + rc); } // where it hangs, plus its own reach
  }
  memo.set(t.id, out);
  return out;
}

/** Where an automatically placed subtheme hangs from its parent (spread below it). */
function childOffset(model, p, t, memo) {
  const sibs = p.childIds.map(id => model.themeById.get(id)).filter(Boolean).sort((a, b) => a.created - b.created || ids(a.id, b.id));
  const n = sibs.length, i = sibs.findIndex(s => s.id === t.id);
  const spread = Math.min(0.95, (2 * Math.PI) / Math.max(n, 1));
  const a = Math.PI / 2 + (i - (n - 1) / 2) * spread;
  const d = p.r + t.r + 100 + 0.3 * reach(model, t, memo);
  return { x: d * dcos(a), y: d * dsin(a) };
}

/**
 * A theme family's footprint for spacing families apart: the smallest-ish disc
 * round the theme's own codes and its subthemes' footprints, as an offset from
 * the theme's centre (subthemes hang below, so a family's disc sits lower).
 */
function footprint(model, t, memo, fmemo = new Map(), depth = 0) {
  if (fmemo.has(t.id)) return fmemo.get(t.id);
  let own = t.r + 24;
  const mine = t.codeIds.map(id => model.codeById.get(id)).filter(c => c && c.onMap && c.themeIds.length === 1);
  if (mine.length) {
    let w = 0, h = 0;
    for (const c of mine) { w = Math.max(w, c.w); h = Math.max(h, c.h); }
    let left = mine.length, j = 0;
    while (left > 0) { left -= ringCapacity(t.r, j, w, h); j++; }
    own = t.r + RING_GAP + (j - 1) * RING_STEP + 0.6 * w + 0.4 * h + 6;
  }
  const discs = [{ x: 0, y: 0, r: own }];
  if (depth < 50) {
    for (const ch of t.childIds) {
      const c = model.themeById.get(ch);
      if (!c) continue;
      const o = childOffset(model, t, c, memo), f = footprint(model, c, memo, fmemo, depth + 1);
      discs.push({ x: o.x + f.x, y: o.y + f.y, r: f.r });
    }
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const d of discs) { x0 = Math.min(x0, d.x - d.r); y0 = Math.min(y0, d.y - d.r); x1 = Math.max(x1, d.x + d.r); y1 = Math.max(y1, d.y + d.r); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  let r = 0;
  for (const d of discs) r = Math.max(r, Math.sqrt((d.x - cx) ** 2 + (d.y - cy) ** 2) + d.r);
  const out = { x: cx, y: cy, r };
  fmemo.set(t.id, out);
  return out;
}

const centroid = (pts) => {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / pts.length, y: y / pts.length };
};

/**
 * Let theme families settle together (pure arithmetic, fixed order: the same
 * on every computer). Discs never overlap; related ones pull in to nearly
 * touch; everything is drawn to the middle, more strongly up and down.
 */
function relaxFamilies(tops, pos, R, shared, core) {
  const n = tops.length;
  const S = [];
  for (let i = 0; i < n; i++) { S.push([]); for (let j = 0; j < n; j++) S[i].push(i < j ? shared(tops[i], tops[j]) : 0); }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) S[i][j] = S[j][i];
  const P = tops.map(t => ({ ...pos.get(t.id) }));
  const rad = tops.map(t => R.get(t.id));
  const ITER = 260, GRAVITY = 0.05, WIDE = 4, PULL = 0.12;
  for (let it = 0; it < ITER; it++) {
    const heat = 1 - it / ITER;
    let cx = 0, cy = 0;
    for (const p of P) { cx += p.x; cy += p.y; }
    cx /= n; cy /= n;
    const F = P.map(p => ({ x: (cx - p.x) * GRAVITY, y: (cy - p.y) * GRAVITY * WIDE }));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = P[j].x - P[i].x, dy = P[j].y - P[i].y;
        let d = Math.sqrt(dx * dx + dy * dy);
        if (d < 1e-6) { dx = j - i; dy = 0.5; d = Math.sqrt(dx * dx + dy * dy); }
        const ux = dx / d, uy = dy / d;
        // Related families face each other with only their shared codes between (their own codes go round the far side).
        const want = S[i][j] ? Math.min(rad[i] + rad[j] + FAMILY_GAP, core[i] + core[j]) : rad[i] + rad[j] + FAMILY_GAP;
        let push = 0;
        if (d < want) push = (want - d) * 0.5;
        else if (S[i][j]) push = -(d - want) * PULL * Math.min(1, S[i][j] / 2);
        F[i].x -= ux * push; F[i].y -= uy * push;
        F[j].x += ux * push; F[j].y += uy * push;
      }
    }
    const cap = 80 * heat + 4;
    for (let i = 0; i < n; i++) {
      let fx = F[i].x, fy = F[i].y;
      const m = Math.sqrt(fx * fx + fy * fy);
      if (m > cap) { fx *= cap / m; fy *= cap / m; }
      P[i].x += fx; P[i].y += fy;
    }
  }
  // Finally, no overlaps at all.
  for (let pass = 0; pass < 60; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      let dx = P[j].x - P[i].x, dy = P[j].y - P[i].y;
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d < 1e-6) { dx = j - i; dy = 0.5; d = Math.sqrt(dx * dx + dy * dy); }
      const want = S[i][j] ? Math.min(rad[i] + rad[j], core[i] + core[j]) : rad[i] + rad[j] + FAMILY_GAP * 0.5;
      if (d >= want) continue;
      const k = (want - d) / 2 / d;
      P[i].x -= dx * k; P[i].y -= dy * k; P[j].x += dx * k; P[j].y += dy * k;
      moved = true;
    }
    if (!moved) break;
  }
  tops.forEach((t, i) => pos.set(t.id, P[i]));
}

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
  // Each family (a theme, its codes, its subthemes) is a disc. Related families (sharing codes) go next to
  // each other; on a fresh map (or Arrange) they then settle together: related ones pull in until they nearly
  // touch, nothing overlaps, and a pull to the middle, stronger up and down, keeps the map compact and wide.
  const tops = model.themesByDepth.filter(t => !t.parentId);
  const fmemo = new Map();
  const FP = new Map(tops.map(t => [t.id, footprint(model, t, memo, fmemo)]));
  const R = new Map(tops.map(t => [t.id, FP.get(t.id).r]));
  // Worked out on the families' discs; a theme's centre is its disc's centre less the footprint's offset.
  const disc = (t) => { const p = themes.get(t.id), f = FP.get(t.id); return { x: p.x + f.x, y: p.y + f.y }; };
  const sets = new Map(tops.map(t => [t.id, new Set(t.allCodeIds)]));
  const shared = (a, b) => { const s = sets.get(a.id); let n = 0; for (const c of b.allCodeIds) if (s.has(c)) n++; return n; };
  const fixedTops = held ? tops.filter(t => t.stored) : [];
  for (const t of fixedTops) themes.set(t.id, { x: t.stored.x, y: t.stored.y });
  const placedTops = [...fixedTops];
  const remaining = tops.filter(t => !themes.has(t.id));
  const anchorAll = placedTops.length ? centroid(placedTops.map(disc)) : { x: 0, y: 0 };
  while (remaining.length) {
    // The most connected first, next to the placed theme it shares most with (or the middle).
    let best = 0, bestScore = -1, bestNear = null;
    for (let i = 0; i < remaining.length; i++) {
      const t = remaining[i];
      let score = 0, near = null, nearScore = 0;
      for (const p of placedTops) { const s2 = shared(t, p); score += s2; if (s2 > nearScore) { nearScore = s2; near = p; } }
      const key = score * 10000 + t.allCodeIds.length;
      if (key > bestScore) { bestScore = key; best = i; bestNear = near; }
    }
    const t = remaining.splice(best, 1)[0];
    const anchor = bestNear ? disc(bestNear) : anchorAll;
    const rt = R.get(t.id);
    // Of the first free spots on a spiral round the anchor, the one closest in a wide-screen sense (sideways is cheap).
    let pos = null, posScore = Infinity, found = 0;
    for (let k = placedTops.length ? 1 : 0; k < 8000 && found < 24; k++) {
      const a = k * GOLDEN, rad = 34 * Math.sqrt(k);
      const c = { x: anchor.x + rad * dcos(a), y: anchor.y + rad * dsin(a) };
      let ok = true;
      for (const p of placedTops) {
        const q = disc(p);
        const need = rt + R.get(p.id) + FAMILY_GAP;
        if ((q.x - c.x) ** 2 + (q.y - c.y) ** 2 < need * need) { ok = false; break; }
      }
      if (!ok) continue;
      found++;
      const score = (c.x - anchor.x) ** 2 + 4 * (c.y - anchor.y) ** 2;
      if (score < posScore) { posScore = score; pos = c; }
      if (!placedTops.length) break;
    }
    if (!pos) pos = { x: anchor.x + 400 * placedTops.length, y: anchor.y };
    const f = FP.get(t.id);
    themes.set(t.id, { x: pos.x - f.x, y: pos.y - f.y });
    auto.themes.add(t.id);
    placedTops.push(t);
  }
  // Settle only when nothing on the map was placed by anyone (a fresh map, or Arrange): once some themes are
  // placed, a new one just goes next to its relatives, and nothing else moves.
  if (!fixedTops.length && tops.length > 1) {
    const discs = new Map(tops.map(t => [t.id, disc(t)]));
    // Related families face each other across their shared codes: their cores (bubble and a band of chips) can nearly meet.
    relaxFamilies(tops, discs, R, shared, tops.map(t => t.r + RING_GAP + 95 + Math.sqrt(FP.get(t.id).x ** 2 + FP.get(t.id).y ** 2)));
    for (const t of tops) { const d = discs.get(t.id), f = FP.get(t.id); themes.set(t.id, { x: d.x - f.x, y: d.y - f.y }); }
  }
  for (const t of tops) themes.set(t.id, round(themes.get(t.id)));

  // ── Subthemes hang below their parent ──
  for (const t of model.themesByDepth) {
    if (!t.parentId) continue;
    const parent = themes.get(t.parentId);
    if (!parent) continue; // (can't happen: parents come first)
    if (held && t.stored) { themes.set(t.id, { x: parent.x + t.stored.x, y: parent.y + t.stored.y }); continue; }
    const o = childOffset(model, model.themeById.get(t.parentId), t, memo);
    let pos = { x: parent.x + o.x, y: parent.y + o.y };
    // Clear of every bubble placed so far (cousins too): if taken, the nearest free spot round the parent,
    // further out ring by ring. Plain arithmetic and our own sine, so every computer agrees.
    const clear = (q) => {
      for (const [oid, op] of themes) {
        if (oid === t.id) continue;
        const ot = model.themeById.get(oid);
        if (!ot) continue;
        const need = ot.r + t.r + 24, dx = op.x - q.x, dy = op.y - q.y;
        if (dx * dx + dy * dy < need * need) return false;
      }
      return true;
    };
    if (!clear(pos)) {
      const len = Math.sqrt(o.x * o.x + o.y * o.y) || 1, ux = o.x / len, uy = o.y / len;
      let found = null;
      for (let ring = 0; ring < 8 && !found; ring++) {
        const d = len + ring * (t.r + 40);
        for (let k = 0; k < 24 && !found; k++) {
          const a = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
          const ca = dcos(a), sa = dsin(a);
          const q = { x: parent.x + d * (ux * ca - uy * sa), y: parent.y + d * (ux * sa + uy * ca) };
          if (clear(q)) found = q;
        }
      }
      if (found) pos = found;
    }
    themes.set(t.id, round(pos));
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
  const rest = onMap.filter(c => !codes.has(c.id));
  const place = (c, pos) => { pos = round(pos); codes.set(c.id, pos); grid.add(c.id, pos, c.w, c.h); auto.codes.add(c.id); };
  // A theme's own codes go evenly round it, leaving a gap on the side of the themes it's tied to (its
  // parent, subthemes, and themes it shares codes with: their shared codes and branches go there).
  for (const t of model.themesByDepth) {
    const mine = rest.filter(c => c.themeIds.length === 1 && c.themeIds[0] === t.id).sort((a, b) => a.order - b.order || ids(a.id, b.id));
    if (!mine.length) continue;
    const o = themes.get(t.id);
    let bx = 0, by = 0;
    const toward = (q) => { if (!q) return; const dx = q.x - o.x, dy = q.y - o.y, d = Math.sqrt(dx * dx + dy * dy); if (d > 1e-6) { bx += dx / d; by += dy / d; } };
    if (t.parentId) toward(themes.get(t.parentId));
    for (const ch of t.childIds) toward(themes.get(ch));
    for (const other of model.themes) if (other.id !== t.id && other.codeIds.some(c => t.codeIds.includes(c))) toward(themes.get(other.id));
    const bm = Math.sqrt(bx * bx + by * by);
    const away = bm > 1e-6 ? { x: -bx / bm, y: -by / bm } : { x: 0.8, y: -0.6 };
    const busy = bm > 1e-6;
    let w = 0, h = 0;
    for (const c of mine) { w = Math.max(w, c.w); h = Math.max(h, c.h); }
    let k = 0, j = 0;
    while (k < mine.length) {
      const cap = ringCapacity(t.r, j, w, h);
      const m = Math.min(cap, mine.length - k);
      const arc = busy ? 2 * Math.PI - 1.4 : 2 * Math.PI;
      const step = busy ? Math.min(arc / m, (2 * Math.PI) / Math.max(m, 5)) : (2 * Math.PI) / m;
      for (let i = 0; i < m; i++, k++) {
        const c = mine[k];
        const base = busy ? (i - (m - 1) / 2) * step : i * step + (j % 2 ? step / 2 : 0);
        let pos = null;
        for (let tries = 0; tries < 25 && !pos; tries++) {
          const a = base + (tries % 2 ? 1 : -1) * Math.ceil(tries / 2) * 0.13;
          const ca = dcos(a), sa = dsin(a);
          const ux = away.x * ca - away.y * sa, uy = away.x * sa + away.y * ca;
          const Rr = t.r + RING_GAP + Math.abs(ux) * c.w / 2 + Math.abs(uy) * c.h / 2 + j * RING_STEP;
          const p = { x: o.x + Rr * ux, y: o.y + Rr * uy };
          if (free(p, c)) pos = p;
        }
        // Crowded there: the first free spot further out.
        for (let jj = j + 1; jj < j + 40 && !pos; jj++) {
          const tries = Math.ceil((2 * Math.PI * (t.r + RING_GAP + jj * RING_STEP)) / 30) + 8;
          for (let q = 0; q < tries && !pos; q++) {
            const a = base + q * GOLDEN;
            const ca = dcos(a), sa = dsin(a);
            const ux = away.x * ca - away.y * sa, uy = away.x * sa + away.y * ca;
            const Rr = t.r + RING_GAP + Math.abs(ux) * c.w / 2 + Math.abs(uy) * c.h / 2 + jj * RING_STEP;
            const p = { x: o.x + Rr * ux, y: o.y + Rr * uy };
            if (free(p, c)) pos = p;
          }
        }
        place(c, pos || { x: o.x + t.r + 60, y: o.y });
      }
      j++;
    }
  }
  // Codes in several themes: between them.
  for (const c of rest.filter(x => x.themeIds.length > 1).sort((a, b) => a.themeIds.length - b.themeIds.length || ids(a.frame, b.frame) || a.order - b.order || ids(a.id, b.id))) {
    const o = frameCentre(c);
    let pos = free(o, c) ? o : null;
    for (let jj = 1; jj < 40 && !pos; jj++) {
      const Rr = jj * 38;
      for (let a = -Math.PI / 2; a < 1.5 * Math.PI - 1e-9 && !pos; a += Math.max(0.08, (c.w * 0.6) / Rr)) {
        const p = { x: o.x + Rr * dcos(a), y: o.y + Rr * dsin(a) };
        if (free(p, c)) pos = p;
      }
    }
    place(c, pos || o);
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

/**
 * A group of selected items moved by `delta`: where everything ends up before
 * any tidying. Each selected theme with no selected ancestor goes where it was
 * shown plus `delta`, its subthemes with it; each selected code likewise; an
 * unselected code on strings follows its themes (part of the way when only
 * some of them move).
 * @param members  [{ key: 't:id' | 'c:id', from: {x,y} }]  where each was shown at pickup
 * @returns { themes, codes: Maps id→world (layout positions with the move applied), tops: theme ids written,
 *            moved: Set of theme ids that moved, selectedCodes: Set }
 */
export function groupPlaces(model, lay, members, delta) {
  const selThemes = new Set(members.filter(m => m.key.startsWith('t:')).map(m => m.key.slice(2)));
  const fromOf = new Map(members.map(m => [m.key, m.from]));
  const hasSelectedAncestor = (id) => {
    for (let p = model.themeById.get(id)?.parentId, n = 0; p && n < 100; p = model.themeById.get(p)?.parentId, n++) if (selThemes.has(p)) return true;
    return false;
  };
  const tops = [...selThemes].filter(id => model.themeById.has(id) && !hasSelectedAncestor(id));
  const themes = new Map(lay.themes);
  const shift = new Map(); // theme id → how far it moved
  for (const id of tops) {
    const f = fromOf.get(`t:${id}`), here = lay.themes.get(id);
    if (!f || !here) continue;
    const d = { x: f.x + delta.x - here.x, y: f.y + delta.y - here.y };
    for (const fid of familyOf(model, id)) {
      const p = lay.themes.get(fid);
      if (p && !shift.has(fid)) { themes.set(fid, { x: p.x + d.x, y: p.y + d.y }); shift.set(fid, d); }
    }
  }
  const codes = new Map(lay.codes);
  const selectedCodes = new Set();
  for (const c of model.codes) {
    const p = lay.codes.get(c.id);
    if (!c.onMap || !p) continue;
    const f = fromOf.get(`c:${c.id}`);
    if (f) { codes.set(c.id, { x: f.x + delta.x, y: f.y + delta.y }); selectedCodes.add(c.id); continue; }
    const q = frameImplied(c, lay, themes);
    if (q !== p) codes.set(c.id, q);
  }
  return { themes, codes, tops, moved: new Set(shift.keys()), selectedCodes };
}

/** Where a code on strings is after its themes moved (its offset from their middle kept); a loose code stays put. */
export function frameImplied(c, lay, themes) {
  const p = lay.codes.get(c.id);
  if (!p || !c.themeIds.length) return p;
  let dx = 0, dy = 0;
  for (const t of c.themeIds) { const a = lay.themes.get(t), b = themes.get(t); if (a && b) { dx += b.x - a.x; dy += b.y - a.y; } }
  if (!dx && !dy) return p;
  return { x: p.x + dx / c.themeIds.length, y: p.y + dy / c.themeIds.length };
}
