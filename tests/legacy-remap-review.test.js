// Regression tests from the independent edge-case review of the legacy remap (December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLegacyMapping, remapSegments } from '../app/js/project/legacy-remap.js';
import { buildDocx, buildTranscript, detectTranscript } from '../app/js/text/canonical.js';

let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const slice = (m, s) => m.text.slice(s.start.offset, s.end.offset);

// C1. Badge-shifted offsets that land on a nearby repeat of the same word are accepted as "exact".
test('C1: shifted offsets landing on a repeated word are not silently accepted', () => {
  const pre = Array.from({ length: 10 }, (_, i) => `a${i}`).join(' ');
  const raw = `Codes: ${pre}.\nP1: I trust my teacher, I trust her.`;
  const m = buildLegacyMapping('text', { text: raw });
  const t1 = raw.indexOf('trust'), t2 = raw.indexOf('trust', t1 + 1);
  const k = (t2 - t1) / 2; // 10 badges -> offsets shifted by exactly the distance to the 2nd "trust"
  assert.equal(k, 10);
  const segs = [];
  let badgesBefore = 0;
  for (let i = 0; i < 10; i++) { // ten noted one-word segments before the target, each renders a badge at its end
    const s = raw.indexOf(`a${i}`); segs.push({ id: id(), codeId: 'c', start: { offset: s + 2 * badgesBefore }, end: { offset: s + 2 + 2 * badgesBefore }, text: `a${i}`, noteId: `n${i}` }); badgesBefore++;
  }
  const target = { id: id(), codeId: 'c', start: { offset: t1 + 2 * k }, end: { offset: t1 + 5 + 2 * k }, text: 'trust' };
  const r = remapSegments(m, [...segs, target]);
  const out = r.segments.at(-1);
  // Today: status "exact", placed on the SECOND "trust" (t2). Expected: the first, or at least flagged ambiguous.
  assert.ok(out.start.offset === t1 || out.status === 'ambiguous', `placed at ${out.start.offset} (true ${t1}) with status ${out.status}`);
});

// C2. Selections inside a transcript time/speaker prefix (or a PDF page label) become zero-length but count as exported.
test('C2: prefix-only transcript selection is not exported as an empty range', () => {
  const cues = [
    { startTime: '00:00:01.000', speaker: 'María José', text: 'Hola.' },
    { startTime: '00:00:05.000', speaker: 'Interviewer', text: 'Thanks.' },
  ];
  const m = buildLegacyMapping('transcript-vtt', { cues });
  const old = m.oldText;
  const s = old.indexOf('María'), e = s + 'María'.length; // double-click on the first word of the speaker name
  const ts = old.indexOf('00:00:05.000');                 // the timestamp of cue 2
  const r = remapSegments(m, [
    { id: id(), codeId: 'c', start: { offset: s }, end: { offset: e }, text: 'María' },
    { id: id(), codeId: 'c', start: { offset: ts }, end: { offset: ts + 12 }, text: '00:00:05.000' },
  ]);
  for (const sg of r.segments) assert.ok(sg.end.offset > sg.start.offset || sg.status === 'unplaced', `${sg.legacyText} -> empty range, status ${sg.status}`);
});

test('C2b: PDF page-label-only selection is not exported as an empty range', () => {
  const m = buildLegacyMapping('pdf', { pages: [{ pageNum: 1, text: 'One.' }, { pageNum: 2, text: 'Two.' }] });
  const s = m.oldText.indexOf('Page 2');
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: s }, end: { offset: s + 6 }, text: 'Page 2' }]);
  const sg = r.segments[0];
  assert.ok(!sg || sg.end.offset > sg.start.offset, `empty range with status ${sg?.status}`);
});

// M1. Old CSS `th { text-transform: uppercase }` made Chrome store table-header selections in upper case.
test('M1: DOCX table-header segment stored upper-case (Chrome text-transform) is still placed', () => {
  const html = '<table><thead><tr><th><p>Participant</p></th><th><p>Role</p></th></tr></thead><tbody><tr><td><p>Ann</p></td><td><p>Teacher</p></td></tr></tbody></table>';
  const m = buildLegacyMapping('docx', { html });
  const s = m.oldText.indexOf('Participant');
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: s }, end: { offset: s + 11 }, text: 'PARTICIPANT' }]);
  assert.equal(r.counts.unplaced, 0, 'offsets are right, only the case differs');
});

test('M1b: ...and is not "relocated" to a different passage that happens to be upper case', () => {
  const html = '<h1>NOTES</h1><table><thead><tr><th><p>Notes</p></th></tr></thead><tbody><tr><td><p>x</p></td></tr></tbody></table>';
  const m = buildLegacyMapping('docx', { html });
  const s = m.oldText.indexOf('Notes');
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: s }, end: { offset: s + 5 }, text: 'NOTES' }]);
  const sg = r.segments[0];
  assert.ok(!sg || slice(m, sg) === 'Notes', `placed on ${JSON.stringify(sg && slice(m, sg))} (${sg?.status}) instead of the header cell`);
});

// M2. A non-string speaker (e.g. Zoom/other JSON with numeric speaker ids) yields NaN offsets reported as "exact".
test('M2: numeric cue speaker does not produce NaN offsets', () => {
  const cues = [{ startTime: '00:00:01.000', speaker: 42, text: 'Numbers speak.' }, { startTime: '00:00:02.000', speaker: 'X', text: 'Later text here.' }];
  const m = buildLegacyMapping('transcript-zoom-json', { cues });
  const domOld = '00:00:01.00042Numbers speak.00:00:02.000XLater text here.'; // what the old viewer's DOM held
  const s = domOld.indexOf('Later');
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: s }, end: { offset: s + 10 }, text: 'Later text' }]);
  const sg = r.segments[0];
  assert.ok(Number.isInteger(sg.start.offset) && Number.isInteger(sg.end.offset), `offsets ${sg.start.offset}..${sg.end.offset}`);
  assert.equal(slice(m, sg), 'Later text');
});

// M3. Nested lists (mammoth's normal output for multi-level lists) glue words in the canonical text.
test('M3: nested list items are separated in the canonical text', () => {
  const b = buildDocx('<ul><li>Parent item<ul><li>Child item</li></ul></li><li>Next</li></ul>');
  assert.ok(!b.text.includes('itemChild'), JSON.stringify(b.text));
});

// m1. CRLF inside a Zoom JSON cue becomes one space, but the remap assumes cue text keeps its length.
test('m1: CRLF inside cue text does not shift later offsets', () => {
  const cues = [{ startTime: '00:00:01.000', speaker: 'Ann', text: 'line one\r\nline two and three' }];
  const m = buildLegacyMapping('transcript-zoom-json', { cues });
  const s = m.oldText.indexOf('two');
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: s }, end: { offset: s + 7 }, text: 'two and' }]);
  assert.equal(slice(m, r.segments[0]), 'two and');
});

// m2. htmlTextContent keeps CR/NUL that the browser's HTML parser removed, so offsets after them are off by one.
test('m2: DOCX text with CRLF — legacy offsets computed on the browser DOM still land', () => {
  const html = '<p>alpha\r\nbeta gamma</p><p>delta</p>';
  const m = buildLegacyMapping('docx', { html });
  const browserDom = 'alpha\nbeta gammadelta';
  const s = browserDom.indexOf('delta');
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: s }, end: { offset: s + 5 }, text: 'delta' }]);
  assert.equal(slice(m, r.segments[0]), 'delta');
});

test('m2b: single-page PDF whose text has CRLF', () => {
  const t = 'one\r\ntwo three';
  const m = buildLegacyMapping('pdf', { pages: [{ pageNum: 1, text: t }], text: t });
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: 10 }, end: { offset: 15 }, text: 'three' }]);
  assert.equal(slice(m, r.segments[0]), 'three');
});

// m3. With no usable text, offsets are trusted unvalidated: negative / past-the-end / reversed offsets come out "exact".
test('m3: unverifiable segments with impossible offsets are not reported as exact', () => {
  const m = buildLegacyMapping('docx', { html: '<p>short</p><p>text</p>' });
  const r = remapSegments(m, [
    { id: id(), codeId: 'c', start: { offset: -5 }, end: { offset: 3 }, text: '' },
    { id: id(), codeId: 'c', start: { offset: 2 }, end: { offset: 500 }, text: '   ' },
  ]);
  for (const sg of r.segments) assert.ok(sg.start.offset >= 0 && sg.end.offset <= m.text.length, `${sg.status} ${sg.start.offset}..${sg.end.offset} (text length ${m.text.length})`);
});

// m4. Lone surrogates from half-badges (the old viewer split 📝 text nodes) defeat verification.
test('m4: stored text containing half a badge emoji is still verified', () => {
  const raw = 'alpha beta gamma delta';
  const m = buildLegacyMapping('text', { text: raw });
  const s = raw.indexOf('beta');
  const r = remapSegments(m, [{ id: id(), codeId: 'c', start: { offset: s }, end: { offset: s + 10 }, text: 'beta\uD83D gamma' }]);
  assert.equal(r.counts.unplaced, 0);
});

// m5: an unattributed "Label: text" cue must not read back as a speaker.
test('m5: detectTranscript agrees with buildTranscript', () => {
  const cues = [{ startTime: '00:00:01.000', speaker: null, text: 'Question: what happened?' }, { startTime: '00:00:02.000', speaker: 'B', text: 'x' }];
  const b = buildTranscript(cues);
  assert.equal(detectTranscript(b.text).cues[0].speaker, null);
});

// Determinism (holds today).
test('determinism: identical input gives identical output', () => {
  const raw = 'x '.repeat(50) + 'target phrase ' + 'y '.repeat(50);
  const segs = [{ id: id(), codeId: 'c', start: { offset: 104 }, end: { offset: 117 }, text: 'target phrase', noteId: 'n' }];
  assert.deepEqual(remapSegments(buildLegacyMapping('text', { text: raw }), segs), remapSegments(buildLegacyMapping('text', { text: raw }), segs));
});
