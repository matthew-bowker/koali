/**
 * REFI-QDA import: a .qdpx into a new project folder, and a codebook (.qdc,
 * or the codebook of a .qdpx) into the open project.
 *
 * Safety rules:
 *  - The whole file is read and converted in memory before any folder is touched,
 *    so a damaged or unsupported file fails without leaving anything behind.
 *  - A project is only ever written into an empty folder, or into a new folder
 *    Koali creates inside the one chosen. Nothing that already exists is overwritten.
 *  - koali.json is written last, so an interrupted import never looks like a
 *    complete project; the new project is then opened from what's on disk.
 *  - Codebook import only adds codes and themes, and Ctrl+Z undoes it.
 */
import { unpackQdpx } from '../refi/qdpx.js';
import { fromQde, fromQdc } from '../refi/parse.js';
import { refiToKoali, mergeImportedCodebook } from '../refi/refi-to-koali.js';
import { escapeHtml, htmlToPlainText, sanitizeNoteHtml, plainTextToHtml } from '../utils/html-safety.js';
import { safeName } from './refi-export.js';
import { uuid } from '../utils/uuid.js';
import { KoaliStorage } from '../storage.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const tick = () => new Promise(r => setTimeout(r, 0));
const isZip = (bytes) => bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4B;
// Files the system puts in folders; a folder holding only these counts as empty.
const SYSTEM_FILES = /^(\.DS_Store|\.localized|Thumbs\.db|desktop\.ini|\._.*)$/i;

/** Ask for one file. Resolves to a File, or null if the person cancels. */
export async function pickFile({ description, accept }) {
  if (typeof window.showOpenFilePicker === 'function') {
    try {
      const [handle] = await window.showOpenFilePicker({ types: [{ description, accept }], multiple: false });
      return handle ? await handle.getFile() : null;
    } catch (e) {
      if (e?.name === 'AbortError') return null;
      if (e?.name !== 'SecurityError' && e?.name !== 'TypeError') throw e;
      // Fall through to a plain file input (e.g. the click is no longer recent enough).
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = Object.values(accept).flat().join(',');
    input.style.display = 'none';
    const done = (file) => { input.remove(); resolve(file); };
    input.addEventListener('change', () => done(input.files?.[0] || null));
    input.addEventListener('cancel', () => done(null));
    document.body.appendChild(input);
    input.click();
  });
}

// ── Modal helpers ──

function showModal(state, id, html) {
  const modal = document.getElementById('modal-content');
  modal.innerHTML = html;
  state.set('ui.modal', id, { trackDirty: false });
  return modal;
}
const closeModal = (state) => state.set('ui.modal', null, { trackDirty: false });

function noticeList(notices, heading = 'Good to know') {
  if (!notices.length) return '';
  return `<h4>${escapeHtml(heading)}</h4><ul class="refi-report-notes">${notices.map(n => `<li>${escapeHtml(n.message ?? n)}</li>`).join('')}</ul>`;
}

/** The import report's three lists: not imported, worth checking, adapted on the way in. */
function reportSections(notices) {
  const of = (level) => notices.filter(n => n.level === level);
  return noticeList(of('check'), 'Check these') + noticeList(of('missing'), 'Not imported') + noticeList(of('info'), 'Good to know');
}

/** "a, b and c" */
const andList = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] || '');

function countLine(c) {
  const parts = [
    plural(c.documents, 'document', 'documents'),
    plural(c.codes, 'code', 'codes'),
    plural(c.segments, 'coded passage', 'coded passages'),
    plural(c.notes, 'note', 'notes'),
  ];
  if (c.themes) parts.push(plural(c.themes, 'theme', 'themes'));
  if (c.groups) parts.push(plural(c.groups, 'document group', 'document groups'));
  return andList(parts);
}

// ── Project import ──

/** Read and convert a .qdpx entirely in memory. Throws with a plain-language message. */
export async function readQdpx(file, user) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isZip(bytes)) throw new Error('This isn\u2019t a .qdpx file (a REFI-QDA project exported from NVivo, ATLAS.ti, MAXQDA, QualCoder or Koali).');
  const pkg = unpackQdpx(bytes);
  const { model, report: parseReport } = fromQde(pkg.qde);
  const result = refiToKoali(
    { model, readText: pkg.readText, readBytes: pkg.readBytes, readKoali: pkg.readKoali },
    { userId: user?.id || null, projectId: uuid(), htmlToText: htmlToPlainText, sanitizeHtml: sanitizeNoteHtml, plainToHtml: plainTextToHtml },
  );
  // The parser's own warnings are things to check; its notes are informational.
  const extra = parseReport.map(n => ({ level: n.level === 'warn' ? 'check' : 'info', message: n.message }));
  if (pkg.qdeLossy) extra.push({ level: 'check', message: 'Some characters in the project file couldn\u2019t be read (shown as \uFFFD)' });
  if (pkg.duplicates.length) extra.push({ level: 'info', message: `${plural(pkg.duplicates.length, 'file', 'files')} in the package with the same name as another (apart from capitals) ${pkg.duplicates.length === 1 ? 'was' : 'were'} skipped` });
  result.report.notices.unshift(...extra);
  return { result, origin: model.origin || null };
}

async function isEmptyFolder(dir) {
  for await (const [name] of dir) if (!SYSTEM_FILES.test(name)) return false;
  return true;
}

/**
 * The folder to write the project into: the chosen folder if it's empty,
 * otherwise a new folder inside it. Names are compared the way Mac and Windows
 * disks do (ignoring case and accent encoding), and the new folder is checked to
 * be empty after it's made, so an existing folder is never written into.
 */
async function projectFolderIn(parent, projectName) {
  if (await isEmptyFolder(parent)) return { dir: parent, name: parent.name, created: false };
  const key = (n) => n.normalize('NFC').toLowerCase();
  const taken = new Set();
  for await (const [name] of parent) taken.add(key(name));
  const base = safeName(projectName, 'Imported project').normalize('NFC');
  for (let i = 1; i < 1000; i++) {
    const name = i === 1 ? base : `${base} (${i})`;
    if (taken.has(key(name))) continue;
    const dir = await parent.getDirectoryHandle(name, { create: true });
    if (await isEmptyFolder(dir)) return { dir, name, created: true, parentName: parent.name };
    taken.add(key(name));
  }
  throw new Error('Koali couldn\u2019t make a new folder for the project there. Choose an empty folder instead.');
}

/** While an import is saving, its dialog stays open and the home page buttons are off. */
function lockWhileSaving(state, locked) {
  state.set('ui.modalLocked', locked, { trackDirty: false });
  for (const id of ['btn-create-project', 'btn-open-project', 'btn-import-project']) {
    const b = document.getElementById(id);
    if (b) b.disabled = locked;
  }
}

/** Write a converted project into storage.dirHandle. koali.json goes last. */
async function writeProject(storage, result, onProgress) {
  const jobs = [];
  for (const s of result.sources) {
    jobs.push(() => storage.writeFile(`sources/${s.entry.textFile}`, s.text));
    if (s.render) jobs.push(() => storage.writeFile(`sources/${s.entry.renderFile}`, JSON.stringify(s.render)));
    if (s.original) jobs.push(() => storage.writeFile(`sources/${s.original.file}`, s.original.bytes));
  }
  jobs.push(() => storage.writeJSON('sources/manifest.json', { sources: result.sources.map(s => s.entry), groups: result.groups }));
  for (const [id, coding] of Object.entries(result.codings)) jobs.push(() => storage.writeJSON(`coding/${id}.coding.json`, coding));
  for (const note of Object.values(result.notes.items)) jobs.push(() => storage.writeJSON(`notes/${note.id}.json`, note));
  jobs.push(() => storage.writeJSON('notes/manifest.json', { notes: result.notes.manifest }));
  jobs.push(() => storage.writeJSON('codebook.json', result.codebook));
  jobs.push(() => storage.writeJSON('themes.json', result.themes));
  jobs.push(() => storage.writeJSON('queries/saved-queries.json', { queries: result.queries.saved }));
  jobs.push(() => storage.writeJSON('settings.json', { users: {} }));
  jobs.push(() => storage.writeJSON('.koali/sync-log.json', { lastSync: result.project.created, users: {}, pendingConflicts: [] }));
  jobs.push(() => storage.writeJSON('koali.json', result.project));
  for (let i = 0; i < jobs.length; i++) {
    if (i % 10 === 0) { onProgress(i, jobs.length); await tick(); }
    await jobs[i]();
  }
  onProgress(jobs.length, jobs.length);
}

/**
 * The home page's "Import a REFI-QDA project" flow.
 * `openProject(data)` loads a project read from disk into the workspace.
 */
export async function importProjectFlow(state, storage, { openProject, ensureUser }) {
  const file = await pickFile({ description: 'REFI-QDA project', accept: { 'application/zip': ['.qdpx'] } });
  if (!file) return;
  let read;
  try {
    read = await readQdpx(file, state.get('user'));
  } catch (e) {
    console.error('REFI-QDA import failed:', e);
    alert(`Koali couldn\u2019t import \u201C${file.name}\u201D. ${e.message || e}`);
    return;
  }
  const { result, origin } = read;
  const from = origin ? ` from ${escapeHtml(origin.replace(/\s+[\d.]+$/, ''))}` : '';
  const notComing = result.report.notices.filter(n => n.level === 'missing');
  const modal = showModal(state, 'refi-import', `
    <div class="modal-header"><h2>Import \u201C${escapeHtml(result.project.name)}\u201D</h2><button class="modal-close" id="refi-import-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p>This project${from} has ${escapeHtml(countLine(result.report.counts))}.</p>
      ${noticeList(notComing, 'Won\u2019t be imported')}
      <p>Choose a folder to save it in. Nothing already in that folder will be changed.</p>
      <p class="refi-report-footnote" id="refi-import-progress"></p>
    </div>
    <div class="modal-footer">
      <button class="btn" id="refi-import-cancel">Cancel</button>
      <button class="btn btn-primary" id="refi-import-go">Choose folder\u2026</button>
    </div>`);
  const progress = modal.querySelector('#refi-import-progress');
  const goBtn = modal.querySelector('#refi-import-go');
  let busy = false;
  const cancel = () => { if (!busy) closeModal(state); };
  modal.querySelector('#refi-import-close').addEventListener('click', cancel);
  modal.querySelector('#refi-import-cancel').addEventListener('click', cancel);

  goBtn.addEventListener('click', async () => {
    if (busy) return;
    let parent;
    try {
      ensureUser();
      // Opened straight from the click, while the browser still counts it as one.
      parent = await window.showDirectoryPicker({ mode: 'readwrite' });
    } catch (e) {
      if (e?.name !== 'AbortError') alert(e.message || String(e));
      return;
    }
    busy = true;
    goBtn.disabled = true;
    modal.querySelector('#refi-import-cancel').disabled = true;
    lockWhileSaving(state, true);
    let target;
    try {
      target = await projectFolderIn(parent, result.project.name);
      // Written and read back through its own storage, bound to the new folder,
      // so nothing else the app does meanwhile can redirect these writes.
      const out = new KoaliStorage(state);
      out.dirHandle = target.dir;
      // The person may have typed their name after the file was read.
      const me = state.get('user');
      if (me?.id && !result.project.creators.includes(me.id)) result.project.creators = [me.id];
      await writeProject(out, result, (i, n) => { progress.textContent = `Saving\u2026 ${Math.round((100 * i) / n)}%`; });
      progress.textContent = 'Opening the project\u2026';
      const data = await out.openProject();
      busy = false;
      lockWhileSaving(state, false);
      // Nothing left over from an earlier project may be saved into the new folder.
      state.clearDirty();
      storage.dirHandle = target.dir;
      openProject(data);
    } catch (e) {
      busy = false;
      lockWhileSaving(state, false);
      console.error('Writing the imported project failed:', e);
      const where = target ? `the folder \u201C${target.name}\u201D` : 'the folder you chose';
      progress.textContent = '';
      goBtn.disabled = false;
      modal.querySelector('#refi-import-cancel').disabled = false;
      alert(`Koali couldn\u2019t finish saving the project (${e.message || e}). ${target ? `${where} may be incomplete; it won\u2019t open as a project, so you can delete it and try again.` : ''}`);
      return;
    }
    const written = Object.values(state.get('codings') || {}).reduce((n, c) => n + (c.segments || []).length, 0);
    const notices = [...result.report.notices];
    if (written !== result.report.counts.segments || (state.get('sources.manifest') || []).length !== result.report.counts.documents) {
      notices.unshift({ level: 'check', message: 'What Koali read back from the folder doesn\u2019t match what it imported. Check the project, and keep the .qdpx file.' });
    }
    showImportReport(state, result, target, notices);
  });
}

function showImportReport(state, result, target, notices) {
  const where = target.created
    ? `It\u2019s saved in a new folder, \u201C${escapeHtml(target.name)}\u201D, inside \u201C${escapeHtml(target.parentName)}\u201D.`
    : `It\u2019s saved in the folder \u201C${escapeHtml(target.name)}\u201D.`;
  const modal = showModal(state, 'refi-import-report', `
    <div class="modal-header"><h2>Project imported</h2><button class="modal-close" id="refi-done-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p class="refi-report-headline">\u2713 Imported ${escapeHtml(countLine(result.report.counts))}.</p>
      <p>${where} Your .qdpx file hasn\u2019t been changed.</p>
      ${reportSections(notices)}
    </div>
    <div class="modal-footer"><button class="btn btn-primary" id="refi-done-ok">Done</button></div>`);
  const close = () => closeModal(state);
  modal.querySelector('#refi-done-close').addEventListener('click', close);
  modal.querySelector('#refi-done-ok').addEventListener('click', close);
}

// ── Codebook import ──

/** Codes and sets from a .qdc, or from the codebook inside a .qdpx / .qde. */
export async function readCodebook(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isZip(bytes)) {
    const { model } = fromQde(unpackQdpx(bytes).qde);
    return { codes: model.codes, sets: model.sets };
  }
  const text = new TextDecoder().decode(bytes);
  try {
    return fromQdc(text).model;
  } catch (e) {
    if (!/not a REFI-QDA codebook/.test(e.message)) throw e;
    try {
      const { model } = fromQde(text);
      return { codes: model.codes, sets: model.sets };
    } catch {
      throw e;
    }
  }
}

/** Settings → "Import REFI-QDA Codebook". Adds codes and themes; Ctrl+Z undoes it. */
export async function importCodebookFlow(state) {
  const file = await pickFile({ description: 'REFI-QDA codebook', accept: { 'application/xml': ['.qdc', '.xml'], 'application/zip': ['.qdpx'] } });
  if (!file) return;
  let book;
  try {
    book = await readCodebook(file);
  } catch (e) {
    console.error('Codebook import failed:', e);
    alert(`Koali couldn\u2019t import \u201C${file.name}\u201D. ${e.message || e}`);
    return;
  }
  const merged = mergeImportedCodebook(
    { codes: state.get('codebook.codes') || [], themes: state.get('themes.themes') || [] },
    book,
    { userId: state.get('user.id') || null },
  );
  const changed = merged.added || merged.themesAdded || merged.themesUpdated;
  if (changed) {
    state.pushUndo();
    state.set('codebook', { ...state.get('codebook'), codes: merged.codes, modified: new Date().toISOString(), modifiedBy: state.get('user.id') });
    state.set('themes', { ...(state.get('themes') || { version: 1 }), themes: merged.themes });
    state.logActivity?.('import-codebook', `Imported ${merged.added} codes from ${file.name}`);
  }
  const lines = [];
  if (merged.added) lines.push(`${plural(merged.added, 'code was', 'codes were')} added.`);
  if (merged.matched) lines.push(`${plural(merged.matched, 'code was', 'codes were')} already in your codebook, so ${merged.matched === 1 ? 'it was' : 'they were'} left as ${merged.matched === 1 ? 'it is' : 'they are'}.`);
  if (merged.themesAdded) lines.push(`${plural(merged.themesAdded, 'theme was', 'themes were')} added.`);
  if (merged.themesUpdated) lines.push(`${plural(merged.themesUpdated, 'existing theme gained', 'existing themes gained')} codes from the file.`);
  if (!lines.length) lines.push('The file has no codes.');
  const modal = showModal(state, 'refi-codebook-report', `
    <div class="modal-header"><h2>${changed ? 'Codebook imported' : 'Nothing new to import'}</h2><button class="modal-close" id="refi-cb-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p class="refi-report-headline">${changed ? '\u2713 ' : ''}From \u201C${escapeHtml(file.name)}\u201D:</p>
      <ul class="refi-report-notes">${lines.map(l => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
      ${noticeList(merged.notices)}
      ${changed ? '<p class="refi-report-footnote">Changed your mind? Press Ctrl+Z (\u2318Z on a Mac) to undo the import.</p>' : ''}
    </div>
    <div class="modal-footer"><button class="btn btn-primary" id="refi-cb-ok">Done</button></div>`);
  const close = () => closeModal(state);
  modal.querySelector('#refi-cb-close').addEventListener('click', close);
  modal.querySelector('#refi-cb-ok').addEventListener('click', close);
}
