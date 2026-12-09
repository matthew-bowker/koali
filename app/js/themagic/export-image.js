/**
 * Save the map as an image for a thesis, paper or slides.
 *
 * mapToSvg() builds a self-contained SVG from the map model (no foreignObject,
 * no external references), so it opens in Word, PowerPoint, Inkscape and
 * browsers alike; every name is escaped and every colour checked. PNG is that
 * SVG drawn onto a canvas at twice the size (scaled down if it would be too
 * big for the browser).
 */
import { escapeHtml, safeColor } from '../utils/html-safety.js';
import { bubblePaint } from '../models/theme.js';
import { downloadBlob } from '../utils/export.js';
import { safeName } from '../components/refi-export.js';
import { restLength } from './rules.js';
import { sag, stringPath } from './motion.js';
import { rectEdgeToward, dist } from './geometry.js';

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MAX_SIDE = 8192, MAX_PIXELS = 40e6;
// Safe in SVG text and attributes; XML 1.0 forbids most control characters
// (Word's soft line break U+000B survives a paste) and lone surrogates.
const x = (s) => escapeHtml(String(s ?? '')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ''));

/** Split a name into up to `lines` lines of about `per` characters (words kept whole where possible). */
function wrap(text, per, lines) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const out = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= per) cur += ' ' + w;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  const fit = out.map(l => (l.length > per ? `${l.slice(0, per - 1)}…` : l));
  if (fit.length > lines) { fit.length = lines; fit[lines - 1] = `${fit[lines - 1].slice(0, per - 1)}…`; }
  return fit.length ? fit : [''];
}

/**
 * @param model   the map model (buildModel)
 * @param pos     (key 't:id' | 'c:id') → {x, y}
 * @param opts.area        {x0,y0,x1,y1} world bounds to include (default: everything)
 * @param opts.background  'white' | 'transparent'
 * @param opts.counts      show passage counts
 * @returns { svg, width, height }
 */
/**
 * The map as one person sees it with their collapsed themes (`vis` from hiddenBy): hidden items left out, codes
 * still shown hang a string on the bubble that holds the rest, and each collapsed bubble says what isn't shown.
 */
export function foldModel(model, vis) {
  const hid = (k) => vis.hidden.has(k);
  const themes = model.themes.filter(t => !hid(`t:${t.id}`)).map(t => {
    const f = vis.inside.get(t.id);
    const n = f ? [f.codes ? `${f.codes} code${f.codes === 1 ? '' : 's'}` : '', f.subthemes ? `${f.subthemes} subtheme${f.subthemes === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ') : '';
    return vis.collapsed.has(t.id) && n ? { ...t, note: `${n} not shown` } : t;
  });
  const themeById = new Map(themes.map(t => [t.id, t]));
  const codes = model.codes.map(c => (hid(`c:${c.id}`) ? { ...c, onMap: false } : c));
  const seen = new Set();
  const strings = [];
  for (const s0 of model.strings) {
    if (hid(`c:${s0.codeId}`)) continue;
    const themeId = vis.insideStrings.get(s0.id) || s0.themeId;
    if (!themeById.has(themeId) || seen.has(`${themeId}|${s0.codeId}`)) continue;
    seen.add(`${themeId}|${s0.codeId}`);
    strings.push({ ...s0, themeId });
  }
  return {
    ...model, themes, themeById, codes, codeById: new Map(codes.map(c => [c.id, c])), strings,
    branches: model.branches.filter(b => !hid(`t:${b.childId}`)), themesByDepth: model.themesByDepth.filter(t => themeById.has(t.id)).map(t => themeById.get(t.id)),
  };
}

export function mapToSvg(model, pos, { area = null, background = 'white', counts = true, title = 'Thematic map', desc = '' } = {}) {
  let b = area;
  if (!b) {
    b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const t of model.themes) { const p = pos(`t:${t.id}`); if (p) { b.x0 = Math.min(b.x0, p.x - t.r); b.y0 = Math.min(b.y0, p.y - t.r); b.x1 = Math.max(b.x1, p.x + t.r); b.y1 = Math.max(b.y1, p.y + t.r); } }
    for (const c of model.codes) { const p = c.onMap && pos(`c:${c.id}`); if (p) { b.x0 = Math.min(b.x0, p.x - c.w / 2); b.y0 = Math.min(b.y0, p.y - c.h / 2); b.x1 = Math.max(b.x1, p.x + c.w / 2); b.y1 = Math.max(b.y1, p.y + c.h / 2); } }
    if (!Number.isFinite(b.x0)) b = { x0: 0, y0: 0, x1: 400, y1: 300 };
  }
  const pad = 40;
  const vx = Math.floor(b.x0 - pad), vy = Math.floor(b.y0 - pad);
  const width = Math.ceil(b.x1 - b.x0 + 2 * pad), height = Math.ceil(b.y1 - b.y0 + 2 * pad);
  const parts = [];
  const grads = new Map();
  const grad = (color) => {
    if (!grads.has(color)) grads.set(color, `g${grads.size}`);
    return grads.get(color);
  };

  // Branches and strings first (underneath).
  for (const br of model.branches) {
    const P = model.themeById.get(br.parentId), C = model.themeById.get(br.childId);
    const pp = pos(`t:${br.parentId}`), cp = pos(`t:${br.childId}`);
    if (!pp || !cp) continue;
    const d = dist(pp, cp) || 1;
    const a = { x: pp.x + (cp.x - pp.x) / d * P.r, y: pp.y + (cp.y - pp.y) / d * P.r };
    const e = { x: cp.x - (cp.x - pp.x) / d * C.r, y: cp.y - (cp.y - pp.y) / d * C.r };
    parts.push(`<path d="${stringPath(a, e, 0)}" fill="none" stroke="${safeColor(P.color, '#8B5CF6')}" stroke-width="5" stroke-linecap="round" stroke-opacity="0.55"/>`);
  }
  for (const s of model.strings) {
    const t = model.themeById.get(s.themeId), c = model.codeById.get(s.codeId);
    const tp = pos(`t:${s.themeId}`), cp = pos(`c:${s.codeId}`);
    if (!tp || !cp) continue;
    const d = dist(tp, cp) || 1;
    const a = { x: tp.x + (cp.x - tp.x) / d * t.r, y: tp.y + (cp.y - tp.y) / d * t.r };
    const e = rectEdgeToward(cp, c.w, c.h, tp);
    const L = dist(a, e), rest = restLength(t);
    parts.push(`<path d="${stringPath(a, e, sag(rest, L))}" fill="none" stroke="${safeColor(t.color, '#8B5CF6')}" stroke-width="${Math.max(1, Math.min(2.2, 2.2 * rest / Math.max(L, 1))).toFixed(2)}" stroke-linecap="round" stroke-opacity="0.7"/>`);
  }
  // Bubbles.
  for (const t of model.themesByDepth) {
    const p = pos(`t:${t.id}`);
    if (!p) continue;
    const color = safeColor(t.color, '#8B5CF6');
    const { ink, fill } = bubblePaint(color);
    const fs = t.depth ? 13 : 15;
    const per = Math.max(6, Math.floor((t.r * 1.5) / (fs * 0.56)));
    const lines = wrap(t.name, per, 3);
    const meta = counts ? `${t.codeIds.length} code${t.codeIds.length === 1 ? '' : 's'} · ${t.passages || 0} passage${t.passages === 1 ? '' : 's'}` : '';
    const total = lines.length * fs * 1.2 + (meta ? 16 : 0) + (t.note ? 15 : 0);
    let ty = p.y - total / 2 + fs * 0.95;
    parts.push(`<g><circle cx="${p.x}" cy="${p.y + 4}" r="${t.r}" fill="#000" fill-opacity="0.08"/>`
      + `<circle cx="${p.x}" cy="${p.y}" r="${t.r}" fill="url(#${grad(fill)})" stroke="${color}" stroke-width="1.5"/>`);
    for (const l of lines) { parts.push(`<text x="${p.x}" y="${ty.toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${fs}" font-weight="650" fill="${ink}">${x(l)}</text>`); ty += fs * 1.2; }
    // Small lines fit the bubble (a subtheme's bubble is small): never wider than about its width.
    const fit = (text, size) => Math.max(7, Math.min(size, (t.r * 1.8) / (text.length * 0.52)));
    if (meta) { parts.push(`<text x="${p.x}" y="${(ty + 2).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${fit(meta, 11).toFixed(1)}" fill="${ink}" fill-opacity="0.8">${x(meta)}</text>`); ty += 15; }
    if (t.note) parts.push(`<text x="${p.x}" y="${(ty + 2).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${fit(`(${t.note})`, 10.5).toFixed(1)}" font-style="italic" fill="${ink}" fill-opacity="0.8">${x(`(${t.note})`)}</text>`);
    parts.push('</g>');
  }
  // Chips.
  for (const c of model.codes) {
    const p = c.onMap && pos(`c:${c.id}`);
    if (!p) continue;
    const left = p.x - c.w / 2, top = p.y - c.h / 2;
    const room = Math.max(3, Math.floor((c.w - 26 - (counts && c.count ? 24 : 12)) / 6.4));
    const name = c.name.length > room ? `${c.name.slice(0, room - 1)}…` : c.name;
    parts.push(`<g><rect x="${left}" y="${top}" width="${c.w}" height="${c.h}" rx="${c.h / 2}" fill="#ffffff" stroke="#D4DDD5"/>`
      + `<circle cx="${left + 15}" cy="${p.y}" r="4.5" fill="${safeColor(c.color)}"/>`
      + `<text x="${left + 26}" y="${p.y + 4.5}" font-family="${FONT}" font-size="12.5" fill="#1E2B1F">${x(name)}</text>`
      + (counts && c.count ? `<text x="${left + c.w - 11}" y="${p.y + 4}" text-anchor="end" font-family="${FONT}" font-size="10.5" fill="#8A9A8C">${c.count}</text>` : '')
      + '</g>');
  }
  const defs = [...grads].map(([color, id]) => `<radialGradient id="${id}" cx="35%" cy="30%" r="80%"><stop offset="0" stop-color="#ffffff" stop-opacity="0.35"/><stop offset="0.3" stop-color="${color}"/><stop offset="1" stop-color="${color}"/></radialGradient>`).join('');
  const bg = background === 'transparent' ? '' : `<rect x="${vx}" y="${vy}" width="${width}" height="${height}" fill="#ffffff"/>`;
  const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${vx} ${vy} ${width} ${height}"><title>${x(title)}</title>${desc ? `<desc>${x(desc)}</desc>` : ''}<defs>${defs}</defs>${bg}${parts.join('')}</svg>`;
  return { svg, width, height };
}

/** Draw an SVG string to a PNG blob, at `scale` (reduced to stay within browser limits). */
export async function svgToPng(svg, width, height, scale = 2) {
  let s = scale;
  while ((width * s > MAX_SIDE || height * s > MAX_SIDE || width * height * s * s > MAX_PIXELS) && s > 0.1) s *= 0.8;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('The image couldn’t be drawn.')); img.src = url; });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * s));
    canvas.height = Math.max(1, Math.round(height * s));
    const ctx = canvas.getContext('2d');
    ctx.scale(s, s);
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The image was too big to save.'))), 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}

/** The "Save the map as an image" dialog. */
export function exportMapImage({ state, model, lay, project, toast, view = null, folded = null, returnFocus = null }) {
  const anyFolded = !!folded?.collapsed?.size;
  const modal = document.getElementById('modal-content');
  modal.innerHTML = `
    <div class="modal-header"><h2>Save the map as an image</h2><button class="modal-close" id="tm-img-close">&times;</button></div>
    <div class="modal-body tm-img-dialog">
      <fieldset><legend>Format</legend>
        <label><input type="radio" name="tm-img-format" value="svg" checked> SVG <span>sharp at any size; best for Word, PowerPoint and print</span></label>
        <label><input type="radio" name="tm-img-format" value="png"> PNG <span>a picture, twice screen resolution</span></label>
      </fieldset>
      <fieldset><legend>Background</legend>
        <label><input type="radio" name="tm-img-bg" value="white" checked> White</label>
        <label><input type="radio" name="tm-img-bg" value="transparent"> Transparent</label>
      </fieldset>
      <label class="tm-img-check"><input type="checkbox" id="tm-img-counts" checked> Show passage counts</label>
      ${view ? '<label class="tm-img-check"><input type="checkbox" id="tm-img-view"> Only what’s on screen now</label>' : ''}
      ${anyFolded ? `<fieldset><legend>Collapsed themes</legend>
        <label><input type="radio" name="tm-img-fold" value="open" checked> Show everything <span>as if no theme were collapsed</span></label>
        <label><input type="radio" name="tm-img-fold" value="folded"> As on my map <span>${folded.collapsed.size} collapsed: what they hold isn’t shown (each says so)</span></label>
      </fieldset>` : ''}
    </div>
    <div class="modal-footer"><button class="btn btn-secondary" id="tm-img-cancel">Cancel</button><button class="btn btn-primary" id="tm-img-save">Save image</button></div>`;
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    state.set('ui.modal', null, { trackDirty: false });
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  };
  state.set('ui.modal', 'themagic-image', { trackDirty: false });
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => modal.querySelector('input[name="tm-img-format"]:checked')?.focus(), 0);
  modal.querySelector('#tm-img-close').addEventListener('click', close);
  modal.querySelector('#tm-img-cancel').addEventListener('click', close);
  modal.querySelector('#tm-img-save').addEventListener('click', async () => {
    const format = modal.querySelector('input[name="tm-img-format"]:checked').value;
    const background = modal.querySelector('input[name="tm-img-bg"]:checked').value;
    const counts = modal.querySelector('#tm-img-counts').checked;
    const area = modal.querySelector('#tm-img-view')?.checked ? view : null;
    const pos = (key) => (key.startsWith('t:') ? lay.themes.get(key.slice(2)) : lay.codes.get(key.slice(2))) || null;
    const name = `${safeName(project?.name)} thematic map`;
    const asFolded = anyFolded && modal.querySelector('input[name="tm-img-fold"]:checked')?.value === 'folded';
    const { svg, width, height } = mapToSvg(asFolded ? foldModel(model, folded) : model, pos, {
      area, background, counts, title: `${project?.name || 'Project'}: thematic map`,
      desc: asFolded ? `${folded.collapsed.size} theme${folded.collapsed.size === 1 ? ' is' : 's are'} shown collapsed; what they hold isn’t drawn.` : '',
    });
    close();
    try {
      if (format === 'svg') downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${name}.svg`);
      else downloadBlob(await svgToPng(svg, width, height, 2), `${name}.png`);
      toast?.(`Saved ${name}.${format}`);
    } catch (e) {
      toast?.(e.message || 'The image couldn’t be saved.');
    }
  });
}
