import { uuid } from '../utils/uuid.js';
import { leastUsedColor } from './codebook.js';

export const THEME_COLORS = [
  '#8B5CF6', '#EC4899', '#14B8A6', '#F59E0B', '#6366F1',
  '#EF4444', '#10B981', '#3B82F6', '#F97316', '#84CC16',
  '#E63946', '#457B9D', '#2A9D8F', '#E9C46A', '#264653', '#6A4C93',
];

/** A colour for a new theme: the least used among `existingThemes`. */
export function nextThemeColor(existingThemes = []) {
  return leastUsedColor(THEME_COLORS, existingThemes.map(t => t?.color));
}

export function createTheme(name, description, color, codeIds, userId) {
  const now = new Date().toISOString();
  return {
    id: uuid(),
    name: name || 'New Theme',
    description: description || '',
    color: color || nextThemeColor(),
    codeIds: codeIds || [],
    created: now,
    createdBy: userId,
    modified: now,
    modifiedBy: userId,
    noteId: null,
    deleted: false
  };
}

export function updateTheme(themes, themeId, changes, userId) {
  return themes.map(t => {
    if (t.id === themeId) {
      return { ...t, ...changes, modified: new Date().toISOString(), modifiedBy: userId };
    }
    return t;
  });
}

export function deleteTheme(themes, themeId) {
  return themes.map(t => t.id === themeId ? { ...t, deleted: true } : t);
}

export function addCodesToTheme(themes, themeId, codeIds, userId) {
  return themes.map(t => {
    if (t.id === themeId) {
      const merged = [...new Set([...t.codeIds, ...codeIds])];
      return { ...t, codeIds: merged, modified: new Date().toISOString(), modifiedBy: userId };
    }
    return t;
  });
}

export function removeCodesFromTheme(themes, themeId, codeIds, userId) {
  return themes.map(t => {
    if (t.id === themeId) {
      return {
        ...t,
        codeIds: t.codeIds.filter(id => !codeIds.includes(id)),
        modified: new Date().toISOString(),
        modifiedBy: userId
      };
    }
    return t;
  });
}

/**
 * Get all coded segments that belong to any code in this theme.
 */
export function getThemeSegments(theme, codings, codes) {
  const codeIdSet = new Set(theme.codeIds);
  const segments = [];
  for (const [sourceId, coding] of Object.entries(codings)) {
    for (const seg of (coding.segments || [])) {
      if (codeIdSet.has(seg.codeId)) {
        segments.push({ ...seg, sourceId });
      }
    }
  }
  return segments;
}

/**
 * Get segment count per theme.
 */
export function countSegmentsByTheme(themes, codings) {
  const counts = {};
  for (const theme of themes) {
    if (theme.deleted) continue;
    counts[theme.id] = getThemeSegments(theme, codings).length;
  }
  return counts;
}

/**
 * Find which themes a code belongs to.
 */
export function getThemesForCode(themes, codeId) {
  return themes.filter(t => !t.deleted && t.codeIds.includes(codeId));
}

/** Black or white, whichever reads better on `color` (WCAG relative luminance). */
export function readableText(color) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!m) return '#1E2B1F';
  const n = parseInt(m[1], 16);
  const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  // Contrast with white vs with near-black text.
  const white = 1.05 / (L + 0.05), dark = (L + 0.05) / (0.0128 + 0.05);
  return white >= dark ? '#FFFFFF' : '#1E2B1F';
}

/** "Money worries › Debt": a theme's name with its parents. */
export function themePath(theme, themes) {
  const byId = new Map((themes || []).map(t => [t.id, t]));
  const parts = [];
  const seen = new Set();
  for (let t = theme; t && !seen.has(t.id); t = byId.get(t.parentId)) { seen.add(t.id); parts.unshift(t.name); }
  return parts.join(' › ');
}

/** A theme's codes; with subthemes, its subthemes' codes too (for counts, charts and queries). */
export const themeCodeIds = (theme, { withSubthemes = true } = {}) => (withSubthemes ? theme.allCodeIds || theme.codeIds : theme.codeIds) || [];

/** Themes in tree order: each theme followed by its subthemes (oldest first). */
export function themesInTreeOrder(themes) {
  const byParent = new Map();
  const ids = new Set(themes.map(t => t.id));
  for (const t of themes) {
    const p = t.parentId && ids.has(t.parentId) ? t.parentId : null;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(t);
  }
  const out = [];
  const seen = new Set();
  const walk = (p, depth) => { for (const t of byParent.get(p) || []) { if (seen.has(t.id)) continue; seen.add(t.id); out.push({ theme: t, depth }); walk(t.id, depth + 1); } };
  walk(null, 0);
  for (const t of themes) if (!seen.has(t.id)) out.push({ theme: t, depth: 0 });
  return out;
}

/**
 * How to paint a theme bubble so its name reads well (WCAG AA, 4.5:1): the
 * ink (white or near-black) and the face colour, nudged darker or lighter
 * only as much as needed. The theme keeps its own colour for strings and rims.
 */
export function bubblePaint(color) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color || '').trim());
  const n = parseInt(m ? m[1] : '8B5CF6', 16);
  const base = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));
  const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const WHITE = [255, 255, 255], BLACK = [0, 0, 0], DARK = [0x1E, 0x2B, 0x1F];
  const NEED = 4.6;
  let white = null, dark = null;
  for (let k = 0; k <= 0.8 && !white; k += 0.02) {
    const face = mix(base, BLACK, k);
    // The face gets a little lighter towards the gloss: check against that.
    if (ratio(1, L(mix(face, WHITE, 0.1))) >= NEED) white = { k, face };
  }
  for (let k = 0; k <= 0.9 && !dark; k += 0.02) {
    const face = mix(base, WHITE, k);
    if (ratio(L(face), L(DARK)) >= NEED) dark = { k, face };
  }
  const pick = !dark || (white && white.k <= dark.k) ? { ink: '#FFFFFF', ...white } : { ink: '#1E2B1F', ...dark };
  const hex = (c) => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  return { ink: pick.ink, fill: hex(pick.face) };
}
