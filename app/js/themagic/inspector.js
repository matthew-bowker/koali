/**
 * The inspector drawer: everything about the theme or code you clicked, and
 * the way to change it without dragging (name, definition, colour, parent,
 * which themes a code is in), plus its coded passages to read while you
 * decide. Clicking a passage opens it in the Workspace.
 */
import { escapeHtml, escapeAttr, safeColor } from '../utils/html-safety.js';
import { THEME_COLORS } from '../models/theme.js';
import { CODE_COLORS } from '../models/codebook.js';
import { familyOf, pathName } from './model.js';

const MAX_PASSAGES = 120;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function createInspector(root, { state, actions, readOnly, hold, movedBy }) {
  let current = null; // { kind, id }
  let model = null;
  let release = null;
  let arriving = false; // show() of another item while focus is in here: focus goes to the panel
  let lastPress = null; // { cls, t }: the kind of button just pressed here (Enter on each × in turn)
  root.tabIndex = -1;
  root.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) lastPress = { cls: b.classList[0] || '', t: performance.now() }; }, true);

  // A control is known again after a redraw by its kind and data (a passage by its ids, a swatch by its colour…).
  const FOCUSABLE = 'button, input, textarea, select';
  const sigOf = (el) => `${el.tagName}|${el.classList[0] || ''}|${JSON.stringify({ ...el.dataset })}`;

  root.addEventListener('focusin', (e) => { if (e.target.matches('input, textarea, select') && !release) release = hold(); });
  root.addEventListener('focusout', (e) => {
    if (!e.target.matches('input, textarea, select')) return;
    setTimeout(() => { if (!root.contains(document.activeElement) || !document.activeElement.matches('input, textarea, select')) { release?.(); release = null; } }, 0);
  });

  function passagesHtml(codeIds) {
    const codings = state.get('codings') || {};
    const titles = new Map((state.get('sources.manifest') || []).map(s => [s.id, s.title]));
    const want = new Set(codeIds);
    const byCode = new Map(codeIds.map(c => [c, []]));
    let total = 0;
    for (const [sourceId, coding] of Object.entries(codings)) {
      for (const seg of coding?.segments || []) if (want.has(seg.codeId)) { byCode.get(seg.codeId).push({ seg, sourceId }); total++; }
    }
    if (!total) return '<p class="tm-insp-empty">No coded passages yet.</p>';
    let shown = 0;
    const groups = [];
    for (const [codeId, list] of byCode) {
      if (!list.length || shown >= MAX_PASSAGES) continue;
      const c = model.codeById.get(codeId);
      const items = list.slice(0, Math.max(0, MAX_PASSAGES - shown)).map(({ seg, sourceId }) => {
        shown++;
        const text = String(seg.text || '').replace(/\s+/g, ' ').trim();
        return `<button type="button" class="tm-passage" data-source-id="${escapeAttr(sourceId)}" data-segment-id="${escapeAttr(seg.id)}" data-code-id="${escapeAttr(codeId)}">
          <span class="tm-passage-text">${escapeHtml(text.length > 220 ? `${text.slice(0, 220)}…` : text)}</span>
          <span class="tm-passage-doc">${escapeHtml(titles.get(sourceId) || 'Document')}</span></button>`;
      }).join('');
      groups.push(`<div class="tm-passage-group"><div class="tm-passage-code"><span class="tm-chip-dot" style="background:${safeColor(c?.color)}"></span>${escapeHtml(c?.name || '')} <span>${list.length}</span></div>${items}</div>`);
    }
    return `${groups.join('')}${total > shown ? `<p class="tm-insp-empty">${total - shown} more not shown.</p>` : ''}`;
  }

  const swatches = (palette, color) => {
    const c = safeColor(color, palette[0]);
    const list = palette.includes(c) ? palette : [...palette, c];
    return `<div class="tm-insp-swatches" role="radiogroup" aria-label="Colour">${list.map(x => `<button type="button" class="color-swatch${x === c ? ' selected' : ''}" data-color="${x}" style="background:${x}" role="radio" aria-checked="${x === c}" aria-label="Colour ${x}"></button>`).join('')}</div>`;
  };

  /** Several things selected: what they are, and what can be done with them all (tappable: the way in on a tablet). */
  function groupHtml() {
    const g = actions.group();
    const ro = readOnly();
    const n = g.codes.length;
    const btn = (act, label) => `<button type="button" class="btn btn-small tm-insp-act" data-group-act="${act}">${escapeHtml(label)}</button>`;
    const acts = [];
    if (!ro && n) {
      acts.push(btn('add', `Add ${n === 1 ? 'the code' : `the ${n} codes`} to a theme…`));
      if (g.tied) acts.push(btn('move', `Move ${n === 1 ? 'it' : 'them'} to a theme…`));
      acts.push(btn('new-theme', `Make a theme from ${n === 1 ? 'it' : 'them'}`));
      if (g.loose) acts.push(btn('off', `Take ${g.loose === 1 ? 'the loose code' : `${g.loose} loose codes`} off the map`));
    }
    if (g.themes.length) {
      const open = g.themes.length - actions.collapsedCount();
      acts.push(btn('collapse', open ? `Collapse ${open === 1 ? 'the theme' : `${open} themes`} on my map` : `Expand ${g.themes.length === 1 ? 'the theme' : `the ${g.themes.length} themes`}`));
    }
    acts.push(btn('clear', 'Clear selection'));
    return `
      <div class="tm-insp-head tm-insp-group">
        <span class="tm-insp-title">${escapeHtml(g.summary)} selected</span>
        <button type="button" class="tm-insp-close" aria-label="Close">×</button>
      </div>
      <div class="tm-insp-body">
        <div class="tm-insp-acts">${acts.join('')}</div>
        ${n ? `<label class="tm-insp-label">Codes <span>${n}</span></label><div class="tm-insp-chips">${g.codes.map(c => `<button type="button" class="tm-insp-link" data-inspect-code="${escapeAttr(c.id)}"><span class="tm-chip-dot" style="background:${safeColor(c.color)}"></span>${escapeHtml(c.name)}</button>`).join('')}</div>` : ''}
        ${g.themes.length ? `<label class="tm-insp-label">Themes <span>${g.themes.length}</span></label><div class="tm-insp-chips">${g.themes.map(t => `<button type="button" class="tm-insp-link tm-insp-sub" data-inspect-theme="${escapeAttr(t.id)}" style="--c:${safeColor(t.color)}">${escapeHtml(pathName(model, t.id))}</button>`).join('')}</div>` : ''}
        <p class="tm-insp-empty">Shift-click or ⌘/Ctrl-click to add or take away; Shift-drag round things to add more.</p>
      </div>`;
  }

  function render() {
    if (!current || !model) { root.classList.add('hidden'); return; }
    // Which control had focus, so it can have it back after the redraw.
    const ae = root.contains(document.activeElement) ? document.activeElement : null;
    const focusSig = ae && ae !== root ? sigOf(ae) : null;
    const focusIdx = ae ? [...root.querySelectorAll(FOCUSABLE)].indexOf(ae) : -1;
    const moving = arriving;
    arriving = false;
    const ro = readOnly();
    const dis = ro ? 'disabled' : '';
    const moved = movedBy(current.kind, current.id);
    if (current.kind === 'group') {
      root.innerHTML = groupHtml();
    } else if (current.kind === 'theme') {
      const t = model.themeById.get(current.id);
      if (!t) { close(); return; }
      const family = new Set(familyOf(model, t.id));
      const parents = model.themes.filter(x => !family.has(x.id));
      root.innerHTML = `
        <div class="tm-insp-head" style="--c:${safeColor(t.color)}">
          <span class="tm-insp-swatch"></span>
          <input class="tm-insp-name" value="${escapeAttr(t.name)}" aria-label="Theme name" ${dis} />
          <button type="button" class="tm-insp-close" aria-label="Close">×</button>
        </div>
        <div class="tm-insp-body">
          ${t.parentId ? `<p class="tm-insp-path">${escapeHtml(pathName(model, t.id))}</p>` : ''}
          ${t.codeIds.length || t.childIds.length || actions.isCollapsed(t.id) ? `<button type="button" class="btn btn-small tm-insp-fold">${actions.isCollapsed(t.id) ? 'Expand on my map' : 'Collapse on my map'}</button>` : ''}
          <label class="tm-insp-label">Definition</label>
          <textarea class="tm-insp-desc" rows="3" placeholder="What this theme is about, and what belongs in it…" ${dis}>${escapeHtml(t.description)}</textarea>
          <label class="tm-insp-label">Colour</label>
          ${swatches(THEME_COLORS, t.color)}
          <label class="tm-insp-label" for="tm-insp-parent">Part of</label>
          <select id="tm-insp-parent" class="tm-insp-parent" ${dis}>
            <option value="">— none (a top-level theme) —</option>
            ${parents.map(p => `<option value="${escapeAttr(p.id)}"${p.id === t.parentId ? ' selected' : ''}>${escapeHtml(pathName(model, p.id))}</option>`).join('')}
          </select>
          <label class="tm-insp-label">Codes <span>${t.codeIds.length}</span></label>
          <div class="tm-insp-chips">${t.codeIds.map(cid => { const c = model.codeById.get(cid); return `<span class="tm-insp-chip"><button type="button" class="tm-insp-link" data-inspect-code="${escapeAttr(cid)}"><span class="tm-chip-dot" style="background:${safeColor(c?.color)}"></span>${escapeHtml(c?.name || '')}</button>${ro ? '' : `<button type="button" class="tm-insp-x" data-untie="${escapeAttr(cid)}" aria-label="Take ${escapeAttr(c?.name || '')} out of this theme">×</button>`}</span>`; }).join('') || '<span class="tm-insp-empty">No codes yet: drop some on the bubble.</span>'}</div>
          ${t.childIds.length ? `<label class="tm-insp-label">Subthemes</label><div class="tm-insp-chips">${t.childIds.map(id => `<button type="button" class="tm-insp-link tm-insp-sub" data-inspect-theme="${escapeAttr(id)}" style="--c:${safeColor(model.themeById.get(id)?.color)}">${escapeHtml(model.themeById.get(id)?.name || '')}</button>`).join('')}</div>` : ''}
          <label class="tm-insp-label">Passages${t.childIds.length ? ' (incl. subthemes)' : ''} <span>${t.passages || 0}</span></label>
          <div class="tm-insp-passages">${passagesHtml(t.allCodeIds)}</div>
          ${moved ? `<p class="tm-insp-moved">Moved on the map by ${escapeHtml(moved)}</p>` : ''}
        </div>`;
    } else {
      const c = model.codeById.get(current.id);
      if (!c) { close(); return; }
      root.innerHTML = `
        <div class="tm-insp-head tm-insp-code" style="--c:${safeColor(c.color)}">
          <span class="tm-insp-swatch"></span>
          <input class="tm-insp-name" value="${escapeAttr(c.name)}" aria-label="Code name" ${dis} />
          <button type="button" class="tm-insp-close" aria-label="Close">×</button>
        </div>
        <div class="tm-insp-body">
          <label class="tm-insp-label">Description</label>
          <textarea class="tm-insp-desc" rows="3" placeholder="Describe this code…" ${dis}>${escapeHtml(c.description)}</textarea>
          <label class="tm-insp-label">Colour</label>
          ${swatches(CODE_COLORS, c.color)}
          <label class="tm-insp-label">In themes <span>${c.themeIds.length}</span></label>
          <div class="tm-insp-chips">${c.themeIds.map(tid => { const t = model.themeById.get(tid); return `<span class="tm-insp-chip"><button type="button" class="tm-insp-link tm-insp-sub" data-inspect-theme="${escapeAttr(tid)}" style="--c:${safeColor(t?.color)}">${escapeHtml(pathName(model, tid))}</button>${ro ? '' : `<button type="button" class="tm-insp-x" data-untie-theme="${escapeAttr(tid)}" aria-label="Take it out of ${escapeAttr(t?.name || '')}">×</button>`}</span>`; }).join('') || '<span class="tm-insp-empty">Not in a theme yet.</span>'}</div>
          ${ro ? '' : '<button type="button" class="btn btn-small tm-insp-add">Add to a theme…</button>'}
          <label class="tm-insp-label">Passages <span>${c.count || 0}</span></label>
          <div class="tm-insp-passages">${passagesHtml([c.id])}</div>
          ${moved ? `<p class="tm-insp-moved">Moved on the map by ${escapeHtml(moved)}</p>` : ''}
        </div>`;
    }
    root.classList.remove('hidden');
    wire();
    if (ae) {
      const all = [...root.querySelectorAll(FOCUSABLE)].filter(el => !el.disabled);
      // The same control if it's still here; else a button in its place; else the panel itself (after following
      // a link, or when the panel had focus). Never a text field: focusing one holds teammates' changes back.
      const same = focusSig && all.find(el => sigOf(el) === focusSig);
      // The control went because you pressed it (an × taking a code out): the next one of its kind. If it went
      // for any other reason (a teammate's change), the panel: a neighbour might do something you didn't mean.
      const kind = focusSig ? focusSig.split('|')[1] : null;
      const own = kind && lastPress && lastPress.cls === kind && performance.now() - lastPress.t < 3000;
      const near = own && focusIdx >= 0 && all.slice(Math.min(focusIdx, all.length - 1)).concat(all.slice(0, focusIdx).reverse()).find(el => el.tagName === 'BUTTON' && el.classList[0] === kind);
      const back = moving || ae === root ? root : same || near || root;
      back.focus({ preventScroll: true });
    }
  }

  function wire() {
    const { kind, id } = current;
    root.querySelector('.tm-insp-close').addEventListener('click', close);
    if (kind === 'group') {
      root.querySelectorAll('[data-group-act]').forEach(b => b.addEventListener('click', () => actions.groupAction(b.dataset.groupAct, b)));
      root.querySelectorAll('[data-inspect-code]').forEach(b => b.addEventListener('click', () => show('code', b.dataset.inspectCode)));
      root.querySelectorAll('[data-inspect-theme]').forEach(b => b.addEventListener('click', () => show('theme', b.dataset.inspectTheme)));
      return;
    }
    const name = root.querySelector('.tm-insp-name');
    const commitName = () => { const v = name.value.trim(); if (v && v !== (kind === 'theme' ? model.themeById.get(id)?.name : model.codeById.get(id)?.name)) actions.rename(kind, id, v); };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); name.blur(); } if (e.key === 'Escape') { e.preventDefault(); close(); } });
    name.addEventListener('change', commitName);
    const desc = root.querySelector('.tm-insp-desc');
    desc.addEventListener('change', () => actions.describe(kind, id, desc.value.trim()));
    root.querySelectorAll('.tm-insp-swatches .color-swatch').forEach(b => b.addEventListener('click', () => { if (!readOnly()) actions.recolour(kind, id, b.dataset.color); }));
    // Arrow keys on a closed select fire "change" on some systems: commit on a pick, Enter or leaving it.
    const sel = root.querySelector('.tm-insp-parent');
    if (sel) {
      let viaKeys = false;
      const commit = () => { viaKeys = false; const v = sel.value || null; if (v !== (model.themeById.get(id)?.parentId || null) && actions.setParent(id, v) === false) render(); }; // refused: show the real parent again
      sel.addEventListener('keydown', (e) => { if (e.key.startsWith('Arrow')) viaKeys = true; if (e.key === 'Enter') { e.preventDefault(); commit(); } });
      sel.addEventListener('change', () => { if (!viaKeys) commit(); });
      sel.addEventListener('blur', () => { if (viaKeys) commit(); });
    }
    root.querySelectorAll('[data-untie]').forEach(b => b.addEventListener('click', () => actions.untie(id, b.dataset.untie)));
    root.querySelectorAll('[data-untie-theme]').forEach(b => b.addEventListener('click', () => actions.untie(b.dataset.untieTheme, id)));
    root.querySelectorAll('[data-inspect-code]').forEach(b => b.addEventListener('click', () => show('code', b.dataset.inspectCode)));
    root.querySelectorAll('[data-inspect-theme]').forEach(b => b.addEventListener('click', () => show('theme', b.dataset.inspectTheme)));
    root.querySelector('.tm-insp-add')?.addEventListener('click', (e) => actions.pickTheme(id, e.currentTarget));
    root.querySelector('.tm-insp-fold')?.addEventListener('click', () => actions.toggleCollapse(id));
    root.querySelectorAll('.tm-passage').forEach(b => b.addEventListener('click', () => actions.openPassage(b.dataset)));
  }

  function show(kind, id) {
    arriving = root.contains(document.activeElement) && (current?.kind !== kind || current?.id !== id);
    current = { kind, id };
    render();
    actions.focusItem?.(kind, id);
  }
  function close() {
    release?.(); release = null;
    const was = current;
    const hadFocus = root.contains(document.activeElement);
    current = null;
    root.classList.add('hidden');
    root.innerHTML = '';
    actions.closed?.();
    if (hadFocus) actions.focusBack?.(was); // not to the page: back to what it was about on the map (or the map)
  }

  function showGroup() {
    arriving = root.contains(document.activeElement) && current?.kind !== 'group';
    current = { kind: 'group', id: null };
    render();
  }

  return {
    show,
    showGroup,
    close,
    get current() { return current; },
    /** The map changed: redraw, unless something is being typed here. */
    update(m) {
      model = m;
      if (!current) return;
      if (root.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return;
      render();
    },
    describeCounts: (t) => `${plural(t.codeIds.length, 'code', 'codes')}`,
  };
}
