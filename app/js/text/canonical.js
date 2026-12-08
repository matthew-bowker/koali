/**
 * Canonical plain text for sources.
 *
 * Every source has one canonical plain text (stored as sources/<guid>.txt).
 * Coded segment offsets and REFI-QDA selection positions are defined on that
 * text. The viewer renders each source so that its DOM text equals the
 * canonical text exactly; if it ever doesn't, the viewer falls back to plain
 * rendering of the .txt, so positions stay valid either way.
 *
 * Each builder returns { text, render } where `render` holds the structure the
 * viewer needs (cue lines, page ranges, prepared HTML). Builders are pure (no
 * DOM), so they run identically in the browser and in Node tests.
 */

export const TEXT_VERSION = 1;

// Characters XML 1.0 cannot carry (C0 controls other than tab/LF/CR, the
// noncharacters U+FFFE/U+FFFF) plus lone surrogates. Each is replaced by one
// U+FFFD so that offsets stay one-to-one.
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Replace XML-illegal characters with U+FFFD, one for one. Length is preserved.
 * A leading U+FEFF becomes U+2060 (word joiner, same meaning, same length):
 * at the start of a .txt file every reader would strip it as a byte-order mark,
 * shifting every position in the document by one.
 */
export function replaceIllegalChars(text) {
  return String(text ?? '').replace(ILLEGAL, '\uFFFD').replace(/^\uFEFF/, '\u2060');
}

/**
 * Normalise line endings to LF. Returns the new text and a function mapping
 * offsets in the input to offsets in the output (each removed CR shifts by one).
 */
export function normalizeNewlines(text) {
  text = String(text ?? '');
  if (!text.includes('\r')) return { text, mapOffset: (o) => o };
  const removedBefore = []; // sorted input offsets of CRs dropped from \r\n pairs
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\r') {
      if (text[i + 1] === '\n') { removedBefore.push(i); continue; }
      out += '\n';
    } else {
      out += ch;
    }
  }
  const mapOffset = (o) => o - countLessThan(removedBefore, o);
  return { text: out, mapOffset };
}

function countLessThan(sorted, value) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < value) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Full sanitisation used for text Koali creates: LF line endings, no illegal chars. */
export function sanitizeText(text) {
  const nl = normalizeNewlines(text);
  return { text: replaceIllegalChars(nl.text), mapOffset: nl.mapOffset };
}

// ── Plain text ──

export function buildPlain(rawText) {
  const { text, mapOffset } = sanitizeText(rawText);
  return { text, render: { v: 1, kind: 'plain', textVersion: TEXT_VERSION }, mapOffset };
}

// ── Transcripts ──

/** "HH:MM:SS.mmm" (or ms number) → "hh:mm:ss" (hours at least 2 digits). */
export function formatCueTime(t) {
  const ms = typeof t === 'number' ? t : parseTimestampMs(t);
  if (ms == null) return '00:00:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function parseTimestampMs(ts) {
  if (typeof ts !== 'string') return null;
  const m = ts.trim().replace(',', '.').match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const [, h = '0', mi, s, frac = '0'] = m;
  return ((+h * 60 + +mi) * 60 + +s) * 1000 + +frac.padEnd(3, '0');
}

const TRANSCRIPT_LINE = /^\[\d{2,}:\d{2}:\d{2}\] /;
const SPEAKER_LABEL = /^([^:\n]{1,200}): /;
const NO_SPEAKER_MARK = '\u2013 ';

/**
 * One line per cue: "[hh:mm:ss] Speaker: text". Lines are joined with "\n".
 * Line breaks inside cue text become spaces so a cue is always one line.
 */
export function buildTranscript(cues) {
  const lines = [];
  const renderCues = [];
  let pos = 0;
  for (const cue of cues || []) {
    const time = `[${formatCueTime(cue.startTime)}] `;
    // Each line break becomes one space (not one per CRLF pair), so lengths match the old viewer's text.
    // Colons in a speaker name become the look-alike U+2236 (same length), so the
    // "Name: " label always ends at the first colon and reads back unambiguously.
    const speakerName = cue.speaker ? replaceIllegalChars(String(cue.speaker).replace(/[\r\n]/g, ' ').replace(/:/g, '\u2236')) : '';
    const body = replaceIllegalChars(String(cue.text ?? '').replace(/[\r\n]/g, ' '));
    // A line with no speaker whose text happens to start like a label ("Question: …")
    // gets a visible "– " marker so it isn't read back as a speaker.
    const speaker = speakerName ? `${speakerName}: ` : (SPEAKER_LABEL.test(body) ? NO_SPEAKER_MARK : '');
    const line = time + speaker + body;
    if (lines.length) pos += 1; // the "\n" separating this line from the previous
    renderCues.push({
      start: pos,                               // line start
      speakerStart: pos + time.length,          // == textStart when no speaker
      textStart: pos + time.length + speaker.length,
      end: pos + line.length,                   // line end (exclusive, before "\n")
      startMs: parseTimestampMs(cue.startTime),
      endMs: parseTimestampMs(cue.endTime),
      speaker: speakerName || null,
    });
    lines.push(line);
    pos += line.length;
  }
  return {
    text: lines.join('\n'),
    render: { v: 1, kind: 'transcript', textVersion: TEXT_VERSION, cues: renderCues },
  };
}

/**
 * Recover transcript structure from canonical text alone (e.g. a transcript
 * that went through another QDA tool and lost Koali's render hints).
 * Returns null unless every non-empty line looks like "[hh:mm:ss] ...".
 */
export function detectTranscript(text) {
  const lines = text.split('\n');
  if (lines.filter(Boolean).length < 2) return null;
  const cues = [];
  let pos = 0;
  for (const line of lines) {
    if (line && !TRANSCRIPT_LINE.test(line)) return null;
    if (line) {
      const timeLen = line.indexOf('] ') + 2;
      const rest = line.slice(timeLen);
      const unattributed = rest.startsWith(NO_SPEAKER_MARK);
      const sp = unattributed ? null : rest.match(SPEAKER_LABEL);
      const labelLen = unattributed ? NO_SPEAKER_MARK.length : sp ? sp[0].length : 0;
      cues.push({
        start: pos,
        speakerStart: pos + timeLen,
        textStart: pos + timeLen + labelLen,
        end: pos + line.length,
        startMs: parseTimestampMs(line.slice(1, timeLen - 2)),
        endMs: null,
        speaker: sp ? sp[1] : null,
      });
    }
    pos += line.length + 1;
  }
  return { v: 1, kind: 'transcript', textVersion: TEXT_VERSION, cues };
}

// ── PDF ──

/** Page texts joined by a blank line. Page labels are drawn by CSS, not text. */
export function buildPdf(pages) {
  const parts = [];
  const renderPages = [];
  let pos = 0;
  for (const page of pages || []) {
    const body = replaceIllegalChars(String(page.text ?? '').replace(/\r\n?/g, '\n'));
    if (parts.length) pos += 2;
    renderPages.push({ pageNum: page.pageNum, start: pos, end: pos + body.length });
    parts.push(body);
    pos += body.length;
  }
  return {
    text: parts.join('\n\n'),
    render: { v: 1, kind: 'pdf', textVersion: TEXT_VERSION, pages: renderPages },
  };
}

// ── DOCX (mammoth HTML) ──

// Block elements that end with a line break in the canonical text. `tr` is
// deliberately absent: each cell already ends a line, and text placed directly
// inside a <tr> can be moved by the HTML parser.
const BLOCK_CLOSE = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th', 'blockquote', 'div', 'pre', 'dt', 'dd', 'caption']);
// Blocks that also start a new line when text precedes them (e.g. a nested list inside an <li>).
const BLOCK_OPEN = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'table', 'blockquote', 'div', 'pre', 'dl', 'dt', 'dd']);

/**
 * What the browser's HTML parser does to text: CRLF and CR become LF, NUL is
 * dropped. Both the old viewer's DOM and the new one went through it.
 */
const browserText = (s) => s.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');

const escapeAttrValue = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Rebuild a tag keeping only attributes that are safe and useful: image data,
 * alt text and table spans. Links lose their href, so no javascript: URL from a
 * document ever reaches the page.
 */
function safeTag(t) {
  if (t.closing) return `</${t.name}>`;
  const attrs = {};
  for (const m of t.raw.matchAll(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  }
  let out = `<${t.name}`;
  if (t.name === 'img') {
    if (/^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(attrs.src || '')) out += ` src="${escapeAttrValue(attrs.src)}"`;
    if (attrs.alt) out += ` alt="${escapeAttrValue(attrs.alt)}"`;
  } else if (t.name === 'td' || t.name === 'th') {
    for (const k of ['colspan', 'rowspan']) if (/^\d{1,3}$/.test(attrs[k] || '')) out += ` ${k}="${attrs[k]}"`;
  }
  return out + (/\/\s*>$/.test(t.raw) ? ' />' : '>');
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return NAMED_ENTITIES[e] ?? m;
  });
}

function escapeText(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Split HTML into tag/comment tokens and text tokens. Assumes well-formed output (mammoth). */
function tokenizeHtml(html) {
  const tokens = [];
  // A tag runs to the first ">" that isn't inside a quoted attribute value.
  const re = /<!--[\s\S]*?-->|<\/?[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g;
  let last = 0, m;
  while ((m = re.exec(html))) {
    if (m.index > last) tokens.push({ type: 'text', raw: html.slice(last, m.index) });
    const raw = m[0];
    if (raw.startsWith('<!--')) tokens.push({ type: 'comment', raw });
    else {
      const tm = raw.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/);
      tokens.push({ type: 'tag', raw, closing: tm[1] === '/', name: tm[2].toLowerCase() });
    }
    last = re.lastIndex;
  }
  if (last < html.length) tokens.push({ type: 'text', raw: html.slice(last) });
  return tokens;
}

// Elements that must never become live in the page. Their tags become inert <span>s,
// so the text inside still counts exactly as before (legacy offsets depend on it).
const NEUTRALISE = new Set(['script', 'style', 'iframe', 'object', 'embed', 'frame', 'frameset', 'form', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'base', 'svg', 'math']);

/**
 * Make document HTML safe to display without changing its text in any way:
 * attributes are reduced to the safe set (no links, handlers or styles) and
 * dangerous elements become inert spans. Used by the legacy viewer, whose
 * coded positions count every character of the rendered text.
 */
export function sanitizeHtmlForDisplay(rawHtml) {
  let out = '';
  for (const t of tokenizeHtml(String(rawHtml ?? ''))) {
    // A "<" in text can only come from a malformed tag the tokenizer didn't
    // recognise; escaped, it stays visible text instead of becoming live markup.
    // (Mammoth never writes a raw "<" in text, so legacy positions don't change.)
    if (t.type === 'text') out += t.raw.replace(/</g, '&lt;');
    else if (t.type === 'comment') continue;
    else if (NEUTRALISE.has(t.name)) out += t.closing ? '</span>' : '<span hidden>';
    else out += safeTag(t);
  }
  return out;
}

// Browsers drop a newline that comes straight after these start tags.
const DROPS_LEADING_NEWLINE = new Set(['pre', 'listing', 'textarea']);

/** Yield text tokens as the browser's parser sees them (newline rule for <pre> applied). */
function* textTokens(tokens) {
  let dropNewline = false;
  for (const t of tokens) {
    if (t.type === 'text') {
      let raw = t.raw;
      if (dropNewline) raw = raw.replace(/^(\r\n|\r|\n)/, '');
      dropNewline = false;
      yield { token: t, raw };
    } else {
      dropNewline = t.type === 'tag' && !t.closing && DROPS_LEADING_NEWLINE.has(t.name);
      yield { token: t, raw: null };
    }
  }
}

/** The text a browser would expose as textContent for this (mammoth) HTML, unchanged. */
export function htmlTextContent(html) {
  let text = '';
  for (const { token, raw } of textTokens(tokenizeHtml(String(html ?? '')))) if (token.type === 'text') text += browserText(decodeEntities(raw));
  return text;
}

/**
 * Prepare mammoth HTML so its textContent is a readable canonical text:
 * a "\n" goes at the end of each block (unless the text already ends with one)
 * and after each <br>. Text is normalised (LF, no illegal characters) and
 * re-escaped, so the browser's parse of `html` yields exactly `text`.
 *
 * Also returns `insertions`: offsets in the *original* textContent where a "\n"
 * was inserted, used to remap legacy offsets.
 */
export function buildDocx(rawHtml) {
  let html = '';
  let text = '';
  let origPos = 0;
  const insertions = [];
  const insertNewline = () => { html += '\n'; text += '\n'; insertions.push(origPos); };

  let skipping = null; // inside <script>/<style>: drop everything until its close tag
  for (const { token: t, raw: textRaw } of textTokens(tokenizeHtml(String(rawHtml ?? '')))) {
    if (skipping) {
      if (t.type === 'tag' && t.closing && t.name === skipping) skipping = null;
      // The old viewer's DOM still contained this text, so keep counting it.
      else if (t.type === 'text') origPos += browserText(decodeEntities(textRaw)).length;
      continue;
    }
    if (t.type === 'tag' && !t.closing && (t.name === 'script' || t.name === 'style')) {
      skipping = t.name;
      continue;
    }
    if (t.type === 'text') {
      // Normalise as the browser's parser does, so the old DOM offsets and the new text agree.
      const decoded = browserText(decodeEntities(textRaw));
      origPos += decoded.length;
      const clean = replaceIllegalChars(decoded);
      html += escapeText(clean);
      text += clean;
    } else if (t.type === 'comment') {
      continue; // comments are not text and add nothing useful
    } else if (t.closing && BLOCK_CLOSE.has(t.name)) {
      if (text && !text.endsWith('\n')) insertNewline();
      html += safeTag(t);
    } else if (!t.closing && t.name === 'br') {
      html += safeTag(t);
      insertNewline();
    } else {
      if (!t.closing && BLOCK_OPEN.has(t.name) && text && !text.endsWith('\n')) insertNewline();
      html += safeTag(t);
    }
  }
  return {
    text,
    render: { v: 1, kind: 'html', textVersion: TEXT_VERSION, html },
    insertions,
  };
}
