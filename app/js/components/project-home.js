import { uuid } from '../utils/uuid.js';
import { escapeHtml } from '../utils/html-safety.js';
import { importProjectFlow, projectFolderIn } from './refi-import.js';
import { detectFolder, createProjectFolder, missingFiles } from '../project/folder.js';
import { openSession } from '../sync/session.js';
import { active } from '../project/active.js';
import { convertFlow, showConversionReport } from './convert-dialog.js';
import { tidyLeftovers } from '../project/convert.js';
import { pickIdentity } from './coders-panel.js';
import { hasChosenIdentity, rememberIdentity, storeGet, storeSet } from '../sync/identity.js';

export function initProjectHome(state) {
  const btnCreate = document.getElementById('btn-create-project');
  const btnOpen = document.getElementById('btn-open-project');
  const btnImport = document.getElementById('btn-import-project');
  const nameInput = document.getElementById('input-user-name');
  const recentEl = document.getElementById('recent-projects');
  const warningEl = document.getElementById('no-fs-warning');

  // Check File System Access API
  if (!('showDirectoryPicker' in window)) {
    warningEl.classList.remove('hidden');
    btnCreate.disabled = true;
    btnOpen.disabled = true;
    if (btnImport) btnImport.disabled = true;
    return;
  }

  // Load user from localStorage
  const savedUser = storeGet('koali-user');
  if (savedUser) {
    const user = JSON.parse(savedUser);
    state.set('user', user, { trackDirty: false });
    nameInput.value = user.displayName || '';
  } else {
    const user = { id: uuid(), displayName: '', color: '#2196F3' };
    state.set('user', user, { trackDirty: false });
  }

  nameInput.addEventListener('change', () => {
    const user = { ...state.get('user'), displayName: nameInput.value.trim() };
    state.set('user', user, { trackDirty: false });
    storeSet('koali-user', JSON.stringify(user));
  });

  // Render recent projects
  renderRecent();

  /**
   * Open a project folder in the workspace. A project whose files are still
   * arriving from the cloud waits for them.
   */
  async function openFolder(root) {
    const found = await detectFolder(root);
    if (found.kind === 'newer') throw new Error('This project was saved by a newer version of Koali. Reload the page to get the latest Koali, then open it again.');
    if (found.kind === 'syncing') { showStillSyncing(root, null, found.converting); return false; }
    if (found.kind === 'legacy') {
      const done = await convertFlow(state, root);
      if (!done) return false;
      const opened = await openFolder(root);
      if (opened) showConversionReport(state, done);
      return opened;
    }
    if (found.kind !== 'v2') throw new Error('This folder doesn\u2019t contain a Koali project.');
    const missing = await missingFiles(root, found.format);
    if (missing.length) { showStillSyncing(root, missing.length); return false; }
    // Old-format files left behind (an interrupted update, or an old Koali tab still saving).
    const { late } = await tidyLeftovers(root).catch(() => ({ late: 0 }));
    if (active.session) { await active.session.close(); active.session = null; }
    state.resetProject();
    state.set('sources.activeSourceId', null, { trackDirty: false });
    active.session = await openSession({
      root, state, format: found.format, user: state.get('user'),
      confirmRestore: async ({ savedAt }) => confirm(`This computer has changes to this project that aren\u2019t in the project folder (last saved ${new Date(savedAt).toLocaleString()}). This can happen if your cloud storage lost them, or if the folder was restored to an earlier version.\n\nPut your changes back?`),
      onEvent: (e) => {
        if (e.type === 'forked') state.set('ui.status', 'Another computer was using this browser\u2019s identity, so Koali gave this one its own.', { trackDirty: false });
        if (e.type === 'clock-skew') state.set('ui.status', `A teammate\u2019s computer clock is ${Math.round(e.aheadMs / 3600000)} hours ahead; their changes may look out of order.`, { trackDirty: false });
      },
    });
    // A browser new to a project that already has coders: which one are you?
    const s = active.session;
    if (!hasChosenIdentity(s.projectId)) {
      const me = state.get('user');
      const coders = (state.get('coders') || []).filter(c => c.id !== s.engine.user);
      const known = (state.get('coders') || []).some(c => c.id === s.engine.user && (c.segments || c.name));
      if (coders.length && !known) {
        const chosen = await pickIdentity(state, coders, me);
        if (chosen) {
          // If you were the lead under your new-to-this-project identity (you created or imported it), stay the lead.
          const wasLead = state.get('project.lead') === s.engine.user;
          s.setIdentity(chosen);
          if (wasLead) { s.ops.takeLead(); s.history.clear(); }
        } else rememberIdentity(s.projectId, s.engine.user);
      } else rememberIdentity(s.projectId, s.engine.user);
    }
    s.ensureMyName(state.get('user')?.displayName);
    state.set('ui.view', 'workspace', { trackDirty: false });
    addRecent(state.get('project.name'));
    if (late) state.set('ui.status', 'Changes made in an older version of Koali after this project was updated weren\u2019t merged; they\u2019re kept in the legacy-backup folder.', { trackDirty: false });
    return true;
  }

  function showStillSyncing(root, count, converting = false) {
    const modal = document.getElementById('modal-content');
    const what = converting
      ? 'Someone has just updated this project to the new format, and the updated files haven\u2019t all arrived on this computer yet.'
      : count == null ? 'Some of this project\u2019s files haven\u2019t fully arrived on this computer yet.'
      : `${count === 1 ? 'One file of this project hasn\u2019t' : `${count} files of this project haven\u2019t`} arrived on this computer yet.`;
    modal.innerHTML = `
      <div class="modal-header"><h2>Still syncing</h2><button class="modal-close" id="sync-wait-close">&times;</button></div>
      <div class="modal-body refi-report">
        <p>${what} Your cloud storage app (OneDrive, Dropbox, Google Drive\u2026) is probably still downloading ${count === 1 ? 'it' : 'them'}.</p>
        <p>Keep the cloud app running, then check again.</p>
      </div>
      <div class="modal-footer"><button class="btn" id="sync-wait-cancel">Cancel</button><button class="btn btn-primary" id="sync-wait-again">Check again</button></div>`;
    state.set('ui.modal', 'still-syncing', { trackDirty: false });
    const close = () => state.set('ui.modal', null, { trackDirty: false });
    modal.querySelector('#sync-wait-close').addEventListener('click', close);
    modal.querySelector('#sync-wait-cancel').addEventListener('click', close);
    modal.querySelector('#sync-wait-again').addEventListener('click', async () => {
      close();
      try { await openFolder(root); } catch (e) { alert(e.message || String(e)); }
    });
  }

  btnImport?.addEventListener('click', () => {
    importProjectFlow(state, { openFolder, ensureUser }).catch(e => {
      console.error('Import failed:', e);
      alert(`Import failed: ${e.message || e}`);
    });
  });

  btnCreate.addEventListener('click', async () => {
    try {
      ensureUser();
      const parent = await window.showDirectoryPicker({ mode: 'readwrite' });
      const name = prompt('Project name:', 'My Research Project');
      if (name === null) return;
      // An empty folder is used as it is; otherwise the project gets its own new folder inside it.
      const target = await projectFolderIn(parent, name || 'Untitled Project');
      await createProjectFolder(target.dir);
      if (await openFolder(target.dir)) {
        active.session.ops.setProjectInfo({ name: name || 'Untitled Project' });
        active.session.ops.takeLead();
        active.session.history.clear();
        addRecent(name || 'Untitled Project');
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Create project failed:', e);
        alert('Failed to create project: ' + e.message);
      }
    }
  });

  btnOpen.addEventListener('click', async () => {
    try {
      ensureUser();
      const root = await window.showDirectoryPicker({ mode: 'readwrite' });
      await openFolder(root);
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('Open project failed:', e);
        alert('Failed to open project: ' + e.message);
      }
    }
  });

  function ensureUser() {
    const user = state.get('user');
    if (!user.displayName) {
      const name = nameInput.value.trim() || prompt('Enter your name:');
      if (!name) throw new Error('Name required');
      const updated = { ...user, displayName: name };
      nameInput.value = name;
      state.set('user', updated, { trackDirty: false });
      storeSet('koali-user', JSON.stringify(updated));
    } else if (!storeGet('koali-user')) {
      storeSet('koali-user', JSON.stringify(user));
    }
  }

  function addRecent(name) {
    if (!name) return;
    const recent = JSON.parse(storeGet('koali-recent') || '[]');
    const filtered = recent.filter(r => r.name !== name);
    filtered.unshift({ name, lastOpened: new Date().toISOString() });
    storeSet('koali-recent', JSON.stringify(filtered.slice(0, 10)));
    renderRecent();
  }

  function renderRecent() {
    const recent = JSON.parse(storeGet('koali-recent') || '[]');
    if (recent.length === 0) {
      recentEl.innerHTML = '';
      return;
    }
    recentEl.innerHTML = `<h3>Recent Projects</h3>` +
      recent.map(r => `<div class="recent-item">${escapeHtml(r.name)}</div>`).join('');
  }
}
