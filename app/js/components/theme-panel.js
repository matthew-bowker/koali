import { icon } from '../utils/icons.js';
import { getThemeSegments, getThemesForCode, THEME_COLORS, nextThemeColor, themePath, themesInTreeOrder } from '../models/theme.js';
import { ops, readOnlyStop, active } from '../project/active.js';
import { pickTheme } from '../themagic/menus.js';
import { codesToTree } from '../models/codebook.js';
import { escapeHtml, safeColor, escapeAttr } from '../utils/html-safety.js';
import { openPassage } from '../utils/navigate.js';
import { renderWhenShown } from '../utils/visible.js';

/** Every theme under `id` (any depth), for "can't go inside itself". */
function familyIds(themes, id) {
  const out = new Set([id]);
  let grew = true;
  while (grew) { grew = false; for (const t of themes) if (t.parentId && out.has(t.parentId) && !out.has(t.id)) { out.add(t.id); grew = true; } }
  return out;
}

export function initThemePanel(state, storage) {
  const container = document.getElementById('themes-panel');
  if (!container) return;
  const expandedThemes = new Set();

  function render() {
    const themes = (state.get('themes.themes') || []).filter(t => !t.deleted);
    const codes = (state.get('codebook.codes') || []).filter(c => !c.deleted);
    const codings = state.get('codings') || {};
    const sources = state.get('sources.manifest') || [];
    const sourceMap = {};
    for (const s of sources) sourceMap[s.id] = s;

    container.innerHTML = `
      <div class="themes-toolbar">
        <button id="btn-new-theme" class="btn btn-small btn-primary">+ New Theme</button>
        <button id="btn-open-themagic" class="btn btn-small btn-secondary" title="Build themes on a map">Open in Themagic \u2726</button>
      </div>
      <div class="themes-list">
        ${themes.length === 0 ? '<div class="empty-state" style="height:80px;font-size:13px;">No themes yet. Create a theme to group codes into higher-order patterns.</div>' : ''}
        ${themesInTreeOrder(themes).map(({ theme, depth }) => {
          // A theme's passages include its subthemes' (its own codes are listed on the card).
          const hasSubs = (theme.childIds || []).length > 0;
          const segments = getThemeSegments({ ...theme, codeIds: theme.allCodeIds || theme.codeIds }, codings);
          const themeCodes = codes.filter(c => theme.codeIds.includes(c.id));
          const isExpanded = expandedThemes.has(theme.id);
          const codeMap = {};
          for (const c of codes) if ((theme.allCodeIds || theme.codeIds).includes(c.id)) codeMap[c.id] = c;

          // Group segments by code for expanded view
          let segmentsHTML = '';
          if (isExpanded && segments.length > 0) {
            const groupedByCode = {};
            for (const seg of segments) {
              if (!groupedByCode[seg.codeId]) groupedByCode[seg.codeId] = [];
              groupedByCode[seg.codeId].push(seg);
            }
            segmentsHTML = Object.entries(groupedByCode).map(([codeId, segs]) => {
              const code = codeMap[codeId];
              if (!code) return '';
              return `
                <div class="theme-segment-group" style="border-left-color:${safeColor(code.color)}">
                  <div class="theme-segment-group-header">
                    <span class="code-color" style="background:${safeColor(code.color)}"></span>
                    ${escapeHtml(code.name)} <span class="theme-segment-count">(${segs.length})</span>
                  </div>
                  ${segs.map(seg => {
                    const src = sourceMap[seg.sourceId];
                    const text = (seg.text || '').slice(0, 150) + ((seg.text || '').length > 150 ? '...' : '');
                    return `
                      <div class="theme-segment-item" data-source-id="${escapeAttr(seg.sourceId)}" data-code-id="${escapeAttr(seg.codeId)}" data-segment-id="${escapeAttr(seg.id)}">
                        <div class="theme-segment-text">&ldquo;${escapeHtml(text)}&rdquo;</div>
                        <div class="theme-segment-meta">
                          ${seg.speaker ? `<span class="theme-segment-speaker">${escapeHtml(seg.speaker)}</span> &middot; ` : ''}
                          <span class="theme-segment-source">${escapeHtml(src?.title || 'Unknown source')}</span>
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              `;
            }).join('');
          }

          return `
            <div class="theme-card${isExpanded ? ' expanded' : ''}${depth ? ' theme-card-sub' : ''}" data-theme-id="${escapeAttr(theme.id)}" style="--depth:${depth}">
              <div class="theme-card-header">
                <span class="theme-color-swatch" style="background:${safeColor(theme.color)}"></span>
                <span class="theme-name">${depth ? '<span class="theme-sub-mark" aria-hidden="true">\u21B3</span> ' : ''}${escapeHtml(theme.name)}</span>
                <span class="theme-stats">${themeCodes.length} code${themeCodes.length === 1 ? '' : 's'}${hasSubs ? ` &middot; ${theme.childIds.length} subtheme${theme.childIds.length === 1 ? '' : 's'}` : ''} &middot; ${segments.length} segment${segments.length === 1 ? '' : 's'}${hasSubs ? ' (incl. subthemes)' : ''}</span>
                ${segments.length > 0 ? `<button class="theme-expand-btn" data-theme-id="${escapeAttr(theme.id)}" title="${isExpanded ? 'Collapse' : 'Explore segments'}" aria-label="${isExpanded ? 'Collapse' : 'Explore segments'}">${icon(isExpanded ? 'chevron-up' : 'chevron-down', { size: 14 })}</button>` : ''}
              </div>
              ${theme.description ? `<div class="theme-description">${escapeHtml(theme.description)}</div>` : ''}
              <div class="theme-codes-list">
                ${themeCodes.map(c => `
                  <span class="theme-code-chip" data-code-id="${escapeAttr(c.id)}">
                    <span class="code-color" style="background:${safeColor(c.color)}"></span>
                    ${escapeHtml(c.name)}
                    <span class="theme-code-remove" data-theme-id="${escapeAttr(theme.id)}" data-code-id="${escapeAttr(c.id)}" title="Remove from theme">&times;</span>
                  </span>
                `).join('')}
                <button class="theme-add-code-btn btn btn-small" data-theme-id="${escapeAttr(theme.id)}">+ Add Code</button>
              </div>
              ${isExpanded ? `<div class="theme-segments">${segmentsHTML}</div>` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `;

    // New theme button
    container.querySelector('#btn-new-theme')?.addEventListener('click', () => showThemeDialog());
    container.querySelector('#btn-open-themagic')?.addEventListener('click', () => document.querySelector('.tab-btn[data-tab="themagic"]')?.click());

    // Theme card context menus
    container.querySelectorAll('.theme-card').forEach(card => {
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showThemeContextMenu(e, card.dataset.themeId);
      });
    });

    // Add code buttons
    container.querySelectorAll('.theme-add-code-btn').forEach(btn => {
      btn.addEventListener('click', () => showAddCodeDialog(btn.dataset.themeId, btn));
    });

    // Remove code buttons
    container.querySelectorAll('.theme-code-remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        ops().removeCodesFromTheme(btn.dataset.themeId, [btn.dataset.codeId]);
      });
    });

    // Drag-drop support: allow dropping codes onto theme cards
    container.querySelectorAll('.theme-card').forEach(card => {
      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        card.classList.add('drag-over');
      });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        const codeId = e.dataTransfer.getData('text/plain');
        if (codeId) ops().addCodesToTheme(card.dataset.themeId, [codeId]); // ignored unless it's a real code
      });
    });

    // Expand/collapse buttons
    container.querySelectorAll('.theme-expand-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.themeId;
        if (expandedThemes.has(id)) {
          expandedThemes.delete(id);
        } else {
          expandedThemes.add(id);
        }
        render();
      });
    });

    // Segment click → navigate to source and code
    container.querySelectorAll('.theme-segment-item').forEach(item => {
      item.addEventListener('click', () => openPassage(state, { sourceId: item.dataset.sourceId, codeId: item.dataset.codeId, segmentId: item.dataset.segmentId }));
    });
  }

  function showThemeDialog(existingTheme = null) {
    const codes = (state.get('codebook.codes') || []).filter(c => !c.deleted);
    const isEdit = !!existingTheme;
    const selectedCodeIds = new Set(existingTheme?.codeIds || []);
    // A theme's own colour may be outside the palette (imported): keep it selectable.
    const initialColor = safeColor(existingTheme?.color, null) || nextThemeColor(state.get('themes.themes') || []);
    const palette = THEME_COLORS.includes(initialColor) ? THEME_COLORS : [...THEME_COLORS, initialColor];

    const modal = document.getElementById('modal-content');
    modal.innerHTML = `
      <div class="modal-header">
        <h2>${isEdit ? 'Edit Theme' : 'New Theme'}</h2>
        <button class="modal-close" id="theme-modal-close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label>Theme Name</label>
          <input type="text" id="theme-name-input" value="${escapeHtml(existingTheme?.name || '')}" placeholder="e.g., Systemic Barriers" />
        </div>
        <div class="form-group">
          <label>Description</label>
          <textarea id="theme-desc-input" rows="3" placeholder="Describe the pattern this theme represents...">${escapeHtml(existingTheme?.description || '')}</textarea>
        </div>
        <div class="form-group">
          <label for="theme-parent-input">Part of theme</label>
          <select id="theme-parent-input">
            <option value="">\u2014 none (a top-level theme) \u2014</option>
            ${themesInTreeOrder((state.get('themes.themes') || []).filter(t => !existingTheme || !familyIds(state.get('themes.themes') || [], existingTheme.id).has(t.id)))
              .map(({ theme: t }) => `<option value="${escapeAttr(t.id)}"${t.id === existingTheme?.parentId ? ' selected' : ''}>${escapeHtml(themePath(t, state.get('themes.themes') || []))}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label>Color</label>
          <div class="color-picker-grid" id="theme-color-picker">
            ${palette.map(c => `
              <span class="color-swatch${c === initialColor ? ' selected' : ''}" data-color="${c}" style="background:${c}"></span>
            `).join('')}
          </div>
        </div>
        <div class="form-group">
          <label>Associated Codes</label>
          <div class="theme-code-selector" id="theme-code-selector">
            ${codes.map(c => `
              <label class="theme-code-option">
                <input type="checkbox" value="${escapeAttr(c.id)}" ${selectedCodeIds.has(c.id) ? 'checked' : ''} />
                <span class="code-color" style="background:${safeColor(c.color)}"></span>
                ${escapeHtml(c.name)}
              </label>
            `).join('')}
            ${codes.length === 0 ? '<div style="color:var(--text-muted);font-size:13px;">No codes created yet.</div>' : ''}
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="theme-cancel-btn">Cancel</button>
        <button class="btn btn-primary" id="theme-save-btn">${isEdit ? 'Save Changes' : 'Create Theme'}</button>
      </div>
    `;

    state.set('ui.modal', 'theme-editor', { trackDirty: false });

    let selectedColor = initialColor;

    modal.querySelectorAll('.color-swatch').forEach(sw => {
      sw.addEventListener('click', () => {
        modal.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('selected'));
        sw.classList.add('selected');
        selectedColor = sw.dataset.color;
      });
    });

    modal.querySelector('#theme-modal-close').addEventListener('click', () => {
      state.set('ui.modal', null, { trackDirty: false });
    });

    modal.querySelector('#theme-cancel-btn').addEventListener('click', () => {
      state.set('ui.modal', null, { trackDirty: false });
    });

    modal.querySelector('#theme-save-btn').addEventListener('click', () => {
      const name = modal.querySelector('#theme-name-input').value.trim();
      if (!name) { alert('Please enter a theme name.'); return; }
      if (readOnlyStop()) return; // keep the dialog open so nothing typed is lost
      const description = modal.querySelector('#theme-desc-input').value.trim();
      const checkedCodes = [...modal.querySelectorAll('#theme-code-selector input:checked')].map(cb => cb.value);
      const parentId = modal.querySelector('#theme-parent-input').value || null;

      if (isEdit) ops().updateTheme(existingTheme.id, { name, description, color: selectedColor, codeIds: checkedCodes, parentId });
      else ops().createTheme({ name, description, color: selectedColor, codeIds: checkedCodes, parentId });

      state.set('ui.modal', null, { trackDirty: false });
    });
  }

  /** Pick a code to add from a searchable list of the codes not in the theme yet (in codebook order). */
  async function showAddCodeDialog(themeId, anchor) {
    const theme = (state.get('themes.themes') || []).find(t => t.id === themeId);
    if (!theme) return;
    const choices = [];
    const walk = (nodes, depth, path) => {
      for (const n of nodes) {
        const p = path ? `${path} \u203A ${n.name}` : n.name;
        if (!theme.codeIds.includes(n.id)) choices.push({ id: n.id, name: n.name, path: p, color: n.color, depth });
        walk(n.childNodes, depth + 1, p);
      }
    };
    walk(codesToTree(state.get('codebook.codes') || []), 0, '');
    if (!choices.length) { alert('All codes are already in this theme.'); return; }
    const r = anchor?.getBoundingClientRect();
    const id = await pickTheme({
      title: `Add a code to \u201C${theme.name}\u201D`, themes: choices, noun: 'code', nouns: 'codes',
      x: r ? r.left : 200, y: r ? r.bottom + 4 : 120, hold: () => active.session?.hold?.() || (() => {}), returnFocus: anchor,
    });
    if (id) ops().addCodesToTheme(themeId, [id]);
  }

  function showThemeContextMenu(e, themeId) {
    const menu = document.getElementById('context-menu');
    menu.innerHTML = `
      <div class="context-menu-item" data-action="edit">Edit Theme</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item danger" data-action="delete">Delete Theme</div>
    `;
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';
    menu.classList.remove('hidden');

    menu.querySelectorAll('.context-menu-item').forEach(item => {
      item.addEventListener('click', () => {
        menu.classList.add('hidden');
        const themes = state.get('themes.themes') || [];
        const theme = themes.find(t => t.id === themeId);
        if (!theme) return;

        if (item.dataset.action === 'edit') {
          showThemeDialog(theme);
        } else if (item.dataset.action === 'delete') {
          if (!confirm(`Delete theme "${theme.name}"? This will not delete the associated codes.`)) return;
          const subs = (theme.childIds || []).length;
          const parentName = themes.find(x => x.id === theme.parentId)?.name;
          const up = parentName ? `move ${subs === 1 ? 'it' : 'them'} up into "${parentName}"` : `keep ${subs === 1 ? 'it as a theme' : 'them as themes'} of ${subs === 1 ? 'its' : 'their'} own`;
          const withSubthemes = subs > 0 && confirm(`"${theme.name}" has ${subs === 1 ? 'a subtheme' : `${subs} subthemes`}. Delete ${subs === 1 ? 'it' : 'them'} too?\n\nOK: delete ${subs === 1 ? 'it' : 'them'} too. Cancel: ${up}.`);
          ops().deleteTheme(themeId, { withSubthemes });
        }
      }, { once: true });
    });
  }

  // Subscribe to state changes
  // Rebuilt only while the Themes tab is shown (and caught up when it's opened).
  const renderSoon = renderWhenShown(state, 'themes', render);
  state.subscribe('themes', renderSoon);
  state.subscribe('codebook.codes', renderSoon);
  state.subscribe('codings', renderSoon);

  render();
}

/**
 * Render theme badges on a code node (called from code-panel).
 */
export function getThemeBadgesForCode(themes, codeId) {
  return getThemesForCode(themes || [], codeId);
}
