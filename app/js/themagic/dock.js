/**
 * The code dock: every code, split into "Not on the map" and "On the map",
 * with search and multi-select. Codes are dragged from here onto the map (the
 * drag itself is run by index.js).
 */
import { escapeHtml, escapeAttr, safeColor } from '../utils/html-safety.js';
import { swallowNextClick } from './menus.js';

export function createDock(root, { onDragStart, onActivate, onContext }) {
  root.innerHTML = `
    <div class="tm-dock-head">
      <input type="search" class="search-input tm-dock-search" placeholder="Find a code…" aria-label="Find a code" />
    </div>
    <div class="tm-dock-body" role="listbox" aria-multiselectable="true" aria-label="Codes"></div>
    <p class="tm-dock-tip">Drag codes onto the map. Shift- or ⌘-click to pick several.</p>`;
  const search = root.querySelector('.tm-dock-search');
  const body = root.querySelector('.tm-dock-body');
  const selected = new Set();
  let model = null;
  let insideOf = () => null; // code id → the collapsed theme it's folded into on the map, if any
  let lastClicked = null;
  let current = null; // the row that's in the Tab order (one stop for the whole list)
  let touchPress = null; // { menu } while a finger is down on a row
  const closed = new Set();

  function render() {
    if (!model) return;
    // Keep keyboard focus on the same row or heading across a redraw (teammates' changes redraw the list).
    const ae = body.contains(document.activeElement) ? document.activeElement : null;
    const focusedId = ae?.closest('.tm-dock-row')?.dataset.codeId || null;
    const focusedSection = ae?.closest('.tm-dock-section')?.dataset.section || null;
    const q = search.value.trim().toLowerCase();
    const rows = model.dock.map(d => ({ ...d, c: model.codeById.get(d.id) })).filter(r => r.c && (!q || r.c.name.toLowerCase().includes(q)));
    const off = rows.filter(r => !r.c.onMap), on = rows.filter(r => r.c.onMap);
    const row = (r) => {
      const dots = r.c.themeIds.slice(0, 4).map(t => `<span class="tm-dock-tdot" style="background:${safeColor(model.themeById.get(t)?.color, '#8B5CF6')}" title="${escapeAttr(model.themeById.get(t)?.name || '')}"></span>`).join('');
      const folded = r.c.onMap ? insideOf(r.c.id) : null;
      return `<div class="tm-dock-row${selected.has(r.c.id) ? ' selected' : ''}" role="option" aria-selected="${selected.has(r.c.id)}" tabindex="-1" data-code-id="${escapeAttr(r.c.id)}" style="--d:${q ? 0 : r.depth}"${folded ? ` aria-description="inside the collapsed theme ${escapeAttr(folded)}"` : ''}>
        <span class="tm-chip-dot" style="background:${safeColor(r.c.color)}"></span>
        <span class="tm-dock-name">${escapeHtml(r.c.name)}${folded ? `<span class="tm-dock-inside">in ${escapeHtml(folded)}</span>` : ''}</span>
        <span class="tm-dock-tdots">${dots}</span>
        <span class="tm-dock-count">${r.c.count || ''}</span>
      </div>`;
    };
    const section = (key, title, list, empty) => `
      <button type="button" class="tm-dock-section${closed.has(key) ? ' closed' : ''}" data-section="${key}" aria-expanded="${!closed.has(key)}">${title} <span>${list.length}</span></button>
      <div class="tm-dock-list${closed.has(key) ? ' hidden' : ''}">${list.length ? list.map(row).join('') : `<div class="tm-dock-empty">${empty}</div>`}</div>`;
    body.innerHTML = section('off', 'Not on the map', off, q ? 'No matches.' : model.dock.length ? 'Every code is on the map.' : 'No codes yet. Make codes in the Workspace, then sort them here.')
      + section('on', 'On the map', on, q ? 'No matches.' : 'Nothing yet.');
    // One Tab stop for the list, always on a row you can see (a closed section's rows can't take it).
    const rowsNow = shownRows();
    const stop = rowsNow.find(r => r.dataset.codeId === (focusedId || current)) || rowsNow[0];
    if (stop) stop.tabIndex = 0;
    if (focusedId && stop?.dataset.codeId === focusedId) stop.focus({ preventScroll: true });
    else if (focusedSection) body.querySelector(`.tm-dock-section[data-section="${focusedSection}"]`)?.focus({ preventScroll: true });
    else if (focusedId) {
      // The focused code moved into a closed section (or out of the search): its section's heading, or the list.
      const row = [...body.querySelectorAll('.tm-dock-row')].find(r => r.dataset.codeId === focusedId);
      const heading = row?.closest('.tm-dock-list')?.previousElementSibling;
      (heading?.classList.contains('tm-dock-section') ? heading : stop || search).focus({ preventScroll: true });
    }
  }
  const shownRows = () => [...body.querySelectorAll('.tm-dock-list:not(.hidden) .tm-dock-row')];

  search.addEventListener('input', render);
  body.addEventListener('click', (e) => {
    const sec = e.target.closest('.tm-dock-section');
    if (sec) { const k = sec.dataset.section; if (closed.has(k)) closed.delete(k); else closed.add(k); render(); return; }
    const r = e.target.closest('.tm-dock-row');
    if (!r) return;
    const id = r.dataset.codeId;
    if (e.shiftKey && lastClicked) {
      const ids = shownRows().map(x => x.dataset.codeId);
      const a = ids.indexOf(lastClicked), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(x);
    } else if (e.metaKey || e.ctrlKey) {
      if (selected.has(id)) selected.delete(id); else selected.add(id);
    } else {
      selected.clear(); selected.add(id);
      onActivate?.(id);
    }
    lastClicked = id;
    render();
  });
  body.addEventListener('focusin', (e) => {
    const r = e.target.closest('.tm-dock-row');
    if (!r) return;
    current = r.dataset.codeId;
    for (const x of body.querySelectorAll('.tm-dock-row')) x.tabIndex = x === r ? 0 : -1;
  });
  body.addEventListener('keydown', (e) => {
    const r = e.target.closest('.tm-dock-row');
    if (!r) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onActivate?.(r.dataset.codeId, { keyboard: true }); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = shownRows();
      rows[rows.indexOf(r) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
  });
  body.addEventListener('contextmenu', (e) => {
    const r = e.target.closest('.tm-dock-row');
    if (!r) return;
    e.preventDefault();
    // A long touch: the menu opens when the finger lifts (if it hasn't slid on into a drag), as on the map.
    if (touchPress) { touchPress.menu = { clientX: e.clientX, clientY: e.clientY }; return; }
    onContext?.(r.dataset.codeId, e);
  });
  // Drag: past 4px a press becomes a drag of the row (or of everything picked).
  // With a finger, the list scrolls instead unless you hold the row for a moment first.
  body.addEventListener('pointerdown', (e) => {
    const r = e.target.closest('.tm-dock-row');
    if (!r || (e.button !== undefined && e.button !== 0) || e.shiftKey || e.metaKey || e.ctrlKey) return;
    const sx = e.clientX, sy = e.clientY, pid = e.pointerId;
    const touch = e.pointerType === 'touch';
    const mine = { menu: null };
    if (touch) touchPress = mine;
    let armed = !touch;
    const timer = touch ? setTimeout(() => { armed = true; r.classList.add('tm-dock-armed'); }, 380) : null;
    // Our own long-touch timer too (iOS sends no menu event): the menu then opens when the finger lifts.
    const menuTimer = touch ? setTimeout(() => { if (!mine.menu) mine.menu = { clientX: sx, clientY: sy }; }, 500) : null;
    const move = (ev) => {
      if (pid != null && ev.pointerId != null && ev.pointerId !== pid) return;
      if (ev.pointerType === 'mouse' && ev.buttons === 0) { cleanup(); return; } // the button was let go where we couldn't see
      const d = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (!armed) { if (d > 8) cleanup(); return; } // a finger moving straight away is scrolling
      if (d < (mine.menu ? 12 : 4)) return;
      mine.menu = null; // sliding on: a drag, no menu
      cleanup();
      const id = r.dataset.codeId;
      const ids = selected.has(id) ? [...selected] : [id];
      onDragStart(ids, ev);
    };
    const up = (ev) => {
      if (pid != null && ev?.pointerId != null && ev.pointerId !== pid) return;
      const menu = mine.menu;
      cleanup();
      if (menu) { swallowNextClick(ev?.clientX ?? menu.clientX, ev?.clientY ?? menu.clientY); onContext?.(r.dataset.codeId, menu); }
    };
    const cleanup = () => {
      if (touchPress === mine) touchPress = null;
      clearTimeout(timer); clearTimeout(menuTimer);
      r.classList.remove('tm-dock-armed');
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', cleanup, true);
      window.removeEventListener('blur', cleanup);
      document.removeEventListener('visibilitychange', cleanup);
    };
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cleanup, true);
    window.addEventListener('blur', cleanup); // leaving the window before the drag starts
    document.addEventListener('visibilitychange', cleanup);
  });

  return {
    update(m, opts = {}) { model = m; if (opts.insideOf) insideOf = opts.insideOf; for (const id of [...selected]) if (!m.codeById.has(id)) selected.delete(id); render(); },
    clearSelection() { selected.clear(); render(); },
    focusSearch() { search.focus(); search.select(); },
    get query() { return search.value.trim().toLowerCase(); },
    get selected() { return [...selected]; },
  };
}
