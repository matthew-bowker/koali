import { test } from 'node:test';
import assert from 'node:assert/strict';
import { positionMapper, toRefiRange, fromRefiRange } from '../app/js/text/positions.js';

test('BMP-only text maps 1:1', () => {
  const m = positionMapper('hello world');
  assert.equal(m.toCodePoint(5), 5);
  assert.equal(m.toUtf16(5), 5);
  assert.equal(m.codePointLength, 11);
});

test('astral characters count as one code point', () => {
  const text = 'a😀b😀c'; // UTF-16 length 7, code points 5
  const m = positionMapper(text);
  assert.equal(m.codePointLength, 5);
  assert.equal(m.toCodePoint(3), 2);      // index of "b"
  assert.equal(m.toUtf16(2), 3);
  assert.equal(m.toCodePoint(2), 1);      // inside the pair → pair start
  const r = toRefiRange(m, 1, 6);         // "😀b😀"
  assert.deepEqual(r, { startPosition: 1, endPosition: 4 });
  const back = fromRefiRange(m, r.startPosition, r.endPosition);
  assert.equal(text.slice(back.start, back.end), '😀b😀');
});

test('fuzz: round trip of random ranges over mixed text', () => {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const alphabet = ['a', 'é', ' ', '\n', '😀', '𝄞', '中', 'z'];
  for (let iter = 0; iter < 300; iter++) {
    let text = '';
    const n = Math.floor(rnd() * 40);
    for (let i = 0; i < n; i++) text += alphabet[Math.floor(rnd() * alphabet.length)];
    const m = positionMapper(text);
    assert.equal(m.codePointLength, [...text].length);
    const cps = [...text];
    const a = Math.floor(rnd() * (cps.length + 1)), b = Math.floor(rnd() * (cps.length + 1));
    const [s, e] = a <= b ? [a, b] : [b, a];
    const u = fromRefiRange(m, s, e);
    assert.equal(text.slice(u.start, u.end), cps.slice(s, e).join(''));
    assert.deepEqual(toRefiRange(m, u.start, u.end), { startPosition: s, endPosition: e });
  }
});

test('out-of-range positions are clamped', () => {
  const m = positionMapper('abc');
  assert.deepEqual(fromRefiRange(m, -5, 99), { start: 0, end: 3 });
});
