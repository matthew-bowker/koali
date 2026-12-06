/**
 * Remap legacy Koali segment offsets onto canonical text.
 *
 * Legacy offsets were computed over the old viewer's DOM text, which differs
 * from the canonical text per source type:
 *   transcript      startTime + speaker + text per cue, glued together
 *   multi-page PDF  "Page N" + page text per page
 *   DOCX            mammoth HTML textContent (no paragraph breaks)
 *   text            the raw file text (CRLF kept)
 * They can also be shifted by +2 for every 📝 note badge rendered earlier in
 * the document (a bug in the old viewer); segment.text was trimmed while the
 * offsets were not; and the old stylesheet upper-cased table headers, which
 * Selection.toString() copied into segment.text.
 *
 * So each segment is first *validated in the old text* (where its offsets were
 * computed) and only then mapped into the new text:
 *   1. the stored offsets, or the offsets corrected for badge shifts
 *        one consistent candidate            → "exact" / "shifted"
 *        several (a repeated short word)     → "ambiguous"; the most likely one
 *                                              (by notes before it) is used
 *   2. the nearest whitespace-insensitive match of its text
 *        one match → "relocated", several → "ambiguous"
 *   3. otherwise, or if the result would be empty → "unplaced" (kept, never dropped)
 * Case-insensitive matching is only a fallback, after case-sensitive fails.
 */
import { buildPlain, buildTranscript, buildPdf, buildDocx, htmlTextContent, normalizeNewlines, TEXT_VERSION } from '../text/canonical.js';
import { uuidv5 } from '../utils/uuid.js';

const BADGE = '\u{1F4DD}';
const MAX_BADGE_SHIFTS = 40;

/** Deterministic selection id for a migrated segment (same on every device). */
export const legacySelectionId = (segmentId) => uuidv5(`koali-legacy-selection:${segmentId}`);

const str = (v) => (v == null ? '' : String(v)); // what textContent showed for a value

/** Which renderer the old viewer used for this parsed document. */
function legacyKind(sourceType, parsed) {
  if ((sourceType || '').startsWith('transcript-') || parsed.cues) return 'transcript';
  if (parsed.html) return 'html';
  if (parsed.pages && parsed.pages.length > 1) return 'pages';
  return 'plain';
}

/**
 * Build the canonical text for a legacy source and a mapper from old DOM
 * offsets to new canonical offsets. `map(o, isEnd)`: an end offset sitting on a
 * boundary belongs to the text before it.
 */
export function buildLegacyMapping(sourceType, parsed) {
  const kind = legacyKind(sourceType, parsed);

  if (kind === 'transcript') {
    const cues = Array.isArray(parsed.cues) ? parsed.cues.filter(Boolean) : [];
    const built = buildTranscript(cues);
    const pieces = [];
    let pos = 0, oldText = '';
    cues.forEach((cue, i) => {
      const time = str(cue.startTime), speaker = str(cue.speaker), text = str(cue.text);
      const nc = built.render.cues[i];
      const newTimeLen = nc.speakerStart - nc.start - 3;           // "[" hh:mm:ss "] "
      const newSpeakerLen = nc.textStart - nc.speakerStart - (cue.speaker ? 2 : 0); // name ": "
      pieces.push({
        oldStart: pos, oldSpeakerStart: pos + time.length, oldTextStart: pos + time.length + speaker.length,
        oldEnd: pos + time.length + speaker.length + text.length,
        newLine: nc.start, newTimeLen, newSpeakerStart: nc.speakerStart, newSpeakerLen, newTextStart: nc.textStart, newEnd: nc.end,
      });
      oldText += time + speaker + text;
      pos += time.length + speaker.length + text.length;
    });
    const map = (o, isEnd) => {
      const p = findPiece(pieces, o, isEnd);
      if (!p) return isEnd ? built.text.length : 0;
      // Inside (or at the end of) the timestamp: the same characters exist in "[hh:mm:ss]".
      if (isEnd ? o <= p.oldSpeakerStart : o < p.oldSpeakerStart) return p.newLine + 1 + Math.min(o - p.oldStart, p.newTimeLen);
      // Inside the speaker name: the name appears verbatim before ": ".
      if (isEnd ? o <= p.oldTextStart : o < p.oldTextStart) {
        if (!p.newSpeakerLen) return isEnd ? p.newLine + 1 + p.newTimeLen : p.newTextStart;
        return p.newSpeakerStart + Math.min(o - p.oldSpeakerStart, p.newSpeakerLen);
      }
      return Math.min(p.newTextStart + (o - p.oldTextStart), p.newEnd);
    };
    return { kind, oldText, text: built.text, render: built.render, map };
  }

  if (kind === 'pages') {
    const pages = parsed.pages.filter(Boolean);
    const built = buildPdf(pages);
    const pieces = [];
    let pos = 0, oldText = '';
    pages.forEach((page, i) => {
      const label = `Page ${str(page.pageNum)}`, text = str(page.text);
      const np = built.render.pages[i];
      const prev = i > 0 ? built.render.pages[i - 1].end : np.start;
      pieces.push({ oldStart: pos, oldTextStart: pos + label.length, oldEnd: pos + label.length + text.length,
                    newStart: np.start, newPrevEnd: prev, newEnd: np.end, nl: normalizeNewlines(text).mapOffset });
      oldText += label + text;
      pos += label.length + text.length;
    });
    const map = (o, isEnd) => {
      const p = findPiece(pieces, o, isEnd);
      if (!p) return isEnd ? built.text.length : 0;
      // "Page N" labels are not in the canonical text: starts move to the page's
      // text, ends move back to the end of the previous page's text.
      if (isEnd ? o <= p.oldTextStart : o < p.oldTextStart) return isEnd ? p.newPrevEnd : p.newStart;
      return Math.min(p.newStart + p.nl(o - p.oldTextStart), p.newEnd);
    };
    return { kind, oldText, text: built.text, render: built.render, map };
  }

  if (kind === 'html') {
    const built = buildDocx(parsed.html);
    const ins = built.insertions;
    const map = (o, isEnd) => Math.min(o + (isEnd ? countLess(ins, o) : countLessOrEqual(ins, o)), built.text.length);
    return { kind, oldText: htmlTextContent(parsed.html), text: built.text, render: built.render, map };
  }

  // plain (text files and single-page PDFs)
  const raw = str(parsed.text ?? parsed.pages?.[0]?.text);
  if (sourceType === 'pdf') {
    const pages = Array.isArray(parsed.pages) && parsed.pages.length ? parsed.pages : [{ pageNum: 1, text: raw }];
    const built = buildPdf(pages);
    const { mapOffset } = normalizeNewlines(raw);
    return { kind, oldText: raw, text: built.text, render: built.render, map: (o) => Math.min(mapOffset(o), built.text.length) };
  }
  const built = buildPlain(raw);
  return { kind, oldText: raw, text: built.text, render: built.render, map: (o) => Math.min(built.mapOffset(o), built.text.length) };
}

function findPiece(pieces, o, isEnd) {
  // An end offset exactly at a piece boundary belongs to the earlier piece.
  let lo = 0, hi = pieces.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, p = pieces[mid];
    if (isEnd ? o <= p.oldStart : o < p.oldStart) hi = mid - 1;
    else if (isEnd ? o > p.oldEnd : o >= p.oldEnd) lo = mid + 1;
    else return p;
  }
  if (!pieces.length) return null;
  return o <= 0 ? pieces[0] : pieces[pieces.length - 1];
}

function countLess(sorted, v) { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; } return lo; }
function countLessOrEqual(sorted, v) { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= v) lo = m + 1; else hi = m; } return lo; }

// ── Comparison: ignore all whitespace, note badges and stray halves of a badge ──

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const squash = (s) => str(s).split(BADGE).join('').replace(LONE_SURROGATE, '').replace(/\s+/g, '');
const upper = (s) => s.toUpperCase();

/** Squashed text plus a map from squashed index → original index (optionally upper-cased). */
function squashWithIndex(text, toUpper = false) {
  let out = '';
  const idx = [];
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith(BADGE, i)) { i += BADGE.length - 1; continue; }
    const code = text.charCodeAt(i);
    let ch = text[i];
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) { ch = text.slice(i, i + 2); }
    }
    if (ch.length === 1 && (/\s/.test(ch) || (code >= 0xD800 && code <= 0xDFFF))) continue;
    const piece = toUpper ? ch.toUpperCase() : ch;
    for (let k = 0; k < piece.length; k++) idx.push(i);
    out += piece;
    i += ch.length - 1;
  }
  idx.push(text.length);
  return { out, idx };
}

/**
 * Prefix count of what squash() keeps (optionally after upper-casing, where one
 * character can become several, e.g. ß → SS), for O(1) length checks.
 */
function keptPrefix(text, toUpper = false) {
  const keep = new Uint32Array(text.length + 1);
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    keep[i] = n;
    if (text.startsWith(BADGE, i)) { keep[i + 1] = n; i += 1; continue; }
    const code = text.charCodeAt(i);
    const lone = (code >= 0xD800 && code <= 0xDBFF && !(text.charCodeAt(i + 1) >= 0xDC00 && text.charCodeAt(i + 1) <= 0xDFFF))
      || (code >= 0xDC00 && code <= 0xDFFF && !(text.charCodeAt(i - 1) >= 0xD800 && text.charCodeAt(i - 1) <= 0xDBFF));
    if (!/\s/.test(text[i]) && !lone) {
      if (!toUpper) n++;
      else {
        const isPair = code >= 0xD800 && code <= 0xDBFF;
        const ch = isPair ? text.slice(i, i + 2) : text[i];
        n += ch.toUpperCase().length;
        if (isPair) { keep[i + 1] = n; i++; }
      }
    }
  }
  keep[text.length] = n;
  return keep;
}

/** Trim whitespace from both ends of [start, end) in text. */
export function trimRange(text, start, end) {
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return { start, end };
}

/**
 * Remap all segments of one legacy source.
 * @param {object} mapping  result of buildLegacyMapping
 * @param {Array} segments  legacy segments
 * @param {object} [opts]   noteCreated: Map(noteId → ISO time), to tell which badges existed when a segment was made
 * @returns {{ segments: Array, unplaced: Array, counts: object }}
 */
export function remapSegments(mapping, segments, opts = {}) {
  const { oldText, text, map } = mapping;
  const noteCreated = opts.noteCreated || new Map();
  const list = (Array.isArray(segments) ? segments : []).filter(s => s && typeof s === 'object');
  const noted = list.filter(s => s.noteId);
  const K = Math.min(noted.length, MAX_BADGE_SHIFTS);
  const keep = keptPrefix(oldText);
  let keepUpper = null; // built only if a case-insensitive comparison is needed
  let index = null, indexUpper = null; // built lazily for the search step
  const counts = { exact: 0, shifted: 0, relocated: 0, ambiguous: 0, unplaced: 0 };
  const placed = [];
  const unplaced = [];

  /**
   * How many badges were likely rendered before this segment when it was made:
   * noted segments whose recorded end comes before its recorded start, whose
   * note (if we know when) already existed.
   */
  const expectedBadges = (seg) => {
    const when = seg.created ? Date.parse(seg.created) : NaN;
    let n = 0;
    for (const other of noted) {
      if (other === seg || !(other.end?.offset <= seg.start?.offset)) continue;
      const nc = noteCreated.get(other.noteId);
      if (nc && !Number.isNaN(when) && Date.parse(nc) > when) continue;
      n++;
    }
    return Math.min(n, K);
  };

  const unplace = (seg) => { counts.unplaced++; unplaced.push({ ...seg, legacyText: seg.text, status: 'unplaced' }); };

  for (const seg of list) {
    const target = squash(seg.text);
    const targetUpper = upper(target);
    const oS = seg.start?.offset, oE = seg.end?.offset;
    const hasOffsets = Number.isInteger(oS) && Number.isInteger(oE);
    let found = null, status = null;

    if (!target) {
      // No usable text to verify against: accept the offsets only if they make sense.
      if (hasOffsets && oS >= 0 && oE <= oldText.length && oS < oE) { found = [oS, oE]; status = 'exact'; }
    } else if (hasOffsets) {
      const matchesExact = (s, e) => s >= 0 && e <= oldText.length && s < e
        && keep[e] - keep[s] === target.length && squash(oldText.slice(s, e)) === target;
      const matchesUpper = (s, e) => {
        if (!(s >= 0 && e <= oldText.length && s < e)) return false;
        keepUpper ||= keptPrefix(oldText, true);
        return keepUpper[e] - keepUpper[s] === targetUpper.length && upper(squash(oldText.slice(s, e))) === targetUpper;
      };
      for (const matches of [matchesExact, matchesUpper]) {
        // Every badge correction consistent with the text: a badges before the
        // segment shift both ends; b - a more inside it shift the end further.
        const cands = [];
        for (let a = 0; a <= K; a++) {
          for (let b = a; b <= K; b++) {
            const s = oS - 2 * a, e = oE - 2 * b;
            if (matches(s, e) && !cands.some(c => c.s === s && c.e === e)) cands.push({ s, e, a });
          }
        }
        if (!cands.length) continue;
        if (cands.length === 1) {
          found = [cands[0].s, cands[0].e]; status = cands[0].a === 0 && cands[0].e === oE ? 'exact' : 'shifted';
        } else {
          // Several readings fit (usually a short word repeated nearby). Pick the one
          // whose badge count matches the notes before it, but always flag it: an
          // estimate is never reported as a certain placement.
          const want = expectedBadges(seg);
          const pick = cands.reduce((x, y) => (Math.abs(y.a - want) < Math.abs(x.a - want) ? y : x));
          found = [pick.s, pick.e];
          status = 'ambiguous';
        }
        break;
      }
    }

    if (!found && target) {
      const hint = hasOffsets ? Math.max(0, oS - 2 * expectedBadges(seg)) : 0;
      for (const [useUpper, needle] of [[false, target], [true, targetUpper]]) {
        const ix = useUpper ? (indexUpper ||= squashWithIndex(oldText, true)) : (index ||= squashWithIndex(oldText));
        const hits = [];
        for (let i = ix.out.indexOf(needle); i !== -1; i = ix.out.indexOf(needle, i + 1)) hits.push(i);
        if (!hits.length) continue;
        const best = hits.reduce((b, i) => (Math.abs(ix.idx[i] - hint) < Math.abs(ix.idx[b] - hint) ? i : b), hits[0]);
        const s = ix.idx[best];
        const last = ix.idx[best + needle.length - 1];
        const e = last + (oldText.codePointAt(last) > 0xFFFF ? 2 : 1);
        found = [s, e];
        status = hits.length === 1 ? 'relocated' : 'ambiguous';
        break;
      }
    }

    if (!found) { unplace(seg); continue; }

    let ns = map(found[0], false), ne = map(found[1], true);
    if (ne < ns) ne = ns;
    ({ start: ns, end: ne } = trimRange(text, ns, ne));
    if (ne <= ns) { unplace(seg); continue; } // e.g. only a PDF page label was selected
    const newText = text.slice(ns, ne);
    counts[status]++;
    const out = {
      ...seg,
      start: { ...(seg.start || {}), offset: ns },
      end: { ...(seg.end || {}), offset: ne },
      text: newText,
      selectionId: legacySelectionId(seg.id),
      status,
    };
    if (status !== 'exact' || squash(newText) !== target) out.legacyText = seg.text;
    placed.push(out);
  }
  return { segments: placed, unplaced, counts };
}

export { TEXT_VERSION };
