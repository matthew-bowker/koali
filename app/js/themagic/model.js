/**
 * The Themagic map model, built from the app's state: theme bubbles (with
 * subthemes), code chips, the strings between them, and the code dock.
 *
 * Pure: no DOM. Sizes come from geometry.js, so the model is the same on
 * every computer for the same project (passage counts are display-only).
 */
import { chipWidth, bubbleRadius, CHIP_H, codeFrame, themeFrame } from './geometry.js';
import { countSegmentsByCode } from '../models/coding.js';

const isPos = (p) => p != null && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y);

/**
 * @param {object} input
 * @param {Array} input.codes      codebook.codes (live codes, codebook order)
 * @param {Array} input.themes     themes.themes (live themes; parentId optional)
 * @param {object} input.themeMap  { themes: {id: pos}, codes: {id: pos} } stored positions
 * @param {object} input.codings   the current view's codings (for passage counts)
 */
export function buildModel({ codes = [], themes = [], themeMap = null, codings = {} } = {}) {
  // A place someone set (pos) wins; otherwise where Koali once placed it automatically (apos).
  const stored = { themes: themeMap?.themes || {}, codes: themeMap?.codes || {}, autoThemes: themeMap?.autoThemes || {}, autoCodes: themeMap?.autoCodes || {} };
  const codeById = new Map(codes.map(c => [c.id, c]));
  const codeOrder = new Map(codes.map((c, k) => [c.id, k]));

  // ── Themes and their parents (a missing parent or a loop means top level) ──
  const liveThemeIds = new Set(themes.map(t => t.id));
  const parentOf = new Map();
  for (const t of themes) if (t.parentId && t.parentId !== t.id && liveThemeIds.has(t.parentId)) parentOf.set(t.id, t.parentId);
  for (const t of themes) {
    // Defensive: the projection breaks loops, but never trust it to here.
    const seen = new Set([t.id]);
    for (let p = parentOf.get(t.id); p; p = parentOf.get(p)) {
      if (seen.has(p)) { parentOf.delete(t.id); break; }
      seen.add(p);
    }
  }
  const depthOf = (id) => { let d = 0; for (let p = parentOf.get(id); p && d < 50; p = parentOf.get(p)) d++; return d; };
  const childIds = new Map(themes.map(t => [t.id, []]));
  for (const t of themes) if (parentOf.has(t.id)) childIds.get(parentOf.get(t.id)).push(t.id);

  const direct = new Map(themes.map(t => [t.id, (t.codeIds || []).filter(c => codeById.has(c))]));
  const allCodes = new Map();
  const collect = (id, seen = new Set()) => {
    if (allCodes.has(id)) return allCodes.get(id);
    if (seen.has(id)) return new Set();
    seen.add(id);
    const s = new Set(direct.get(id));
    for (const ch of childIds.get(id) || []) for (const c of collect(ch, seen)) s.add(c);
    allCodes.set(id, s);
    return s;
  };

  const themeList = themes.map((t, created) => {
    const parentId = parentOf.get(t.id) || null;
    const depth = depthOf(t.id);
    const frame = themeFrame(parentId);
    const fits = (p) => isPos(p) && (p.f || '') === frame;
    const s = fits(stored.themes[t.id]) ? stored.themes[t.id] : fits(stored.autoThemes[t.id]) ? stored.autoThemes[t.id] : null;
    const valid = !!s;
    return {
      id: t.id, name: t.name || 'Theme', description: t.description || '', color: t.color || '#8B5CF6',
      parentId, depth, childIds: childIds.get(t.id), codeIds: direct.get(t.id), allCodeIds: [...collect(t.id)],
      created, // position in creation order (themes.themes is sorted by creation)
      r: bubbleRadius(t.name, direct.get(t.id).length, depth),
      stored: valid ? { x: s.x, y: s.y } : null,
      frame,
    };
  });
  const themeById = new Map(themeList.map(t => [t.id, t]));

  // ── Codes on the map ──
  const themesOfCode = new Map();
  for (const t of themeList) for (const c of t.codeIds) {
    if (!themesOfCode.has(c)) themesOfCode.set(c, []);
    themesOfCode.get(c).push(t.id);
  }
  const counts = countSegmentsByCode(codings || {});
  const codeList = [];
  for (const c of codes) {
    const themeIds = (themesOfCode.get(c.id) || []).slice().sort();
    const frame = codeFrame(themeIds);
    let s = stored.codes[c.id];
    let onMap = themeIds.length > 0, valid = false, loose = false;
    if (themeIds.length) {
      if (!(isPos(s) && s.f === frame)) s = stored.autoCodes[c.id];
      valid = isPos(s) && s.f === frame;
    } else if (isPos(s) && !s.f) { onMap = true; valid = true; loose = true; }
    codeList.push({
      id: c.id, name: c.name || 'Unnamed code', color: c.color || '#999999', description: c.description || '',
      parentId: c.parentId || null, order: codeOrder.get(c.id),
      w: chipWidth(c.name), h: CHIP_H,
      themeIds, frame, loose, onMap,
      stored: valid ? { x: s.x, y: s.y } : null,
      count: counts[c.id] || 0,
    });
  }
  const codeMap = new Map(codeList.map(c => [c.id, c]));

  // ── Strings and branches ──
  const strings = [];
  for (const c of codeList) for (const t of c.themeIds) strings.push({ id: `${t}|${c.id}`, codeId: c.id, themeId: t });
  const branches = themeList.filter(t => t.parentId).map(t => ({ id: `${t.parentId}>${t.id}`, parentId: t.parentId, childId: t.id }));

  // ── Passages per theme, including subthemes (each passage once) ──
  const themesByCode = new Map();
  for (const t of themeList) for (const c of t.allCodeIds) {
    if (!themesByCode.has(c)) themesByCode.set(c, []);
    themesByCode.get(c).push(t.id);
  }
  const passages = new Map(themeList.map(t => [t.id, 0]));
  for (const coding of Object.values(codings || {})) {
    for (const seg of coding?.segments || []) for (const t of themesByCode.get(seg.codeId) || []) passages.set(t, passages.get(t) + 1);
  }
  for (const t of themeList) t.passages = passages.get(t.id) || 0;

  // ── The dock: every code, in codebook tree order ──
  const kids = new Map();
  const roots = [];
  for (const c of codes) {
    if (c.parentId && codeById.has(c.parentId)) { if (!kids.has(c.parentId)) kids.set(c.parentId, []); kids.get(c.parentId).push(c.id); }
    else roots.push(c.id);
  }
  const dock = [];
  const walk = (id, depth, seen) => {
    if (seen.has(id)) return;
    seen.add(id);
    dock.push({ id, depth });
    for (const k of kids.get(id) || []) walk(k, depth + 1, seen);
  };
  const seen = new Set();
  for (const r of roots) walk(r, 0, seen);
  for (const c of codes) if (!seen.has(c.id)) walk(c.id, 0, seen);

  return {
    themes: themeList, themeById,
    codes: codeList, codeById: codeMap,
    strings, branches, dock,
    /** Themes in the order placement handles them: parents before children. */
    themesByDepth: themeList.slice().sort((a, b) => a.depth - b.depth || a.created - b.created || (a.id < b.id ? -1 : 1)),
  };
}

/** A theme and everything under it (subthemes, any depth). */
export function familyOf(model, themeId) {
  const out = [];
  const stack = [themeId];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id) || !model.themeById.has(id)) continue;
    seen.add(id);
    out.push(id);
    stack.push(...model.themeById.get(id).childIds);
  }
  return out;
}

/** "Money worries › Debt" */
export function pathName(model, themeId) {
  const parts = [];
  const seen = new Set();
  for (let t = model.themeById.get(themeId); t && !seen.has(t.id); t = model.themeById.get(t.parentId)) { seen.add(t.id); parts.unshift(t.name); }
  return parts.join(' › ');
}

/**
 * What a person's collapsed themes hide (their own view: nothing saved depends on it).
 * A theme inside a collapsed one is hidden; a code is hidden when every theme it's in is collapsed or hidden
 * (loose codes never are). Each hidden item has a holder: the visible collapsed bubble it's folded into.
 * A visible code still in a hidden subtheme hangs a dashed "inside" string on that subtheme's holder.
 * @param collapsed  Set of theme ids
 * @returns { collapsed: Set (live ones), hidden: Set of keys, holder: Map key→theme id,
 *            inside: Map theme id→{ codes, subthemes } (what each collapsed bubble holds),
 *            insideStrings: Map string id→holder theme id }
 */
export function hiddenBy(model, collapsed) {
  const live = new Set([...(collapsed || [])].filter(id => model.themeById.has(id)));
  const hidden = new Set(), holder = new Map(), inside = new Map(), insideStrings = new Map();
  const bump = (id, what) => { if (!inside.has(id)) inside.set(id, { codes: 0, subthemes: 0 }); inside.get(id)[what]++; };
  for (const id of live) if (!inside.has(id)) inside.set(id, { codes: 0, subthemes: 0 });
  if (!live.size) return { collapsed: live, hidden, holder, inside, insideStrings };
  // A theme is hidden under its top-most collapsed ancestor (that one is visible: nothing above it is collapsed).
  for (const t of model.themes) {
    let h = null;
    for (let p = t.parentId, n = 0; p && n < 100; p = model.themeById.get(p)?.parentId, n++) if (live.has(p)) h = p;
    if (h) { hidden.add(`t:${t.id}`); holder.set(`t:${t.id}`, h); bump(h, 'subthemes'); }
  }
  const face = (id) => holder.get(`t:${id}`) || id;
  for (const c of model.codes) {
    if (!c.onMap || !c.themeIds.length) continue;
    if (!c.themeIds.every(t => live.has(t) || hidden.has(`t:${t}`))) continue;
    const h = face(c.themeIds[0]);
    hidden.add(`c:${c.id}`); holder.set(`c:${c.id}`, h); bump(h, 'codes');
  }
  for (const s of model.strings) {
    if (hidden.has(`c:${s.codeId}`) || !hidden.has(`t:${s.themeId}`)) continue;
    insideStrings.set(s.id, holder.get(`t:${s.themeId}`));
  }
  return { collapsed: live, hidden, holder, inside, insideStrings };
}
