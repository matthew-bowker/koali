/**
 * REFI-QDA export for projects still in the legacy (JSON folder) format.
 *
 * Runs the whole conversion in memory: rebuild each source's canonical text,
 * remap coded segments onto it, map to REFI-QDA, zip. Nothing in the project
 * folder is written, so this is also a safe dry run of the in-place conversion.
 *
 * Resilience rules:
 *  - The export is built completely before the save dialog opens (Chrome empties
 *    the chosen file as soon as it's picked), then written straight away. If the
 *    click that started the export has expired, a dialog asks for a fresh one.
 *  - One unreadable or corrupt document never stops the export; it is reported.
 *  - Original files are only read when their bytes go into the package.
 *  - A failed write is aborted so the chosen file isn't left half-written.
 */
import { buildLegacyMapping, remapSegments } from '../project/legacy-remap.js';
import { buildModel } from '../themagic/model.js';
import { layout } from '../themagic/placement.js';
import { koaliToRefi, koaliToQdcModel } from '../refi/koali-mapping.js';
import { toQde, toQdc } from '../refi/serialize.js';
import { packQdpx } from '../refi/qdpx.js';
import { parseText } from '../parsers/text.js';
import { parseVTT } from '../parsers/vtt.js';
import { parseSRT } from '../parsers/srt.js';
import { parseZoomJSON } from '../parsers/zoom-json.js';
import { parseDOCX } from '../parsers/docx.js';
import { parsePDF } from '../parsers/pdf.js';
import { downloadBlob } from '../utils/export.js';
import { escapeHtml, htmlToPlainText } from '../utils/html-safety.js';
import { KOALI_ORIGIN } from '../version.js';
import { active } from '../project/active.js';

const PARSERS = {
  'text': parseText,
  'transcript-vtt': parseVTT,
  'transcript-srt': parseSRT,
  'transcript-zoom-json': parseZoomJSON,
  'docx': parseDOCX,
  'transcript-teams-docx': parseDOCX,
  'pdf': parsePDF,
};

const STATUS_LABELS = {
  exact: 'Exported',
  shifted: 'Exported',
  relocated: 'Exported',
  ambiguous: 'Exported \u2014 check it\u2019s the right passage',
  changed: 'Exported \u2014 the document\u2019s text has changed, check the passage',
  unplaced: 'Not exported \u2014 text not found in the document',
  'missing-document': 'Not exported \u2014 document couldn\u2019t be read',
  'deleted-code': 'Not exported \u2014 its code was deleted',
};

const CACHE_TIMEOUT_MS = 4000;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const quote = (s) => `\u201C${s}\u201D`;
const tick = () => new Promise(r => setTimeout(r, 0)); // let the UI paint between heavy steps

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);
}

/** Does a parse result look like what this source type's parser produces? */
function plausibleParse(type, parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  if (type.startsWith('transcript-')) return Array.isArray(parsed.cues);
  if (type === 'docx') return typeof parsed.html === 'string' || Array.isArray(parsed.cues);
  if (type === 'pdf') return Array.isArray(parsed.pages) && parsed.pages.every(p => p && typeof p.text === 'string');
  return typeof parsed.text === 'string';
}

/**
 * Load what the old viewer showed for a source: the browser's cached parse if
 * it looks right (exactly what was displayed), otherwise a fresh parse of the
 * original, but only if its size matches the manifest (an older bug let a
 * same-named import overwrite another document's original). Never throws:
 * failures come back as { parsed: null, problem }.
 *
 * `needBytes` asks for the original file's bytes (only when they go into the package).
 */
async function loadLegacyDocument(source, storage, { needBytes = false } = {}) {
  const type = source.type || '';
  let parsed = null;
  try {
    const cached = await withTimeout(storage.getCached(`parsed-${source.id}`), CACHE_TIMEOUT_MS);
    if (plausibleParse(type, cached)) parsed = cached;
  } catch { /* no usable cache; fall back to the original */ }

  let file = null, problem = null;
  if (!parsed || needBytes) {
    try {
      file = await storage.readFile(`sources/${source.filename}`);
    } catch (e) {
      problem = e?.name === 'NotFoundError' || e?.name === 'TypeMismatchError' ? 'missing' : 'unreadable';
    }
    if (file && source.size && file.size !== source.size) { file = null; problem = 'replaced'; }
  }
  if (!parsed) {
    const parser = PARSERS[type];
    if (!parser) problem = problem || 'unsupported';
    else if (file) {
      try { parsed = await parser(file); } catch { parsed = null; }
      // A Teams transcript saved as DOCX parses to cues; accept the parser's own type too.
      if (!plausibleParse(type, parsed) && !plausibleParse(parsed?.type || '', parsed)) { parsed = null; problem = 'corrupt'; }
    }
  }
  let bytes = null;
  if (parsed && needBytes && file) {
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { /* exported as text only */ }
  }
  return { parsed, bytes, problem: parsed ? null : problem || 'missing' };
}

/**
 * An imported document (canonical text model): its .txt is the text and its
 * coded passages already point into it, so nothing is re-parsed or remapped.
 * Never throws: failures come back as { text: null, problem }.
 */
async function loadCanonicalDocument(source, storage, { needBytes = false } = {}) {
  let text;
  try {
    text = await (await storage.readFile(`sources/${source.textFile}`)).text();
  } catch (e) {
    return { text: null, problem: e?.name === 'NotFoundError' || e?.name === 'TypeMismatchError' ? 'missing' : 'unreadable' };
  }
  let render = null;
  if (source.renderFile) {
    try { render = JSON.parse(await (await storage.readFile(`sources/${source.renderFile}`)).text()); } catch { /* text only */ }
  }
  let bytes = null;
  if (needBytes && source.originalFile) {
    try { bytes = new Uint8Array(await (await storage.readFile(`sources/${source.originalFile}`)).arrayBuffer()); } catch { /* exported as text only */ }
  }
  return { text, render, bytes, problem: null };
}

function documentProblemMessage(title, problem, lostCount) {
  const lost = lostCount ? ` ${lostCount === 1 ? 'Its coded segment wasn\u2019t' : `Its ${lostCount} coded segments weren\u2019t`} exported either.` : '';
  const why = {
    missing: 'its file is missing from your project folder',
    replaced: 'the copy in your project folder has been replaced by a different file with the same name',
    unreadable: 'Koali couldn\u2019t open its file (it may still be downloading from your cloud storage)',
    corrupt: 'its file couldn\u2019t be read (it may be damaged)',
    unsupported: 'Koali can\u2019t read this type of file',
  }[problem] || 'its file couldn\u2019t be read';
  return `${quote(title)} wasn\u2019t exported because ${why}.${lost}`;
}

/** Convert the current legacy project in memory. Returns everything the export and the report need. */
export async function convertLegacyProject(state, storage, onProgress = () => {}, opts = {}) {
  const { pdfAsText = true, includeDocx = true } = opts;
  const manifest = Array.isArray(state.get('sources.manifest')) ? state.get('sources.manifest') : [];
  const codings = opts.codings || state.get('codings') || {};
  const rows = []; // one per segment: { source, seg, status, newText }
  const totals = { exact: 0, shifted: 0, relocated: 0, ambiguous: 0, unplaced: 0 };
  const missingDocs = []; // { title, problem, segmentIds }
  const sources = [];
  const newCodings = {};

  // When each note was created tells the remapper which note badges already existed when a segment was coded.
  const noteCreated = new Map(Object.values(state.get('notes.items') || {}).filter(n => n?.id && n.created).map(n => [n.id, n.created]));

  const giveUp = (src, segments, problem) => {
    missingDocs.push({ title: src.title, problem, segmentIds: segments.map(s => s.id) });
    sources.push({ ...src, text: null, textMissingReported: true });
    newCodings[src.id] = { segments };
    for (const seg of segments) rows.push({ source: src.title, seg, status: 'missing-document', newText: '' });
  };

  for (let i = 0; i < manifest.length; i++) {
    const src = manifest[i];
    if (!src || !src.id) continue;
    onProgress(`Preparing ${src.title} (${i + 1} of ${manifest.length})\u2026`);
    await tick();
    const segments = (Array.isArray(codings[src.id]?.segments) ? codings[src.id].segments : []).filter(Boolean);
    const needBytes = (src.type === 'docx' && includeDocx) || (src.type === 'pdf' && !pdfAsText);
    if (src.textModel === 'canonical') {
      const doc = await loadCanonicalDocument(src, storage, { needBytes });
      if (doc.text == null) { giveUp(src, segments, doc.problem); continue; }
      // Positions point into the .txt. If that file was changed outside Koali, a
      // passage may no longer fit or may now cover different words: say so.
      const checked = segments.map(seg => {
        const s = seg.start?.offset, e = seg.end?.offset;
        if (seg.deleted || seg.unplaced) return seg;
        if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e > doc.text.length || s >= e) {
          totals.unplaced++;
          rows.push({ source: src.title, seg, status: 'unplaced', newText: '' });
          return { ...seg, unplaced: true };
        }
        const now = doc.text.slice(s, e);
        const status = typeof seg.text === 'string' && seg.text !== now ? 'changed' : 'exact';
        totals[status] = (totals[status] || 0) + 1;
        rows.push({ source: src.title, seg, status, newText: now });
        return seg;
      });
      newCodings[src.id] = { segments: checked };
      sources.push({ ...src, text: doc.text, render: doc.render, originalBytes: doc.bytes });
      continue;
    }
    const doc = await loadLegacyDocument(src, storage, { needBytes });
    if (!doc.parsed) { giveUp(src, segments, doc.problem); continue; }

    let mapping, result;
    try {
      mapping = buildLegacyMapping(src.type, doc.parsed);
      result = remapSegments(mapping, segments, { noteCreated });
    } catch {
      giveUp(src, segments, 'corrupt');
      continue;
    }
    for (const [k, v] of Object.entries(result.counts)) totals[k] += v;
    for (const seg of result.segments) rows.push({ source: src.title, seg, status: seg.status, newText: seg.text });
    for (const seg of result.unplaced) rows.push({ source: src.title, seg, status: 'unplaced', newText: '' });
    newCodings[src.id] = { segments: [...result.segments, ...result.unplaced.map(s => ({ ...s, unplaced: true }))] };
    sources.push({ ...src, text: mapping.text, render: mapping.render, originalBytes: doc.bytes });
  }

  // Coders: the current user has a name; imported projects also know their coders' names.
  const me = state.get('user') || {};
  const users = me.id ? [{ id: me.id, name: me.displayName || 'Me', color: me.color }] : [];
  const known = Array.isArray(state.get('project.users')) ? state.get('project.users') : [];
  for (const u of known) if (u?.id && u.id !== me.id) users.push({ id: u.id, name: u.name || 'Coder', color: u.color });
  const noteItems = state.get('notes.items') || {};
  const noteRefs = Array.isArray(state.get('notes.manifest')) ? state.get('notes.manifest') : [];
  const notes = noteRefs.map(r => noteItems[r?.id]).filter(Boolean);

  return {
    input: {
      project: state.get('project') || {},
      users,
      codes: state.get('codebook.codes') || [],
      sources,
      codings: newCodings,
      notes,
      themes: state.get('themes.themes') || [],
      groups: state.get('sources.groups') || [],
      queries: state.get('queries.saved') || [],
      map: themagicPositions(state),
    },
    totals, rows, missingDocs,
    /** Plain-language problems (for callers that only need "anything wrong?"). */
    get issues() { return missingDocs.map(d => documentProblemMessage(d.title, d.problem, d.segmentIds.length)); },
  };
}

/** Where everything sits on the Themagic map (absolute positions, as shown), for the export. */
export function themagicPositions(state) {
  try {
    const model = buildModel({ codes: state.get('codebook.codes') || [], themes: state.get('themes.themes') || [], themeMap: state.get('themeMap'), codings: {} });
    if (!model.themes.length && !model.codes.some(c => c.onMap)) return null;
    const lay = layout(model);
    return { themes: Object.fromEntries(lay.themes), codes: Object.fromEntries(lay.codes) };
  } catch (e) {
    console.warn('The map couldn\u2019t be included in the export:', e);
    return null;
  }
}

/** A file name every OS accepts: no reserved characters, controls, leading/trailing dots or spaces, bounded length. */
export function safeName(s, fallback = 'koali-project') {
  let n = String(s ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (n.length > 100) n = n.slice(0, 100).trim();
  return n || fallback;
}

/**
 * Ask where to save, while the click still counts as a user gesture.
 * Returns { handle, name } | { download: true, name } | null (cancelled).
 */
async function chooseSaveTarget(suggestedName, description, mime, ext) {
  if (typeof window.showSaveFilePicker !== 'function') return { download: true, name: suggestedName };
  try {
    const handle = await window.showSaveFilePicker({ suggestedName, types: [{ description, accept: { [mime]: [ext] } }] });
    return { handle, name: handle.name || suggestedName };
  } catch (e) {
    if (e?.name === 'AbortError') return null;
    // Picker unavailable here (e.g. sandboxed or blocked): use a download and say so.
    return { download: true, name: suggestedName, fallbackReason: e?.message || 'picker unavailable' };
  }
}

/** Write bytes to the target. On failure the partial write is discarded and the file is downloaded instead. */
async function writeTarget(target, bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  if (target.handle) {
    let writable = null;
    try {
      writable = await target.handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return { savedAs: target.name, downloaded: false };
    } catch (e) {
      try { await writable?.abort(); } catch { /* already closed */ }
      downloadBlob(blob, target.name);
      return { savedAs: target.name, downloaded: true, writeError: e?.message || String(e) };
    }
  }
  downloadBlob(blob, target.name);
  return { savedAs: target.name, downloaded: true, fallbackReason: target.fallbackReason };
}

let exporting = false;
export const isExporting = () => exporting;

/** Run `fn` once no other dialog is open (an export must never cover a note being written). */
function whenDialogFree(state, fn) {
  const modal = state.get('ui.modal');
  if (modal == null || modal === 'settings') { fn(); return; }
  const unsubscribe = state.subscribe('ui.modal', (m) => {
    if (m == null) { unsubscribe(); fn(); }
  });
}

/**
 * Save finished bytes. Chrome only shows the save dialog shortly after a click,
 * and it empties the chosen file as soon as it is picked, so the dialog opens
 * only once the export is complete and the write follows immediately. If the
 * click has expired, a small dialog asks for a fresh one.
 */
async function saveWhenReady(state, { bytes, name, description, mime, ext }) {
  const save = async () => {
    const target = await chooseSaveTarget(name, description, mime, ext);
    if (!target) return null;
    return writeTarget(target, bytes, mime);
  };
  const activationAlive = typeof navigator !== 'undefined' && navigator.userActivation ? navigator.userActivation.isActive : true;
  if (activationAlive || typeof window.showSaveFilePicker !== 'function') return save();

  return new Promise((resolve) => {
    whenDialogFree(state, () => {
      const modal = document.getElementById('modal-content');
      modal.innerHTML = `
        <div class="modal-header"><h2>Your export is ready</h2><button class="modal-close" id="refi-ready-close">&times;</button></div>
        <div class="modal-body"><p>Choose where to save <strong>${escapeHtml(name)}</strong>.</p></div>
        <div class="modal-footer">
          <button class="btn" id="refi-ready-cancel">Cancel</button>
          <button class="btn btn-primary" id="refi-ready-save">Save\u2026</button>
        </div>`;
      state.set('ui.modal', 'refi-ready', { trackDirty: false });
      let done = false;
      const finish = (result) => { if (done) return; done = true; resolve(result); };
      const cancel = () => { state.set('ui.modal', null, { trackDirty: false }); finish(null); };
      modal.querySelector('#refi-ready-close').addEventListener('click', cancel);
      modal.querySelector('#refi-ready-cancel').addEventListener('click', cancel);
      modal.querySelector('#refi-ready-save').addEventListener('click', async () => {
        const result = await save(); // a fresh click, so the save dialog is allowed
        if (!result) return;          // cancelled the picker: keep this dialog open to try again
        state.set('ui.modal', null, { trackDirty: false });
        finish(result);
      });
    });
  });
}

export async function exportProjectQdpx(state, storage, { pdfAsText = true, crlf = false } = {}) {
  if (exporting) return;
  exporting = true;
  const setStatus = (s) => state.set('ui.status', s, { trackDirty: false });
  try {
    // 1. Build everything in memory. No file anywhere is touched yet.
    // Everyone's passages, or only yours while you code independently and aren't the lead.
    const conversion = await convertLegacyProject(state, storage, setStatus, { pdfAsText, includeDocx: true, codings: active.session?.exportCodings() });
    setStatus('Building the REFI-QDA project\u2026');
    await tick();
    const result = koaliToRefi(conversion.input, { origin: KOALI_ORIGIN, pdfAsText, crlf, htmlToText: htmlToPlainText });
    const zip = packQdpx({ qde: toQde(result.model), files: result.files });

    // 2. Only now ask where to save, and write straight away.
    setStatus('Export ready');
    const saved = await saveWhenReady(state, {
      bytes: zip, name: `${safeName(state.get('project.name'))}.qdpx`,
      description: 'REFI-QDA Project', mime: 'application/zip', ext: '.qdpx',
    });
    if (!saved) { setStatus('Export cancelled'); return; }

    const notices = [];
    if (saved.writeError) notices.push(`Koali couldn\u2019t save to the file you chose (${saved.writeError}), so it was downloaded to your Downloads folder instead.`);
    else if (saved.fallbackReason) notices.push('Your browser didn\u2019t let Koali ask where to save, so the file was downloaded to your Downloads folder.');
    for (const d of conversion.missingDocs) {
      const lost = d.segmentIds.filter(id => !result.deletedCodeSegmentIds.has(id)).length;
      notices.push(documentProblemMessage(d.title, d.problem, lost));
    }
    notices.push(...result.report.map(r => r.message));

    const summary = summarize(conversion, result.deletedCodeSegmentIds);
    setStatus(`Exported ${saved.savedAs}: ${summary.headline}`);
    whenDialogFree(state, () => showExportReport(state, conversion, notices, saved, result.deletedCodeSegmentIds));
  } finally {
    exporting = false;
  }
}

export async function exportCodebookQdc(state) {
  const codes = (state.get('codebook.codes') || []).filter(c => c && !c.deleted && !c.mergedInto);
  if (!codes.length) {
    alert('There are no codes to export yet.');
    return;
  }
  const qdc = toQdc(koaliToQdcModel({ codes: state.get('codebook.codes') || [], themes: state.get('themes.themes') || [] }, { origin: KOALI_ORIGIN }));
  const saved = await saveWhenReady(state, {
    bytes: new TextEncoder().encode(qdc), name: `${safeName(state.get('project.name'))}.qdc`,
    description: 'REFI-QDA Codebook', mime: 'application/xml', ext: '.qdc',
  });
  if (!saved) { state.set('ui.status', 'Export cancelled', { trackDirty: false }); return; }
  state.set('ui.status', saved.downloaded ? `Codebook downloaded as ${saved.savedAs}` : `Codebook exported to ${saved.savedAs}`, { trackDirty: false });
}

// ── Report ──

function summarize(conversion, deletedCodeSegmentIds) {
  // Segments on codes the researcher deleted are gone by choice; a notice covers
  // them, and they don't count towards "N of M exported".
  const rows = conversion.rows.filter(r => !deletedCodeSegmentIds.has(r.seg.id));
  const total = rows.length;
  const check = rows.filter(r => r.status === 'ambiguous');
  const changed = rows.filter(r => r.status === 'changed');
  const missingPassages = rows.filter(r => r.status === 'unplaced');
  const notExported = rows.filter(r => r.status === 'unplaced' || r.status === 'missing-document').length;
  let headline;
  if (total === 0) headline = deletedCodeSegmentIds.size ? 'No coded segments were exported.' : 'This project doesn\u2019t have any coded segments yet.';
  else if (notExported === 0) headline = total === 1 ? 'Your coded segment was exported.' : `All ${total} coded segments were exported.`;
  else headline = `${total - notExported} of ${plural(total, 'coded segment was', 'coded segments were')} exported.`;
  return { total, check, changed, missingPassages, notExported, headline };
}

// Cells starting with these are treated as formulas by spreadsheet apps.
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export function reportCsv(conversion, deletedCodeSegmentIds = new Set(), codes = []) {
  const codeName = new Map((codes || []).map(c => [c.id, c.name]));
  const lines = ['Document,Code,Coded text,Result,Text as exported'];
  for (const r of conversion.rows) {
    const status = deletedCodeSegmentIds.has(r.seg.id) ? 'deleted-code' : r.status;
    lines.push([r.source, codeName.get(r.seg.codeId) || '', r.seg.legacyText ?? r.seg.text, STATUS_LABELS[status] || status, r.newText].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n'); // BOM so Excel reads UTF-8
}

function passageList(rows) {
  const text = (r) => r.seg.legacyText ?? r.seg.text ?? '';
  return `<ul class="refi-report-list">${rows.slice(0, 100).map(r => `
    <li><span class="refi-report-doc">${escapeHtml(r.source)}</span>
    \u201C${escapeHtml(text(r).slice(0, 140))}${text(r).length > 140 ? '\u2026' : ''}\u201D</li>`).join('')}
    ${rows.length > 100 ? `<li>\u2026and ${rows.length - 100} more (see the downloaded list)</li>` : ''}</ul>`;
}

/** Plain-language summary of an export: did everything come across, and is there anything to check? */
export function showExportReport(state, conversion, notices, saved, deletedCodeSegmentIds = new Set()) {
  const modal = document.getElementById('modal-content');
  const { total, check, changed, missingPassages, notExported, headline } = summarize(conversion, deletedCodeSegmentIds);
  const tools = 'NVivo, ATLAS.ti, MAXQDA, QualCoder or any other tool that supports REFI-QDA';
  const where = saved.downloaded
    ? `<strong>${escapeHtml(saved.savedAs)}</strong> was saved to your Downloads folder. It\u2019s ready to open in ${tools}.`
    : `<strong>${escapeHtml(saved.savedAs)}</strong> is ready to open in ${tools}.`;

  modal.innerHTML = `
    <div class="modal-header"><h2>Project exported</h2><button class="modal-close" id="refi-report-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p>${where}</p>
      <p class="refi-report-headline">${total && !notExported ? '\u2713 ' : ''}${escapeHtml(headline)}</p>
      ${check.length ? `
        <h4>Worth a quick check (${check.length})</h4>
        <p>${check.length === 1 ? 'This passage appears' : 'These passages appear'} more than once in ${check.length === 1 ? 'its document' : 'their documents'}, so Koali used the closest match. Open the exported project and make sure the right passage is coded.</p>
        ${passageList(check)}` : ''}
      ${changed.length ? `
        <h4>Text has changed (${changed.length})</h4>
        <p>The text of ${changed.length === 1 ? 'this passage\u2019s document' : 'these passages\u2019 documents'} has changed since ${changed.length === 1 ? 'it was' : 'they were'} coded, so the exported passage may cover different words. Check ${changed.length === 1 ? 'it' : 'them'} in the exported project.</p>
        ${passageList(changed)}` : ''}
      ${missingPassages.length ? `
        <h4>Not exported (${missingPassages.length})</h4>
        <p>Koali couldn\u2019t find ${missingPassages.length === 1 ? 'this passage' : 'these passages'} in the document${missingPassages.length === 1 ? '' : 's'} any more, so ${missingPassages.length === 1 ? 'it was' : 'they were'} left out. ${missingPassages.length === 1 ? 'It\u2019s' : 'They\u2019re'} still in your Koali project.</p>
        ${passageList(missingPassages)}` : ''}
      ${notices.length ? `<h4>Also good to know</h4><ul class="refi-report-notes">${notices.map(m => `<li>${escapeHtml(m)}</li>`).join('')}</ul>` : ''}
      <p class="refi-report-footnote">Your Koali project hasn\u2019t been changed.</p>
    </div>
    <div class="modal-footer">
      ${conversion.rows.length ? '<button class="btn" id="refi-report-csv">Download list of coded segments</button>' : ''}
      <button class="btn btn-primary" id="refi-report-ok">Done</button>
    </div>`;
  state.set('ui.modal', 'refi-report', { trackDirty: false });
  const close = () => state.set('ui.modal', null, { trackDirty: false });
  modal.querySelector('#refi-report-close').addEventListener('click', close);
  modal.querySelector('#refi-report-ok').addEventListener('click', close);
  modal.querySelector('#refi-report-csv')?.addEventListener('click', () => {
    const csv = reportCsv(conversion, deletedCodeSegmentIds, state.get?.('codebook.codes'));
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'exported-coded-segments.csv');
  });
}
