// End-to-end REFI-QDA import in the real app (in an iframe), against an in-memory
// folder: import a .qdpx, check every highlight lands on its exact words, code a
// new passage and add a note (markers must not shift later passages), export
// again and compare positions, then import a codebook and undo it.
import { koaliToRefi, koaliToQdcModel } from '../../app/js/refi/koali-mapping.js';
import { toQde, toQdc } from '../../app/js/refi/serialize.js';
import { fromQde } from '../../app/js/refi/parse.js';
import { packQdpx, unpackQdpx } from '../../app/js/refi/qdpx.js';
import { buildTranscript, buildDocx, buildPdf } from '../../app/js/text/canonical.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  document.getElementById('result').textContent = 'RUNNING\n' + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond, ms = 30000) => { for (let t = 0; t < ms && !(await cond()); t += 50) await sleep(50); return cond(); };
const g = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;

// ── In-memory folder (case-insensitive, like Mac/Windows disks) ──
function memFile(name, delayMs = 0) {
  let data = new Uint8Array(0);
  return {
    kind: 'file', name,
    async getFile() { return new File([data], name); },
    async createWritable() {
      const parts = [];
      return {
        async write(d) { parts.push(d instanceof Blob ? d : new Blob([d])); },
        async close() { if (delayMs) await sleep(delayMs); data = new Uint8Array(await new Blob(parts).arrayBuffer()); },
        async abort() {},
      };
    },
  };
}
const key = (n) => n.normalize('NFC').toLowerCase();
function memDir(name, { delayMs = 0 } = {}) {
  const entries = new Map();
  const notFound = () => new DOMException(`${name}: not found`, 'NotFoundError');
  return {
    kind: 'directory', name,
    async getDirectoryHandle(n, { create } = {}) {
      let e = entries.get(key(n));
      if (!e) { if (!create) throw notFound(); e = { name: n, handle: memDir(n, { delayMs }) }; entries.set(key(n), e); }
      return e.handle;
    },
    async getFileHandle(n, { create } = {}) {
      let e = entries.get(key(n));
      if (!e) { if (!create) throw notFound(); e = { name: n, handle: memFile(n, delayMs) }; entries.set(key(n), e); }
      return e.handle;
    },
    async removeEntry(n) { if (!entries.delete(key(n))) throw notFound(); },
    async *entries() { for (const e of entries.values()) yield [e.name, e.handle]; },
    [Symbol.asyncIterator]() { return this.entries(); },
  };
}
async function writeMem(dir, name, content) {
  const h = await dir.getFileHandle(name, { create: true });
  const w = await h.createWritable(); await w.write(content); await w.close();
  return h;
}

// ── Fixture project (as Koali would export it) ──
function fixture() {
  const tx = buildTranscript([
    { startTime: '00:00:01.000', speaker: 'Ann', text: 'I really enjoy the teaching part' },
    { startTime: '00:00:05.000', speaker: 'Dr: Smith', text: 'And the marking?' },
    { startTime: '00:00:09.000', speaker: 'Ann', text: 'Marking is the worst part 😩 honestly' },
  ]);
  const docx = buildDocx('<h1>Workload</h1><p>Body &amp; more text here</p><ul><li>first item</li><li>second item</li></ul>');
  const pdf = buildPdf([{ pageNum: 1, text: 'Page one talks about pay.' }, { pageNum: 2, text: 'Page two talks about morale.' }]);
  const plain = 'Emoji 😀 first, then plain words after it.\nSecond line here.';
  const at = (s, sub, n = 0) => { let i = -1; for (let k = 0; k <= n; k++) i = s.indexOf(sub, i + 1); return i; };
  const seg = (id, code, text, sub, len, extra = {}) => ({ id: g(id), codeId: g(code), start: { offset: at(text, sub) }, end: { offset: at(text, sub) + len }, createdBy: g(900), created: '2026-02-01T10:00:00.000Z', ...extra });
  return {
    tx, docx, pdf, plain,
    input: {
      project: { projectId: g(1), name: 'Import test', description: 'Fixture', creators: [g(900)] },
      users: [{ id: g(900), name: 'Ann Coder' }],
      codes: [{ id: g(10), name: 'Teaching', color: '#2A9D8F' }, { id: g(11), name: 'Marking', color: '#E63946', parentId: g(10) }, { id: g(12), name: 'Pay', color: '#457B9D' }],
      sources: [
        { id: g(20), title: 'Interview 1', type: 'transcript-vtt', text: tx.text, render: tx.render, speakers: ['Ann', 'Dr: Smith'] },
        { id: g(21), title: 'Workload.docx', type: 'docx', text: docx.text, render: docx.render, originalBytes: new Uint8Array([80, 75, 3, 4]) },
        { id: g(22), title: 'Report.pdf', type: 'pdf', text: pdf.text, render: pdf.render },
        { id: g(23), title: 'Plain.txt', type: 'text', text: plain, render: { v: 1, kind: 'plain' } },
      ],
      codings: {
        [g(20)]: { segments: [
          seg(30, 10, tx.text, 'enjoy the teaching', 18),
          seg(31, 11, tx.text, 'Marking is the worst', 20),
          seg(32, 11, tx.text, 'worst part 😩 honestly', 'worst part 😩 honestly'.length),
        ] },
        [g(21)]: { segments: [seg(33, 12, docx.text, 'more text here\nfirst', 'more text here\nfirst'.length)] },
        [g(22)]: { segments: [seg(34, 12, pdf.text, 'morale', 6)] },
        [g(23)]: { segments: [seg(35, 10, plain, 'plain words', 11), seg(36, 12, plain, 'Second line', 11)] },
      },
      notes: [
        { id: g(50), title: 'Enjoys teaching', content: '<p>Clear <strong>positive</strong></p>', linkedTo: { type: 'segment', id: g(30) }, createdBy: g(900) },
        { id: g(51), title: 'Emoji passage', content: '<p>check</p>', linkedTo: { type: 'segment', id: g(35) } },
      ],
      themes: [{ id: g(60), name: 'Work', color: '#8B5CF6', codeIds: [g(10), g(12)] }],
      groups: [{ id: g(70), name: 'Wave 1', sourceIds: [g(20), g(21)] }],
    },
  };
}


/** After "Choose folder…": answer "Which of these is you?" if asked (as new), then wait for the report. */
async function finishImport(w) {
  await waitFor(() => w.document.getElementById('refi-done-ok') || w.document.getElementById('identity-ok'));
  if (w.document.getElementById('identity-ok')) w.document.getElementById('identity-ok').click();
  await waitFor(() => w.document.getElementById('refi-done-ok'));
}

async function run() {
  const fx = fixture();
  const exported = koaliToRefi(fx.input, { origin: 'Koali 0.2.0', pdfAsText: true });
  const qdpx = packQdpx({ qde: toQde(exported.model), files: exported.files });
  const originalPositions = new Map();
  for (const s of exported.model.sources) for (const sel of s.selections || []) originalPositions.set(sel.guid, [sel.start, sel.end]);

  const fixtures = memDir('fixtures');
  const qdpxHandle = await writeMem(fixtures, 'Import test.qdpx', qdpx);
  const parent = memDir('Documents');
  await writeMem(parent, 'existing.txt', 'do not touch');

  // Load the real app.
  const frame = document.getElementById('app');
  const html = await (await fetch('../../app/index.html')).text();
  const loaded = new Promise(r => frame.addEventListener('load', r, { once: true }));
  frame.srcdoc = html.replace(/<head[^>]*>/i, (m) => m + '<base href="../../app/">');
  await loaded;
  const w = frame.contentWindow;
  await waitFor(() => w.__koali);
  const alerts = [];
  w.alert = (m) => alerts.push(m);
  w.confirm = () => true; w.prompt = () => 'x';
  w.showOpenFilePicker = async () => [qdpxHandle];
  w.showDirectoryPicker = async () => parent;
  const { state, active } = w.__koali;
  state.strict = true; // any write that bypasses operations fails the test
  const nameInput = w.document.getElementById('input-user-name');
  nameInput.value = 'Importer'; nameInput.dispatchEvent(new w.Event('change'));

  // 1. Import: preview, then choose a folder.
  w.document.getElementById('btn-import-project').click();
  await waitFor(() => w.document.getElementById('refi-import-go'));
  const preview = w.document.getElementById('modal-content').textContent.replace(/\s+/g, ' ');
  check('preview names the project and counts', /Import “Import test”/.test(preview) && /4 documents, 3 codes, 7 coded passages, 2 notes, 1 theme and 1 document group/.test(preview), preview.slice(0, 300));
  w.document.getElementById('refi-import-go').click();
  await finishImport(w);
  check('no alerts during import', alerts.length === 0, alerts.join(' | '));
  check('workspace opened on the new project', state.get('ui.view') === 'workspace' && state.get('project.name') === 'Import test');
  const report = w.document.getElementById('modal-content').textContent.replace(/\s+/g, ' ');
  check('report says where it went', /new folder, “Import test”, inside “Documents”/.test(report), report.slice(0, 300));
  w.document.getElementById('refi-done-ok').click();

  // 2. The chosen folder: existing file untouched, project in a new subfolder.
  const existing = await (await (await parent.getFileHandle('existing.txt')).getFile()).text();
  check('existing file in the chosen folder untouched', existing === 'do not touch');
  const projDir = await parent.getDirectoryHandle('Import test');
  const names = []; for await (const [n] of projDir) names.push(n);
  check('project folder in the new format', ['koali', 'sources'].every(n => names.includes(n)) && !names.includes('koali.json'), names.join(','));
  const koaliDir = await projDir.getDirectoryHandle('koali');
  const format = JSON.parse(await (await (await koaliDir.getFileHandle('format.json')).getFile()).text());
  check('format.json lists the baseline and every text', format.baseline?.name === 'import.json' && format.files.length === 4, JSON.stringify(format).slice(0, 200));
  const srcDir = await projDir.getDirectoryHandle('sources');
  const txt = await (await (await srcDir.getFileHandle(`${g(20)}.txt`)).getFile()).text();
  check('document text stored exactly', txt === fx.tx.text);
  const docxOrig = new Uint8Array(await (await (await srcDir.getFileHandle(`${g(21)}.original.docx`)).getFile()).arrayBuffer());
  check('original DOCX kept', docxOrig.length === 4 && docxOrig[0] === 80);

  // 3. Open each document: page text equals the .txt; every highlight covers exactly its passage.
  const viewerText = () => w.document.querySelector('#document-viewer .doc-canonical')?.textContent;
  const marksText = (segId) => [...w.document.querySelectorAll(`.code-highlight[data-segment-id="${segId}"]`)].map(m => [...m.childNodes].filter(n => n.nodeType === 3 || !n.classList?.contains('highlight-tag')).map(n => n.textContent).join('')).join('');
  async function open(sourceId) {
    state.set('sources.activeSourceId', sourceId, { trackDirty: false });
    await waitFor(() => w.document.querySelector('#document-viewer .doc-canonical'));
    await sleep(50);
  }
  for (const [id, text, layout] of [[g(20), fx.tx.text, 'transcript'], [g(21), fx.docx.text, 'html'], [g(22), fx.pdf.text, 'pdf'], [g(23), fx.plain, 'plain']]) {
    await open(id);
    check(`${layout}: page text is exactly the document text`, viewerText() === text, JSON.stringify(viewerText()?.slice(0, 80)));
    const el = w.document.querySelector('#document-viewer .doc-canonical');
    const expectClass = { transcript: 'doc-canonical-transcript', html: 'doc-html-content', pdf: null, plain: 'doc-plain-text' }[layout];
    check(`${layout}: rendered with its layout`, expectClass ? el.classList.contains(expectClass) : !!el.querySelector('.canonical-page'), el.className);
    for (const seg of state.get(`codings.${id}`).segments) {
      check(`${layout}: highlight of “${seg.text.slice(0, 20)}” covers exactly its passage`, marksText(seg.id) === seg.text, JSON.stringify(marksText(seg.id)));
    }
  }
  await open(g(20));
  const badge = w.document.querySelector(`.code-highlight[data-segment-id="${g(30)}"] .highlight-note-tag`);
  check('note marker shown, drawn by CSS (no text)', badge && badge.textContent === '' && badge.classList.contains('highlight-note-tag-css'));
  check('speaker with a colon shown as a speaker', [...w.document.querySelectorAll('.doc-canonical .cue-speaker')].some(e => e.textContent === 'Dr∶ Smith: '));

  // 4. Code a new passage by selecting it, after an existing note marker.
  const findText = (root, needle) => {
    const walker = w.document.createTreeWalker(root, w.NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) { const i = walker.currentNode.data.indexOf(needle); if (i >= 0) return [walker.currentNode, i]; }
    return null;
  };
  const root = w.document.querySelector('#document-viewer .doc-content');
  const [node, idx] = findText(root, 'And the marking');
  const range = w.document.createRange();
  range.setStart(node, idx + 8); range.setEnd(node, idx + 15 + 1); // "marking?" with a trailing char, then trimmed? (no: "?" is kept)
  const sel = w.getSelection(); sel.removeAllRanges(); sel.addRange(range);
  w.document.getElementById('document-viewer').dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
  const picked = state.get('ui.selectedText');
  check('selection offsets point at the selected words', picked && fx.tx.text.slice(picked.start.offset, picked.end.offset) === 'marking?' && picked.text === 'marking?', JSON.stringify(picked));
  check('selection records the speaker and line', picked?.speaker === 'Dr∶ Smith' && picked?.start.cueIndex === 1, JSON.stringify(picked));
  w.dispatchEvent(new w.CustomEvent('koali-apply-code', { detail: { codeId: g(11) } }));
  await waitFor(() => state.get(`codings.${g(20)}`).segments.length === 4);
  const added = state.get(`codings.${g(20)}`).segments.find(s => s.text === 'marking?');
  check('new coded passage stored with exact text', !!added);
  await sleep(50);
  check('new highlight covers exactly the selection', added && marksText(added.id) === 'marking?', added && JSON.stringify(marksText(added.id)));

  // 5. Add a note to the new passage: later highlights must not move.
  active.session.ops.createNote({ title: 'New', content: '<p>x</p>', linkedTo: { type: 'segment', id: added.id, sourceId: g(20) } });
  await sleep(50);
  check('the new note gives its passage a marker', !!w.document.querySelector(`.code-highlight[data-segment-id="${added.id}"] .highlight-note-tag-css`));
  for (const s of state.get(`codings.${g(20)}`).segments) check(`after adding a note, “${s.text.slice(0, 20)}” still highlighted exactly`, marksText(s.id) === s.text, JSON.stringify(marksText(s.id)));

  // 6. Save, reopen from disk: groups and everything else persisted.
  await active.session.flush();
  const first = active.session;
  await first.close();
  active.session = null;
  state.set('ui.view', 'home', { trackDirty: false });
  w.showDirectoryPicker = async () => projDir;
  w.document.getElementById('btn-open-project').click();
  await waitFor(() => active.session && active.session !== first && Object.keys(state.get('codings') || {}).length === 4);
  await sleep(100);
  check('groups saved and reopened', state.get('sources.groups').length === 1 && state.get('sources.groups')[0].name === 'Wave 1', JSON.stringify(state.get('sources.groups')));
  check('coders’ names kept with the project', state.get('project.users')?.some(u => u.name === 'Ann Coder'));
  check('new passage saved', state.get(`codings.${g(20)}.segments`).length === 4);

  // 7. Export again through Settings: positions identical to the original export.
  let written = null;
  w.showSaveFilePicker = async ({ suggestedName }) => ({ name: suggestedName, createWritable: async () => {
    const parts = [];
    return { write: async (b) => parts.push(b), close: async () => { written = new Uint8Array(await new Blob(parts).arrayBuffer()); }, abort: async () => {} };
  } });
  Object.defineProperty(w.navigator, 'userActivation', { configurable: true, value: { isActive: true, hasBeenActive: true } });
  state.set('ui.modal', 'settings', { trackDirty: false });
  await waitFor(() => w.document.getElementById('settings-export-qdpx'));
  w.document.getElementById('settings-export-qdpx').click();
  await waitFor(() => written);
  check('re-export written', !!written);
  const reModel = fromQde(unpackQdpx(written).qde).model;
  const rePositions = new Map();
  for (const s of reModel.sources) for (const s2 of s.selections || []) rePositions.set(s2.guid, [s2.start, s2.end]);
  let same = 0;
  for (const [guid, pos] of originalPositions) if (JSON.stringify(rePositions.get(guid)) === JSON.stringify(pos)) same++;
  check('every original passage re-exported at the same position', same === originalPositions.size, `${same}/${originalPositions.size}`);
  check('the new passage is in the re-export', rePositions.size === originalPositions.size + 1, `${rePositions.size}`);
  check('coder names in the re-export', reModel.users.some(u => u.name === 'Ann Coder'));
  await waitFor(() => w.document.getElementById('refi-report-ok'));
  w.document.getElementById('refi-report-ok')?.click();

  // 8. Codebook import into the open project, then undo.
  const qdc = toQdc(koaliToQdcModel({ codes: [
    { id: g(10), name: 'Teaching' }, { id: g(80), name: 'Brand new', parentId: g(10), color: '#123456' }, { id: g(81), name: 'pay' },
  ], themes: [{ id: g(61), name: 'Extra', codeIds: [g(80)] }] }, { origin: 'Other' }));
  const qdcHandle = await writeMem(fixtures, 'book.qdc', qdc);
  w.showOpenFilePicker = async () => [qdcHandle];
  const before = state.get('codebook.codes').length;
  state.set('ui.modal', 'settings', { trackDirty: false });
  await waitFor(() => w.document.getElementById('settings-import-qdc'));
  w.document.getElementById('settings-import-qdc').click();
  await waitFor(() => w.document.getElementById('refi-cb-ok'));
  const cbReport = w.document.getElementById('modal-content').textContent.replace(/\s+/g, ' ');
  check('codebook import adds only the new code', state.get('codebook.codes').length === before + 1 && /1 code was added/.test(cbReport) && /2 codes were already in your codebook/.test(cbReport), cbReport.slice(0, 300));
  check('new code placed under its parent', state.get('codebook.codes').find(c => c.name === 'Brand new')?.parentId === g(10));
  check('theme from the codebook added', state.get('themes.themes').some(t => t.name === 'Extra'));
  w.document.getElementById('refi-cb-ok').click();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  check('Ctrl+Z undoes the codebook import', state.get('codebook.codes').length === before && !state.get('themes.themes').some(t => t.name === 'Extra'));

  // 9. New Code with a passage selected: Cancel keeps the passage highlighted, Save codes it.
  {
    state.set('sources.activeSourceId', g(20), { trackDirty: false });
    // "marking?" is coded by now, so "And the " is a text node of its own.
    await waitFor(() => findText(w.document.querySelector('#document-viewer .doc-content') || w.document.body, 'And the '));
    const [n, i] = findText(w.document.querySelector('#document-viewer .doc-content'), 'And the ');
    const r = w.document.createRange();
    r.setStart(n, i); r.setEnd(n, i + 7);
    const s = w.getSelection(); s.removeAllRanges(); s.addRange(r);
    w.document.getElementById('document-viewer').dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
    const passage = state.get('ui.selectedText');
    check('passage selected for a new code', passage?.text === 'And the', JSON.stringify(passage));
    w.document.getElementById('btn-new-code').click();
    await waitFor(() => w.document.activeElement?.id === 'code-form-name');
    check('the dialog names the passage it will code', /selected passage: “And the”/.test(w.document.getElementById('modal-content').textContent));
    check('typing the name takes the browser’s highlight away (what Cancel undoes)', w.getSelection().toString() !== 'And the', JSON.stringify(w.getSelection().toString()));
    w.document.getElementById('code-form-cancel').click();
    await sleep(0);
    check('Cancel puts the highlight back', w.getSelection().toString() === 'And the' && state.get('ui.selectedText') === passage, JSON.stringify(w.getSelection().toString()));
    const codesBefore = state.get('codebook.codes').length;
    w.document.getElementById('btn-new-code').click();
    await waitFor(() => w.document.activeElement?.id === 'code-form-name');
    w.document.getElementById('code-form-name').value = 'Opening words';
    w.document.getElementById('code-form-save').click();
    const made = await waitFor(() => state.get('codebook.codes').find(c => c.name === 'Opening words'));
    check('the new code is made', made && state.get('codebook.codes').length === codesBefore + 1);
    const coded = await waitFor(() => made && state.get(`codings.${g(20)}`).segments.find(x => x.codeId === made.id));
    check('Save applies the new code to the passage', coded?.text === 'And the', JSON.stringify(coded));
    check('the passage is let go afterwards', state.get('ui.selectedText') === null && w.getSelection().isCollapsed);
    await sleep(50);
    check('the new code’s highlight covers the passage', coded && marksText(coded.id) === 'And the', coded && JSON.stringify(marksText(coded.id)));
    // With nothing selected, New Code only makes the code.
    w.document.getElementById('btn-new-code').click();
    await waitFor(() => w.document.activeElement?.id === 'code-form-name');
    check('no passage named when nothing is selected', !/selected passage/.test(w.document.getElementById('modal-content').textContent));
    w.document.getElementById('code-form-cancel').click();
  }

  // 9b. Text with two codes shows both colours as stripes; text with one keeps its plain tint.
  {
    const at = fx.tx.text.indexOf('Marking is the worst');
    const teach = active.session.ops.addSegment({ sourceId: g(20), codeId: g(10), start: { offset: at }, end: { offset: at + 20 } });
    await waitFor(() => marksText(teach) === 'Marking is the worst');
    const paintOf = (needle) => {
      const hit = findText(w.document.querySelector('#document-viewer .doc-content'), needle);
      const m = hit?.[0].parentElement.closest('mark.code-highlight');
      return m ? { bg: m.style.backgroundColor.replace(/\s/g, ''), img: m.style.backgroundImage.replace(/\s/g, ''), title: m.title } : null;
    };
    const red = 'rgba(230,57,70,0.3)';
    const both = paintOf('Marking is the');
    check('text with two codes is striped in both colours', both && /repeating-linear-gradient/.test(both.img) && both.img.includes('rgba(42,157,143,0.45)') && both.img.includes('rgba(230,57,70,0.45)'), JSON.stringify(both));
    check('its tooltip names both codes', both && /Teaching/.test(both.title) && /Marking/.test(both.title), both?.title);
    const one = paintOf('honestly');
    check('text with one code keeps its plain tint', one && one.img === '' && one.bg === red, JSON.stringify(one));
    check('highlights still cover exactly their passages', marksText(g(31)) === 'Marking is the worst' && marksText(g(32)) === 'worst part 😩 honestly');
    // Right-click lists every code on the text; each can be removed on its own.
    const hit = findText(w.document.querySelector('#document-viewer .doc-content'), 'Marking is the');
    hit[0].parentElement.dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    const items = [...w.document.querySelectorAll('.segment-popover .segment-popover-item')];
    const names = items.map(el => el.querySelector('strong').textContent).sort();
    check('right-click lists both codes on the text', names.join(',') === 'Marking,Teaching' && items.every(el => el.querySelector('.segment-uncode-btn')), names.join(','));
    items.find(el => el.querySelector('strong').textContent === 'Teaching').querySelector('.segment-uncode-btn').click();
    await waitFor(() => marksText(teach) === '');
    check('Remove Code takes off only that code', marksText(teach) === '' && marksText(g(31)) === 'Marking is the worst' && !w.document.querySelector('.segment-popover'));
    const after = paintOf('Marking is the');
    check('stripes go when the second code is removed', after && !/repeating/.test(after.img) && after.title === 'Marking', JSON.stringify(after));
  }

  // 10. While an import is saving, its dialog can't be dismissed and the home buttons are off.
  {
    const slow = memDir('Slow', { delayMs: 15 });
    await writeMem(slow, 'other.txt', 'x');
    w.showOpenFilePicker = async () => [qdpxHandle];
    w.showDirectoryPicker = async () => slow;
    state.set('ui.view', 'home', { trackDirty: false });
    w.document.getElementById('btn-import-project').click();
    await waitFor(() => w.document.getElementById('refi-import-go'));
    w.document.getElementById('refi-import-go').click();
    await waitFor(() => /Saving/.test(w.document.getElementById('refi-import-progress')?.textContent || ''));
    w.document.getElementById('modal-overlay').click();
    check('saving dialog can’t be dismissed', state.get('ui.modal') === 'refi-import');
    check('home buttons are off while saving', w.document.getElementById('btn-open-project').disabled && w.document.getElementById('btn-create-project').disabled);
    await finishImport(w);
    check('buttons back on afterwards', !w.document.getElementById('btn-open-project').disabled);
    w.document.getElementById('refi-done-ok').click();
  }

  // 11. A folder whose name differs only in accent encoding is an existing folder, not a free name.
  {
    const docs = memDir('Docs');
    const cafeNfd = 'Cafe\u0301 study'; // "Café" with a combining accent, as some apps write it
    const existingProject = await docs.getDirectoryHandle(cafeNfd, { create: true });
    await writeMem(existingProject, 'koali.json', 'MY EXISTING PROJECT');
    const cafe = koaliToRefi({ ...fx.input, project: { ...fx.input.project, name: 'Caf\u00E9 study' } }, { origin: 'Koali 0.2.0' });
    const cafeHandle = await writeMem(fixtures, 'cafe.qdpx', packQdpx({ qde: toQde(cafe.model), files: cafe.files }));
    w.showOpenFilePicker = async () => [cafeHandle];
    w.showDirectoryPicker = async () => docs;
    state.set('ui.view', 'home', { trackDirty: false });
    w.document.getElementById('btn-import-project').click();
    await waitFor(() => w.document.getElementById('refi-import-go'));
    w.document.getElementById('refi-import-go').click();
    await finishImport(w);
    const kept = await (await (await existingProject.getFileHandle('koali.json')).getFile()).text();
    check('existing folder with the same name (other accent encoding) untouched', kept === 'MY EXISTING PROJECT', kept.slice(0, 40));
    let made = false;
    try { await (await (await docs.getDirectoryHandle('Caf\u00E9 study (2)')).getDirectoryHandle('koali')).getFileHandle('format.json'); made = true; } catch {}
    check('project went into “Café study (2)”', made);
    w.document.getElementById('refi-done-ok').click();
  }

  // 12. HTML in a hostile .qdpx can't run script when its document is opened.
  {
    const payload = 'Hello <img src=x onerror="top.__xss=(top.__xss||0)+1" x\'> world';
    const guid = g(400);
    const hostile = koaliToRefi({ project: { projectId: g(401), name: 'Hostile' }, codes: [], sources: [
      { id: guid, title: 'Bad', type: 'docx', text: payload, render: { v: 1, kind: 'html', html: payload } },
    ], codings: {} }, { origin: 'Koali 0.2.0' });
    const hHandle = await writeMem(fixtures, 'hostile.qdpx', packQdpx({ qde: toQde(hostile.model), files: hostile.files }));
    w.showOpenFilePicker = async () => [hHandle];
    w.showDirectoryPicker = async () => memDir('Hostile');
    state.set('ui.view', 'home', { trackDirty: false });
    w.document.getElementById('btn-import-project').click();
    await waitFor(() => w.document.getElementById('refi-import-go'));
    w.document.getElementById('refi-import-go').click();
    await finishImport(w);
    w.document.getElementById('refi-done-ok').click();
    state.set('sources.activeSourceId', guid, { trackDirty: false });
    await waitFor(() => w.document.querySelector('#document-viewer .doc-canonical'));
    await sleep(300);
    check('no script ran from document HTML', !window.__xss && !w.__xss);
    check('the text shows as text', w.document.querySelector('#document-viewer .doc-canonical').textContent === payload);
    check('no image element was created', !w.document.querySelector('#document-viewer img'));
  }

  // 9. A second import into an empty folder uses that folder directly.
  const empty = memDir('Empty');
  await writeMem(empty, '.DS_Store', 'x');
  w.showOpenFilePicker = async () => [qdpxHandle];
  w.showDirectoryPicker = async () => empty;
  state.set('ui.view', 'home', { trackDirty: false });
  w.document.getElementById('btn-import-project').click();
  await waitFor(() => w.document.getElementById('refi-import-go'));
  w.document.getElementById('refi-import-go').click();
  await finishImport(w);
  let koaliJson = false;
  try { await (await empty.getDirectoryHandle('koali')).getFileHandle('format.json'); koaliJson = true; } catch {}
  check('an empty folder (only system files) is used directly', koaliJson);
  check('no alerts', alerts.length === 0, alerts.join(' | '));

  document.getElementById('result').textContent = (results.every(r => r.ok) ? 'PASS' : 'FAIL') + ` ${results.filter(r => r.ok).length}/${results.length}\n` +
    results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
}

run().catch(e => { document.getElementById('result').textContent = `FAIL ${e.stack || e}\n` + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n'); });
