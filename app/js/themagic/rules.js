/**
 * What a drop does to the analysis: the one place that decides theme
 * membership and nesting from a gesture. Everything here is about intent,
 * never about where things happen to have ended up:
 *
 *  - a code ties on only to the theme under the pointer when it's let go;
 *  - a string snaps only if it was within reach when the code was picked up
 *    and is stretched past its break length now (a long string made
 *    elsewhere never snaps by accident);
 *  - Shift on a theme moves the code there (untying the others); Alt keeps
 *    every string however far;
 *  - a move of under 20px never changes anything;
 *  - a theme becomes a subtheme only after resting inside another bubble,
 *    and leaves its parent only when its branch is pulled far.
 */
import { dist } from './geometry.js';

export const RULES = {
  catchMargin: 40,     // around a bubble, where a dropped code ties on
  smallMove: 20,       // a move shorter than this never changes membership
  nestDwellMs: 420,    // rest a bubble inside another this long to nest it
  mergeDwellMs: 320,   // rest a loose code on another this long to start a theme
  branchRest: 150,
};

/** Slack string length: from the bubble's edge to the chip's edge. Grows with the theme. */
export const restLength = (theme) => 64 + 14 * Math.sqrt(theme.codeIds?.length || 0);
/** Past this, a string snaps. */
export const breakLength = (theme) => restLength(theme) + 200 + 10 * Math.sqrt(theme.codeIds?.length || 0);
/** Past this, a subtheme's branch snaps. */
export const branchBreak = (parent) => 420 + parent.r;

/** Gap between a bubble's edge and a chip's edge, along the line between their centres. */
export function stringGap(themePos, r, chipPos, w, h) {
  const d = dist(themePos, chipPos);
  if (d < 1e-6) return -r;
  const ca = Math.abs(chipPos.x - themePos.x) / d, sa = Math.abs(chipPos.y - themePos.y) / d;
  return d - r - (ca * w / 2 + sa * h / 2);
}

/** The theme whose catch zone holds the pointer (nearest edge first; ties by id). */
export function themeUnder(themes, pointer, margin = RULES.catchMargin, exclude = null) {
  let best = null, bestGap = Infinity;
  for (const t of themes) {
    if (exclude && exclude.has(t.id)) continue;
    const gap = dist(t.p, pointer) - t.r;
    if (gap > margin) continue;
    if (gap < bestGap || (gap === bestGap && t.id < best.id)) { best = t; bestGap = gap; }
  }
  return best;
}

/** The smallest bubble containing the pointer (for nesting), or null. */
export function bubbleUnder(themes, pointer, exclude = null) {
  let best = null;
  for (const t of themes) {
    if (exclude && exclude.has(t.id)) continue;
    if (dist(t.p, pointer) > t.r) continue;
    if (!best || t.r < best.r || (t.r === best.r && t.id < best.id)) best = t;
  }
  return best;
}

/** Which of a code's strings were within reach when it was picked up (only these can snap). */
export function stringsInReach(code, at, themes) {
  const out = new Set();
  for (const id of code.themeIds) {
    const t = themes.find(x => x.id === id);
    if (t && stringGap(t.p, t.r, at, code.w, code.h) <= breakLength(t)) out.add(id);
  }
  return out;
}

const q = (s) => `“${s}”`;

/**
 * Dropping (or hovering) a code.
 * @param ctx.code      { id, themeIds, loose, w, h }
 * @param ctx.from      chip centre at pickup;  ctx.at: chip centre now;  ctx.pointer: world pointer
 * @param ctx.themes    [{ id, r, p, codeIds }] with display positions
 * @param ctx.inReach   Set from stringsInReach at pickup
 * @param ctx.alt, ctx.shift
 * @param ctx.partner   a loose code the pointer has rested on (only for loose codes), or null
 * @param ctx.nameOf    theme id → name
 * @returns { tie, untie, snapped, newThemeWith, outcome, label }
 *   outcome: 'none' | 'add' | 'move' | 'already' | 'untie' | 'new-theme'
 */
export function codeDrop(ctx) {
  const { code, from, at, pointer, themes, inReach = new Set(), alt = false, shift = false, partner = null, nameOf = (id) => id } = ctx;
  const none = { tie: null, untie: [], snapped: [], newThemeWith: null, outcome: 'none', label: '' };
  if (dist(from, at) < RULES.smallMove) return none;
  const hover = themeUnder(themes, pointer);
  const current = code.themeIds;
  const snapped = alt ? [] : current.filter(id => {
    if (!inReach.has(id) || id === hover?.id) return false;
    const t = themes.find(x => x.id === id);
    return t && stringGap(t.p, t.r, at, code.w, code.h) > breakLength(t);
  });
  if (hover) {
    const member = current.includes(hover.id);
    if (shift) {
      const untie = current.filter(id => id !== hover.id);
      if (member && !untie.length) return { ...none, outcome: 'already', label: `Already in ${q(nameOf(hover.id))}` };
      return { tie: member ? null : hover.id, untie, snapped: untie, newThemeWith: null, outcome: 'move', label: `Move to ${q(nameOf(hover.id))}` };
    }
    if (member) {
      if (snapped.length) return { tie: null, untie: snapped, snapped, newThemeWith: null, outcome: 'untie', label: `Take out of ${snapped.map(id => q(nameOf(id))).join(' and ')}` };
      return { ...none, outcome: 'already', label: `Already in ${q(nameOf(hover.id))}` };
    }
    const keeps = current.filter(id => !snapped.includes(id));
    const outcome = current.length && !keeps.length ? 'move' : 'add';
    const label = outcome === 'move' ? `Move to ${q(nameOf(hover.id))}`
      : `Add to ${q(nameOf(hover.id))}${keeps.length ? ` · also in ${keeps.map(id => q(nameOf(id))).join(', ')}` : ''}`;
    return { tie: hover.id, untie: snapped, snapped, newThemeWith: null, outcome, label };
  }
  if (snapped.length) return { tie: null, untie: snapped, snapped, newThemeWith: null, outcome: 'untie', label: `Take out of ${snapped.map(id => q(nameOf(id))).join(' and ')}` };
  if (partner && code.loose && !current.length) return { ...none, newThemeWith: partner, outcome: 'new-theme', label: 'Start a new theme' };
  return none;
}

/**
 * Dropping (or hovering) a theme bubble.
 * @param ctx.theme     { id, parentId, r }
 * @param ctx.from, ctx.at, ctx.pointer
 * @param ctx.themes    [{ id, r, p }] with display positions
 * @param ctx.family    Set: the theme and its subthemes (can't nest into these)
 * @param ctx.parent    { id, r, p } or null
 * @param ctx.branchInReach  whether its branch was within reach at pickup
 * @param ctx.nestOn    id of a bubble the pointer has rested inside long enough, or null
 * @param ctx.alt
 * @returns { nest, unnest, refused, outcome, label }   outcome: 'none' | 'nest' | 'unnest' | 'refused'
 */
export function themeDrop(ctx) {
  const { theme, from, at, pointer, themes, family, parent = null, branchInReach = true, nestOn = null, alt = false, nameOf = (id) => id } = ctx;
  const none = { nest: null, unnest: false, refused: false, outcome: 'none', label: '' };
  if (dist(from, at) < RULES.smallMove) return none;
  const under = bubbleUnder(themes, pointer, new Set([theme.id]));
  if (under && family.has(under.id)) return { ...none, refused: true, outcome: 'refused', label: 'A theme can’t go inside its own subtheme' };
  if (nestOn && under && under.id === nestOn && nestOn !== theme.parentId) return { ...none, nest: nestOn, outcome: 'nest', label: `Make subtheme of ${q(nameOf(nestOn))}` };
  if (under && under.id !== theme.parentId) return { ...none, outcome: 'hover-nest', label: `Hold here to make it a subtheme of ${q(nameOf(under.id))}` };
  if (parent && !alt && branchInReach && dist(parent.p, at) - parent.r - theme.r > branchBreak(parent)) return { ...none, unnest: true, outcome: 'unnest', label: 'Move to top level' };
  return none;
}
