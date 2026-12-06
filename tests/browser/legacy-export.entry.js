// End-to-end check of the legacy → REFI-QDA conversion in a real browser:
// real parsers (mammoth, pdf.js), the old viewer's DOM, real Selection.toString().
import { zipSync, strToU8 } from 'fflate';
import { convertLegacyProject } from '../../app/js/components/refi-export.js';
import { koaliToRefi } from '../../app/js/refi/koali-mapping.js';
import { toQde } from '../../app/js/refi/serialize.js';
import { fromQde } from '../../app/js/refi/parse.js';
import { positionMapper, fromRefiRange } from '../../app/js/text/positions.js';
import { parseText } from '../../app/js/parsers/text.js';
import { parseVTT } from '../../app/js/parsers/vtt.js';
import { parseDOCX } from '../../app/js/parsers/docx.js';
import { parsePDF } from '../../app/js/parsers/pdf.js';
import { buildDocx, htmlTextContent } from '../../app/js/text/canonical.js';

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const squash = (s) => String(s).replace(/\s+/g, '').split('\u{1F4DD}').join('');

// ── Fixture files ──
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
  const pagesId = objs.length + 1 + pageTexts.length * 2; // reserved below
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

const FILES = {
  'notes.txt': new File(['Opening line \u{1F600} here\r\nWe talk about trust and pay.\r\nClosing line.'], 'notes.txt'),
  'call.vtt': new File(['WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Ann>I value trust at work.</v>\n\n00:00:05.000 --> 00:00:09.000\n<v Bob>Pay matters more to me.</v>\n'], 'call.vtt'),
  'doc.docx': new File([makeDocx()], 'doc.docx'),
  'report.pdf': new File([makePdf(['Alpha page talks about budgets', 'Beta page talks about staffing'])], 'report.pdf'),
};
const PARSE = { 'text': parseText, 'transcript-vtt': parseVTT, 'docx': parseDOCX, 'pdf': parsePDF };

// ── The OLD viewer (verbatim logic from the legacy document-viewer.js) ──
function oldRender(parsed, type) {
  const root = document.createElement('div');
  if (type.startsWith('transcript-') || parsed.cues) {
    for (const cue of parsed.cues) {
      const row = document.createElement('div'); row.className = 'transcript-cue';
      for (const [cls, txt] of [['cue-time', cue.startTime || ''], ['cue-speaker', cue.speaker || ''], ['cue-text', cue.text]]) {
        const s = document.createElement('span'); s.className = cls; s.textContent = txt; row.appendChild(s);
      }
      root.appendChild(row);
    }
  } else if (parsed.html) {
    const d = document.createElement('div'); d.innerHTML = parsed.html; root.appendChild(d);
  } else if (parsed.pages && parsed.pages.length > 1) {
    for (const p of parsed.pages) {
      const pd = document.createElement('div'); pd.className = 'doc-page';
      const n = document.createElement('div'); n.textContent = `Page ${p.pageNum}`;
      const t = document.createElement('div'); t.textContent = p.text;
      pd.appendChild(n); pd.appendChild(t); root.appendChild(pd);
    }
  } else {
    const d = document.createElement('div'); d.style.whiteSpace = 'pre-wrap'; d.textContent = parsed.text || ''; root.appendChild(d);
  }
  document.body.appendChild(root);
  return root;
}
function textNodes(root) { const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const out = []; while (w.nextNode()) out.push(w.currentNode); return out; }
function locate(root, offset) {
  let c = 0;
  for (const n of textNodes(root)) { if (c + n.length >= offset) return [n, offset - c]; c += n.length; }
  return null;
}
function computeOffset(root, node, off) { let c = 0; for (const n of textNodes(root)) { if (n === node) return c + off; c += n.length; } return -1; }
/** Select [s,e) of the *current* DOM text like a user would, record what the old app stored. */
function oldSelect(root, s, e) {
  const [sn, so] = locate(root, s), [en, eo] = locate(root, e);
  const r = document.createRange(); r.setStart(sn, so); r.setEnd(en, eo);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  const text = sel.toString().trim();
  return { start: { offset: computeOffset(root, r.startContainer, r.startOffset) }, end: { offset: computeOffset(root, r.endContainer, r.endOffset) }, text };
}
/** Render a note badge at DOM-text offset o (what the old viewer did inside the noted mark). */
function addBadge(root, o) {
  const [n, off] = locate(root, o);
  const after = n.splitText(off);
  const b = document.createElement('span'); b.className = 'highlight-tag'; b.textContent = '\u{1F4DD}';
  after.parentNode.insertBefore(b, after);
}

let segN = 0;
const segId = () => `bbbbbbbb-0000-4000-8000-${String(++segN).padStart(12, '0')}`;

async function main() {
  const manifest = [], codings = {}, expected = {};
  const files = {};
  for (const [filename, type, picks] of [
    ['notes.txt', 'text', [['trust and pay', true], ['Closing line', false]]],
    ['call.vtt', 'transcript-vtt', [['value trust', true], ['work.', false], ['Pay matters', false]]],
    ['doc.docx', 'docx', [['foremost', true], ['workload.', false], ['Second paragraph', false]]],
    ['report.pdf', 'pdf', [['budgets', true], ['Beta page', false]]],
  ]) {
    const file = FILES[filename];
    const parsed = await PARSE[type](file);
    const id = `cccccccc-0000-4000-8000-${String(manifest.length + 1).padStart(12, '0')}`;
    manifest.push({ id, filename, title: filename, type: parsed.type || type, size: file.size });
    files[`sources/${filename}`] = file;
    const root = oldRender(parsed, parsed.type || type);
    const segs = [];
    for (const [phrase, noted] of picks) {
      const domText = textNodes(root).map(n => n.data).join('');
      const s = domText.indexOf(phrase);
      if (s < 0) { check(`fixture phrase "${phrase}" present in ${filename}`, false, domText); continue; }
      const rec = oldSelect(root, s, s + phrase.length);
      const seg = { id: segId(), codeId: 'dddddddd-0000-4000-8000-000000000001', ...rec, createdBy: 'eeeeeeee-0000-4000-8000-000000000001', created: new Date().toISOString(), noteId: noted ? 'ffffffff-0000-4000-8000-000000000001' : null };
      segs.push(seg);
      expected[seg.id] = phrase;
      if (noted) addBadge(root, s + phrase.length); // later selections now see shifted offsets
    }
    // A selection spanning two cues/pages/paragraphs, made after the badges exist.
    const domText = textNodes(root).map(n => n.data).join('');
    const span = { 'notes.txt': ['about', 'Closing'], 'call.vtt': ['work.', 'Pay'], 'doc.docx': ['workload', 'Second'], 'report.pdf': ['budgets', 'Beta'] }[filename];
    const ss = domText.indexOf(span[0]), se = domText.indexOf(span[1]) + span[1].length;
    const rec = oldSelect(root, ss, se);
    const spanSeg = { id: segId(), codeId: 'dddddddd-0000-4000-8000-000000000001', ...rec, createdBy: 'eeeeeeee-0000-4000-8000-000000000001' };
    segs.push(spanSeg);
    // What the cross-boundary selection must become in the canonical text.
    expected[spanSeg.id] = {
      'notes.txt': 'about trust and pay.\nClosing',
      'call.vtt': 'work.\n[00:00:05] Bob: Pay',
      'doc.docx': 'workload.\nSecond',
      'report.pdf': 'budgets\n\nBeta',
    }[filename];
    codings[id] = { sourceId: id, segments: segs };
    root.remove();
  }

  const data = {
    'project': { projectId: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'E2E', created: new Date().toISOString(), creators: ['eeeeeeee-0000-4000-8000-000000000001'] },
    'sources.manifest': manifest, 'sources.groups': [], 'codings': codings,
    'codebook.codes': [{ id: 'dddddddd-0000-4000-8000-000000000001', name: 'Theme', color: '#E63946' }],
    'notes.manifest': [], 'notes.items': {}, 'themes.themes': [], 'queries.saved': [],
    'user': { id: 'eeeeeeee-0000-4000-8000-000000000001', displayName: 'Tester' },
  };
  const state = { get: (k) => data[k], set: () => {} };
  const storage = {
    readFile: async (p) => { if (!files[p]) throw new Error('missing'); return files[p]; },
    getCached: async () => null, // force re-parse of originals
  };

  const conversion = await convertLegacyProject(state, storage);
  check('no conversion issues', conversion.issues.length === 0, conversion.issues.join('; '));
  check('no unplaced or ambiguous segments', !conversion.totals.unplaced && !conversion.totals.ambiguous, JSON.stringify(conversion.totals));
  check('badge-shifted segments were detected', conversion.totals.shifted > 0, JSON.stringify(conversion.totals));

  for (const src of conversion.input.sources) {
    for (const seg of conversion.input.codings[src.id].segments) {
      const got = src.text.slice(seg.start.offset, seg.end.offset);
      check(`${src.title}: ${JSON.stringify(expected[seg.id])}`, got === expected[seg.id] && seg.text === got,
        `got ${JSON.stringify(got)} (${seg.status})`);
    }
    // The new viewer's invariant for HTML sources: browser parse of the prepared HTML gives the canonical text.
    if (src.render?.kind === 'html') {
      const d = document.createElement('div'); d.innerHTML = src.render.html;
      check(`${src.title}: prepared HTML textContent equals canonical text`, d.textContent === src.text, JSON.stringify([d.textContent, src.text]));
    }
  }

  // Export, parse back, and confirm positions resolve to the same text.
  const { model } = koaliToRefi(conversion.input, { origin: 'test' });
  const back = fromQde(toQde(model)).model;
  for (const s of back.sources) {
    const src = conversion.input.sources.find(x => x.id === s.guid);
    const m = positionMapper(src.text);
    for (const sel of s.selections) {
      const { start, end } = fromRefiRange(m, sel.start, sel.end);
      const seg = conversion.input.codings[src.id].segments.find(g => g.id === sel.codings[0].guid);
      check(`${src.title}: REFI round trip of "${seg.text.slice(0, 20)}"`, src.text.slice(start, end) === seg.text);
    }
  }
}

// The canonical-text builder emulates the browser's HTML parser; check it against Chrome itself.
function checkHtmlEmulation() {
  const cases = [
    '<p title="a > b">x</p><pre>\nline one</pre>',
    '<p>alpha\r\nbeta\rgamma\u0000delta</p>',
    '<ul><li>Parent<ul><li>Child</li></ul></li></ul><table><tr><th>H</th><td>D</td></tr></table>',
    '<p>A &amp; B &lt; C &#169; &#x1F600; &nbsp;end</p><br><p></p>',
  ];
  for (const html of cases) {
    const d = document.createElement('div');
    d.innerHTML = html;
    check(`old-text emulation matches Chrome: ${JSON.stringify(html.slice(0, 30))}`, htmlTextContent(html) === d.textContent, JSON.stringify([htmlTextContent(html), d.textContent]));
    const built = buildDocx(html);
    d.innerHTML = built.render.html;
    check(`prepared HTML matches canonical text: ${JSON.stringify(html.slice(0, 30))}`, d.textContent === built.text, JSON.stringify([d.textContent, built.text]));
  }
}

main().then(checkHtmlEmulation).catch(e => check('test crashed', false, e.stack)).finally(() => {
  const failed = results.filter(r => !r.ok);
  document.getElementById('result').textContent = (failed.length ? `FAIL (${failed.length}/${results.length})\n` + failed.map(f => `- ${f.name}: ${f.detail}`).join('\n') : `PASS (${results.length} checks)`);
});
