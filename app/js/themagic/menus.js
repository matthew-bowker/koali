/**
 * Right-click menus (in the app's shared context menu) and the theme picker
 * used by "Add to theme…", "Move to theme…" and "Make subtheme of…", so
 * nothing on the map needs a drag.
 */
import { escapeHtml, escapeAttr, safeColor } from '../utils/html-safety.js';

/** items: [{ label, run, danger, sep }] at a client point. */
export function openMenu(items, x, y) {
  const menu = document.getElementById('context-menu');
  if (!menu) return;
  menu.innerHTML = items.map((it, i) => (it.sep ? '<div class="context-menu-sep"></div>'
    : `<div class="context-menu-item${it.danger ? ' danger' : ''}" data-i="${i}" role="menuitem" tabindex="-1">${escapeHtml(it.label)}</div>`)).join('');
  menu.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - 30 * items.length - 16)}px`;
  menu.classList.remove('hidden');
  menu.querySelectorAll('.context-menu-item').forEach(el => el.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.classList.add('hidden');
    items[Number(el.dataset.i)]?.run?.();
  }, { once: true }));
  menu.querySelector('.context-menu-item')?.focus();
  const onKey = (e) => {
    if (menu.classList.contains('hidden')) { document.removeEventListener('keydown', onKey, true); return; }
    const all = [...menu.querySelectorAll('.context-menu-item')];
    const i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); menu.classList.add('hidden'); document.removeEventListener('keydown', onKey, true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length]?.focus(); }
    else if (e.key === 'Enter' && i >= 0) { e.preventDefault(); all[i].click(); document.removeEventListener('keydown', onKey, true); }
  };
  document.addEventListener('keydown', onKey, true);
}

/**
 * Pick a theme from a searchable list.
 * @param themes  [{ id, name, path, color, depth }]
 * @returns Promise of a theme id, or null when cancelled
 */
export function pickTheme({ title, themes, x, y, hold, allowNone = null }) {
  return new Promise((resolve) => {
    document.querySelector('.tm-picker')?.remove();
    const release = hold?.();
    const el = document.createElement('div');
    el.className = 'tm-picker tm-ui';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', title);
    el.innerHTML = `<div class="tm-picker-title">${escapeHtml(title)}</div>
      <input type="search" class="search-input tm-picker-search" placeholder="Find a theme…" aria-label="Find a theme" />
      <div class="tm-picker-list" role="listbox"></div>`;
    document.body.appendChild(el);
    const list = el.querySelector('.tm-picker-list');
    const search = el.querySelector('.tm-picker-search');
    const render = () => {
      const q = search.value.trim().toLowerCase();
      const rows = themes.filter(t => !q || t.path.toLowerCase().includes(q));
      list.innerHTML = (allowNone ? `<button type="button" class="tm-picker-row" data-id="" role="option">${escapeHtml(allowNone)}</button>` : '')
        + (rows.length ? rows.map(t => `<button type="button" class="tm-picker-row" data-id="${escapeAttr(t.id)}" role="option" style="--d:${q ? 0 : t.depth}"><span class="tm-chip-dot" style="background:${safeColor(t.color, '#8B5CF6')}"></span>${escapeHtml(q ? t.path : t.name)}</button>`).join('')
          : '<div class="tm-dock-empty">No themes to choose.</div>');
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
      el.remove();
      document.removeEventListener('pointerdown', outside, true);
      release?.();
      resolve(v);
    };
    const outside = (e) => { if (!el.contains(e.target)) finish(null); };
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    search.addEventListener('input', render);
    el.addEventListener('click', (e) => { const b = e.target.closest('.tm-picker-row'); if (b) finish(b.dataset.id || ''); });
    el.addEventListener('keydown', (e) => {
      const rows = [...list.querySelectorAll('.tm-picker-row')];
      const i = rows.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); rows[Math.min(rows.length - 1, i + 1)]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (i <= 0) search.focus(); else rows[i - 1]?.focus(); }
      else if (e.key === 'Enter' && document.activeElement === search) { e.preventDefault(); rows[0]?.click(); }
    });
  });
}
