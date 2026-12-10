import { icon } from '../utils/icons.js';
import { codesToTree, codesToCSV, isSelfOrDescendant, nextColor, CODE_COLORS } from '../models/codebook.js';
import { countSegmentsByCode } from '../models/coding.js';
import { ops, readOnlyStop } from '../project/active.js';
import { getThemesForCode } from '../models/theme.js';
import { printCodebookPDF } from '../utils/export.js';
import { renderWhenShown } from '../utils/visible.js';
import { escapeHtml, safeColor, escapeAttr } from '../utils/html-safety.js';

const LEAD_ONLY = 'While independent coding is on, only the lead can merge or delete codes.';

export function initCodePanel(state, storage) {
  const treeEl = document.getElementById('code-tree');
  const searchEl = document.getElementById('code-search');
  const btnNewCode = document.getElementById('btn-new-code');
  const viewerEl = document.getElementById('document-viewer');
  const selectionCtx = document.getElementById('selection-context');
  const selectionText = document.getElementById('selection-text');
  const quickSearch = document.getElementById('quick-code-search');
  const quickList = document.getElementById('quick-code-list');
  const expandedNodes = new Set();

  // ── Render Code Tree ──
  function renderTree() {
    const codes = state.get('codebook.codes') || [];
    const filter = searchEl.value.trim().toLowerCase();
    const tree = codesToTree(codes);
    const counts = countSegmentsByCode(state.get('codings') || {});
    const activeCodeId = state.get('ui.activeCodeId');

    treeEl.innerHTML = '';
    for (const node of tree) {
      if (filter && !matchesFilter(node, filter)) continue;
      treeEl.appendChild(renderNode(node, 0, counts, activeCodeId, filter));
    }

    if (tree.length === 0) {
      treeEl.innerHTML = '<div class="empty-state" style="height:80px;font-size:13px;">No codes yet. Click + New Code to start.</div>';
    }
  }

  function matchesFilter(node, filter) {
    if (node.name.toLowerCase().includes(filter)) return true;
    return (node.childNodes || []).some(child => matchesFilter(child, filter));
  }

  function renderNode(node, depth, counts, activeCodeId, filter) {
    if (filter && !matchesFilter(node, filter)) return document.createDocumentFragment();

    const div = document.createElement('div');
    div.className = 'code-node';
    div.dataset.codeId = node.id;

    const row = document.createElement('div');
    row.className = 'code-node-row' + (node.id === activeCodeId ? ' active' : '');
    row.style.paddingLeft = (8 + depth * 16) + 'px';

    const hasChildren = node.childNodes && node.childNodes.length > 0;
    const isExpanded = expandedNodes.has(node.id);

    // Expander
    const expander = document.createElement('span');
    expander.className = 'code-expander';
    expander.innerHTML = hasChildren ? icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 12 }) : '';
    expander.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isExpanded) expandedNodes.delete(node.id);
      else expandedNodes.add(node.id);
      renderTree();
    });

    // Color dot
    const colorDot = document.createElement('span');
    colorDot.className = 'code-color';
    colorDot.style.backgroundColor = safeColor(node.color);
    colorDot.title = 'Change colour';
    colorDot.addEventListener('click', (e) => { e.stopPropagation(); editCodeDialog(node.id); });

    // Name
    const name = document.createElement('span');
    name.className = 'code-name';
    name.textContent = node.name;

    // Count
    const count = document.createElement('span');
    count.className = 'code-count';
    count.textContent = counts[node.id] || 0;

    // Theme badges
    const themes = getThemesForCode(state.get('themes.themes') || [], node.id);
    const themeBadges = document.createElement('span');
    themeBadges.className = 'code-theme-badges';
    for (const theme of themes) {
      const badge = document.createElement('span');
      badge.className = 'code-theme-badge';
      badge.style.backgroundColor = theme.color + '30';
      badge.style.color = theme.color;
      badge.textContent = theme.name.length > 8 ? theme.name.slice(0, 8) + '\u2026' : theme.name;
      badge.title = theme.name;
      themeBadges.appendChild(badge);
    }

    row.appendChild(expander);
    row.appendChild(colorDot);
    row.appendChild(name);
    row.appendChild(themeBadges);
    row.appendChild(count);

    // Click to select / apply
    row.addEventListener('click', () => {
      const sel = state.get('ui.selectedText');
      if (sel) {
        applyCode(node.id);
      } else {
        state.set('ui.activeCodeId', node.id, { trackDirty: false });
        renderTree();
      }
    });

    // Double-click to edit
    row.addEventListener('dblclick', () => editCodeDialog(node.id));

    // Context menu
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showCodeContextMenu(e, node.id);
    });

    // Drag & drop
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', node.id);
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('drag-over');
      const draggedId = e.dataTransfer.getData('text/plain');
      if (draggedId && isSelfOrDescendant(state.get('codebook.codes') || [], draggedId, node.id)) {
        state.set('ui.status', 'A code can\u2019t be moved inside one of its own sub-codes', { trackDirty: false });
        return;
      }
      if (draggedId && draggedId !== node.id) ops().moveCode(draggedId, node.id);
    });

    div.appendChild(row);

    // Children
    if (hasChildren) {
      const childContainer = document.createElement('div');
      childContainer.className = 'code-children' + (isExpanded ? '' : ' collapsed');
      for (const child of node.childNodes) {
        childContainer.appendChild(renderNode(child, depth + 1, counts, activeCodeId, filter));
      }
      div.appendChild(childContainer);
    }

    return div;
  }

  // ── Apply Code ──
  function applyCode(codeId) {
    const sel = state.get('ui.selectedText');
    if (!sel) return;
    // Never code a selection left over from a document that's no longer open.
    if (sel.sourceId !== state.get('sources.activeSourceId')) { state.set('ui.selectedText', null, { trackDirty: false }); return; }
    if (readOnlyStop()) return;

    ops().addSegment({ sourceId: sel.sourceId, codeId, start: sel.start, end: sel.end, speaker: sel.speaker ?? null });

    // Clear selection
    window.getSelection()?.removeAllRanges();
    state.set('ui.selectedText', null, { trackDirty: false });
  }

  // Listen for apply-code events from keyboard shortcuts
  window.addEventListener('koali-apply-code', (e) => {
    applyCode(e.detail.codeId);
  });

  // ── Selection Add Note ──
  document.getElementById('selection-add-note').addEventListener('click', () => {
    const sel = state.get('ui.selectedText');
    if (!sel) return;
    window.dispatchEvent(new CustomEvent('koali-new-note', {
      detail: { sourceId: sel.sourceId, segmentText: sel.text }
    }));
  });

  // ── Selection Context ──
  state.subscribe('ui.selectedText', (sel) => {
    if (sel) {
      selectionCtx.classList.remove('hidden');
      selectionText.textContent = sel.text.length > 200 ? sel.text.slice(0, 200) + '...' : sel.text;
      renderQuickCodeList('');
    } else {
      selectionCtx.classList.add('hidden');
      quickSearch.value = '';
    }
  });

  let quickSelectedIndex = -1;

  quickSearch.addEventListener('input', () => {
    quickSelectedIndex = -1;
    renderQuickCodeList(quickSearch.value.trim().toLowerCase());
  });

  quickSearch.addEventListener('keydown', (e) => {
    const items = quickList.querySelectorAll('.quick-code-item');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      quickSelectedIndex = Math.min(quickSelectedIndex + 1, items.length - 1);
      updateQuickSelection(items);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      quickSelectedIndex = Math.max(quickSelectedIndex - 1, 0);
      updateQuickSelection(items);
    } else if (e.key === 'Enter' && quickSelectedIndex >= 0 && items[quickSelectedIndex]) {
      e.preventDefault();
      applyCode(items[quickSelectedIndex].dataset.codeId);
    }
  });

  function updateQuickSelection(items) {
    items.forEach((el, i) => el.classList.toggle('quick-code-selected', i === quickSelectedIndex));
  }

  function renderQuickCodeList(filter) {
    const codes = (state.get('codebook.codes') || []).filter(c => !c.deleted);
    const codings = state.get('codings') || {};

    // Sort by usage frequency
    const usageCounts = {};
    for (const coding of Object.values(codings)) {
      for (const seg of (coding.segments || [])) {
        usageCounts[seg.codeId] = (usageCounts[seg.codeId] || 0) + 1;
      }
    }

    let filtered = filter ? codes.filter(c => c.name.toLowerCase().includes(filter)) : codes;
    filtered = filtered.sort((a, b) => (usageCounts[b.id] || 0) - (usageCounts[a.id] || 0));

    quickList.innerHTML = filtered.slice(0, 15).map(c => `
      <div class="quick-code-item" data-code-id="${escapeAttr(c.id)}">
        <span class="code-color" style="background:${safeColor(c.color)}"></span>
        <span>${escapeHtml(c.name)}</span>
        <span style="font-size:10px;color:var(--text-muted);margin-left:auto;">${usageCounts[c.id] || 0}</span>
      </div>
    `).join('');

    quickList.querySelectorAll('.quick-code-item').forEach(el => {
      el.addEventListener('click', () => applyCode(el.dataset.codeId));
    });
  }

  // ── New Code ──
  btnNewCode.addEventListener('click', () => newCodeDialog());
  window.addEventListener('koali-new-code', () => newCodeDialog());

  const DESCRIPTION_TEMPLATES = {
    'none': '',
    'inductive': 'Definition:\n\nWhen to use:\n\nWhen not to use:\n\nExample:',
    'deductive': 'Theoretical basis:\n\nDefinition:\n\nIndicators:\n\nExample:',
    'in-vivo': 'Participant quote:\n\nMeaning in context:\n\nRelated concepts:'
  };

  function showCodeFormDialog(options = {}) {
    const { title, nameVal, descVal, colorVal, note, onSave } = options;
    const modal = document.getElementById('modal-content');
    let color = safeColor(colorVal, CODE_COLORS[0]);
    const custom = !CODE_COLORS.includes(color);
    modal.innerHTML = `
      <div class="modal-header"><h2>${title || 'New Code'}</h2><button class="modal-close" id="code-form-close">&times;</button></div>
      <div class="modal-body">
        ${note ? `<p style="margin:0 0 12px;font-size:13px;">${escapeHtml(note)}</p>` : ''}
        <div class="form-group"><label>Code Name</label><input type="text" id="code-form-name" value="${escapeHtml(nameVal || '')}" placeholder="Enter code name" /></div>
        <div class="form-group">
          <label id="code-form-color-label">Colour</label>
          <div class="color-picker-grid code-color-picker" id="code-form-colors" role="radiogroup" aria-labelledby="code-form-color-label">
            ${CODE_COLORS.map(c => `<button type="button" class="color-swatch${c === color ? ' selected' : ''}" data-color="${c}" style="background:${c}" role="radio" aria-checked="${c === color}" title="${c}" aria-label="Colour ${c}"></button>`).join('')}
            <label class="color-swatch color-swatch-custom${custom ? ' selected' : ''}" title="Choose any colour" style="${custom ? `background:${color}` : ''}">
              <input type="color" id="code-form-custom-color" value="${color.toLowerCase()}" aria-label="Choose any colour" />
            </label>
          </div>
        </div>
        <div class="form-group">
          <label>Description Template</label>
          <select id="code-form-template" style="margin-bottom:6px;">
            <option value="none">None</option>
            <option value="inductive">Inductive</option>
            <option value="deductive">Deductive</option>
            <option value="in-vivo">In Vivo</option>
          </select>
        </div>
        <div class="form-group"><label>Description</label><textarea id="code-form-desc" rows="5" placeholder="Describe this code...">${escapeHtml(descVal || '')}</textarea></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="code-form-cancel">Cancel</button>
        <button class="btn btn-primary" id="code-form-save">Save</button>
      </div>
    `;

    state.set('ui.modal', 'code-form', { trackDirty: false });

    const descField = modal.querySelector('#code-form-desc');
    const swatches = modal.querySelectorAll('#code-form-colors .color-swatch');
    const customSwatch = modal.querySelector('.color-swatch-custom');
    const pick = (c, el) => {
      color = safeColor(c, color);
      swatches.forEach(s => { s.classList.toggle('selected', s === el); if (s.dataset.color) s.setAttribute('aria-checked', String(s === el)); });
    };
    modal.querySelectorAll('#code-form-colors button.color-swatch').forEach(sw => sw.addEventListener('click', () => {
      pick(sw.dataset.color, sw);
      customSwatch.style.background = '';
    }));
    modal.querySelector('#code-form-custom-color').addEventListener('input', (e) => {
      pick(e.target.value, customSwatch);
      customSwatch.style.background = color;
    });
    modal.querySelector('#code-form-template').addEventListener('change', (e) => {
      const tmpl = DESCRIPTION_TEMPLATES[e.target.value];
      if (tmpl && !descField.value.trim()) descField.value = tmpl;
    });

    modal.querySelector('#code-form-close').addEventListener('click', () => state.set('ui.modal', null, { trackDirty: false }));
    modal.querySelector('#code-form-cancel').addEventListener('click', () => state.set('ui.modal', null, { trackDirty: false }));
    modal.querySelector('#code-form-save').addEventListener('click', () => {
      const name = modal.querySelector('#code-form-name').value.trim();
      if (!name) { alert('Please enter a code name.'); return; }
      if (readOnlyStop()) return; // keep the dialog open so nothing typed is lost
      const description = descField.value.trim();
      state.set('ui.modal', null, { trackDirty: false });
      onSave(name, description, color);
    });

    // Auto-focus name field
    setTimeout(() => modal.querySelector('#code-form-name')?.focus(), 50);
  }

  /**
   * A passage selected in the open document gets the new code once it's saved.
   * Typing the name takes the browser's highlight away, so Cancel puts it back.
   */
  function newCodeDialog(parentId = null) {
    let passage = state.get('ui.selectedText');
    if (passage && passage.sourceId !== state.get('sources.activeSourceId')) passage = null;
    const live = window.getSelection?.();
    const range = passage && live && !live.isCollapsed && viewerEl?.contains(live.anchorNode) ? live.getRangeAt(0).cloneRange() : null;
    let saved = false;
    if (passage) {
      const stop = state.subscribe('ui.modal', (m) => {
        if (m === 'code-form') return;
        stop();
        // Save closes the dialog before it runs onSave: wait to see which it was.
        queueMicrotask(() => {
          if (saved || !range || state.get('ui.selectedText') !== passage) return;
          if (!range.startContainer.isConnected || !range.endContainer.isConnected) return;
          const s = window.getSelection();
          s.removeAllRanges();
          s.addRange(range);
        });
      });
    }
    const quote = passage ? (passage.text.length > 80 ? passage.text.slice(0, 80) + '…' : passage.text) : '';
    showCodeFormDialog({
      title: 'New Code',
      colorVal: nextColor(state.get('codebook.codes') || []),
      note: passage ? `The new code will be applied to the selected passage: “${quote}”` : '',
      onSave: (name, description, color) => {
        saved = true;
        const id = ops().createCode({ name, description, color, parentId });
        if (parentId) expandedNodes.add(parentId);
        if (id && passage && state.get('ui.selectedText') === passage) applyCode(id);
      }
    });
  }

  // ── Edit Code ──
  function editCodeDialog(codeId) {
    const codes = state.get('codebook.codes') || [];
    const code = codes.find(c => c.id === codeId);
    if (!code) return;

    showCodeFormDialog({
      title: 'Edit Code',
      nameVal: code.name,
      descVal: code.description,
      colorVal: code.color,
      onSave: (name, description, color) => {
        ops().updateCode(codeId, { name, description, color });
      }
    });
  }

  // ── Context Menu ──
  function showCodeContextMenu(e, codeId) {
    const menu = document.getElementById('context-menu');
    menu.innerHTML = `
      <div class="context-menu-item" data-action="edit">Edit</div>
      <div class="context-menu-item" data-action="edit">Change Colour</div>
      <div class="context-menu-item" data-action="add-child">Add Child Code</div>
      <div class="context-menu-item" data-action="merge">Merge Into...</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item" data-action="export">Export Codebook (CSV)</div>
      <div class="context-menu-item" data-action="export-pdf">Export Codebook (PDF)</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item danger" data-action="delete">Delete</div>
    `;
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';
    menu.classList.remove('hidden');

    menu.querySelectorAll('.context-menu-item').forEach(item => {
      item.addEventListener('click', () => {
        menu.classList.add('hidden');
        handleCodeAction(item.dataset.action, codeId);
      }, { once: true });
    });
  }

  function handleCodeAction(action, codeId) {
    const codes = state.get('codebook.codes') || [];
    const code = codes.find(c => c.id === codeId);
    if (!code) return;

    switch (action) {
      case 'edit':
        editCodeDialog(codeId);
        break;

      case 'add-child':
        newCodeDialog(codeId);
        break;

      case 'merge': {
        if (readOnlyStop()) return;
        const targets = codes.filter(c => c.id !== codeId && !c.deleted);
        const targetName = prompt('Merge into which code? Enter name:\n' + targets.map(c => `  - ${c.name}`).join('\n'));
        if (!targetName) return;
        const target = targets.find(c => c.name.toLowerCase() === targetName.toLowerCase());
        if (!target) { alert('Code not found.'); return; }

        if (!ops().mergeCodes(codeId, target.id)) alert(LEAD_ONLY);
        break;
      }

      case 'delete':
        if (readOnlyStop()) return;
        if (!confirm(`Delete code "${code.name}"? Its sub-codes and coded segments are hidden too. You can undo this with Ctrl+Z.`)) return;
        if (!ops().deleteCode(codeId)) alert(LEAD_ONLY);
        break;

      case 'export': {
        const counts = countSegmentsByCode(state.get('codings') || {});
        const csv = codesToCSV(codes, counts);
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'codebook.csv';
        a.click();
        URL.revokeObjectURL(url);
        break;
      }

      case 'export-pdf': {
        const counts = countSegmentsByCode(state.get('codings') || {});
        printCodebookPDF(codes, counts);
        break;
      }
    }
  }

  // ── Search ──
  searchEl.addEventListener('input', renderTree);

  // ── Subscribe ──
  // Rebuilt only while the Workspace is shown (and caught up when it's opened).
  const renderTreeSoon = renderWhenShown(state, 'workspace', renderTree);
  state.subscribe('codebook.codes', renderTreeSoon);
  state.subscribe('codings', renderTreeSoon);
  state.subscribe('themes', renderTreeSoon);

  // Allow dropping codes to root (panel body)
  treeEl.addEventListener('dragover', (e) => e.preventDefault());
  treeEl.addEventListener('drop', (e) => {
    e.preventDefault();
    const draggedId = e.dataTransfer.getData('text/plain');
    if (draggedId && e.target === treeEl) ops().moveCode(draggedId, null);
  });

  renderTree();
}
