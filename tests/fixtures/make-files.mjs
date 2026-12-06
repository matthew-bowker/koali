#!/usr/bin/env node
// Writes small synthetic source documents used by browser tests and manual checks.
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';

const out = join(dirname(fileURLToPath(import.meta.url)), 'files');

writeFileSync(join(out, 'interview.txt'),
  'Interviewer: How do you feel about your workplace? \u{1F600}\r\n' +
  'Participant: Honestly, trust is the biggest issue. Pay is fine.\r\n' +
  'Interviewer: Can you say more about trust?\r\n' +
  'Participant: Managers rarely explain decisions, so people stop trusting them.\r\n');

writeFileSync(join(out, 'focus-group.vtt'),
  'WEBVTT\n\n' +
  '1\n00:00:01.000 --> 00:00:04.500\n<v Ann Smith>I think workload is the main problem here.</v>\n\n' +
  '2\n00:00:05.000 --> 00:00:09.000\n<v Bob Jones>For me it is pay, but workload matters too.</v>\n\n' +
  '3\n00:00:10.000 --> 00:00:14.000\n<v Ann Smith>Trust in leadership has dropped this year.</v>\n');

const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>Staff survey summary</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Morale &amp; wellbeing scores fell sharply.</w:t></w:r><w:r><w:br/><w:t>Comments mention workload.</w:t></w:r></w:p>
<w:p><w:r><w:t>Most respondents asked for clearer communication from leadership.</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Team A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Low trust</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;
writeFileSync(join(out, 'survey.docx'), zipSync({
  '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
  'word/document.xml': strToU8(docXml),
}));

function makePdf(pageTexts) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pagesId = 1 + pageTexts.length * 2 + 1;
  const kids = [];
  for (const t of pageTexts) {
    const stream = `BT /F1 12 Tf 72 720 Td (${t}) Tj ET`;
    const c = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  add(`<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}
writeFileSync(join(out, 'policy.pdf'), makePdf([
  'Section one sets out the flexible working policy.',
  'Section two covers pay review timelines.',
]));
console.log('fixture files written to', out);
