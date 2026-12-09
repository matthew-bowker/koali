import { getSourceIcon, isTranscriptType } from '../models/source.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, escapeAttr } from '../utils/html-safety.js';
import { coderName } from '../utils/coders.js';
import { ops, active, readOnlyStop } from '../project/active.js';
import { addDocument } from '../project/add-documents.js';
import { keepFocus } from '../utils/keep-focus.js';

export function initSourcePanel(state, storage) {
  const listEl = document.getElementById('source-list');
  const noteListEl = document.getElementById('note-list');
  const btnImport = document.getElementById('btn-import');
  const btnNewNote = document.getElementById('btn-new-note');

  // ── Source Search ──
  let sourceSearchQuery = '';

  // ── Render sources ──
  function renderSources() {
    const sources = state.get('sources.manifest') || [];
    const activeId = state.get('sources.activeSourceId');
    const groups = state.get('sources.groups') || [];

    if (sources.length === 0 && !sourceSearchQuery) {
      listEl.innerHTML = '<div class="empty-state" style="height:80px;font-size:13px;">No sources yet. Click Import to add documents.</div>';
      return;
    }

    // Filter by search
    const filtered = sourceSearchQuery
      ? sources.filter(s => s.title.toLowerCase().includes(sourceSearchQuery))
      : sources;

    // Group sources
    const groupedSourceIds = new Set(groups.flatMap(g => g.sourceIds));
    const ungrouped = filtered.filter(s => !groupedSourceIds.has(s.id));

    let html = '';

    // Search input
    html += `<div style="padding:4px 8px;"><input type="search" id="source-search-input" placeholder="Search sources..." class="search-input" value="${escapeHtml(sourceSearchQuery)}" /></div>`;

    // Render groups
    for (const group of groups) {
      const groupSources = filtered.filter(s => group.sourceIds.includes(s.id));
      if (groupSources.length === 0 && sourceSearchQuery) continue;
      html += `<div class="source-group-header" data-group-id="${escapeAttr(group.id)}">
        <span>${icon('chevron-down', { size: 12 })} ${escapeHtml(group.name)} (${groupSources.length})</span>
      </div>`;
      html += groupSources.map(s => renderSourceItem(s, activeId)).join('');
    }

    // Ungrouped
    if (ungrouped.length > 0 || (!sourceSearchQuery && groups.length > 0)) {
      if (groups.length > 0) {
        html += `<div class="source-group-header"><span>Ungrouped (${ungrouped.length})</span></div>`;
      }
      html += ungrouped.map(s => renderSourceItem(s, activeId)).join('');
    }

    keepFocus(listEl, () => { listEl.innerHTML = html; });

    // Search input handler
    const searchInput = listEl.querySelector('#source-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        sourceSearchQuery = e.target.value.trim().toLowerCase();
        renderSources();
      });
    }

    listEl.querySelectorAll('.source-item').forEach(el => {
      el.addEventListener('click', () => {
        state.set('sources.activeSourceId', el.dataset.id, { trackDirty: false });
      });
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showSourceContextMenu(e, el.dataset.id);
      });
    });
  }

  function renderSourceItem(s, activeId) {
    return `<div class="source-item ${s.id === activeId ? 'active' : ''}" data-id="${escapeAttr(s.id)}">
      <span class="source-icon">${getSourceIcon(s.type)}</span>
      <span class="source-name" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</span>
    </div>`;
  }

  // ── Render notes ──
  let noteSearchQuery = '';

  function renderNotes() {
    const notes = state.get('notes.manifest') || [];
    const items = state.get('notes.items') || {};

    if (notes.length === 0 && !noteSearchQuery) {
      noteListEl.innerHTML = '<div class="empty-state" style="height:60px;font-size:13px;">No notes yet.</div>';
      return;
    }

    const allNotes = notes.map(ref => items[ref.id]).filter(Boolean);
    const filtered = noteSearchQuery
      ? allNotes.filter(m => m.title.toLowerCase().includes(noteSearchQuery) || (m.tags || []).some(t => t.toLowerCase().includes(noteSearchQuery)))
      : allNotes;

    let html = `<div style="padding:4px 8px;"><input type="search" id="note-search-input" placeholder="Search notes..." class="search-input" value="${escapeHtml(noteSearchQuery)}" /></div>`;

    html += filtered.map(note => {
      const date = note.modified ? new Date(note.modified).toLocaleDateString() : '';
      const author = coderName(state, note.createdBy);
      const meta = [date, author].filter(Boolean).join(' \u00B7 ');
      return `<div class="note-item" data-id="${escapeAttr(note.id)}">
        <div>${icon('note', { size: 13 })} ${escapeHtml(note.title)}</div>
        ${meta ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">${escapeHtml(meta)}</div>` : ''}
      </div>`;
    }).join('');

    keepFocus(noteListEl, () => { noteListEl.innerHTML = html; });

    const searchInput = noteListEl.querySelector('#note-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        noteSearchQuery = e.target.value.trim().toLowerCase();
        renderNotes();
      });
    }

    noteListEl.querySelectorAll('.note-item').forEach(el => {
      el.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('koali-edit-note', { detail: { noteId: el.dataset.id } }));
      });
    });
  }

  state.subscribe('sources', renderSources);
  state.subscribe('notes', renderNotes);

  // ── Import ──
  btnImport.addEventListener('click', async () => {
    try {
      const fileHandles = await window.showOpenFilePicker({
        multiple: true,
        types: [
          {
            description: 'Documents',
            accept: {
              'application/pdf': ['.pdf'],
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
              'text/plain': ['.txt'],
              'text/vtt': ['.vtt'],
              'application/x-subrip': ['.srt'],
              'application/json': ['.json']
            }
          }
        ]
      });

      for (const handle of fileHandles) {
        await importFile(handle);
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Import failed:', e);
        alert('Import failed: ' + e.message);
      }
    }
  });

  async function importFile(handle) {
    const file = await handle.getFile();
    state.set('ui.status', `Importing ${file.name}\u2026`, { trackDirty: false });
    try {
      // Saved under the document's own id, so it can never overwrite another document's file.
      await addDocument(active.session, file);
      state.set('ui.status', `Imported ${file.name}`, { trackDirty: false });
    } catch (e) {
      console.error('Import failed:', e);
      alert(`Koali couldn\u2019t import ${file.name}. ${e.message || e}`);
    }
  }

  // ── Context Menu ──
  function showSourceContextMenu(e, sourceId) {
    const menu = document.getElementById('context-menu');
    const sources = state.get('sources.manifest') || [];
    const source = sources.find(s => s.id === sourceId);
    if (!source) return;

    const groups = state.get('sources.groups') || [];
    menu.innerHTML = `
      <div class="context-menu-item" data-action="rename">Rename</div>
      <div class="context-menu-item" data-action="metadata">Edit Metadata</div>
      <div class="context-menu-sep"></div>
      ${groups.map(g => g.sourceIds.includes(sourceId)
        ? `<div class="context-menu-item" data-action="remove-from-group" data-group-id="${escapeAttr(g.id)}">Remove from "${escapeHtml(g.name)}"</div>`
        : `<div class="context-menu-item" data-action="add-to-group" data-group-id="${escapeAttr(g.id)}">Add to "${escapeHtml(g.name)}"</div>`).join('')}
      <div class="context-menu-item" data-action="new-group">Create Group...</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item danger" data-action="delete">Delete</div>
    `;
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';
    menu.classList.remove('hidden');

    menu.querySelectorAll('.context-menu-item').forEach(item => {
      item.addEventListener('click', () => {
        menu.classList.add('hidden');
        const action = item.dataset.action;

        if (action === 'rename') {
          const newTitle = prompt('Rename document:', source.title);
          if (newTitle && newTitle !== source.title) ops().updateSource(sourceId, { title: newTitle });
        } else if (action === 'metadata') {
          showMetadataDialog(source);
        } else if (action === 'add-to-group') {
          ops().addToGroup(item.dataset.groupId, sourceId);
        } else if (action === 'remove-from-group') {
          ops().removeFromGroup(item.dataset.groupId, sourceId);
        } else if (action === 'new-group') {
          const name = prompt('Group name:');
          if (!name) return;
          ops().createGroup({ name, sourceIds: [sourceId] });
        } else if (action === 'delete') {
          if (confirm(`Remove \u201C${source.title}\u201D from this project? Its coded segments are removed too. You can undo this with Ctrl+Z, and the original file stays in the project folder.`)) {
            if (state.get('sources.activeSourceId') === sourceId) state.set('sources.activeSourceId', null, { trackDirty: false });
            ops().deleteSource(sourceId);
          }
        }
      }, { once: true });
    });
  }

  // ── Metadata Dialog ──
  function showMetadataDialog(source) {
    const modal = document.getElementById('modal-content');
    const attrs = source.attributes || {};
    const attrRows = Object.entries(attrs).map(([k, v]) =>
      `<div class="form-row" style="margin-bottom:6px;"><input type="text" class="attr-key" value="${escapeHtml(k)}" placeholder="Key" style="flex:1" /><input type="text" class="attr-val" value="${escapeHtml(v)}" placeholder="Value" style="flex:1" /></div>`
    ).join('');

    modal.innerHTML = `
      <div class="modal-header"><h2>Edit Metadata</h2><button class="modal-close" id="meta-close">&times;</button></div>
      <div class="modal-body">
        <div class="form-group"><label>Title</label><input type="text" id="meta-title" value="${escapeHtml(source.title)}" /></div>
        <div class="form-group"><label>Description</label><textarea id="meta-desc" rows="2">${escapeHtml(source.description || '')}</textarea></div>
        <div class="form-group"><label>Custom Attributes</label>
          <div id="meta-attrs">${attrRows}</div>
          <button class="btn btn-small" id="meta-add-attr" style="margin-top:6px;">+ Add Attribute</button>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="meta-cancel">Cancel</button>
        <button class="btn btn-primary" id="meta-save">Save</button>
      </div>
    `;

    state.set('ui.modal', 'metadata', { trackDirty: false });

    modal.querySelector('#meta-close').addEventListener('click', () => state.set('ui.modal', null, { trackDirty: false }));
    modal.querySelector('#meta-cancel').addEventListener('click', () => state.set('ui.modal', null, { trackDirty: false }));
    modal.querySelector('#meta-add-attr').addEventListener('click', () => {
      const div = document.createElement('div');
      div.className = 'form-row';
      div.style.marginBottom = '6px';
      div.innerHTML = '<input type="text" class="attr-key" placeholder="Key" style="flex:1" /><input type="text" class="attr-val" placeholder="Value" style="flex:1" />';
      modal.querySelector('#meta-attrs').appendChild(div);
    });

    modal.querySelector('#meta-save').addEventListener('click', () => {
      if (readOnlyStop()) return; // keep the dialog open so nothing typed is lost
      const newAttrs = {};
      const keys = modal.querySelectorAll('.attr-key');
      const vals = modal.querySelectorAll('.attr-val');
      keys.forEach((k, i) => {
        const key = k.value.trim();
        if (key) Object.defineProperty(newAttrs, key, { value: vals[i]?.value || '', enumerable: true, writable: true, configurable: true });
      });
      ops().updateSource(source.id, {
        title: modal.querySelector('#meta-title').value.trim() || source.title,
        description: modal.querySelector('#meta-desc').value.trim(),
        attributes: newAttrs,
      });
      state.set('ui.modal', null, { trackDirty: false });
    });
  }

  // ── New Note Button ──
  btnNewNote.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('koali-new-note'));
  });

  // Initial render
  renderSources();
  renderNotes();
}
