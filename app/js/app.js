import { KoaliState } from './state.js';
import { KoaliStorage } from './storage.js';
import { active } from './project/active.js';
import { initProjectHome } from './components/project-home.js';
import { initSourcePanel } from './components/source-panel.js';
import { initDocumentViewer } from './components/document-viewer.js';
import { initCodePanel } from './components/code-panel.js';
import { initNoteEditor } from './components/note-editor.js';
import { initQueryBuilder } from './components/query-builder.js';
import { initVisualizations } from './components/visualizations.js';
import { initIRRDashboard } from './components/irr-dashboard.js';
import { initSettings } from './components/settings.js';
import { initExplorer } from './components/explorer.js';
import { initThemePanel } from './components/theme-panel.js';
import { initCollab } from './components/collab.js';
import { initThemagic } from './themagic/index.js';

const state = new KoaliState();
const storage = new KoaliStorage(state);

// ── View Routing ──
state.subscribe('ui.view', (view) => {
  document.getElementById('home-view').classList.toggle('hidden', view !== 'home');
  document.getElementById('workspace-view').classList.toggle('hidden', view !== 'workspace');
  if (view === 'workspace') {
    // Reads that still go through storage (exports) use the open project's folder.
    if (active.session) storage.dirHandle = active.session.root;
    initWorkspace();
  }
});

// ── Tab Switching ──
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    const tabId = `tab-${btn.dataset.tab}`;
    document.getElementById(tabId).classList.add('active');
    state.set('ui.activeTab', btn.dataset.tab, { trackDirty: false });
  });
});

// ── Status Bar ──
state.subscribe('sources.manifest', (sources) => {
  document.getElementById('status-sources').textContent = `Sources: ${(sources || []).length}`;
});
state.subscribe('codebook.codes', (codes) => {
  document.getElementById('status-codes').textContent = `Codes: ${(codes || []).length}`;
});
state.subscribe('codings', (codings) => {
  let total = 0;
  for (const src of Object.values(codings || {})) {
    total += (src.segments || []).length;
  }
  document.getElementById('status-segments').textContent = `Segments: ${total}`;
});
state.subscribe('themes.themes', (themes) => {
  const count = (themes || []).filter(t => !t.deleted).length;
  document.getElementById('status-themes').textContent = `Themes: ${count}`;
});
state.subscribe('ui.status', (status) => {
  document.getElementById('status-save').textContent = status || 'Ready';
});

// ── Sync status: saved / saving / read-only / problems ──
state.subscribe('ui.sync', (sync) => {
  const dot = document.getElementById('sync-status');
  if (!sync || !dot) return;
  let colour = 'var(--success)', title = 'Saved';
  if (sync.readOnly === 'other-tab') { colour = 'var(--text-muted)'; title = 'Read-only: this project is open in another tab'; }
  else if (sync.readOnly) { colour = 'var(--danger)'; title = 'Read-only: saved by a newer version of Koali. Reload to update.'; }
  else if (sync.error) { colour = 'var(--danger)'; title = `Couldn\u2019t save (${sync.error}); trying again`; }
  else if (sync.dirty) { colour = 'var(--warning, #E9C46A)'; title = 'Saving\u2026'; }
  if (!sync.readOnly && (sync.unreadable || sync.torn || sync.missingTexts?.length)) title += ' \u00B7 some files are still syncing to this computer';
  if (sync.lastPoll) title += ` \u00B7 checked for changes at ${new Date(sync.lastPoll).toLocaleTimeString()}`;
  dot.style.color = colour;
  dot.title = title;
  // Things you need to know about, not just hover to find.
  const banner = document.getElementById('sync-banner');
  if (banner) {
    let msg = '', danger = false;
    if (sync.readOnly === 'other-tab') msg = 'This project is open in another tab or window on this computer. This one is read-only: changes made here aren\u2019t saved.';
    else if (sync.readOnly) { msg = 'Someone saved this project with a newer version of Koali, so it\u2019s read-only here. Reload the page to update Koali.'; danger = true; }
    else if (sync.saveFailures >= 2) { msg = `Koali can\u2019t save to the project folder (${sync.error}). It keeps trying; check the folder is still there and your cloud app is running before you close this tab.`; danger = true; }
    else if (sync.pollFailures >= 3) msg = 'Koali can\u2019t check the project folder for teammates\u2019 changes. It keeps trying; check the folder is still there.';
    banner.textContent = msg;
    banner.classList.toggle('hidden', !msg);
    banner.classList.toggle('danger', danger);
  }
});

// ── Project Name ──
state.subscribe('project', (project) => {
  if (project) {
    document.getElementById('project-name').textContent = project.name;
    document.title = `${project.name} \u2014 Koali`;
  }
});

// ── User Display ──
state.subscribe('user', (user) => {
  document.getElementById('user-display').textContent = user?.displayName || '';
});

// ── Modal ──
state.subscribe('ui.modal', (modal) => {
  const overlay = document.getElementById('modal-overlay');
  if (modal) {
    overlay.classList.remove('hidden');
  } else {
    overlay.classList.add('hidden');
    document.getElementById('modal-content').innerHTML = '';
    if (state.get('ui.modalLocked')) state.set('ui.modalLocked', false, { trackDirty: false }); // a closed dialog holds nothing locked
  }
});

document.getElementById('modal-overlay').addEventListener('click', (e) => {
  // A dialog that is saving something (e.g. an import) can't be dismissed until it finishes.
  if (e.target === e.currentTarget && !state.get('ui.modalLocked')) {
    state.set('ui.modal', null, { trackDirty: false });
  }
});

// ── Context Menu ──
document.addEventListener('click', () => {
  document.getElementById('context-menu').classList.add('hidden');
});

// ── Init Home ──
initProjectHome(state, storage);

// ── Workspace Init ──
let workspaceInitialized = false;
function initWorkspace() {
  if (workspaceInitialized) return;
  workspaceInitialized = true;

  initSourcePanel(state, storage);
  initDocumentViewer(state, storage);
  initCodePanel(state, storage);
  initNoteEditor(state, storage);
  initQueryBuilder(state, storage);
  initVisualizations(state);
  initIRRDashboard(state);
  initThemePanel(state, storage);
  initSettings(state, storage);
  initExplorer(state);
  initCollab(state);
  window.__koali.themagic = initThemagic(state);
  initResizers();
  initKeyboardShortcuts();
}

// ── Resizers ──
function initResizers() {
  document.querySelectorAll('.resizer').forEach(resizer => {
    let startX, startWidth, panel;

    resizer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const side = resizer.dataset.resize;
      panel = side === 'left' ? document.getElementById('panel-left') : document.getElementById('panel-right');
      startX = e.clientX;
      startWidth = panel.offsetWidth;
      resizer.classList.add('active');

      const onMouseMove = (e) => {
        const dx = e.clientX - startX;
        const newWidth = side === 'left' ? startWidth + dx : startWidth - dx;
        panel.style.width = Math.max(120, Math.min(600, newWidth)) + 'px';
      };

      const onMouseUp = () => {
        resizer.classList.remove('active');
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
      };

      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  });
}

// ── Keyboard Shortcuts ──
/** Typing in a box or an editor: shortcuts mustn't act (and Ctrl+Z is the box's own undo). */
const isTyping = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
// Number keys and "/" act on text selected right now in the open document.
const liveSelection = () => {
  const sel = window.getSelection?.();
  return !!sel && !sel.isCollapsed && !!document.getElementById('document-viewer')?.contains(sel.anchorNode);
};

function showHistoryResult(r, verb) {
  if (!r) return;
  const notes = [];
  // Places on the map don't count: you didn't set most of them by hand.
  const skipped = r.skipped.filter(c => c.field !== 'pos' && c.field !== 'apos' && c.field !== 'parentOff');
  if (skipped.length) notes.push(`${skipped.length === 1 ? 'one change was' : `${skipped.length} changes were`} left as they are because a teammate changed ${skipped.length === 1 ? 'it' : 'them'} since`);
  if (r.refused.length) notes.push(`${r.refused.length === 1 ? 'something you created was' : `${r.refused.length} things you created were`} kept because teammates are using ${r.refused.length === 1 ? 'it' : 'them'}`);
  state.set('ui.status', `${verb}: ${r.label}${notes.length ? ` \u2014 ${notes.join('; ')}` : ''}`, { trackDirty: false });
  if (notes.length) state.set('ui.historyNotes', [`${verb} \u201C${r.label}\u201D: ${notes.join('; ')}`, ...(state.get('ui.historyNotes') || [])].slice(0, 20), { trackDirty: false });
}

function initKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    const isMod = e.metaKey || e.ctrlKey;
    const typing = isTyping(e.target);
    const key = e.key.toLowerCase();

    // Ctrl+S — save now
    if (isMod && key === 's') {
      e.preventDefault();
      active.session?.flush();
      return;
    }

    // Undo / redo (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) — not while typing
    if (isMod && !typing && (key === 'z' || key === 'y')) {
      e.preventDefault();
      if (document.body.classList.contains('tm-gesture')) return; // not in the middle of a drag on the map
      const redo = key === 'y' || e.shiftKey;
      const h = active.session?.history;
      if (!h) return;
      showHistoryResult(redo ? h.redo() : h.undo(), redo ? 'Redone' : 'Undone');
      return;
    }

    if (typing) return;

    // Number keys 1-9 — apply code when text selected
    if (e.key >= '1' && e.key <= '9' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const sel = state.get('ui.selectedText');
      if (sel && liveSelection()) {
        const codes = state.get('codebook.codes') || [];
        const rootCodes = codes.filter(c => !c.parentId && !c.deleted);
        const idx = parseInt(e.key) - 1;
        if (rootCodes[idx]) {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('koali-apply-code', { detail: { codeId: rootCodes[idx].id } }));
        }
      }
    }

    // / — quick code search
    if (e.key === '/' && state.get('ui.selectedText') && liveSelection() && !isMod) {
      e.preventDefault();
      const input = document.getElementById('quick-code-search');
      if (input) input.focus();
    }

    // Ctrl+Shift+C — new code
    if (isMod && e.shiftKey && key === 'c') {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('koali-new-code'));
    }

    // Ctrl+Shift+M — new note
    if (isMod && e.shiftKey && key === 'm') {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('koali-new-note'));
    }
  });
}

// ── Settings Button ──
document.getElementById('btn-settings').addEventListener('click', () => {
  state.set('ui.modal', 'settings', { trackDirty: false });
});

// Expose for debugging
window.__koali = { state, storage, active };
