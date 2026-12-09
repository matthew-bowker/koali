/**
 * Right-click menus (in the app's shared context menu) and the theme picker
 * used by "Add to theme…", "Move to theme…" and "Make subtheme of…", so
 * nothing on the map needs a drag.
 */
import { escapeHtml, escapeAttr, safeColor } from '../utils/html-safety.js';

/** The one keyboard listener of the open menu (a menu closed by a click mustn't leave one behind). */
let menuKeys = null;
function dropMenuKeys() { if (menuKeys) document.removeEventListener('keydown', menuKeys, true); menuKeys = null; }

/** items: [{ label, run, danger, sep }] at a client point. Focus goes back to `returnFocus` when it closes. */
export function openMenu(items, x, y, { returnFocus = document.activeElement } = {}) {
  const menu = document.getElementById('context-menu');
  if (!menu) return;
  dropMenuKeys();
  menu.innerHTML = items.map((it, i) => (it.sep ? '<div class="context-menu-sep"></div>'
    : `<div class="context-menu-item${it.danger ? ' danger' : ''}" data-i="${i}" role="menuitem" tabindex="-1">${escapeHtml(it.label)}</div>`)).join('');
  menu.setAttribute('role', 'menu');
  menu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 30 * items.length - 16))}px`;
  menu.classList.remove('hidden');
  const close = (restore) => {
    menu.classList.add('hidden');
    dropMenuKeys();
    if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  };
  menu.querySelectorAll('.context-menu-item').forEach(el => el.addEventListener('click', (e) => {
    e.stopPropagation();
    close(true);
    items[Number(el.dataset.i)]?.run?.();
  }, { once: true }));
  menu.querySelector('.context-menu-item')?.focus();
  menuKeys = (e) => {
    if (menu.classList.contains('hidden')) { dropMenuKeys(); return; }
    const all = [...menu.querySelectorAll('.context-menu-item')];
    const i = all.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus(); }
    else if (e.key === 'Enter' && i >= 0) { e.preventDefault(); e.stopPropagation(); all[i].click(); }
  };
  document.addEventListener('keydown', menuKeys, true);
}

/**
 * A long touch opens its menu when the finger lifts, and the browser then sends a click there, which would close
 * the menu straight away (or act on what's under it). Eat that one click: only right after, and only where the
 * finger lifted, so a quick tap on a menu item is never lost (some browsers send no such click).
 */
export function swallowNextClick(x, y, ms = 400) {
  const kill = (e) => {
    if (Math.hypot(e.clientX - x, e.clientY - y) > 14) return;
    e.stopPropagation(); e.preventDefault(); done();
  };
  const done = () => { window.removeEventListener('click', kill, true); clearTimeout(timer); };
  window.addEventListener('click', kill, true);
  const timer = setTimeout(done, ms);
}

let openPicker = null; // finish() of the picker on screen, so a second one closes the first

/**
 * Pick a theme (or, with `noun`, anything else: codes) from a searchable list.
 * @param themes  [{ id, name, path, color, depth }]
 * @returns Promise of an id, or null when cancelled
 */
export function pickTheme({ title, themes, x, y, hold, allowNone = null, returnFocus = document.activeElement, noun = 'theme', nouns = 'themes' }) {
  return new Promise((resolve) => {
    openPicker?.(null);
    const release = hold?.();
    const el = document.createElement('div');
    el.className = 'tm-picker tm-ui';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', title);
    el.innerHTML = `<div class="tm-picker-title">${escapeHtml(title)}</div>
      <input type="search" class="search-input tm-picker-search" placeholder="Find a ${escapeAttr(noun)}…" aria-label="Find a ${escapeAttr(noun)}" />
      <div class="tm-picker-list" role="listbox"></div>`;
    document.body.appendChild(el);
    const list = el.querySelector('.tm-picker-list');
    const search = el.querySelector('.tm-picker-search');
    const render = () => {
      const q = search.value.trim().toLowerCase();
      const rows = themes.filter(t => !q || t.path.toLowerCase().includes(q));
      // "Top level" only while not searching, so Enter after typing a name picks that theme.
      list.innerHTML = (allowNone && !q ? `<button type="button" class="tm-picker-row" data-id="" role="option">${escapeHtml(allowNone)}</button>` : '')
        + (rows.length ? rows.map(t => `<button type="button" class="tm-picker-row" data-id="${escapeAttr(t.id)}" role="option" style="--d:${q ? 0 : t.depth}"><span class="tm-chip-dot" style="background:${safeColor(t.color, '#8B5CF6')}"></span>${escapeHtml(q ? t.path : t.name)}</button>`).join('')
          : `<div class="tm-dock-empty">No ${escapeHtml(nouns)} to choose.</div>`);
    };
    render();
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - r.width - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
    search.focus();
    let finished = false;
    const finish = (v) => {
      if (finished) return;
      finished = true;
      if (openPicker === finish) openPicker = null;
      el.remove();
      document.removeEventListener('pointerdown', outside, true);
      release?.();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      resolve(v);
    };
    openPicker = finish;
    el.addEventListener('focusout', (e) => { if (!el.contains(e.relatedTarget)) setTimeout(() => { if (!el.contains(document.activeElement) && document.hasFocus()) finish(null); }, 0); });
    // Pressing on the picker's own title, padding or "no themes" text mustn't take focus away (and close it).
    el.addEventListener('mousedown', (e) => { if (!e.target.closest('button, input')) e.preventDefault(); });
    const outside = (e) => { if (!el.contains(e.target)) finish(null); };
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    search.addEventListener('input', render);
    el.addEventListener('click', (e) => { const b = e.target.closest('.tm-picker-row'); if (b) finish(b.dataset.id || ''); });
    el.addEventListener('keydown', (e) => {
      const rows = [...list.querySelectorAll('.tm-picker-row')];
      const i = rows.indexOf(document.activeElement);
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); finish(null); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); rows[Math.min(rows.length - 1, i + 1)]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (i <= 0) search.focus(); else rows[i - 1]?.focus(); }
      else if (e.key === 'Enter' && document.activeElement === search) { e.preventDefault(); (search.value.trim() ? rows.find(r => r.dataset.id) : rows[0])?.click(); }
    });
  });
}
