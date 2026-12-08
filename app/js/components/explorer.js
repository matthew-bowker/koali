import { countSegmentsByCode } from '../models/coding.js';
import { nextThemeColor, themePath } from '../models/theme.js';
import { ops } from '../project/active.js';
import { escapeHtml, safeColor } from '../utils/html-safety.js';

export function initExplorer(state) {
  const codeListEl = document.getElementById('explorer-code-list');
  const filterEl = document.getElementById('explorer-code-filter');
  const contentEl = document.getElementById('explorer-content');
  const toolbarEl = document.getElementById('explorer-toolbar');
  const selectedCodeIds = new Set();
  let sortBy = 'source';
  let mode = 'browse';

  const reviewCount = () => { const r = state.get('review') || {}; return (r.unplaced || []).length + (r.toCheck || []).length; };

  function renderToolbar() {
    const n = reviewCount();
    if (mode === 'check' && !n) mode = 'browse';
    toolbarEl.innerHTML = `
      <button class="mode-btn ${mode === 'browse' ? 'active' : ''}" data-mode="browse">Browse</button>
      <button class="mode-btn ${mode === 'group' ? 'active' : ''}" data-mode="group">Group into Themes</button>
      ${n ? `<button class="mode-btn ${mode === 'check' ? 'active' : ''}" data-mode="check">Needs checking (${n})</button>` : ''}
      <div class="explorer-sep"></div>
      <label style="font-size:12px;color:var(--text-muted);">Sort:</label>
      <select class="explorer-sort-select">
        <option value="source" ${sortBy === 'source' ? 'selected' : ''}>Source</option>
        <option value="date" ${sortBy === 'date' ? 'selected' : ''}>Date</option>
        <option value="code" ${sortBy === 'code' ? 'selected' : ''}>Code</option>
      </select>
    `;
    toolbarEl.querySelectorAll('.mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.mode;
        renderToolbar();
        renderCodeList();
        renderContent();
      });
    });
    toolbarEl.querySelector('.explorer-sort-select').addEventListener('change', (e) => {
      sortBy = e.target.value;
      renderContent();
    });
  }

  function renderCodeList() {
    const codes = (state.get('codebook.codes') || []).filter(c => !c.deleted);
    const counts = countSegmentsByCode(state.get('codings') || {});
    const filter = (filterEl.value || '').trim().toLowerCase();

    codeListEl.innerHTML = '';
    for (const code of codes) {
      if (filter && !code.name.toLowerCase().includes(filter)) continue;
      const count = counts[code.id] || 0;

      const item = document.createElement('div');
      item.className = 'explorer-code-item' + (selectedCodeIds.has(code.id) ? ' selected' : '');
      if (mode === 'group') {
        item.draggable = true;
        item.dataset.codeId = code.id;
      }
      item.innerHTML = `
        <span class="code-color" style="background:${safeColor(code.color, '#999')}"></span>
        <span class="code-name">${escapeHtml(code.name)}</span>
        <span class="code-count">${count}</span>
      `;
      item.addEventListener('click', () => {
        if (mode === 'browse') {
          if (selectedCodeIds.has(code.id)) {
            selectedCodeIds.delete(code.id);
          } else {
            selectedCodeIds.add(code.id);
          }
          renderCodeList();
          renderContent();
        }
      });
      if (mode === 'group') {
        item.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData('text/plain', code.id);
        });
      }
      codeListEl.appendChild(item);
    }

    if (codes.length === 0) {
      codeListEl.innerHTML = '<div class="empty-state" style="padding:16px;font-size:13px;">No codes yet.</div>';
    }
  }

  function getSegments() {
    const codes = (state.get('codebook.codes') || []).filter(c => !c.deleted);
    const codeMap = {};
    for (const c of codes) codeMap[c.id] = c;

    const allCodings = state.get('codings') || {};
    const sources = state.get('sources.manifest') || [];
    const sourceMap = {};
    for (const s of sources) sourceMap[s.id] = s;

    const segments = [];
    for (const [sourceId, coding] of Object.entries(allCodings)) {
      for (const seg of (coding.segments || [])) {
        if (selectedCodeIds.has(seg.codeId)) {
          const src = sourceMap[sourceId];
          segments.push({ ...seg, sourceId, sourceName: src?.title || src?.originalName || src?.filename || sourceId });
        }
      }
    }

    if (sortBy === 'date') {
      segments.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));
    } else if (sortBy === 'code') {
      segments.sort((a, b) => (codeMap[a.codeId]?.name || '').localeCompare(codeMap[b.codeId]?.name || ''));
    } else {
      segments.sort((a, b) => a.sourceName.localeCompare(b.sourceName) || (a.start?.offset || 0) - (b.start?.offset || 0));
    }
    return { segments, codeMap };
  }

  function renderBrowse() {
    if (selectedCodeIds.size === 0) {
      contentEl.innerHTML = '<div class="empty-state">Select one or more codes from the left to explore segments.</div>';
      return;
    }
    const { segments, codeMap } = getSegments();
    if (segments.length === 0) {
      contentEl.innerHTML = '<div class="empty-state">No segments found for the selected codes.</div>';
      return;
    }
    contentEl.innerHTML = '';
    for (const seg of segments) {
      const code = codeMap[seg.codeId];
      const card = document.createElement('div');
      card.className = 'explorer-segment-card';
      card.innerHTML = `
        <div class="explorer-segment-meta">
          <span class="explorer-segment-source">${escapeHtml(seg.sourceName)}</span>
          ${seg.speaker ? `<span class="explorer-segment-speaker">${escapeHtml(seg.speaker)}</span>` : ''}
        </div>
        <div class="explorer-segment-text">${escapeHtml(seg.text || '')}</div>
        <div>
          <span class="explorer-segment-code-chip" style="background:${safeColor(code?.color, '#999')}20;color:${safeColor(code?.color, '#999')};border:1px solid ${safeColor(code?.color, '#999')}40;">
            ${escapeHtml(code?.name || 'Unknown')}
          </span>
        </div>
      `;
      contentEl.appendChild(card);
    }
  }

  function renderGroup() {
    const codes = (state.get('codebook.codes') || []).filter(c => !c.deleted);
    const codeMap = {};
    for (const c of codes) codeMap[c.id] = c;
    const existingThemes = (state.get('themes.themes') || []).filter(t => !t.deleted);

    contentEl.innerHTML = '';
    for (const theme of existingThemes) {
      contentEl.appendChild(renderGroupZone(theme, codeMap));
    }

    const newZone = document.createElement('div');
    newZone.className = 'explorer-group-zone';
    newZone.innerHTML = '<span class="explorer-group-zone-label">Drop codes here to create a new theme...</span>';
    newZone.addEventListener('dragover', (e) => { e.preventDefault(); newZone.classList.add('drag-over'); });
    newZone.addEventListener('dragleave', () => newZone.classList.remove('drag-over'));
    newZone.addEventListener('drop', (e) => {
      e.preventDefault();
      newZone.classList.remove('drag-over');
      const codeId = e.dataTransfer.getData('text/plain');
      if (!codeId || !codeMap[codeId]) return;
      const name = prompt('Theme name:');
      if (!name) return;
      ops().createTheme({ name, color: nextThemeColor(state.get('themes.themes') || []), codeIds: [codeId] });
      renderContent();
    });
    contentEl.appendChild(newZone);

    const stats = document.createElement('div');
    stats.className = 'explorer-stats';
    const assignedCount = new Set(existingThemes.flatMap(t => t.codeIds)).size;
    stats.textContent = `${existingThemes.length} themes \u00B7 ${assignedCount} of ${codes.length} codes assigned`;
    contentEl.appendChild(stats);
  }

  function renderGroupZone(theme, codeMap) {
    const zone = document.createElement('div');
    zone.className = 'explorer-group-zone';
    zone.style.borderColor = theme.color || 'var(--border)';

    const header = document.createElement('div');
    header.style.cssText = 'width:100%;display:flex;align-items:center;gap:6px;margin-bottom:4px;';
    header.innerHTML = `<span style="width:10px;height:10px;border-radius:3px;background:${safeColor(theme.color, '#999')};flex-shrink:0;"></span>
      <strong style="font-size:13px;">${escapeHtml(themePath(theme, state.get('themes.themes') || []))}</strong>`;
    zone.appendChild(header);

    for (const codeId of (theme.codeIds || [])) {
      const code = codeMap[codeId];
      if (!code) continue;
      const chip = document.createElement('span');
      chip.className = 'explorer-group-chip';
      chip.innerHTML = `<span class="code-color" style="background:${safeColor(code.color, '#999')};width:8px;height:8px;border-radius:2px;"></span>
        ${escapeHtml(code.name)}
        <span class="remove" title="Remove from theme">\u00D7</span>`;
      chip.querySelector('.remove').addEventListener('click', () => {
        ops().removeCodesFromTheme(theme.id, [codeId]);
        renderContent();
      });
      zone.appendChild(chip);
    }

    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drag-over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('drag-over');
      const codeId = e.dataTransfer.getData('text/plain');
      if (!codeId) return;
      if (!theme.codeIds.includes(codeId) && ops().addCodesToTheme(theme.id, [codeId])) renderContent();
    });
    return zone;
  }

  function renderContent() {
    if (mode === 'group') {
      renderGroup();
    } else if (mode === 'check') {
      renderReview();
    } else {
      renderBrowse();
    }
  }

  /**
   * Passages from an updated old project that need a look: ones Koali couldn't
   * find in their document (kept with their old text), and ones that appear
   * more than once, where Koali used the closest match.
   */
  function renderReview() {
    const review = state.get('review') || { unplaced: [], toCheck: [] };
    const sources = new Map((state.get('sources.manifest') || []).map(s => [s.id, s]));
    const codes = new Map((state.get('codebook.codes') || []).map(c => [c.id, c]));
    const item = ({ sourceId, segment }, kind) => `
      <div class="explorer-segment">
        <div class="explorer-segment-header">
          <span class="code-color" style="background:${safeColor(codes.get(segment.codeId)?.color, '#999')}"></span>
          <strong>${escapeHtml(codes.get(segment.codeId)?.name || '')}</strong>
          <span style="color:var(--text-muted);font-size:12px;"> \u00B7 ${escapeHtml(sources.get(sourceId)?.title || '')}</span>
        </div>
        <div class="explorer-segment-text">\u201C${escapeHtml((segment.legacyText ?? segment.text ?? '').slice(0, 300))}\u201D</div>
        <div style="display:flex;gap:6px;margin-top:6px;">
          ${kind === 'toCheck' ? `<button class="btn btn-small review-open" data-source-id="${escapeHtml(sourceId)}">Show in document</button>` : ''}
          <button class="btn btn-small review-checked" data-segment-id="${escapeHtml(segment.id)}">Mark as checked</button>
        </div>
      </div>`;
    contentEl.innerHTML = `
      ${review.toCheck.length ? `<h4 style="margin:4px 0 8px;">Check the right passage is coded (${review.toCheck.length})</h4>
        <p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">These passages appear more than once in their document, so Koali used the closest match when the project was updated.</p>
        ${review.toCheck.map(r => item(r, 'toCheck')).join('')}` : ''}
      ${review.unplaced.length ? `<h4 style="margin:16px 0 8px;">Couldn\u2019t be placed (${review.unplaced.length})</h4>
        <p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">Koali couldn\u2019t find these passages in their document when the project was updated. They\u2019re kept here with their text; code the passage again if you still need it.</p>
        ${review.unplaced.map(r => item(r, 'unplaced')).join('')}` : ''}`;
    contentEl.querySelectorAll('.review-checked').forEach(b => b.addEventListener('click', () => ops().markChecked(b.dataset.segmentId)));
    contentEl.querySelectorAll('.review-open').forEach(b => b.addEventListener('click', () => {
      document.querySelector('.tab-btn[data-tab="workspace"]')?.click();
      state.set('sources.activeSourceId', b.dataset.sourceId, { trackDirty: false });
    }));
  }

  filterEl.addEventListener('input', renderCodeList);
  state.subscribe('codebook.codes', () => { renderCodeList(); renderContent(); });
  state.subscribe('codings', () => { renderCodeList(); renderContent(); });
  state.subscribe('themes.themes', () => { if (mode === 'group') renderContent(); });
  state.subscribe('review', () => { renderToolbar(); if (mode === 'check') renderContent(); });
  renderToolbar();
  renderCodeList();
}
