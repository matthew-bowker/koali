import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLegacyMapping, remapSegments, legacySelectionId } from '../app/js/project/legacy-remap.js';

const squash = (s) => s.replace(/\s+/g, '').split('📝').join('');
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

/**
 * Simulate how the old viewer recorded a segment for the true range [s, e) of
 * the old (badge-free) DOM text: offsets inflated by 2 for each badge rendered
 * before them, text = trimmed selection text (badges inside included).
 * `badges` are old-text positions where a 📝 badge was rendered.
 */
function legacySeg(oldText, s, e, badges = [], extra = {}) {
  const before = (o) => badges.filter(b => b <= o).length * 2;
  const inside = badges.filter(b => b > s && b <= e).sort((a, b) => a - b);
  let text = oldText.slice(s, e);
  for (const b of inside.reverse()) text = text.slice(0, b - s) + '📝' + text.slice(b - s);
  return { id: id(), codeId: 'c', start: { offset: s + before(s) }, end: { offset: e + before(e) }, text: text.trim(), ...extra };
}

test('plain text with CRLF and emoji', () => {
  const raw = 'First line 😀\r\nSecond line here\r\nThird';
  const m = buildLegacyMapping('text', { text: raw, pages: [{ pageNum: 1, text: raw }] });
  assert.equal(m.text, 'First line 😀\nSecond line here\nThird');
  const s = raw.indexOf('Second'), e = s + 'Second line'.length;
  const { segments, counts } = remapSegments(m, [legacySeg(raw, s, e)]);
  assert.equal(counts.exact, 1);
  assert.equal(segments[0].text, 'Second line');
  assert.equal(m.text.slice(segments[0].start.offset, segments[0].end.offset), 'Second line');
  assert.equal(segments[0].selectionId, legacySelectionId(segments[0].id));
});

test('transcript: in-cue, cross-cue and prefix-start selections', () => {
  const cues = [
    { index: 0, startTime: '00:00:01.000', speaker: 'Ann', text: 'We talked about trust.' },
    { index: 1, startTime: '00:00:05.000', speaker: 'Bob', text: 'Trust matters a lot.' },
    { index: 2, startTime: '00:00:09.000', speaker: null, text: 'Unattributed line.' },
  ];
  const m = buildLegacyMapping('transcript-vtt', { cues });
  assert.equal(m.text, '[00:00:01] Ann: We talked about trust.\n[00:00:05] Bob: Trust matters a lot.\n[00:00:09] Unattributed line.');
  const old = m.oldText;
  const inCue = legacySeg(old, old.indexOf('talked'), old.indexOf('trust.') + 5);
  // Cross-cue: from "trust." in cue 0 through "Trust" in cue 1 (includes Bob's time+speaker).
  const crossS = old.indexOf('trust.'), crossE = old.indexOf('Trust') + 5;
  const cross = legacySeg(old, crossS, crossE);
  // Selection starting inside the time label of cue 2.
  const pre = legacySeg(old, old.indexOf('00:00:09'), old.indexOf('Unattributed') + 12);
  const { segments, counts } = remapSegments(m, [inCue, cross, pre]);
  assert.equal(counts.unplaced, 0);
  const [a, b, c] = segments.map(sg => m.text.slice(sg.start.offset, sg.end.offset));
  assert.equal(a, 'talked about trust');
  assert.equal(b, 'trust.\n[00:00:05] Bob: Trust');
  assert.equal(c, '00:00:09] Unattributed', 'timestamp characters map onto the same characters in [hh:mm:ss]');
});

test('multi-page PDF: page labels removed, cross-page selection', () => {
  const pages = [{ pageNum: 1, text: 'Alpha beta gamma' }, { pageNum: 2, text: 'Delta epsilon' }];
  const m = buildLegacyMapping('pdf', { pages, text: 'Alpha beta gamma\n\nDelta epsilon' });
  assert.equal(m.text, 'Alpha beta gamma\n\nDelta epsilon');
  const old = m.oldText; // "Page 1Alpha beta gammaPage 2Delta epsilon"
  const seg = legacySeg(old, old.indexOf('gamma'), old.indexOf('Delta') + 5);
  const { segments } = remapSegments(m, [seg]);
  assert.equal(m.text.slice(segments[0].start.offset, segments[0].end.offset), 'gamma\n\nDelta');
});

test('DOCX: paragraph breaks inserted, offsets follow', () => {
  const html = '<h1>Intro</h1><p>One &amp; two<br />three</p><ul><li>Item four</li></ul>';
  const m = buildLegacyMapping('docx', { html, text: 'unused' });
  assert.equal(m.text, 'Intro\nOne & two\nthree\nItem four\n');
  const old = m.oldText; // "IntroOne & twothreeItem four"
  const segs = [
    legacySeg(old, old.indexOf('One'), old.indexOf('two') + 3),
    legacySeg(old, old.indexOf('two'), old.indexOf('Item') + 4),
  ];
  const { segments, counts } = remapSegments(m, segs);
  assert.equal(counts.exact, 2);
  assert.deepEqual(segments.map(sg => m.text.slice(sg.start.offset, sg.end.offset)), ['One & two', 'two\nthree\nItem']);
});

test('badge-shifted offsets are corrected', () => {
  const raw = 'The cat sat on the mat. The dog ran in the park. The bird flew over the tree.';
  const m = buildLegacyMapping('text', { text: raw });
  const s1 = raw.indexOf('cat'), e1 = s1 + 3;
  const noted = legacySeg(raw, s1, e1, [], { noteId: 'n1' });          // badge rendered at its end (e1)
  const later = legacySeg(raw, raw.indexOf('dog'), raw.indexOf('park') + 4, [e1]);
  const spanning = legacySeg(raw, raw.indexOf('The cat'), raw.indexOf('mat') + 3, [e1]); // badge inside
  const { segments, counts } = remapSegments(m, [noted, later, spanning]);
  assert.equal(counts.unplaced, 0);
  assert.equal(counts.shifted, 2);
  assert.deepEqual(segments.map(sg => m.text.slice(sg.start.offset, sg.end.offset)),
    ['cat', 'dog ran in the park', 'The cat sat on the mat']);
});

test('duplicate phrase is relocated to the nearest occurrence and flagged ambiguous', () => {
  const raw = 'yes I agree. no. yes I agree. maybe. yes I agree.';
  const m = buildLegacyMapping('text', { text: raw });
  const third = raw.lastIndexOf('yes I agree');
  const seg = { id: id(), codeId: 'c', start: { offset: third + 3 }, end: { offset: third + 14 }, text: 'yes I agree' }; // corrupt offsets
  const { segments, counts } = remapSegments(m, [seg]);
  assert.equal(counts.ambiguous, 1);
  assert.equal(segments[0].start.offset, third, 'nearest occurrence to the hint');
  assert.equal(segments[0].legacyText, 'yes I agree');
});

test('very short segment and dangling note badges', () => {
  const raw = 'a b a b a';
  const m = buildLegacyMapping('text', { text: raw });
  const seg = legacySeg(raw, 4, 5, [], { noteId: 'deleted-note' });
  const { segments, counts } = remapSegments(m, [seg]);
  assert.equal(counts.exact, 1);
  assert.equal(segments[0].start.offset, 4);
});

test('text that no longer exists is kept as unplaced, never dropped', () => {
  const m = buildLegacyMapping('text', { text: 'completely different document' });
  const seg = { id: id(), codeId: 'c', start: { offset: 2 }, end: { offset: 9 }, text: 'original words' };
  const { segments, unplaced, counts } = remapSegments(m, [seg]);
  assert.equal(segments.length, 0);
  assert.equal(counts.unplaced, 1);
  assert.equal(unplaced[0].legacyText, 'original words');
  assert.equal(unplaced[0].id, seg.id);
});

test('remapping is deterministic (same output on every device)', () => {
  const raw = 'deterministic output check';
  const segs = [legacySeg(raw, 0, 13)];
  const a = remapSegments(buildLegacyMapping('text', { text: raw }), segs);
  const b = remapSegments(buildLegacyMapping('text', { text: raw }), segs);
  assert.deepEqual(a, b);
});
