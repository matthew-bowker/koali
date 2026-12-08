import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { koaliToRefi, koaliToQdcModel } from '../app/js/refi/koali-mapping.js';
import { toQde, toQdc } from '../app/js/refi/serialize.js';
import { fromQde, fromQdc } from '../app/js/refi/parse.js';
import { packQdpx, unpackQdpx } from '../app/js/refi/qdpx.js';
import { buildTranscript, buildPdf, buildDocx } from '../app/js/text/canonical.js';
import { normalizeGuid } from '../app/js/utils/uuid.js';
import { refiToKoali, mergeImportedCodebook, prepareImportedText, validateRender, importDate } from '../app/js/refi/refi-to-koali.js';

const g = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ANN = g(900), BOB = g(901), ME = g(999);
const NOW = '2026-12-07T12:00:00.000Z';

/** Export a Koali-shaped input to .qdpx bytes, then import it back. */
function roundTrip(input, exportOpts = {}) {
  const exported = koaliToRefi(input, { origin: 'Koali 0.2.0', ...exportOpts });
  const zip = packQdpx({ qde: toQde(exported.model), files: exported.files });
  return importBytes(zip);
}

function importBytes(zip) {
  const pkg = unpackQdpx(zip);
  const { model } = fromQde(pkg.qde, { DOMParser });
  return refiToKoali({ model, readText: pkg.readText, readBytes: pkg.readBytes, readKoali: pkg.readKoali }, { userId: ME, now: NOW, projectId: g(1000) });
}

const segsOf = (result, sourceId) => result.codings[sourceId].segments;

test('a Koali project survives export and re-import: ids, text, positions, notes, themes, groups', () => {
  const tx = buildTranscript([
    { startTime: '00:00:01.000', speaker: 'Ann', text: 'I love 😀 my job' },
    { startTime: '00:00:04.000', speaker: 'Bob', text: 'Same here' },
  ]);
  const plain = 'Line one\nLine two with café and 𝒳 maths\n';
  const at = (s, sub) => s.indexOf(sub);
  const input = {
    project: { projectId: g(1), name: 'Study', description: 'About work', created: '2026-01-01T10:00:00Z', creators: [ANN], members: [{ userId: BOB, role: 'viewer' }] },
    users: [{ id: ANN, name: 'Ann', color: '#112233' }, { id: BOB, name: 'Bob' }],
    codes: [
      { id: g(10), name: 'Feelings', color: '#E63946', description: 'How people feel' },
      { id: g(11), name: 'Joy', parentId: g(10), color: '#AABBCC' },
    ],
    sources: [
      { id: g(20), title: 'Interview', type: 'transcript-vtt', text: tx.text, render: tx.render, attributes: { Age: '34' }, importedBy: ANN, imported: '2026-01-01T10:00:00Z', speakers: ['Ann', 'Bob'] },
      { id: g(21), title: 'Notes.txt', type: 'text', text: plain, render: { v: 1, kind: 'plain' } },
    ],
    codings: {
      [g(20)]: { segments: [
        { id: g(30), codeId: g(11), selectionId: g(40), start: { offset: at(tx.text, 'love') }, end: { offset: at(tx.text, ' job') }, createdBy: ANN, created: '2026-01-02T00:00:00.000Z' },
        { id: g(31), codeId: g(10), selectionId: g(40), start: { offset: at(tx.text, 'love') }, end: { offset: at(tx.text, ' job') }, createdBy: BOB, created: '2026-01-03T00:00:00.000Z' },
      ] },
      [g(21)]: { segments: [
        { id: g(32), codeId: g(10), start: { offset: at(plain, '𝒳') }, end: { offset: at(plain, ' maths') }, createdBy: ANN },
      ] },
    },
    notes: [
      { id: g(50), title: 'Seg note', type: 'reflexive', tags: ['t1'], content: '<p>About <strong>joy</strong></p>', linkedTo: { type: 'segment', id: g(30) }, createdBy: ANN, created: '2026-01-05T00:00:00.000Z' },
      { id: g(51), title: 'Code memo', content: '<p>memo</p>', linkedTo: { type: 'code', id: g(10) }, linkedNotes: [g(50)] },
      { id: g(52), title: 'Doc note', content: '<p>doc</p>', linkedTo: { type: 'source', id: g(21) } },
    ],
    themes: [{ id: g(60), name: 'Wellbeing', color: '#8B5CF6', codeIds: [g(11)] }],
    groups: [{ id: g(70), name: 'Wave 1', sourceIds: [g(20), g(21)] }],
    queries: [{ id: 'q1', name: 'Joy only', conditions: [] }],
  };
  const r = roundTrip(input);

  // Codes: same ids, tree, colours, descriptions.
  const codes = new Map(r.codebook.codes.map(c => [c.id, c]));
  assert.equal(codes.get(g(11)).parentId, g(10));
  assert.deepEqual(codes.get(g(10)).children, [g(11)]);
  assert.equal(codes.get(g(10)).color, '#E63946');
  assert.equal(codes.get(g(10)).description, 'How people feel');

  // Documents: same ids, exact text, render hints kept, attributes, types.
  const docs = new Map(r.sources.map(s => [s.entry.id, s]));
  assert.equal(docs.get(g(20)).text, tx.text);
  assert.equal(docs.get(g(20)).render.kind, 'transcript');
  assert.equal(docs.get(g(20)).entry.type, 'transcript-vtt');
  assert.equal(docs.get(g(20)).entry.textModel, 'canonical');
  assert.deepEqual(docs.get(g(20)).entry.attributes, { Age: '34' });
  assert.deepEqual(docs.get(g(20)).entry.speakers, ['Ann', 'Bob']);
  assert.equal(docs.get(g(21)).text, plain);

  // Passages: same ids, offsets and text; both codings of one selection kept with their coders.
  const s20 = segsOf(r, g(20));
  assert.deepEqual(s20.map(s => s.id).sort(), [g(30), g(31)]);
  for (const s of s20) {
    assert.equal(s.text, 'love 😀 my');
    assert.equal(s.selectionId, g(40));
    assert.equal(s.speaker, 'Ann');
    assert.equal(s.start.cueIndex, 0);
  }
  assert.equal(s20.find(s => s.id === g(30)).createdBy, ANN);
  assert.equal(s20.find(s => s.id === g(31)).created, '2026-01-03T00:00:00.000Z');
  assert.equal(segsOf(r, g(21))[0].text, '𝒳');

  // Notes: html, type, tags, targets, badge, links.
  const notes = r.notes.items;
  assert.equal(notes[g(50)].content, '<p>About <strong>joy</strong></p>');
  assert.equal(notes[g(50)].type, 'reflexive');
  assert.deepEqual(notes[g(50)].tags, ['t1']);
  assert.deepEqual(notes[g(50)].linkedTo, { type: 'segment', id: g(30), sourceId: g(20) });
  assert.equal(s20.find(s => s.id === g(30)).noteId, g(50));
  assert.deepEqual(notes[g(51)].linkedTo, { type: 'code', id: g(10) });
  assert.deepEqual(notes[g(51)].linkedNotes, [g(50)]);
  assert.deepEqual(notes[g(52)].linkedTo, { type: 'source', id: g(21) });

  // Sets, users, project.
  assert.deepEqual(r.themes.themes.map(t => [t.id, t.name, t.color, t.codeIds]), [[g(60), 'Wellbeing', '#8B5CF6', [g(11)]]]);
  assert.deepEqual(r.groups, [{ id: g(70), name: 'Wave 1', sourceIds: [g(20), g(21)] }]);
  assert.deepEqual(r.project.users.find(u => u.id === ANN), { id: ANN, name: 'Ann', color: '#112233' });
  assert.equal(r.project.name, 'Study');
  assert.equal(r.project.description, 'About work');
  assert.deepEqual(r.project.creators, [ME]);
  assert.deepEqual(r.project.members, [{ userId: BOB, role: 'viewer' }]);
  assert.deepEqual(r.queries.saved, [{ id: 'q1', name: 'Joy only', conditions: [] }]);
  assert.deepEqual(r.report.counts, { documents: 2, codes: 2, segments: 3, notes: 3, themes: 1, groups: 1 });
  assert.deepEqual(r.report.notices, []);
});

test('PDF and DOCX documents keep their originals and page/HTML layout', () => {
  const pdf = buildPdf([{ pageNum: 1, text: 'First page' }, { pageNum: 2, text: 'Second page' }]);
  const docx = buildDocx('<h1>Title</h1><p>Body &amp; more</p><ul><li>one</li><li>two</li></ul>');
  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49]);
  const docxBytes = new Uint8Array([80, 75, 3, 4, 1, 2]);
  const input = {
    project: { projectId: g(1), name: 'P' },
    codes: [{ id: g(10), name: 'C' }],
    sources: [
      { id: g(20), title: 'Report.pdf', type: 'pdf', text: pdf.text, render: pdf.render, originalBytes: pdfBytes },
      { id: g(21), title: 'Doc.docx', type: 'docx', text: docx.text, render: docx.render, originalBytes: docxBytes },
    ],
    codings: {
      [g(20)]: { segments: [{ id: g(30), codeId: g(10), start: { offset: pdf.text.indexOf('Second') }, end: { offset: pdf.text.indexOf('Second') + 6 } }] },
      [g(21)]: { segments: [{ id: g(31), codeId: g(10), start: { offset: docx.text.indexOf('more') }, end: { offset: docx.text.indexOf('more') + 4 } }] },
    },
  };
  for (const pdfAsText of [true, false]) {
    const r = roundTrip(input, { pdfAsText });
    const docs = new Map(r.sources.map(s => [s.entry.id, s]));
    assert.equal(docs.get(g(20)).text, pdf.text);
    assert.equal(docs.get(g(20)).entry.type, 'pdf');
    assert.equal(docs.get(g(20)).render.kind, 'pdf');
    assert.equal(segsOf(r, g(20))[0].text, 'Second');
    assert.equal(segsOf(r, g(20))[0].start.page, 2);
    if (!pdfAsText) assert.deepEqual([...docs.get(g(20)).original.bytes], [...pdfBytes]);
    assert.equal(docs.get(g(21)).render.kind, 'html');
    assert.equal(docs.get(g(21)).entry.type, 'docx');
    assert.deepEqual([...docs.get(g(21)).original.bytes], [...docxBytes]);
    assert.equal(docs.get(g(21)).entry.originalFile, `${g(21)}.original.docx`);
    assert.equal(segsOf(r, g(21))[0].text, 'more');
  }
});

/** A hand-written project in the style other tools produce. */
function foreignQde({ text = 'Hello world. Second sentence.', path = 'internal://t1.txt', extra = '', selections = '', notes = '', sets = '', links = '', cases = '', variables = '' } = {}) {
  return `<?xml version="1.0" encoding="utf-8"?>
<Project xmlns="urn:QDA-XML:project:1.0" name="Foreign" origin="QualCoder 3.5">
  <Users><User guid="{AAAAAAAA-0000-4000-8000-000000000001}" name="Ann"/></Users>
  <CodeBook><Codes>
    <Code guid="c1" name="Greeting" isCodable="true" color="#ff0000"><Description>Hi</Description>
      <Code guid="c2" name="Polite" isCodable="false"/>
    </Code>
  </Codes></CodeBook>
  ${variables}
  ${cases}
  <Sources>
    <TextSource guid="s1" name="Doc one" plainTextPath="${path}">
      ${selections || `<PlainTextSelection guid="sel1" startPosition="0" endPosition="5" creatingUser="{AAAAAAAA-0000-4000-8000-000000000001}">
        <Description>memo here</Description>
        <Coding guid="cod1" creatingUser="{AAAAAAAA-0000-4000-8000-000000000001}" creationDateTime="2024-05-01T10:00:00"><CodeRef targetGUID="c1"/></Coding>
      </PlainTextSelection>`}
    </TextSource>
    ${extra}
  </Sources>
  ${notes}
  ${links}
  ${sets}
</Project>`;
}

function importForeign(qde, files = []) {
  return importBytes(packQdpx({ qde, files }));
}

test('imports a project written by another tool: non-UUID ids, memos, zone-less dates, headings', () => {
  const r = importForeign(foreignQde(), [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  assert.equal(r.sources.length, 1);
  const doc = r.sources[0];
  assert.equal(doc.entry.title, 'Doc one');
  assert.equal(doc.entry.type, 'text');
  const [seg] = segsOf(r, doc.entry.id);
  assert.equal(seg.text, 'Hello');
  assert.equal(seg.createdBy, 'aaaaaaaa-0000-4000-8000-000000000001');
  assert.equal(seg.created, '2024-05-01T10:00:00.000Z');
  const greeting = r.codebook.codes.find(c => c.name === 'Greeting');
  assert.equal(r.codebook.codes.find(c => c.name === 'Polite').parentId, greeting.id);
  assert.equal(greeting.color, '#FF0000');
  // The selection's memo became a note on the passage.
  const memo = Object.values(r.notes.items).find(n => n.title === 'Coding memo');
  assert.equal(memo.content, '<p>memo here</p>');
  assert.equal(memo.linkedTo.id, seg.id);
  assert.equal(seg.noteId, memo.id);
  const messages = r.report.notices.map(n => n.message).join('\n');
  assert.match(messages, /1 coding memo became a note/);
  assert.match(messages, /1 heading code \(not for coding\) is an ordinary code in Koali/);
});

test('CRLF text: positions counted either way land on the same words', () => {
  const raw = 'Alpha beta\r\nGamma delta\r\nEpsilon zeta';
  const lfText = 'Alpha beta\nGamma delta\nEpsilon zeta';
  // QualCoder-style: positions on the LF text.
  const lfSel = `<PlainTextSelection guid="a" startPosition="${lfText.indexOf('Epsilon')}" endPosition="${lfText.indexOf('Epsilon') + 7}"><Coding guid="x1"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>`;
  // Positions on the CRLF text, as some Windows tools count.
  const crSel = `<PlainTextSelection guid="b" startPosition="${raw.indexOf('Epsilon')}" endPosition="${raw.indexOf('Epsilon') + 7}"><Coding guid="x2"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>`;
  for (const [sel, rereads] of [[lfSel, false], [crSel, true]]) {
    const r = importForeign(foreignQde({ selections: sel }), [{ path: 'sources/t1.txt', data: raw }]);
    const doc = r.sources[0];
    assert.equal(doc.text, lfText);
    assert.equal(segsOf(r, doc.entry.id)[0].text, 'Epsilon');
    assert.match(r.report.notices.map(n => n.message).join(), /Too few coded passages for Koali to be sure how line breaks were counted in: “Doc one”/, String(rereads));
  }
});

test('prepareImportedText: BOM dropped, lone CR becomes LF, emoji counted as one position', () => {
  const p = prepareImportedText('﻿a\u{1F600}b\rc');
  assert.equal(p.text, 'a\u{1F600}b\nc');
  assert.equal(p.mappers.length, 1); // a lone CR counts the same in either reading
  assert.equal(p.mappers[0](2), 3); // after "a" and the emoji (2 code points) comes UTF-16 offset 3
  assert.equal(p.mappers[0](99), null);
  assert.equal(p.mappers[0](-1), null);
  const c = prepareImportedText('a\r\n\u{1F600}\r\r\nb');
  assert.equal(c.text, 'a\n\u{1F600}\n\nb');
  assert.equal(c.mappers.length, 2);
  // CRLF-as-two reading: raw code points a, CR, LF, emoji, CR, CR, LF, b
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map(c.mappers[1]), [0, 1, 1, 2, 4, 5, 5, 6, 7]);
  assert.equal(c.mappers[1](9), null);
});

test('bad positions, unknown codes and duplicate codings are skipped and reported, never fatal', () => {
  const sels = `
    <PlainTextSelection guid="p1" startPosition="100" endPosition="120"><Coding guid="k1"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>
    <PlainTextSelection guid="p2" startPosition="6" endPosition="500"><Coding guid="k2"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>
    <PlainTextSelection guid="p3" startPosition="3" endPosition="3"><Coding guid="k3"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>
    <PlainTextSelection guid="p4" startPosition="0" endPosition="5"><Coding guid="k4"><CodeRef targetGUID="nope"/></Coding></PlainTextSelection>
    <PlainTextSelection guid="p5" startPosition="0" endPosition="5"><Coding guid="k5"><CodeRef targetGUID="c1"/></Coding><Coding guid="k6"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>
    <PlainTextSelection guid="p6" startPosition="9" endPosition="2"><Coding guid="k7"><CodeRef targetGUID="c2"/></Coding></PlainTextSelection>`;
  const r = importForeign(foreignQde({ selections: sels }), [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  const segs = segsOf(r, r.sources[0].entry.id);
  assert.deepEqual(segs.map(s => s.text).sort(), ['Hello', 'llo wor', 'world. Second sentence.'].sort());
  const msg = r.report.notices.map(n => n.message).join('\n');
  assert.match(msg, /1 coded passage pointing outside its document/);
  assert.match(msg, /1 coded passage ran past the end of its document and was shortened/);
  assert.match(msg, /1 empty coded passage/);
  assert.match(msg, /1 coding using a code that isn’t in the codebook/);
  assert.match(msg, /1 passage coded twice with the same code is kept once/);
});

test('missing text, pictures, recordings, PDF areas and coded notes are explained', () => {
  const extra = `
    <TextSource guid="s2" name="Lost" plainTextPath="absolute:///Users/x/lost.txt"/>
    <PictureSource guid="s3" name="Photo" path="internal://p.jpg"/>
    <AudioSource guid="s4" name="Call" path="internal://call.mp3">
      <Transcript guid="t9" name="Call transcript"><PlainTextContent>Hi there friend</PlainTextContent>
        <SyncPoint guid="sp1" position="3" timeStamp="1000"/><SyncPoint guid="sp2" position="8" timeStamp="2000"/>
        <TranscriptSelection guid="ts1" fromSyncPoint="sp1" toSyncPoint="sp2"><Coding guid="tc1"><CodeRef targetGUID="c1"/></Coding></TranscriptSelection>
        <TranscriptSelection guid="ts2" fromSyncPoint="sp1" toSyncPoint="nope"><Coding guid="tc2"><CodeRef targetGUID="c1"/></Coding></TranscriptSelection>
      </Transcript>
      <Coding guid="whole"><CodeRef targetGUID="c1"/></Coding>
    </AudioSource>
    <VideoSource guid="s5" name="Clip" path="internal://clip.mp4"/>
    <PDFSource guid="s6" name="Scan" path="internal://scan.pdf"><PDFSelection guid="ps1" page="1" firstX="1" firstY="1" secondX="2" secondY="2"><Coding guid="pc1"><CodeRef targetGUID="c1"/></Coding></PDFSelection></PDFSource>`;
  const notes = `<Notes><Note guid="n1" name="Coded note"><PlainTextContent>abc</PlainTextContent>
    <PlainTextSelection guid="ns" startPosition="0" endPosition="1"><Coding guid="nc"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection></Note></Notes>`;
  const r = importForeign(foreignQde({ extra, notes }), [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  const titles = r.sources.map(s => s.entry.title);
  assert.deepEqual(titles, ['Doc one', 'Call transcript']);
  const call = r.sources[1];
  assert.equal(call.entry.type, 'transcript-refi');
  assert.deepEqual(segsOf(r, call.entry.id).map(s => s.text), ['there']);
  const msg = r.report.notices.map(n => n.message).join('\n');
  assert.match(msg, /1 document whose text isn’t in the file: “Lost”/);
  assert.match(msg, /1 picture: “Photo”/);
  const level = (re) => r.report.notices.find(n => re.test(n.message))?.level;
  assert.equal(level(/picture/), 'missing');
  assert.equal(level(/coded area drawn/), 'missing');
  assert.match(msg, /1 recording with no transcript: “Clip”/);
  assert.match(msg, /1 audio or video recording: “Call” \(its transcript is imported as a document\)[\s\S]*1 code applied to recordings rather than transcripts/);
  assert.match(msg, /1 PDF with no text version: “Scan”/);
  assert.match(msg, /1 coded area drawn on PDF pages/);
  assert.match(msg, /in transcripts with missing timestamps/);
  assert.match(msg, /Codes inside 1 note \(the note is imported\)/);
});

test('notes: one per passage, extras go to the document; links and sets map onto Koali', () => {
  const sels = `<PlainTextSelection guid="p1" startPosition="0" endPosition="5"><Coding guid="k1"><CodeRef targetGUID="c1"/></Coding><NoteRef targetGUID="n1"/><NoteRef targetGUID="n2"/></PlainTextSelection>
    <PlainTextSelection guid="p2" startPosition="6" endPosition="11"><NoteRef targetGUID="n3"/></PlainTextSelection>`;
  const notes = `<Notes>
    <Note guid="n1" name="First"><PlainTextContent>one</PlainTextContent></Note>
    <Note guid="n2" name="Second"><PlainTextContent>two</PlainTextContent></Note>
    <Note guid="n3" name="Third"><PlainTextContent>three</PlainTextContent></Note>
    <Note guid="n4" name="Loose"><PlainTextContent>four</PlainTextContent></Note>
  </Notes>`;
  const links = `<Links>
    <Link guid="l1" direction="Bidirectional" originGUID="n1" targetGUID="n4"/>
    <Link guid="l2" direction="OneWay" originGUID="n2" targetGUID="n3"/>
    <Link guid="l3" originGUID="c1" targetGUID="s1"/>
  </Links>`;
  const sets = `<Sets>
    <Set guid="set1" name="Mixed"><MemberCode targetGUID="c1"/><MemberSource targetGUID="s1"/><MemberNote targetGUID="n1"/></Set>
  </Sets>`;
  const r = importForeign(foreignQde({ selections: sels, notes, links, sets }), [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  const doc = r.sources[0].entry.id;
  const [seg] = segsOf(r, doc);
  const byTitle = Object.fromEntries(Object.values(r.notes.items).map(n => [n.title, n]));
  assert.equal(seg.noteId, byTitle.First.id);
  assert.equal(byTitle.First.linkedTo.type, 'segment');
  assert.deepEqual(byTitle.Second.linkedTo, { type: 'source', id: doc });
  assert.deepEqual(byTitle.Third.linkedTo, { type: 'source', id: doc });
  assert.equal(byTitle.Loose.linkedTo, null);
  assert.deepEqual(byTitle.First.linkedNotes, [byTitle.Loose.id]);
  assert.deepEqual(byTitle.Loose.linkedNotes, [byTitle.First.id]);
  assert.deepEqual(byTitle.Second.linkedNotes, [byTitle.Third.id]);
  assert.deepEqual(byTitle.Third.linkedNotes, []);
  assert.equal(r.themes.themes.length, 1);
  assert.equal(r.groups.length, 1);
  assert.notEqual(r.themes.themes[0].id, r.groups[0].id);
  assert.deepEqual(r.groups[0].sourceIds, [doc]);
  const msg = r.report.notices.map(n => n.message).join('\n');
  assert.match(msg, /1 note on passages that already had one is attached to its document/);
  assert.match(msg, /1 note about uncoded text is attached to its document/);
  assert.match(msg, /1 link between codes, documents or passages/);
  assert.match(msg, /1 note in sets/);
});

test('cases: one document gives attributes, several give a group', () => {
  const variables = `<Variables><Variable guid="v1" name="Age" typeOfVariable="Integer"/><Variable guid="v2" name="Site" typeOfVariable="Text"/></Variables>`;
  const cases = `<Cases>
    <Case guid="case1" name="P1"><VariableValue><VariableRef targetGUID="v1"/><IntegerValue>41</IntegerValue></VariableValue><SourceRef targetGUID="s1"/></Case>
    <Case guid="case2" name="Both"><SourceRef targetGUID="s1"/><SourceRef targetGUID="s2"/></Case>
  </Cases>`;
  const extra = `<TextSource guid="s2" name="Doc two"><PlainTextContent>Other</PlainTextContent></TextSource>`;
  const r = importForeign(foreignQde({ variables, cases, extra }), [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  assert.deepEqual(r.sources[0].entry.attributes, { Age: '41' });
  assert.deepEqual(r.groups.map(x => [x.name, x.sourceIds.length]), [['Both', 2]]);
});

test('hostile extras and render hints are ignored or cleaned, never trusted', () => {
  const text = 'Hello world. Second sentence.';
  const extras = JSON.stringify({
    format: 'koali-extras', version: 1,
    project: { members: [{ userId: 1 }, { userId: 'u', role: 'viewer' }], settings: 'nope' },
    sources: { [normalizeGuid('s1')]: { type: '<script>', speakers: [1, 'Ann'] } },
    notes: {}, sets: {}, queries: [null, { id: 'q', name: 'ok' }, { id: 5 }],
  });
  const files = [
    { path: 'sources/t1.txt', data: text },
    { path: 'koali/extras.json', data: extras },
    { path: `koali/render/${normalizeGuid('s1')}.json`, data: JSON.stringify({ kind: 'html', html: '<p>Different text</p>' }) },
  ];
  const r = importForeign(foreignQde(), files);
  assert.equal(r.sources[0].entry.type, 'text');
  assert.deepEqual(r.sources[0].entry.speakers, ['Ann']);
  assert.equal(r.sources[0].render, null);
  assert.deepEqual(r.project.members, [{ userId: 'u', role: 'viewer' }]);
  assert.equal(r.project.settings.defaultLanguage, 'en');
  assert.deepEqual(r.queries.saved, [{ id: 'q', name: 'ok' }]);
});

test('validateRender keeps only hints that match the text exactly', () => {
  const tx = buildTranscript([{ startTime: '00:00:01', speaker: 'A', text: 'hi' }, { startTime: '00:00:02', speaker: 'B', text: 'yo' }]);
  assert.equal(validateRender(tx.text, tx.render).kind, 'transcript');
  assert.equal(validateRender(tx.text.slice(0, 5), tx.render), null);
  assert.equal(validateRender('abc', { kind: 'html', html: '<p>abc</p>' })?.kind, 'html');
  assert.equal(validateRender('abc', { kind: 'html', html: '<p>abd</p>' }), null);
  assert.equal(validateRender('abc', { kind: 'pdf', pages: [{ pageNum: 1, start: 0, end: 9 }] }), null);
  assert.equal(validateRender('abc', { kind: 'weird' }), null);
  assert.equal(validateRender('abc', null), null);
});

test('importDate: zone-less times are UTC, junk is rejected', () => {
  assert.equal(importDate('2024-05-01T10:00:00'), '2024-05-01T10:00:00.000Z');
  assert.equal(importDate('2024-05-01T10:00:00+02:00'), '2024-05-01T08:00:00.000Z');
  assert.equal(importDate('yesterday'), null);
  assert.equal(importDate(42), null);
});

test('duplicate GUIDs in a foreign file get distinct ids', () => {
  const sels = `<PlainTextSelection guid="p1" startPosition="0" endPosition="5"><Coding guid="dup"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>
    <PlainTextSelection guid="p2" startPosition="6" endPosition="11"><Coding guid="dup"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>`;
  const r = importForeign(foreignQde({ selections: sels }), [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  const ids = segsOf(r, r.sources[0].entry.id).map(s => s.id);
  assert.equal(new Set(ids).size, 2);
  assert.match(r.report.notices.map(n => n.message).join(), /1 item that shared an ID was given a new one/);
});

// ── Codebook merge ──

test('codebook import adds only new codes, matching by id then by path, and never edits existing ones', () => {
  const existing = {
    codes: [
      { id: g(1), name: 'Feelings', color: '#111111', parentId: null, children: [g(2)] },
      { id: g(2), name: 'Joy', color: '#222222', parentId: g(1), children: [] },
      { id: g(3), name: 'Gone', parentId: null, children: [], deleted: true },
    ],
    themes: [{ id: g(60), name: 'Wellbeing', codeIds: [g(2)] }],
  };
  const qdc = toQdc({
    origin: 'Other',
    codes: [
      { guid: 'aaaaaaaa-0000-4000-8000-0000000000aa', name: 'feelings', isCodable: true, color: '#999999', children: [
        { guid: g(2), name: 'Joy renamed elsewhere', isCodable: true, children: [] },
        { guid: g(77), name: 'Anger', isCodable: true, children: [] },
      ] },
      { guid: g(3), name: 'Gone', isCodable: true, children: [] },
    ],
    sets: [
      { guid: g(61), name: 'wellbeing', memberCodes: [g(77)] },
      { guid: g(62), name: 'New theme', memberCodes: [g(77), g(2)] },
    ],
  });
  const book = fromQdc(qdc, { DOMParser }).model;
  const out = mergeImportedCodebook(existing, book, { userId: ME, now: NOW });
  assert.equal(out.added, 2); // Anger, and a fresh "Gone" (the deleted one isn't revived)
  assert.equal(out.matched, 2);
  const byName = new Map(out.codes.filter(c => !c.deleted).map(c => [c.name, c]));
  assert.equal(byName.get('Feelings').color, '#111111');
  assert.equal(byName.get('Joy').name, 'Joy');
  assert.equal(byName.get('Anger').parentId, g(1));
  assert.deepEqual(byName.get('Feelings').children, [g(2), byName.get('Anger').id]);
  assert.notEqual(byName.get('Gone').id, g(3));
  assert.equal(out.codes.find(c => c.id === g(3)).deleted, true);
  const wellbeing = out.themes.find(t => t.id === g(60));
  assert.deepEqual(wellbeing.codeIds, [g(2), byName.get('Anger').id]);
  assert.equal(out.themesAdded, 1);
  assert.equal(out.themesUpdated, 1);
  // The original arrays were not modified.
  assert.deepEqual(existing.codes[0].children, [g(2)]);
  assert.deepEqual(existing.themes[0].codeIds, [g(2)]);
  // Importing the same codebook again changes nothing.
  const again = mergeImportedCodebook({ codes: out.codes, themes: out.themes }, book, { userId: ME, now: NOW });
  assert.equal(again.added, 0);
  assert.equal(again.themesAdded + again.themesUpdated, 0);
});

test('codebook export → import into an empty project recreates the tree with the same ids', () => {
  const codes = [
    { id: g(1), name: 'A', color: '#111111' },
    { id: g(2), name: 'B', parentId: g(1), color: '#222222' },
  ];
  const book = fromQdc(toQdc(koaliToQdcModel({ codes, themes: [] }, { origin: 'Koali' })), { DOMParser }).model;
  const out = mergeImportedCodebook({ codes: [], themes: [] }, book, { now: NOW });
  assert.deepEqual(out.codes.map(c => [c.id, c.name, c.parentId, c.color]), [[g(1), 'A', null, '#111111'], [g(2), 'B', g(1), '#222222']]);
});

test('deep code trees import without recursion', () => {
  let inner = '';
  for (let i = 2000; i >= 1; i--) inner = `<Code guid="${g(i)}" name="L${i}" isCodable="true">${inner}</Code>`;
  const qde = `<?xml version="1.0"?><Project xmlns="urn:QDA-XML:project:1.0" name="Deep"><CodeBook><Codes>${inner}</Codes></CodeBook></Project>`;
  const r = importForeign(qde);
  assert.equal(r.codebook.codes.length, 2000);
  assert.equal(r.codebook.codes.at(-1).parentId, g(1999));
});

test('a case with no linked documents but the same name as one gives it its attributes (NVivo style)', () => {
  const variables = `<Variables><Variable guid="v1" name="Age" typeOfVariable="Integer"/></Variables>`;
  const cases = `<Cases>
    <Case guid="case1" name="doc one"><VariableValue><VariableRef targetGUID="v1"/><IntegerValue>23</IntegerValue></VariableValue></Case>
    <Case guid="case2" name="Nobody"><VariableValue><VariableRef targetGUID="v1"/><IntegerValue>50</IntegerValue></VariableValue></Case>
  </Cases>`;
  const r = importForeign(foreignQde({ variables, cases }), [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  assert.deepEqual(r.sources[0].entry.attributes, { Age: '23' });
  const msg = r.report.notices.map(n => n.message).join('\n');
  assert.match(msg, /1 case with no linked document was matched to the document of the same name: “doc one”/);
  assert.match(msg, /1 case not linked to any document/);
});


// ── Findings from the December 2026 import review ──

const crlfQde = (origin, docs) => `<?xml version="1.0" encoding="utf-8"?>
<Project xmlns="urn:QDA-XML:project:1.0" name="P" origin="${origin}">
  <CodeBook><Codes><Code guid="c1" name="C" isCodable="true"/></Codes></CodeBook>
  <Sources>${docs.map((d, i) => `<TextSource guid="s${i}" name="D${i}" plainTextPath="internal://d${i}.txt">${d.sels.map(([a, b], j) =>
    `<PlainTextSelection guid="p${i}_${j}" startPosition="${a}" endPosition="${b}"><Coding guid="k${i}_${j}"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>`).join('')}</TextSource>`).join('')}
  </Sources></Project>`;

test('a lightly coded CRLF document follows the reading of the rest of the project', () => {
  // Positions counted as NVivo for Windows does (CRLF = two characters).
  const b = 'Intro line\r\nI am here. I am fine.';
  const at2 = (raw, sub) => [raw.indexOf(sub), raw.indexOf(sub) + sub.length];
  const many = Array.from({ length: 6 }, (_, i) => `Line ${i} has words\r\n`).join('');
  const manySels = [0, 1, 2, 3, 4, 5].map(i => at2(many, `${i} has`));
  const docs = [{ sels: manySels }, { sels: [at2(b, 'I am here.')] }];
  const files = [{ path: 'sources/d0.txt', data: many }, { path: 'sources/d1.txt', data: b }];
  const r = importForeign(crlfQde('SomeTool 1.0', docs), files);
  const segs = (i) => r.codings[r.sources[i].entry.id].segments.map(s => s.text);
  assert.deepEqual(segs(0), [0, 1, 2, 3, 4, 5].map(i => `${i} has`));
  assert.deepEqual(segs(1), ['I am here.']);
  assert.match(r.report.notices.map(n => n.message).join('\n'), /Too few coded passages for Koali to be sure how line breaks were counted in: “D1”/);
  // On its own, a tie is broken by the tool: NVivo for Windows counts CRLF as two.
  const alone = (origin) => importForeign(crlfQde(origin, [docs[1]]), [{ path: 'sources/d0.txt', data: b }]);
  const only = (res) => res.codings[res.sources[0].entry.id].segments[0].text;
  assert.equal(only(alone('NVivo for Windows 14.23')), 'I am here.');
});

test('a reference to a missing note on an uncoded passage is counted once', () => {
  const sels = `<PlainTextSelection guid="p1" startPosition="0" endPosition="5"><NoteRef targetGUID="ghost"/></PlainTextSelection>`;
  const r = importForeign(foreignQde({ selections: sels }), [{ path: 'sources/t1.txt', data: 'Hello world.' }]);
  const msg = r.report.notices.map(n => n.message).join('\n');
  assert.match(msg, /1 reference to notes missing from the file was ignored/);
  assert.doesNotMatch(msg, /about uncoded text/);
});

test('notes and memos of passages that can’t be placed stay with their document', () => {
  const sels = `<PlainTextSelection guid="p1" startPosition="500" endPosition="510"><Description>lost memo?</Description><Coding guid="k1"><CodeRef targetGUID="c1"/></Coding><NoteRef targetGUID="n1"/></PlainTextSelection>`;
  const notes = `<Notes><Note guid="n1" name="About it"><PlainTextContent>x</PlainTextContent></Note></Notes>`;
  const r = importForeign(foreignQde({ selections: sels, notes }), [{ path: 'sources/t1.txt', data: 'Hello world.' }]);
  const doc = r.sources[0].entry.id;
  const items = Object.values(r.notes.items);
  assert.deepEqual(items.map(n => [n.title, n.linkedTo?.type, n.linkedTo?.id]).sort(), [['About it', 'source', doc], ['Coding memo', 'source', doc]]);
});

test('codes on a recording are counted from its selections’ codings', () => {
  const extra = `<AudioSource guid="a1" name="Call" path="internal://call.mp3">
    <Transcript guid="t1"><PlainTextContent>hi</PlainTextContent></Transcript>
    <AudioSelection guid="as1" begin="0" end="10"><Coding guid="ac1"><CodeRef targetGUID="c1"/></Coding><Coding guid="ac2"><CodeRef targetGUID="c2"/></Coding></AudioSelection>
    <AudioSelection guid="as2" begin="10" end="20"/>
    <AudioSelection guid="as3" begin="20" end="30"/>
  </AudioSource>`;
  const r = importForeign(foreignQde({ extra }), [{ path: 'sources/t1.txt', data: 'Hello world.' }]);
  assert.match(r.report.notices.map(n => n.message).join('\n'), /2 codes applied to recordings rather than transcripts/);
});

test('attribute names that look like object internals are kept as ordinary attributes', () => {
  const variables = `<Variables><Variable guid="v1" name="constructor" typeOfVariable="Text"/><Variable guid="v2" name="__proto__" typeOfVariable="Text"/><Variable guid="v3" name="toString" typeOfVariable="Text"/></Variables>`;
  const cases = `<Cases><Case guid="k" name="x"><VariableValue><VariableRef targetGUID="v3"/><TextValue>c</TextValue></VariableValue><SourceRef targetGUID="s1"/></Case></Cases>`;
  const qde = foreignQde({ variables, cases }).replace('<TextSource guid="s1" name="Doc one" plainTextPath="internal://t1.txt">',
    '<TextSource guid="s1" name="Doc one" plainTextPath="internal://t1.txt"><VariableValue><VariableRef targetGUID="v1"/><TextValue>a</TextValue></VariableValue><VariableValue><VariableRef targetGUID="v2"/><TextValue>b</TextValue></VariableValue>');
  const r = importForeign(qde, [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }]);
  const attrs = r.sources[0].entry.attributes;
  assert.equal(JSON.stringify(attrs), '{"constructor":"a","__proto__":"b","toString":"c"}');
  assert.equal(Object.getPrototypeOf(attrs), Object.prototype);
});

test('an original that is itself a .txt never replaces the document text', () => {
  const qde = foreignQde().replace('plainTextPath="internal://t1.txt"', 'plainTextPath="internal://t1.txt" richTextPath="internal://rich.txt"');
  const r = importForeign(qde, [{ path: 'sources/t1.txt', data: 'Hello world. Second sentence.' }, { path: 'sources/rich.txt', data: '﻿Hello world.\r\nSecond sentence.' }]);
  const e = r.sources[0].entry;
  assert.notEqual(e.originalFile, e.textFile);
  assert.equal(e.originalFile, `${e.id}.original.txt`);
});

test('thousands of codings sharing one GUID import quickly with distinct ids', () => {
  const sels = Array.from({ length: 4000 }, () => `<PlainTextSelection guid="00000000-0000-0000-0000-000000000000" startPosition="0" endPosition="5"><Coding guid="00000000-0000-0000-0000-000000000000"><CodeRef targetGUID="c1"/></Coding></PlainTextSelection>`).join('');
  const t0 = Date.now();
  const r = importForeign(foreignQde({ selections: sels }), [{ path: 'sources/t1.txt', data: 'Hello world.' }]);
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  const ids = r.codings[r.sources[0].entry.id].segments.map(s => s.id);
  assert.equal(new Set(ids).size, 4000);
});

test('codebook import: a code repeated in the file isn’t reported as already in your codebook', () => {
  const book = { codes: [
    { guid: g(1), name: 'Same', isCodable: true, children: [] },
    { guid: g(2), name: 'same', isCodable: true, children: [] },
  ], sets: [] };
  const out = mergeImportedCodebook({ codes: [], themes: [] }, book, { now: NOW });
  assert.equal(out.added, 1);
  assert.equal(out.matched, 0);
});

test('Themagic: subthemes and the map survive export and re-import (and come back relative to their frames)', async () => {
  const { buildModel } = await import('../app/js/themagic/model.js');
  const { layout } = await import('../app/js/themagic/placement.js');
  const { shapeToBaseline } = await import('../app/js/sync/baseline.js');
  const { importResultToShape } = await import('../app/js/project/folder.js');
  const { createStore } = await import('../app/js/sync/store.js');
  const { createProjector } = await import('../app/js/sync/projection.js');
  const codes = [{ id: g(10), name: 'Pay', color: '#E63946' }, { id: g(11), name: 'Rent', color: '#457B9D' }, { id: g(12), name: 'Loose idea', color: '#2A9D8F' }];
  const themes = [
    { id: g(60), name: 'Money worries', color: '#F59E0B', codeIds: [g(10)] },
    { id: g(61), name: 'Debt', color: '#6366F1', codeIds: [g(11), g(10)], parentId: g(60) },
  ];
  const map = { themes: { [g(60)]: { x: -300, y: -120 }, [g(61)]: { x: -60, y: 200 } }, codes: { [g(10)]: { x: -150, y: 40 }, [g(11)]: { x: 40, y: 320 }, [g(12)]: { x: 400, y: 0 } } };
  const r = roundTrip({ project: { projectId: g(1), name: 'Map study' }, codes, sources: [], codings: {}, notes: [], themes, groups: [], queries: [], map });
  const debt = r.themes.themes.find(t => t.id === g(61));
  assert.equal(debt.parentId, g(60), 'the subtheme is under its parent again');
  assert.deepEqual(debt.codeIds.sort(), [g(10), g(11)].sort(), 'its own codes only (no roll-up in the sets)');
  assert.deepEqual(r.themes.themes.find(t => t.id === g(60)).codeIds, [g(10)]);
  assert.ok(!r.report.notices.some(n => /diagram/.test(n.text || n)), 'Koali’s own map isn’t reported as a diagram left behind');
  // Through the baseline and projection: the map is where it was.
  const shape = importResultToShape(r, { lead: ME });
  const store = createStore();
  store.mergeEntities(shapeToBaseline(shape).entities, { device: 'baseline' });
  const v = createProjector().project(store, { me: ME });
  assert.equal(v.themes.themes.find(t => t.id === g(61)).parentId, g(60));
  const lay = layout(buildModel({ codes: v.codebook.codes, themes: v.themes.themes, themeMap: v.themeMap }));
  for (const [id, p] of Object.entries(map.themes)) assert.deepEqual(lay.themes.get(id), p, `theme ${id}`);
  for (const [id, p] of Object.entries(map.codes)) assert.deepEqual(lay.codes.get(id), p, `code ${id}`);
  assert.equal(v.themeMap.themes[g(61)].f, `t:${g(60)}`, 'a subtheme is kept relative to its parent');
});

test('Themagic: a diagram from another program is still reported as not imported', () => {
  const { model } = koaliToRefi({ project: { projectId: g(1), name: 'P' }, codes: [{ id: g(10), name: 'A' }], themes: [{ id: g(60), name: 'T', codeIds: [g(10)] }], sources: [], notes: [], codings: {} });
  model.graphs = [{ guid: g(900), name: 'Their network', vertices: [{ guid: g(901), representedGUID: g(10), name: 'A', firstX: 0, firstY: 0 }], edges: [] }];
  const qde = toQde(model);
  const parsed = fromQde(qde, { DOMParser }).model;
  const r = refiToKoali({ model: parsed, readText: () => null, readBytes: () => null, readKoali: () => null }, { userId: ME, now: NOW, projectId: g(1000) });
  assert.ok(r.report.notices.some(n => /1 diagram/.test(JSON.stringify(n))), JSON.stringify(r.report.notices));
});
