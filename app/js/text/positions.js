/**
 * Conversion between JavaScript string offsets (UTF-16 code units) and
 * REFI-QDA positions (Unicode code points, first code point = 0).
 *
 * Koali stores offsets as UTF-16 indexes because that is what the DOM and
 * String.prototype.slice use. REFI-QDA counts code points, so characters
 * outside the Basic Multilingual Plane (most emoji) count as 1 there and 2 here.
 * Conversion happens only at the REFI import/export boundary.
 */

/**
 * REFI-QDA describes a selection by "the first and the last character", which
 * could be read as an inclusive end. QualCoder and Koali treat endPosition as
 * exclusive (text.slice(start, end)). Flip this if interop testing shows a
 * major tool uses inclusive ends; import and export both honour it.
 */
export const END_EXCLUSIVE = true;

function hasAstral(text) {
  return /[\uD800-\uDBFF]/.test(text);
}

/** Build a converter for one text. Fast path when there are no surrogate pairs. */
export function positionMapper(text) {
  if (!hasAstral(text)) {
    return {
      toCodePoint: (u) => clamp(u, 0, text.length),
      toUtf16: (cp) => clamp(cp, 0, text.length),
      codePointLength: text.length,
    };
  }
  // cpAtUnit[i] = number of code points before UTF-16 index i.
  const cpAtUnit = new Uint32Array(text.length + 1);
  const unitAtCp = [];
  let cp = 0;
  for (let i = 0; i < text.length; i++) {
    cpAtUnit[i] = cp;
    const code = text.charCodeAt(i);
    const isHighSurrogate = code >= 0xD800 && code <= 0xDBFF;
    const next = text.charCodeAt(i + 1);
    const isPair = isHighSurrogate && next >= 0xDC00 && next <= 0xDFFF;
    unitAtCp.push(i);
    if (isPair) {
      cpAtUnit[i + 1] = cp; // an offset inside a pair maps to the pair's start
      i++;
    }
    cp++;
  }
  cpAtUnit[text.length] = cp;
  unitAtCp.push(text.length);
  return {
    toCodePoint: (u) => cpAtUnit[clamp(u, 0, text.length)],
    toUtf16: (c) => unitAtCp[clamp(c, 0, cp)],
    codePointLength: cp,
  };
}

/** Koali [start, end) UTF-16 range → REFI {startPosition, endPosition}. */
export function toRefiRange(mapper, start, end) {
  const a = mapper.toCodePoint(start), b = mapper.toCodePoint(end);
  const s = Math.min(a, b), e = Math.max(a, b);
  return { startPosition: s, endPosition: END_EXCLUSIVE ? e : Math.max(s, e - 1) };
}

/** REFI {startPosition, endPosition} → Koali [start, end) UTF-16 range. */
export function fromRefiRange(mapper, startPosition, endPosition) {
  const endCp = END_EXCLUSIVE ? endPosition : endPosition + 1;
  const lo = Math.min(startPosition, endCp);
  const hi = Math.max(startPosition, endCp);
  return { start: mapper.toUtf16(lo), end: mapper.toUtf16(hi) };
}

function clamp(n, lo, hi) {
  n = Number(n);
  if (Number.isNaN(n)) return lo;
  n = Math.trunc(n); // ±Infinity stays infinite and clamps to the nearest bound
  return n < lo ? lo : n > hi ? hi : n;
}
