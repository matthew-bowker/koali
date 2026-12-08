/**
 * What a drop does to the analysis: the one place that decides theme
 * membership and nesting from a gesture. Everything here is about intent,
 * never about where things happen to have ended up:
 *
 *  - a code ties on only to the theme under the pointer when it's let go,
 *    keeping every string it already has (a code can be in several themes);
 *  - dragging never unties a string, however far: that's done on purpose
 *    (right-click the string, the code's menu, the details panel), or by
 *    Alt/Option-dropping on a theme, which moves the code there (untying the
 *    others). Shift only ever selects;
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

const q = (s) => `“${s}”`;

/**
 * Dropping (or hovering) a code.
 * @param ctx.code      { id, themeIds, loose, w, h }
 * @param ctx.from      chip centre at pickup;  ctx.at: chip centre now;  ctx.pointer: world pointer
 * @param ctx.themes    [{ id, r, p, codeIds }] with display positions
 * @param ctx.move      Alt/Option held: move to the theme under the pointer (untie the others)
 * @param ctx.partner   a loose code the pointer has rested on (only for loose codes), or null
 * @param ctx.nameOf    theme id → name
 * @returns { tie, untie, snapped, newThemeWith, outcome, label }
 *   outcome: 'none' | 'add' | 'move' | 'already' | 'new-theme'
 */
export function codeDrop(ctx) {
  const { code, from, at, pointer, themes, move = false, partner = null, nameOf = (id) => id } = ctx;
  const none = { tie: null, untie: [], snapped: [], newThemeWith: null, outcome: 'none', label: '' };
  if (dist(from, at) < RULES.smallMove) return none;
  const hover = themeUnder(themes, pointer);
  const current = code.themeIds;
  if (hover) {
    const member = current.includes(hover.id);
    if (move) {
      const untie = current.filter(id => id !== hover.id);
      if (member && !untie.length) return { ...none, outcome: 'already', label: `Already in ${q(nameOf(hover.id))}` };
      return { tie: member ? null : hover.id, untie, snapped: untie, newThemeWith: null, outcome: 'move', label: `Move to ${q(nameOf(hover.id))}${untie.length ? ` · out of ${untie.map(id => q(nameOf(id))).join(', ')}` : ''}` };
    }
    if (member) return { ...none, outcome: 'already', label: `Already in ${q(nameOf(hover.id))}` };
    const label = `Add to ${q(nameOf(hover.id))}${current.length ? ` · also in ${current.map(id => q(nameOf(id))).join(', ')} (Alt: move)` : ''}`;
    return { tie: hover.id, untie: [], snapped: [], newThemeWith: null, outcome: 'add', label };
  }
  if (partner && code.loose && !current.length) return { ...none, newThemeWith: partner, outcome: 'new-theme', label: 'Start a new theme' };
  return none;
}

/**
 * Dropping (or hovering) a group of selected items. Only a selection of codes
 * can join a theme, and only when the pointer is inside its bubble (the change
 * is N times bigger than a single drop, so no catch margin); Alt moves them
 * there. Anything else only moves things. Under 20px nothing changes.
 * @param ctx.codes   [{ id, themeIds }] selected codes;  ctx.themeCount: selected themes
 * @returns { tie, adds, unties: [{ themeId, codeId }], outcome, label }
 *   outcome: 'none' | 'move' | 'add' | 'regroup' (Alt) | 'already'
 */
export function groupDrop(ctx) {
  const { codes, themeCount = 0, from, at, pointer, themes, move = false, nameOf = (id) => id } = ctx;
  const n = codes.length + themeCount;
  const what = [codes.length ? `${codes.length} ${codes.length === 1 ? 'code' : 'codes'}` : '', themeCount ? `${themeCount} ${themeCount === 1 ? 'theme' : 'themes'}` : ''].filter(Boolean).join(' and ');
  const none = { tie: null, adds: [], unties: [], outcome: 'none', label: '' };
  if (dist(from, at) < RULES.smallMove) return none;
  const under = bubbleUnder(themes, pointer);
  if (!under || themeCount || !codes.length) {
    return { ...none, outcome: 'move', label: `Move ${what || `${n} items`}${under && themeCount && codes.length ? ' (select only codes to add them to a theme)' : ''}` };
  }
  const adds = codes.filter(c => !c.themeIds.includes(under.id)).map(c => c.id);
  const unties = move ? codes.flatMap(c => c.themeIds.filter(t => t !== under.id).map(t => ({ themeId: t, codeId: c.id }))) : [];
  const already = codes.length - adds.length;
  if (!adds.length && !unties.length) return { ...none, outcome: 'already', label: `Already in ${q(nameOf(under.id))}` };
  if (move) {
    const left = [...new Set(unties.map(u => u.themeId))];
    return { tie: under.id, adds, unties, outcome: 'regroup', label: `Move ${what} to ${q(nameOf(under.id))}${left.length ? ` · out of ${left.map(id => q(nameOf(id))).join(', ')}` : ''}` };
  }
  const label = already ? `Add ${adds.length} of ${codes.length} codes to ${q(nameOf(under.id))} (${already} already in it)` : `Add ${what} to ${q(nameOf(under.id))}`;
  return { tie: under.id, adds, unties: [], outcome: 'add', label: `${label}${codes.some(c => c.themeIds.length) ? ' (Alt: move)' : ''}` };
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
