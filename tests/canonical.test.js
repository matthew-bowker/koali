import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlain, buildTranscript, buildPdf, buildDocx, detectTranscript,
  replaceIllegalChars, normalizeNewlines, htmlTextContent, formatCueTime, sanitizeHtmlForDisplay,
} from '../app/js/text/canonical.js';

test('illegal XML characters are replaced one for one', () => {
  const s = 'a\u0000b\u000Bc￾d\uD800e';
  const out = replaceIllegalChars(s);
  assert.equal(out.length, s.length);
  assert.equal(out, 'a�b�c�d�e');
  assert.equal(replaceIllegalChars('ok\t\n😀'), 'ok\t\n😀'); // tab, LF and valid pairs untouched
});

test('CRLF normalisation maps offsets', () => {
  const { text, mapOffset } = normalizeNewlines('ab\r\ncd\r\nef\rg');
  assert.equal(text, 'ab\ncd\nef\ng');
  assert.equal(mapOffset(4), 3);   // "c"
  assert.equal(text[mapOffset(8)], 'e');
});

test('plain builder', () => {
  const r = buildPlain('line1\r\nline2');
  assert.equal(r.text, 'line1\nline2');
  assert.equal(r.render.kind, 'plain');
});

test('transcript lines and cue ranges', () => {
  const r = buildTranscript([
    { startTime: '00:00:05.000', endTime: '00:00:08.000', speaker: 'Ann', text: 'Hello\nthere' },
    { startTime: '01:02:03.500', speaker: null, text: 'No speaker' },
  ]);
  assert.equal(r.text, '[00:00:05] Ann: Hello there\n[01:02:03] No speaker');
  const [c0, c1] = r.render.cues;
  assert.equal(r.text.slice(c0.textStart, c0.end), 'Hello there');
  assert.equal(r.text.slice(c0.speakerStart, c0.textStart), 'Ann: ');
  assert.equal(r.text.slice(c1.textStart, c1.end), 'No speaker');
  assert.equal(c0.startMs, 5000);
});

test('transcript detection from plain text round-trips', () => {
  const r = buildTranscript([
    { startTime: '00:00:01.000', speaker: 'A', text: 'one' },
    { startTime: '00:00:02.000', speaker: 'B', text: 'two: three' },
  ]);
  const d = detectTranscript(r.text);
  assert.deepEqual(d.cues.map(c => [c.start, c.speakerStart, c.textStart, c.end, c.speaker]),
                   r.render.cues.map(c => [c.start, c.speakerStart, c.textStart, c.end, c.speaker]));
  assert.equal(detectTranscript('just\nsome text'), null);
});

test('formatCueTime handles long recordings', () => {
  assert.equal(formatCueTime('100:00:00.000'), '100:00:00');
  assert.equal(formatCueTime(3723000), '01:02:03');
});

test('pdf pages joined by blank line', () => {
  const r = buildPdf([{ pageNum: 1, text: 'first' }, { pageNum: 2, text: 'second' }]);
  assert.equal(r.text, 'first\n\nsecond');
  assert.equal(r.text.slice(r.render.pages[1].start, r.render.pages[1].end), 'second');
});

test('docx: newline at block ends and after <br>, entities preserved', () => {
  const html = '<h1>Title</h1><p>A &amp; B<br />next</p><ul><li><p>item</p></li></ul><table><tr><td><p>c1</p></td><td>c2</td></tr></table><p></p>';
  const r = buildDocx(html);
  assert.equal(r.text, 'Title\nA & B\nnext\nitem\nc1\nc2\n');
  assert.equal(htmlTextContent(r.render.html), r.text, 'prepared html textContent equals text');
  assert.equal(htmlTextContent(html), 'TitleA & BnextitemC1c2'.replace('C1', 'c1'));
  // insertions are in original-text coordinates
  assert.deepEqual(r.insertions, [5, 10, 14, 18, 20, 22]);
});

test('docx: script/style content and comments are not text', () => {
  const r = buildDocx('<p>a<!-- x --></p><script>bad()</script><p>b</p>');
  assert.equal(r.text, 'a\nb\n');
});

test('transcript text reads back exactly: unattributed "Label:" lines and colons in speaker names', () => {
  const cues = [
    { startTime: '00:00:01.000', speaker: null, text: 'Question: what happened?' },
    { startTime: '00:00:02.000', speaker: 'Dr. Smith: PI', text: 'We found: three things' },
    { startTime: '00:00:03.000', speaker: 'B', text: 'x' },
    { startTime: '00:00:04.000', speaker: null, text: 'Plain unattributed line' },
  ];
  const b = buildTranscript(cues);
  assert.equal(b.text.split('\n')[0], '[00:00:01] \u2013 Question: what happened?');
  assert.equal(b.text.split('\n')[1], '[00:00:02] Dr. Smith\u2236 PI: We found: three things');
  assert.equal(b.text.split('\n')[3], '[00:00:04] Plain unattributed line', 'marker only where a line would be misread');
  const d = detectTranscript(b.text);
  assert.deepEqual(d.cues.map(c => [c.speaker, c.textStart, c.speakerStart]), b.render.cues.map(c => [c.speaker, c.textStart, c.speakerStart]));
  assert.equal(b.text.slice(b.render.cues[0].textStart, b.render.cues[0].end), 'Question: what happened?');
});

test('display sanitising neutralises links and active elements without changing the text', () => {
  const html = '<p onclick="x()">A <a href="javascript:alert(1)">link</a> &amp; <script>s()</script><iframe src="//evil"></iframe>end</p><img src="javascript:x" alt="pic"><img src="data:image/png;base64,AAAA">';
  const safe = sanitizeHtmlForDisplay(html);
  assert.equal(htmlTextContent(safe), htmlTextContent(html), 'text identical');
  assert.ok(!/javascript:|onclick|<script|<iframe|evil/i.test(safe), safe);
  assert.match(safe, /<img src="data:image\/png;base64,AAAA">/);
  assert.match(safe, /<img alt="pic">/);
});

test('tokenizer: ">" inside quoted attributes, and the newline browsers drop after <pre>', () => {
  const html = '<p title="a > b">x</p><pre>\nline</pre>';
  assert.equal(htmlTextContent(html), 'xline');
  const r = buildDocx(html);
  assert.equal(r.text, 'x\nline\n');
  assert.equal(htmlTextContent(r.render.html), r.text);
});
