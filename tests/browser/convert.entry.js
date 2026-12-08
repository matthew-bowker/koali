// Updating an old-format project in the real app: a folder exactly as old Koali
// saved it (text with CRLF and an emoji, a VTT transcript, a Word document, a
// two-page PDF; passages at the offsets the old viewer used), opened, updated,
// and every highlight checked against the words that were coded.
import { zipSync, strToU8 } from 'fflate';
import { parseText } from '../../app/js/parsers/text.js';
import { parseVTT } from '../../app/js/parsers/vtt.js';
import { parseDOCX } from '../../app/js/parsers/docx.js';
import { parsePDF } from '../../app/js/parsers/pdf.js';
import { buildLegacyMapping } from '../../app/js/project/legacy-remap.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  document.getElementById('result').textContent = 'RUNNING\n' + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond, ms = 60000) => { for (let t = 0; t < ms && !(await cond()); t += 50) await sleep(50); return cond(); };
const g = (n) => `abababab-0000-4000-8000-${String(n).padStart(12, '0')}`;

function makeDocx() {
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>Interview notes</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">First &amp; foremost we discussed pay.</w:t></w:r><w:r><w:br/><w:t>Then workload.</w:t></w:r></w:p>
<w:p><w:r><w:t>Second paragraph about morale.</w:t></w:r></w:p></w:body></w:document>`;
  return zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8(doc),
  });
}
function makePdf(pageTexts) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pagesId = objs.length + 1 + pageTexts.length * 2;
  const kids = [];
  for (const t of pageTexts) {
    const stream = `BT /F1 12 Tf 72 720 Td (${t}) Tj ET`;
    const c = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  add(`<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return strToU8(out);
}

const key = (n) => n.normalize('NFC').toLowerCase();
// Files handed to the app must belong to its window (as files from a real folder
// do): libraries inside it check `instanceof ArrayBuffer` against their own realm.
let FileCtor = File;
function memFile(name) {
  let data = new Uint8Array(0), lastModified = Date.now();
  return {
    kind: 'file', name,
    async getFile() { return new FileCtor([data], name, { lastModified }); },
    async createWritable() {
      const parts = [];
      return { async write(d) { parts.push(d instanceof Blob ? d : new Blob([d])); }, async close() { data = new Uint8Array(await new Blob(parts).arrayBuffer()); lastModified = Date.now(); }, async abort() {} };
    },
  };
}
function memDir(name) {
  const entries = new Map();
  const notFound = () => new DOMException(`${name}: not found`, 'NotFoundError');
  const dir = {
    kind: 'directory', name,
    async getDirectoryHandle(n, { create } = {}) { let e = entries.get(key(n)); if (!e) { if (!create) throw notFound(); e = { name: n, handle: memDir(n) }; entries.set(key(n), e); } return e.handle; },
    async getFileHandle(n, { create } = {}) { let e = entries.get(key(n)); if (!e) { if (!create) throw notFound(); e = { name: n, handle: memFile(n) }; entries.set(key(n), e); } return e.handle; },
    async removeEntry(n) { if (!entries.delete(key(n))) throw notFound(); },
    async *entries() { for (const e of [...entries.values()]) yield [e.name, e.handle]; },
    [Symbol.asyncIterator]() { return this.entries(); },
    async isSameEntry(o) { return o === dir; },
  };
  return dir;
}
async function put(root, path, data) {
  const parts = path.split('/');
  let d = root;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
  const w = await (await d.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
  await w.write(data); await w.close();
}
async function paths(dir, prefix = '') {
  const out = [];
  for await (const [n, h] of dir) out.push(...(h.kind === 'directory' ? await paths(h, prefix + n + '/') : [prefix + n]));
  return out;
}

async function run() {
  // ── An old-format project ──
  const docs = [
    { id: g(20), file: new File(['Opening line \u{1F600} here\r\nWe talk about trust and pay.\r\nClosing line.'], 'notes.txt'), type: 'text', parse: parseText, coded: ['trust and pay', 'Closing line'] },
    { id: g(21), file: new File(['WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Ann>I value trust at work.</v>\n\n00:00:05.000 --> 00:00:09.000\n<v Bob>Pay matters more to me.</v>\n'], 'call.vtt'), type: 'transcript-vtt', parse: parseVTT, coded: ['value trust', 'Pay matters'] },
    { id: g(22), file: new File([makeDocx()], 'doc.docx'), type: 'docx', parse: parseDOCX, coded: ['foremost we discussed pay', 'morale'] },
    { id: g(23), file: new File([makePdf(['Alpha page talks about budgets', 'Beta page talks about staffing'])], 'report.pdf'), type: 'pdf', parse: parsePDF, coded: ['budgets', 'staffing'] },
  ];
  const root = memDir('Old project');
  const manifest = [];
  let segN = 30;
  for (const d of docs) {
    await put(root, `sources/${d.file.name}`, new Uint8Array(await d.file.arrayBuffer()));
    manifest.push({ id: d.id, filename: d.file.name, originalName: d.file.name, title: d.file.name, type: d.type, size: d.file.size });
    const old = buildLegacyMapping(d.type, await d.parse(d.file)).oldText; // what the old viewer counted
    d.segments = d.coded.map(sub => ({ id: g(segN++), codeId: g(10), start: { offset: old.indexOf(sub) }, end: { offset: old.indexOf(sub) + sub.length }, text: sub, createdBy: g(900), created: '2026-01-01T00:00:00.000Z' }));
    check(`${d.file.name}: fixture passages found in the old viewer's text`, d.segments.every(s => s.start.offset >= 0), JSON.stringify(old.slice(0, 80)));
    await put(root, `coding/${d.id}.coding.json`, JSON.stringify({ sourceId: d.id, segments: d.segments }));
  }
  await put(root, 'koali.json', JSON.stringify({ koaliVersion: '1.0', projectId: g(1), name: 'Old project', creators: [g(900)], created: '2026-01-01T00:00:00.000Z' }));
  await put(root, 'codebook.json', JSON.stringify({ codes: [{ id: g(10), name: 'Topic', color: '#2A9D8F' }] }));
  await put(root, 'sources/manifest.json', JSON.stringify({ sources: manifest }));
  await put(root, 'notes/manifest.json', JSON.stringify({ notes: [] }));
  await put(root, 'themes.json', JSON.stringify({ themes: [] }));

  // ── The app ──
  const frame = document.getElementById('app');
  const testName = 'koali-test:' + JSON.stringify({ device: 'convert-device', user: g(900), ns: 'convert:' });
  const html = await (await fetch('../../app/index.html')).text();
  const loaded = new Promise(r => frame.addEventListener('load', r, { once: true }));
  frame.srcdoc = html.replace(/<head[^>]*>/i, (m) => m + '<base href="../../app/">' + `<script>window.name = ${JSON.stringify(testName)};</script>`);
  await loaded;
  const w = frame.contentWindow;
  await waitFor(() => w.__koali);
  FileCtor = w.File;
  const errors = [];
  w.addEventListener('error', (e) => errors.push(e.message));
  w.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason?.message || e.reason)));
  w.alert = (m) => errors.push('alert: ' + m);
  w.confirm = () => true;
  w.showDirectoryPicker = async () => root;
  const { state, active } = w.__koali;
  state.strict = true;
  const name = w.document.getElementById('input-user-name');
  name.value = 'Matt'; name.dispatchEvent(new w.Event('change'));

  w.document.getElementById('btn-open-project').click();
  await waitFor(() => w.document.getElementById('cv-go'));
  const offer = w.document.getElementById('modal-content').textContent.replace(/\s+/g, ' ');
  check('the update is offered with a summary', /Update “Old project”/.test(offer) && /All 8 coded passages will stay highlighted on the same words as before/.test(offer), offer.slice(0, 400));
  check('the old project is untouched until confirmed', (await paths(root)).includes('koali.json'));
  w.document.getElementById('cv-go').click();
  await waitFor(() => w.document.getElementById('cv-ok'), 60000);
  check('updated and opened', state.get('ui.view') === 'workspace' && state.get('project.name') === 'Old project');
  const report = w.document.getElementById('modal-content').textContent.replace(/\s+/g, ' ');
  check('the report says where the old files are', /legacy-backup\/.*\.zip/.test(report), report.slice(0, 300));
  w.document.getElementById('cv-ok').click();

  const files = await paths(root);
  check('old data files removed', !files.some(p => /^(koali\.json|codebook\.json|themes\.json|sources\/manifest\.json|coding\/|notes\/)/.test(p)), files.join(','));
  check('originals kept', docs.every(d => files.includes(`sources/${d.file.name}`)));
  check('new format written', files.includes('koali/format.json') && files.some(f => /^koali\/baseline\/conversion-.+\.json$/.test(f)) && files.includes('koali/migrated.json'));
  check('you are the lead', state.get('project.lead') === g(900), JSON.stringify({ lead: state.get('project.lead'), user: state.get('user').id, name: w.name.slice(0, 80) }));

  // Every highlight covers exactly the words that were coded.
  const marksText = (segId) => [...w.document.querySelectorAll(`.code-highlight[data-segment-id="${segId}"]`)].map(m => [...m.childNodes].filter(n => n.nodeType === 3 || !n.classList?.contains('highlight-tag')).map(n => n.textContent).join('')).join('');
  for (const d of docs) {
    state.set('sources.activeSourceId', d.id, { trackDirty: false });
    await waitFor(() => w.document.querySelector('#document-viewer .doc-canonical') && w.document.querySelector('#doc-title').textContent === d.file.name, 15000);
    await sleep(100);
    for (const s of d.segments) {
      const got = marksText(s.id);
      check(`${d.file.name}: “${s.text}” highlighted exactly`, got.replace(/\s+/g, ' ') === s.text, JSON.stringify(got));
    }
  }
  check('nothing needs checking', !(state.get('review')?.unplaced?.length) && !(state.get('review')?.toCheck?.length));
  check('no errors', errors.length === 0, errors.join(' | '));
  await active.session?.close();

  document.getElementById('result').textContent = (results.every(r => r.ok) ? 'PASS' : 'FAIL') + ` ${results.filter(r => r.ok).length}/${results.length}\n` +
    results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
}

run().catch(e => { document.getElementById('result').textContent = `FAIL ${e.stack || e}\n` + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n'); });
