/**
 * REFI-QDA → Koali: turns a parsed project (parse.js) and its package
 * (qdpx.js) into the files of a new Koali project, and merges an imported
 * codebook (.qdc) into an open one.
 *
 * Imported documents use the canonical text model: each document's text is
 * stored as its own .txt file, coded passages are offsets into exactly that
 * text, and the viewer displays it without adding characters (note markers
 * are drawn by CSS). So every coding lands where the other tool put it.
 *
 * Nothing here throws on messy input. Files from other tools can contain
 * duplicate ids, references to things that don't exist, positions outside the
 * text and kinds of data Koali has no place for; each is skipped or adapted
 * and explained in the report in plain language.
 *
 * IDs are kept: a REFI GUID becomes the Koali id, so exporting an imported
 * project gives the same GUIDs back. Clashes get stable derived ids.
 */
import { positionMapper, END_EXCLUSIVE } from '../text/positions.js';
import { storedPos } from '../themagic/placement.js';
import { replaceIllegalChars, htmlTextContent, detectTranscript } from '../text/canonical.js';
import { uuidv5 } from '../utils/uuid.js';
import { safeColor } from '../utils/html-safety.js';
import { nextColor } from '../models/codebook.js';
import { nextThemeColor } from '../models/theme.js';
import { EXTRAS_PATH, renderPath } from './koali-mapping.js';

/** Source type for transcripts that came from another tool (no Koali parser behind them). */
export const IMPORTED_TRANSCRIPT_TYPE = 'transcript-refi';
const KNOWN_TYPES = new Set(['text', 'docx', 'pdf', 'transcript-vtt', 'transcript-srt', 'transcript-zoom-json', 'transcript-teams-docx', IMPORTED_TRANSCRIPT_TYPE]);
const NOTE_TYPES = new Set(['analytic', 'reflexive', 'procedural', 'theoretical', 'other']);
const ORIGINAL_EXT = /\.([a-z0-9]{1,8})$/i;

const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const quote = (s) => `\u201C${s}\u201D`;
const cleanName = (s, fallback) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim() || fallback;
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** "“A”, “B” and 3 others" */
function nameList(names, max = 3) {
  const q = names.slice(0, max).map(quote);
  const rest = names.length - q.length;
  if (rest > 0) return `${q.join(', ')} and ${plural(rest, 'other', 'others')}`;
  return q.length > 1 ? `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}` : q[0] || '';
}

/** xsd:dateTime → ISO string; a time without a zone is read as UTC (as Koali writes it). */
export function importDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(s.trim())) return null;
  let v = s.trim();
  if (/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) v += 'Z';
  const t = Date.parse(v);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return d.getUTCFullYear() >= 1 && d.getUTCFullYear() <= 9999 ? d.toISOString() : null;
}

/** Hands out ids, never the same one twice; a clash gets a stable derived id. */
function idRegistry(kind) {
  const taken = new Set();
  const nextDup = new Map(); // GUID → next suffix to try, so a GUID repeated n times costs O(n), not O(n²)
  let clashes = 0, generated = 0;
  return {
    claim(guid) {
      let id = guid || uuidv5(`refi-import:${kind}:${++generated}`);
      if (taken.has(id)) {
        clashes++;
        let n = nextDup.get(guid) || 1;
        do { id = uuidv5(`refi-import-dup:${kind}:${guid}:${n++}`); } while (taken.has(id));
        nextDup.set(guid, n);
      }
      taken.add(id);
      return id;
    },
    get clashes() { return clashes; },
  };
}

// ── Text and positions ──

/**
 * Canonical text for an imported document, plus ways to turn REFI positions
 * (code points) into offsets in it. Line endings become LF and a byte-order
 * mark is dropped. With CRLF line endings there are two readings: positions
 * count each line break as one character (QualCoder, Koali) or as two.
 * `mappers[0]` is the first reading, `mappers[1]` (CRLF files only) the second.
 * Each mapper returns null for a position outside the text.
 */
export function prepareImportedText(raw) {
  const s = String(raw ?? '').replace(/^\uFEFF/, '');
  // A lone CR is a line break too; the CR of a CRLF pair is dropped.
  const text = replaceIllegalChars(s.includes('\r') ? s.replace(/\r\n/g, '\n').replace(/\r/g, '\n') : s); // same length per character
  const m = positionMapper(text);
  const viaLf = (cp) => (Number.isInteger(cp) && cp >= 0 && cp <= m.codePointLength ? m.toUtf16(cp) : null);
  const mappers = [viaLf];
  if (s.includes('\r\n')) {
    // Second reading: positions count code points of the original CRLF text.
    const rawMap = positionMapper(s);
    let n = 0;
    for (let i = s.indexOf('\r\n'); i !== -1; i = s.indexOf('\r\n', i + 2)) n++;
    const dropped = new Uint32Array(n); // UTF-16 index of each CR removed from a CRLF pair
    n = 0;
    for (let i = s.indexOf('\r\n'); i !== -1; i = s.indexOf('\r\n', i + 2)) dropped[n++] = i;
    const droppedBefore = (u) => { let lo = 0, hi = dropped.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (dropped[mid] < u) lo = mid + 1; else hi = mid; } return lo; };
    // A position on the CR of a pair, or on its LF, both land just before the line break.
    mappers.push((cp) => {
      if (!Number.isInteger(cp) || cp < 0 || cp > rawMap.codePointLength) return null;
      const u = rawMap.toUtf16(cp);
      return u - droppedBefore(u);
    });
  }
  return { text, mappers };
}

/** A REFI [start, end] selection → { s, e, clamped } in UTF-16 offsets, or null if it starts outside the text. */
function mapRange(map, start, end, length) {
  const endCp = END_EXCLUSIVE ? end : end + 1;
  const lo = Math.min(start, endCp), hi = Math.max(start, endCp);
  const s = map(lo);
  if (s == null) return null;
  const e = map(hi);
  return e == null ? { s, e: length, clamped: true } : { s, e, clamped: false };
}

const WORD = /[\p{L}\p{N}]/u;
const splitsWord = (text, i) => i > 0 && i < text.length && WORD.test(text[i - 1]) && WORD.test(text[i]);
/** Higher when selections start and end between words: how plausible a reading of the positions is. */
function boundaryScore(text, ranges) {
  let score = 0;
  for (const r of ranges) {
    if (!r) { score -= 2; continue; }
    if (r.clamped) score -= 1;
    if (!splitsWord(text, r.s)) score++;
    if (!splitsWord(text, r.e)) score++;
  }
  return score;
}

// ── Render hints ──

/**
 * Koali's render hints for a document (cue lines, page ranges, prepared HTML)
 * from a .qdpx, kept only if they describe this exact text. Returns a clean
 * copy or null.
 */
export function validateRender(text, r) {
  if (!isObj(r)) return null;
  const int = Number.isInteger;
  const len = text.length;
  const ms = (v) => (int(v) && v >= 0 ? v : null);
  if (r.kind === 'plain') return { v: 1, kind: 'plain' };
  if (r.kind === 'transcript') {
    const cues = [];
    let prev = 0;
    for (const c of arr(r.cues)) {
      if (!isObj(c) || ![c.start, c.speakerStart, c.textStart, c.end].every(int)) return null;
      if (!(prev <= c.start && c.start <= c.speakerStart && c.speakerStart <= c.textStart && c.textStart <= c.end && c.end <= len)) return null;
      prev = c.end;
      cues.push({ start: c.start, speakerStart: c.speakerStart, textStart: c.textStart, end: c.end, startMs: ms(c.startMs), endMs: ms(c.endMs), speaker: typeof c.speaker === 'string' ? c.speaker : null });
    }
    return cues.length ? { v: 1, kind: 'transcript', cues } : null;
  }
  if (r.kind === 'pdf') {
    const pages = [];
    let prev = 0;
    for (const p of arr(r.pages)) {
      if (!isObj(p) || ![p.start, p.end].every(int) || !(prev <= p.start && p.start <= p.end && p.end <= len)) return null;
      prev = p.end;
      pages.push({ pageNum: int(p.pageNum) ? p.pageNum : pages.length + 1, start: p.start, end: p.end });
    }
    return pages.length ? { v: 1, kind: 'pdf', pages } : null;
  }
  if (r.kind === 'html') {
    if (typeof r.html !== 'string' || htmlTextContent(r.html) !== text) return null;
    return { v: 1, kind: 'html', html: r.html };
  }
  return null;
}

/** Index of the range containing `offset` (ranges sorted, non-overlapping), or -1. */
function rangeAt(ranges, offset) {
  let lo = 0, hi = ranges.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].start <= offset) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found >= 0 && offset <= ranges[found].end ? found : -1;
}

/** Cue, speaker and page of a passage, as Koali's own viewer records them. */
export function locatePassage(render, s, e) {
  if (render?.kind === 'transcript') {
    const i = rangeAt(render.cues, s), j = rangeAt(render.cues, Math.max(s, e - 1));
    return {
      start: i >= 0 ? { cueIndex: i } : {},
      end: j >= 0 ? { cueIndex: j } : {},
      speaker: i >= 0 ? render.cues[i].speaker || null : null,
    };
  }
  if (render?.kind === 'pdf') {
    const p = rangeAt(render.pages, s);
    return { start: p >= 0 ? { page: render.pages[p].pageNum } : {}, end: {}, speaker: null };
  }
  return { start: {}, end: {}, speaker: null };
}

/** Set a plain own property, even for names like "__proto__" or "constructor". */
function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

function readJson(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch { return null; }
}

// ── Project import ──

/**
 * @param {object} pkg
 *   model      the parsed project (fromQde().model)
 *   readText   (ref) => { text, lossy } | null      a text file in the package
 *   readBytes  (ref) => Uint8Array | null           any file in the package
 *   readKoali  (path) => string | null              Koali's extras (koali/...)
 *   skippedMedia [names]                            audio/video entries not unpacked
 * @param {object} opts
 *   userId, now, projectId
 *   htmlToText(html), sanitizeHtml(html), plainToHtml(text)   note body conversion (browser versions in the app)
 * @returns {{ project, codebook, sources: [{ entry, text, render, original }], codings, notes, themes, groups, queries, report }}
 */
export function refiToKoali(pkg, opts = {}) {
  const model = pkg?.model || {};
  const now = opts.now || new Date().toISOString();
  const userId = opts.userId || null;
  const htmlToText = opts.htmlToText || ((h) => String(h ?? '').replace(/<[^>]*>/g, ''));
  const sanitizeHtml = opts.sanitizeHtml || ((h) => String(h ?? ''));
  const plainToHtml = opts.plainToHtml || ((t) => String(t ?? '').split('\n').map(l => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') || '<br>'}</p>`).join(''));
  const readText = (ref) => {
    if (!ref) return null;
    let r = pkg.readText?.(ref) || null;
    // relative:// and absolute:// files are outside the package, but some tools include them anyway.
    if (!r && !/^internal:\/\//i.test(ref)) {
      const base = String(ref).split(/[\\/]/).pop();
      if (base) r = pkg.readText?.(`internal://${base}`) || null;
    }
    return r;
  };
  const extras = (() => { const e = readJson(pkg.readKoali?.(EXTRAS_PATH)); return isObj(e) && e.format === 'koali-extras' ? e : null; })();
  const extraFor = (section, guid) => (extras && isObj(extras[section]) && isObj(extras[section][guid]) ? extras[section][guid] : null);

  // Report items: 'missing' (not imported), 'check' (worth a look), 'info' (adapted on the way in).
  const notices = [];
  const missing = (message) => notices.push({ level: 'missing', message });
  const check = (message) => notices.push({ level: 'check', message });
  const note = (message) => notices.push({ level: 'info', message });
  const tally = {
    pictures: [], mediaNoTranscript: [], transcriptsOf: [], mediaCodings: 0, pdfNoText: [], noText: [], lossy: [],
    pdfAreas: 0, outside: 0, empty: 0, clamped: 0, unknownCode: 0, duplicateCodings: 0, crowdedNotes: 0, uncodedNotes: 0,
    memos: 0, codedNotes: 0, otherLinks: 0, noteMembers: 0, caseNoDocs: 0, caseGroupAttrs: 0, caseByName: [], caseRefs: 0, notCodable: 0, missingSync: 0,
    unknownVariables: 0, crlfReread: [], crlfGuessed: [], splitWords: [],
  };

  // ── Users ──
  const users = [];
  const userSeen = new Set();
  for (const u of arr(model.users)) {
    if (!u?.guid || userSeen.has(u.guid)) continue;
    userSeen.add(u.guid);
    const color = safeColor(extraFor('users', u.guid)?.color, null);
    users.push({ id: u.guid, name: cleanName(u.name, 'Coder'), ...(color ? { color } : {}) });
  }

  // ── Note ids first, so passages and codes can point at them ──
  const noteIds = idRegistry('note');
  const noteModels = arr(model.notes).filter(isObj);
  const noteIdByGuid = new Map();
  const noteIdOf = new Map(); // note model → Koali id
  for (const n of noteModels) {
    const id = noteIds.claim(n.guid);
    noteIdOf.set(n, id);
    if (n.guid && !noteIdByGuid.has(n.guid)) noteIdByGuid.set(n.guid, id);
  }
  const noteTargets = new Map(); // Koali note id → linkedTo
  let danglingNoteRefs = 0;
  const targetNote = (guid, linkedTo) => {
    const id = noteIdByGuid.get(guid);
    if (!id) { danglingNoteRefs++; return null; }
    if (!noteTargets.has(id)) noteTargets.set(id, linkedTo);
    return id;
  };

  // ── Codes (tree → flat list with parentId, without recursion) ──
  const codeIds = idRegistry('code');
  const codes = [];
  const codeIdByGuid = new Map();
  const codeNoteRefs = [];
  const stack = arr(model.codes).slice().reverse().map(c => ({ c, parentId: null }));
  while (stack.length) {
    const { c, parentId } = stack.pop();
    if (!isObj(c)) continue;
    const id = codeIds.claim(c.guid);
    if (c.guid && !codeIdByGuid.has(c.guid)) codeIdByGuid.set(c.guid, id);
    if (c.isCodable === false) tally.notCodable++;
    codes.push({
      id, name: cleanName(c.name, 'Unnamed code'), description: typeof c.description === 'string' ? c.description : '',
      color: safeColor(c.color, null) || nextColor(codes), parentId,
      created: now, createdBy: userId, modified: now, modifiedBy: userId, children: [], deleted: false,
    });
    codeNoteRefs.push([id, arr(c.noteGuids)]);
    for (const ch of arr(c.children).slice().reverse()) stack.push({ c: ch, parentId: id });
  }
  const codeById = new Map(codes.map(c => [c.id, c]));
  for (const c of codes) if (c.parentId) codeById.get(c.parentId)?.children.push(c.id);

  const variableName = new Map(arr(model.variables).filter(v => v?.guid).map(v => [v.guid, cleanName(v.name, 'Variable')]));

  // ── Sources ──
  const sourceIds = idRegistry('source');
  const segmentIds = idRegistry('segment');
  const sources = [];
  const codings = {};
  const sourceIdsByGuid = new Map(); // REFI source → Koali documents (a recording can have several transcripts)
  const addSourceGuid = (guid, id) => { if (!guid) return; if (!sourceIdsByGuid.has(guid)) sourceIdsByGuid.set(guid, []); sourceIdsByGuid.get(guid).push(id); };

  /** Add one Koali document and its coded passages. */
  function addDocument({ args, prepared, readings, diff }) {
    const { guid, renderGuid, name, lossy, selections, wholeCodings, noteGuids, variableValues, description, type, original, created, createdBy } = args;
    const id = sourceIds.claim(guid);
    const text = prepared.text;
    if (lossy) tally.lossy.push(name);

    // Which reading of the positions to use (only differs for CRLF text): a
    // document with clear evidence decides for itself; otherwise it follows the
    // project, since one tool wrote every document the same way.
    let ranges;
    if (!readings) {
      ranges = selections.map(sel => mapRange(prepared.mappers[0], sel.start, sel.end, text.length));
    } else {
      const clear = Math.abs(diff) >= 4;
      const choice = clear ? (diff > 0 ? 1 : 0) : projectReading;
      ranges = readings[choice];
      // Only worth mentioning where the two readings actually put a passage in different places.
      const differs = readings[0].some((r, i) => r?.s !== readings[1][i]?.s || r?.e !== readings[1][i]?.e);
      if (differs && choice === 1) tally.crlfReread.push(name);
      if (differs && !clear) tally.crlfGuessed.push(name);
    }

    let render = validateRender(text, readJson(pkg.readKoali?.(renderPath(renderGuid || guid))));
    if (!render || render.kind === 'plain') render = detectTranscript(text) || render;
    const docType = KNOWN_TYPES.has(type) ? type : render?.kind === 'transcript' ? IMPORTED_TRANSCRIPT_TYPE : (type || 'text');

    const segments = [];
    const attachNoteToPassage = (noteGuid, candidates) => {
      if (!noteIdByGuid.has(noteGuid)) { danglingNoteRefs++; return; }
      const free = candidates.find(s => !s.noteId);
      if (!free) {
        if (candidates.length) tally.crowdedNotes++; else tally.uncodedNotes++;
        targetNote(noteGuid, { type: 'source', id });
        return;
      }
      const noteId = targetNote(noteGuid, { type: 'segment', id: free.id, sourceId: id });
      // Only claim the badge if this passage is where the note actually ended up.
      if (noteId && noteTargets.get(noteId)?.id === free.id) free.noteId = noteId;
    };
    const memoFor = (sel, index, candidates) => {
      if (typeof sel.description !== 'string' || !sel.description.trim()) return;
      tally.memos++;
      // Stable, and distinct even if the file repeats a selection's GUID.
      const memoGuid = uuidv5(`refi-import-memo:${id}:${index}:${sel.guid || ''}`);
      const memo = { guid: memoGuid, name: 'Coding memo', plainTextContent: sel.description, creatingUser: sel.creatingUser, creationDateTime: sel.creationDateTime };
      const memoId = noteIds.claim(memoGuid);
      noteIdOf.set(memo, memoId);
      noteIdByGuid.set(memoGuid, memoId);
      memoNotes.push(memo);
      attachNoteToPassage(memoGuid, candidates);
    };

    const makeSegments = (sel, s, e, list, unused = []) => {
      const loc = locatePassage(render, s, e);
      const out = [];
      const codesHere = new Set();
      for (const c of arr(list)) {
        const codeId = codeIdByGuid.get(c?.codeGuid);
        if (!codeId) { tally.unknownCode++; unused.push(c); continue; }
        if (codesHere.has(codeId)) { tally.duplicateCodings++; unused.push(c); continue; }
        codesHere.add(codeId);
        const seg = {
          id: segmentIds.claim(c.guid), codeId,
          start: { offset: s, ...loc.start }, end: { offset: e, ...loc.end },
          text: text.slice(s, e), speaker: loc.speaker,
          created: importDate(c.creationDateTime) || importDate(sel?.creationDateTime) || now,
          createdBy: c.creatingUser || sel?.creatingUser || null,
          noteId: null,
          selectionId: sel?.guid || null,
        };
        out.push({ seg, coding: c });
      }
      return out;
    };

    selections.forEach((sel, i) => {
      const r = ranges[i];
      if (!r || r.s >= r.e) {
        if (!r) tally.outside++; else tally.empty++;
        // The passage can't be placed, but its notes and memo still belong with the document.
        for (const c of arr(sel.codings)) for (const g of arr(c?.noteGuids)) attachNoteToPassage(g, []);
        for (const g of arr(sel.noteGuids)) attachNoteToPassage(g, []);
        memoFor(sel, i, []);
        return;
      }
      if (r.clamped) tally.clamped++;
      const unused = [];
      const made = makeSegments(sel, r.s, r.e, sel.codings, unused);
      segments.push(...made.map(m => m.seg));
      const segs = made.map(m => m.seg);
      for (const { seg, coding } of made) for (const g of arr(coding.noteGuids)) attachNoteToPassage(g, [seg, ...segs.filter(x => x !== seg)]);
      for (const c of unused) for (const g of arr(c?.noteGuids)) attachNoteToPassage(g, segs);
      for (const g of arr(sel.noteGuids)) attachNoteToPassage(g, segs);
      memoFor(sel, i, segs);
    });
    // Codes applied to the whole document.
    if (arr(wholeCodings).length && text.length) {
      const unused = [];
      const made = makeSegments(null, 0, text.length, wholeCodings, unused);
      segments.push(...made.map(m => m.seg));
      for (const { seg, coding } of made) for (const g of arr(coding.noteGuids)) attachNoteToPassage(g, [seg]);
      for (const c of unused) for (const g of arr(c?.noteGuids)) attachNoteToPassage(g, []);
    }
    for (const g of arr(noteGuids)) targetNote(g, { type: 'source', id });
    // Many passages starting or ending inside words usually means the other tool
    // counted positions differently for this document; worth a look.
    if (segments.length >= 5) {
      const split = segments.reduce((n, sg) => n + splitsWord(text, sg.start.offset) + splitsWord(text, sg.end.offset), 0);
      if (split / (2 * segments.length) > 0.2) tally.splitWords.push(name);
    }

    const attributes = {};
    for (const vv of arr(variableValues)) {
      const n = variableName.get(vv?.variableGuid);
      if (!n) { tally.unknownVariables++; continue; }
      setOwn(attributes, n, String(vv.value ?? ''));
    }

    const files = { textFile: `${id}.txt` };
    if (render) files.renderFile = `${id}.render.json`;
    let originalOut = null;
    if (original?.bytes?.length) {
      const ext = (String(original.ref || '').match(ORIGINAL_EXT)?.[1] || 'bin').toLowerCase();
      files.originalFile = `${id}.original.${ext}`;
      originalOut = { file: files.originalFile, bytes: original.bytes };
    }
    const speakers = arr(extraFor('sources', guid)?.speakers).filter(s => typeof s === 'string');
    const entry = {
      id, filename: files.textFile, originalName: cleanName(extraFor('sources', guid)?.originalName, name), title: name, type: docType,
      imported: now, importedBy: userId,
      created: importDate(created) || null, createdBy: createdBy || null,
      size: new TextEncoder().encode(text).length, pageCount: render?.kind === 'pdf' ? render.pages.length : null, duration: null,
      speakers: speakers.length ? speakers : render?.kind === 'transcript' ? [...new Set(render.cues.map(c => c.speaker).filter(Boolean))] : [],
      attributes, description: typeof description === 'string' ? description : '',
      textModel: 'canonical', ...files,
    };
    sources.push({ entry, text, render, original: originalOut });
    codings[id] = { sourceId: id, version: 1, modified: now, segments };
    return id;
  }

  const memoNotes = []; // QualCoder-style coding memos, imported as notes
  const jobs = []; // documents to add, once the line-break reading is decided
  for (const src of arr(model.sources)) {
    if (!isObj(src)) continue;
    const name = cleanName(src.name, 'Untitled document');
    if (src.type === 'picture') { tally.pictures.push(name); continue; }
    if (src.type === 'audio' || src.type === 'video') {
      tally.mediaCodings += arr(src.codings).length + (Number(src.mediaSelectionCodings) || 0);
      const transcripts = arr(src.transcripts);
      if (!transcripts.length) { tally.mediaNoTranscript.push(name); continue; }
      let added = 0;
      transcripts.forEach((t, ti) => {
        const read = t.plainTextContent != null ? { text: t.plainTextContent, lossy: false } : readText(t.plainTextPath);
        if (!read) { tally.noText.push(cleanName(t.name, `${name} (transcript)`)); return; }
        const sync = new Map(arr(t.syncPoints).filter(p => p?.guid && Number.isInteger(p.position)).map(p => [p.guid, p.position]));
        const selections = [];
        for (const ts of arr(t.transcriptSelections)) {
          const a = sync.get(ts.fromSyncPoint), b = sync.get(ts.toSyncPoint);
          if (a == null || b == null) { tally.missingSync++; continue; }
          // Sync points are boundaries; express them in the same terms as a selection's end position.
          selections.push({ ...ts, start: a, end: END_EXCLUSIVE ? b : b - 1 });
        }
        jobs.push({ srcGuid: src.guid, args: {
          guid: t.guid || uuidv5(`refi-import-transcript:${src.guid}:${ti}`), renderGuid: src.guid,
          name: cleanName(t.name, transcripts.length > 1 ? `${name} (transcript ${ti + 1})` : `${name} (transcript)`),
          raw: read.text, lossy: read.lossy, selections, wholeCodings: [], noteGuids: [...arr(src.noteGuids), ...arr(t.noteGuids)],
          variableValues: src.variableValues, description: src.description, type: IMPORTED_TRANSCRIPT_TYPE,
          created: t.creationDateTime || src.creationDateTime, createdBy: t.creatingUser || src.creatingUser,
        } });
        added++;
      });
      if (added) tally.transcriptsOf.push(name);
      continue;
    }
    const isPdf = src.type === 'pdf';
    const textNode = isPdf ? src.representation : src;
    if (isPdf) tally.pdfAreas += arr(src.pdfSelections).length;
    if (!textNode) { tally.pdfNoText.push(name); continue; }
    const read = textNode.plainTextContent != null ? { text: textNode.plainTextContent, lossy: false } : readText(textNode.plainTextPath);
    if (!read) { tally.noText.push(name); continue; }
    const originalRef = isPdf ? src.path : src.richTextPath;
    const originalBytes = originalRef ? pkg.readBytes?.(originalRef) : null;
    const hinted = extraFor('sources', src.guid)?.type;
    const type = KNOWN_TYPES.has(hinted) ? hinted : isPdf ? 'pdf' : /\.docx$/i.test(originalRef || '') ? 'docx' : 'text';
    jobs.push({ srcGuid: src.guid, args: {
      guid: src.guid, name, raw: read.text, lossy: read.lossy,
      selections: arr(textNode.selections), wholeCodings: [...arr(src.codings), ...(isPdf ? arr(textNode.codings) : [])],
      noteGuids: [...arr(src.noteGuids), ...(isPdf ? arr(textNode.noteGuids) : [])],
      variableValues: src.variableValues, description: src.description, type,
      original: originalBytes ? { ref: originalRef, bytes: originalBytes } : null,
      created: src.creationDateTime, createdBy: src.creatingUser,
    } });
  }

  // ── How positions count Windows line breaks, decided for the whole project ──
  // Each CRLF document scores both readings by how many passages start and end
  // between words; the totals pick the project's reading (NVivo for Windows
  // counts CRLF as two characters, so it breaks a tie).
  let pooled = 0;
  for (const job of jobs) {
    job.prepared = prepareImportedText(job.args.raw);
    job.args.raw = null;
    if (job.prepared.mappers.length < 2) continue;
    const len = job.prepared.text.length;
    job.readings = job.prepared.mappers.map(m => job.args.selections.map(sel => mapRange(m, sel.start, sel.end, len)));
    job.diff = boundaryScore(job.prepared.text, job.readings[1]) - boundaryScore(job.prepared.text, job.readings[0]);
    pooled += job.diff;
  }
  const projectReading = pooled > 0 ? 1 : pooled < 0 ? 0 : /nvivo.*windows/i.test(String(model.origin || '')) ? 1 : 0;
  for (const job of jobs) {
    const id = addDocument(job);
    addSourceGuid(job.srcGuid, id);
  }

  // Notes on codes come after passages, so a note about both stays with the passage.
  for (const [codeId, guids] of codeNoteRefs) for (const g of guids) targetNote(g, { type: 'code', id: codeId });

  // ── Cases: one document → its attributes; several → a group ──
  // A case that links to no documents but has the same name as exactly one
  // (NVivo's usual "P1" case for the "P1" transcript) is matched by that name.
  const sourceGuidsByName = new Map();
  for (const src of arr(model.sources)) {
    if (!src?.guid) continue;
    const k = cleanName(src.name, '').toLowerCase();
    if (!sourceGuidsByName.has(k)) sourceGuidsByName.set(k, []);
    sourceGuidsByName.get(k).push(src.guid);
  }
  const groups = [];
  const groupIds = idRegistry('group');
  for (const c of arr(model.cases)) {
    if (!isObj(c)) continue;
    let docs = [...new Set(arr(c.sourceGuids).flatMap(g => sourceIdsByGuid.get(g) || []))];
    if (arr(c.codeGuids).length || arr(c.selectionGuids).length) tally.caseRefs++;
    if (!docs.length && arr(c.variableValues).length) {
      const same = sourceGuidsByName.get(cleanName(c.name, '').toLowerCase()) || [];
      const byName = same.length === 1 ? sourceIdsByGuid.get(same[0]) || [] : [];
      if (byName.length === 1) { docs = byName; tally.caseByName.push(cleanName(c.name, 'Case')); }
    }
    if (docs.length === 1) {
      const entry = sources.find(s => s.entry.id === docs[0]).entry;
      for (const vv of arr(c.variableValues)) {
        const n = variableName.get(vv?.variableGuid);
        if (!n) { tally.unknownVariables++; continue; }
        if (!Object.hasOwn(entry.attributes, n)) setOwn(entry.attributes, n, String(vv.value ?? ''));
      }
    } else if (docs.length > 1) {
      groups.push({ id: groupIds.claim(c.guid), name: cleanName(c.name, 'Case'), sourceIds: docs });
      if (arr(c.variableValues).length) tally.caseGroupAttrs++;
    } else {
      tally.caseNoDocs++;
    }
  }

  // ── Notes ──
  const notesOut = [];
  const noteById = new Map();
  for (const n of [...noteModels, ...memoNotes]) {
    const id = noteIdOf.get(n);
    const plain = n.plainTextContent != null ? n.plainTextContent : readText(n.plainTextPath)?.text ?? '';
    const ex = n.guid ? extraFor('notes', n.guid) : null;
    let content = plainToHtml(plain);
    if (ex && typeof ex.html === 'string' && ex.html.trim()) {
      // Koali's formatted version, used only if it still says the same as the plain text.
      const clean = sanitizeHtml(ex.html);
      if (squash(htmlToText(clean)) === squash(plain)) content = clean;
    }
    if (arr(n.selections).length || arr(n.codings).length) tally.codedNotes++;
    const created = importDate(n.creationDateTime) || now;
    const note = {
      id, type: NOTE_TYPES.has(ex?.type) ? ex.type : 'analytic',
      title: cleanName(n.name, 'Untitled note'), content,
      linkedTo: noteTargets.get(id) || null,
      created, createdBy: n.creatingUser || userId,
      modified: importDate(n.modifiedDateTime) || created, modifiedBy: n.modifyingUser || n.creatingUser || userId,
      tags: arr(ex?.tags).filter(t => typeof t === 'string'),
      linkedNotes: [],
    };
    notesOut.push(note);
    noteById.set(id, note);
  }

  // ── Links: Koali links notes to notes ──
  for (const l of arr(model.links)) {
    const a = noteIdByGuid.get(l?.originGUID), b = noteIdByGuid.get(l?.targetGUID);
    if (!a || !b || a === b) { tally.otherLinks++; continue; }
    const link = (from, to) => { const n = noteById.get(from); if (n && !n.linkedNotes.includes(to)) n.linkedNotes.push(to); };
    link(a, b);
    if (l.direction !== 'OneWay') link(b, a);
  }

  // ── Sets: codes → themes, documents → groups (a mixed set becomes one of each) ──
  const themes = [];
  const themeIds = idRegistry('theme');
  const themeIdBySet = new Map();
  for (const s of arr(model.sets)) {
    if (!isObj(s)) continue;
    const memberCodes = [...new Set(arr(s.memberCodes).map(g => codeIdByGuid.get(g)).filter(Boolean))];
    const memberSources = [...new Set(arr(s.memberSources).flatMap(g => sourceIdsByGuid.get(g) || []))];
    tally.noteMembers += arr(s.memberNotes).length;
    const ex = extraFor('sets', s.guid);
    const name = cleanName(s.name, 'Set');
    const wantsTheme = memberCodes.length || (!memberSources.length && ex?.kind !== 'group');
    const wantsGroup = memberSources.length || (!memberCodes.length && ex?.kind === 'group');
    if (wantsTheme) {
      const id = themeIds.claim(s.guid);
      if (s.guid) themeIdBySet.set(s.guid, id);
      themes.push({
        id, name, description: typeof s.description === 'string' ? s.description : '',
        color: safeColor(ex?.color, null) || nextThemeColor(themes), codeIds: memberCodes,
        created: now, createdBy: userId, modified: now, modifiedBy: userId, noteId: null, deleted: false,
      });
    }
    if (wantsGroup) groups.push({ id: groupIds.claim(wantsTheme ? uuidv5(`refi-import-group:${s.guid}`) : s.guid), name, sourceIds: memberSources });
  }

  // ── Subthemes and the Themagic map, from a Koali export ──
  // Parents are linked once every theme exists (a subtheme can come before its parent).
  for (const t of themes) {
    const guid = [...themeIdBySet].find(([, id]) => id === t.id)?.[0];
    const parentGuid = guid ? extraFor('sets', guid)?.parent : null;
    const parentId = typeof parentGuid === 'string' ? themeIdBySet.get(parentGuid) : null;
    if (parentId && parentId !== t.id) t.parentId = parentId;
  }
  // No loops (a hand-edited file): break each one at the link that closes it,
  // leaving every link that isn't part of a loop alone.
  const themeById = new Map(themes.map(t => [t.id, t]));
  const done = new Set();
  for (const t of themes) {
    const path = [];
    const onPath = new Set();
    let cur = t;
    while (cur && !done.has(cur.id)) {
      if (onPath.has(cur.id)) { delete path[path.length - 1].parentId; break; } // the last one points back into the loop
      onPath.add(cur.id);
      path.push(cur);
      cur = cur.parentId ? themeById.get(cur.parentId) : null;
    }
    for (const x of path) done.add(x.id);
  }
  attachMapPositions({ themes, codes, themeIdBySet, codeIdByGuid, extraFor, mapCodes: isObj(extras?.map) && isObj(extras.map.codes) ? extras.map.codes : {} });

  // ── Queries, settings and team from a Koali export ──
  const queries = arr(extras?.queries).filter(q => isObj(q) && typeof q.id === 'string' && typeof q.name === 'string');
  const exProject = isObj(extras?.project) ? extras.project : {};
  const members = arr(exProject.members).filter(m => isObj(m) && typeof m.userId === 'string' && typeof m.role === 'string');

  const project = {
    koaliVersion: '1.0',
    projectId: opts.projectId || uuidv5(`refi-import-project:${now}:${model.name}`),
    name: cleanName(model.name, 'Imported project'),
    description: typeof model.description === 'string' ? model.description : '',
    created: importDate(model.creationDateTime) || now,
    modified: now,
    creators: userId ? [userId] : [],
    settings: { defaultLanguage: 'en', timestampFormat: 'ISO8601', ...(isObj(exProject.settings) ? exProject.settings : {}) },
    ...(members.length ? { members } : {}),
    users,
    importedFrom: { origin: typeof model.origin === 'string' ? model.origin : null, date: now },
  };

  // ── Report ──
  // Three short lists: what didn't come across, what to check, and what was
  // adapted on the way in. Each item is a phrase under its list's heading.
  const segmentCount = Object.values(codings).reduce((n, c) => n + c.segments.length, 0);
  const t = tally;
  const isAre = (n) => (n === 1 ? 'is' : 'are');
  const wasWere = (n) => (n === 1 ? 'was' : 'were');
  const itsDoc = (n) => (n === 1 ? 'its document' : 'their documents');
  const names = (list) => `: ${nameList(list)}`;

  // Not imported
  if (t.noText.length) missing(`${plural(t.noText.length, 'document', 'documents')} whose text isn’t in the file${names(t.noText)}`);
  if (t.pdfNoText.length) missing(`${plural(t.pdfNoText.length, 'PDF', 'PDFs')} with no text version${names(t.pdfNoText)}`);
  if (t.pictures.length) missing(`${plural(t.pictures.length, 'picture', 'pictures')}${names(t.pictures)}`);
  if (t.transcriptsOf.length) missing(`${plural(t.transcriptsOf.length, 'audio or video recording', 'audio or video recordings')}${names(t.transcriptsOf)} (${t.transcriptsOf.length === 1 ? 'its transcript is' : 'their transcripts are'} imported as ${t.transcriptsOf.length === 1 ? 'a document' : 'documents'})`);
  if (t.mediaNoTranscript.length) missing(`${plural(t.mediaNoTranscript.length, 'recording', 'recordings')} with no transcript${names(t.mediaNoTranscript)}`);
  if (t.mediaCodings) missing(`${plural(t.mediaCodings, 'code', 'codes')} applied to recordings rather than transcripts`);
  if (t.pdfAreas) missing(`${plural(t.pdfAreas, 'coded area', 'coded areas')} drawn on PDF pages`);
  if (t.outside) missing(`${plural(t.outside, 'coded passage', 'coded passages')} pointing outside ${itsDoc(t.outside)}`);
  if (t.missingSync) missing(`${plural(t.missingSync, 'coded passage', 'coded passages')} in transcripts with missing timestamps`);
  if (t.empty) missing(`${plural(t.empty, 'empty coded passage', 'empty coded passages')}`);
  if (t.unknownCode) missing(`${plural(t.unknownCode, 'coding', 'codings')} using a code that isn’t in the codebook`);
  if (t.codedNotes) missing(`Codes inside ${plural(t.codedNotes, 'note', 'notes')} (the ${t.codedNotes === 1 ? 'note is' : 'notes are'} imported)`);
  if (t.otherLinks) missing(`${plural(t.otherLinks, 'link', 'links')} between codes, documents or passages`);
  if (t.noteMembers) missing(`${plural(t.noteMembers, 'note', 'notes')} in sets`);
  if (t.caseNoDocs) missing(`${plural(t.caseNoDocs, 'case', 'cases')} not linked to any document`);
  if (t.caseGroupAttrs) missing(`Attributes of ${plural(t.caseGroupAttrs, 'case', 'cases')} made of several documents (now document ${t.caseGroupAttrs === 1 ? 'group' : 'groups'})`);
  if (t.caseRefs) missing(`Links from ${plural(t.caseRefs, 'case', 'cases')} to codes or passages`);
  if (t.unknownVariables) missing(`${plural(t.unknownVariables, 'attribute value', 'attribute values')} for variables the file doesn’t define`);
  // Koali's own map comes back through its extras; other programs' diagrams don't.
  const otherGraphs = Number(model.graphCount || 0) - (isObj(extras?.map) && typeof extras.map.graph === 'string' ? 1 : 0);
  if (otherGraphs > 0) missing(`${plural(otherGraphs, 'diagram', 'diagrams')}`);

  // Check these
  if (t.caseByName.length) check(`${plural(t.caseByName.length, 'case', 'cases')} with no linked document ${wasWere(t.caseByName.length)} matched to the document of the same name${names(t.caseByName)}`);
  if (t.splitWords.length) check(`Many coded passages start or end mid-word in${names(t.splitWords)}. The other tool may have counted positions differently there.`);
  if (t.crlfGuessed.length) check(`Too few coded passages for Koali to be sure how line breaks were counted in${names(t.crlfGuessed)}`);
  if (t.lossy.length) check(`Some characters couldn’t be read (shown as �) in${names(t.lossy)}, so nearby passages may be slightly out of place`);

  // Good to know
  if (t.memos) note(`${plural(t.memos, 'coding memo', 'coding memos')} became ${t.memos === 1 ? 'a note' : 'notes'}`);
  if (t.uncodedNotes) note(`${plural(t.uncodedNotes, 'note', 'notes')} about uncoded text ${isAre(t.uncodedNotes)} attached to ${itsDoc(t.uncodedNotes)}`);
  if (t.crowdedNotes) note(`${plural(t.crowdedNotes, 'note', 'notes')} on passages that already had one ${isAre(t.crowdedNotes)} attached to ${itsDoc(t.crowdedNotes)} (Koali shows one note per passage)`);
  if (t.clamped) note(`${plural(t.clamped, 'coded passage', 'coded passages')} ran past the end of ${itsDoc(t.clamped)} and ${wasWere(t.clamped)} shortened`);
  if (t.duplicateCodings) note(`${plural(t.duplicateCodings, 'passage', 'passages')} coded twice with the same code ${isAre(t.duplicateCodings)} kept once`);
  if (t.notCodable) note(`${plural(t.notCodable, 'heading code', 'heading codes')} (not for coding) ${t.notCodable === 1 ? 'is an ordinary code' : 'are ordinary codes'} in Koali`);
  if (danglingNoteRefs) note(`${plural(danglingNoteRefs, 'reference', 'references')} to notes missing from the file ${wasWere(danglingNoteRefs)} ignored`);
  const clashes = codeIds.clashes + sourceIds.clashes + segmentIds.clashes + noteIds.clashes + themeIds.clashes + groupIds.clashes;
  if (clashes) note(`${plural(clashes, 'item', 'items')} that shared an ID ${wasWere(clashes)} given ${clashes === 1 ? 'a new one' : 'new ones'}`);

  return {
    project,
    codebook: { version: 1, modified: now, modifiedBy: userId, codes },
    sources,
    codings,
    notes: { manifest: notesOut.map(n => ({ id: n.id })), items: Object.fromEntries(notesOut.map(n => [n.id, n])) },
    themes: { version: 1, themes },
    groups,
    queries: { saved: queries },
    report: {
      counts: { documents: sources.length, codes: codes.length, segments: segmentCount, notes: notesOut.length, themes: themes.length, groups: groups.length },
      notices,
    },
  };
}

/**
 * Map positions from a Koali export are absolute; Koali keeps them relative
 * to what carries them (a subtheme's parent, a code's themes), under the new
 * ids. Anything whose frame isn't known is left to be placed automatically.
 */
function attachMapPositions({ themes, codes, themeIdBySet, codeIdByGuid, extraFor, mapCodes }) {
  const abs = (p) => (isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e6 && Math.abs(p.y) <= 1e6 ? { x: Math.round(p.x), y: Math.round(p.y) } : null);
  const themePos = new Map();
  for (const [guid, id] of themeIdBySet) { const p = abs(extraFor('sets', guid)?.pos); if (p) themePos.set(id, p); }
  const parentOf = new Map(themes.map(t => [t.id, t.parentId || null]));
  const themesOf = new Map();
  for (const t of themes) for (const c of t.codeIds) { if (!themesOf.has(c)) themesOf.set(c, []); themesOf.get(c).push(t.id); }
  const ctx = { themePos, parentOf, themesOf };
  for (const t of themes) {
    const p = themePos.get(t.id);
    if (!p || (t.parentId && !themePos.has(t.parentId))) continue;
    t.pos = storedPos('theme', t.id, p, ctx);
  }
  const codeById = new Map(codes.map(c => [c.id, c]));
  for (const [guid, raw] of Object.entries(mapCodes)) {
    const c = codeById.get(codeIdByGuid.get(guid));
    const p = abs(raw);
    if (!c || !p) continue;
    const ts = themesOf.get(c.id) || [];
    if (ts.some(id => !themePos.has(id))) continue;
    c.pos = storedPos('code', c.id, p, ctx);
  }
}

// ── Codebook import into an open project ──

/**
 * Merge a REFI codebook (fromQdc().model, or a project's codes and sets) into
 * a project's codes and themes. Existing codes are never changed: an imported
 * code matches an existing one by id, then by its place in the tree (names
 * compared without case), and only codes with no match are added. Sets become
 * themes, matched by id then name; a matched theme gains any missing codes.
 *
 * @returns {{ codes, themes, added, matched, themesAdded, themesUpdated, notices }}
 */
export function mergeImportedCodebook({ codes = [], themes = [] }, book, { userId = null, now = new Date().toISOString() } = {}) {
  const notices = [];
  const out = codes.map(c => ({ ...c, children: arr(c.children).slice() }));
  const live = out.filter(c => !c.deleted && !c.mergedInto);
  const liveById = new Map(live.map(c => [c.id, c]));
  const allIds = new Set(out.map(c => c.id));
  const key = (name) => cleanName(name, '').toLowerCase();

  // Path of each live code ("parent\u0000child", lower case), cycle-safe.
  const pathOf = new Map();
  for (const c of live) {
    const parts = [];
    const seen = new Set();
    for (let cur = c; cur && !seen.has(cur.id); cur = liveById.get(cur.parentId)) { seen.add(cur.id); parts.unshift(key(cur.name)); }
    const p = parts.join('\u0000');
    if (!pathOf.has(p)) pathOf.set(p, c.id);
  }

  let added = 0, matched = 0, notCodable = 0;
  const addedNow = new Set(); // codes added by this import (a repeat in the file isn't "already there")
  const resolved = new Map(); // imported guid → Koali code id
  const stack = arr(book?.codes).slice().reverse().map(c => ({ c, parentId: null, parentPath: null }));
  while (stack.length) {
    const { c, parentId, parentPath } = stack.pop();
    if (!isObj(c)) continue;
    const name = cleanName(c.name, 'Unnamed code');
    const path = parentPath == null ? key(name) : `${parentPath}\u0000${key(name)}`;
    let id = (c.guid && liveById.has(c.guid) ? c.guid : null) || pathOf.get(path) || null;
    if (id) { if (!addedNow.has(id)) matched++; }
    else {
      id = c.guid && !allIds.has(c.guid) ? c.guid : uuidv5(`refi-import-code:${c.guid || path}`);
      while (allIds.has(id)) id = uuidv5(`refi-import-code:${id}`);
      allIds.add(id);
      const code = {
        id, name, description: typeof c.description === 'string' ? c.description : '',
        color: safeColor(c.color, null) || nextColor([...liveById.values()]), parentId,
        created: now, createdBy: userId, modified: now, modifiedBy: userId, children: [], deleted: false,
      };
      out.push(code);
      addedNow.add(id);
      liveById.set(id, code);
      pathOf.set(path, id);
      if (parentId) liveById.get(parentId)?.children.push(id);
      added++;
      if (c.isCodable === false) notCodable++;
    }
    if (c.guid && !resolved.has(c.guid)) resolved.set(c.guid, id);
    // Children follow the code they were under in the file, whether it was matched or added.
    const childPath = pathOf.get(path) === id ? path : (() => {
      const parts = [];
      const seen = new Set();
      for (let cur = liveById.get(id); cur && !seen.has(cur.id); cur = liveById.get(cur.parentId)) { seen.add(cur.id); parts.unshift(key(cur.name)); }
      return parts.join('\u0000');
    })();
    for (const ch of arr(c.children).slice().reverse()) stack.push({ c: ch, parentId: id, parentPath: childPath });
  }

  const themesOut = themes.map(t => ({ ...t, codeIds: arr(t.codeIds).slice() }));
  const liveThemes = themesOut.filter(t => !t.deleted);
  let themesAdded = 0, themesUpdated = 0;
  const themeIdsTaken = new Set(themesOut.map(t => t.id));
  for (const s of arr(book?.sets)) {
    if (!isObj(s)) continue;
    const members = [...new Set(arr(s.memberCodes).map(g => resolved.get(g)).filter(Boolean))];
    if (!members.length) continue; // document sets mean nothing in a codebook
    const existing = liveThemes.find(t => t.id === s.guid) || liveThemes.find(t => key(t.name) === key(s.name));
    if (existing) {
      const missing = members.filter(m => !existing.codeIds.includes(m));
      if (missing.length) {
        existing.codeIds.push(...missing);
        existing.modified = now;
        existing.modifiedBy = userId;
        themesUpdated++;
      }
      continue;
    }
    let id = s.guid && !themeIdsTaken.has(s.guid) ? s.guid : uuidv5(`refi-import-theme:${s.guid || s.name}`);
    while (themeIdsTaken.has(id)) id = uuidv5(`refi-import-theme:${id}`);
    themeIdsTaken.add(id);
    const theme = {
      id, name: cleanName(s.name, 'Theme'), description: typeof s.description === 'string' ? s.description : '',
      color: nextThemeColor(themesOut), codeIds: members,
      created: now, createdBy: userId, modified: now, modifiedBy: userId, noteId: null, deleted: false,
    };
    themesOut.push(theme);
    liveThemes.push(theme);
    themesAdded++;
  }
  if (notCodable) notices.push(`${plural(notCodable, 'code was', 'codes were')} marked as a heading (not for coding) in the other tool. In Koali ${notCodable === 1 ? 'it\u2019s an ordinary code' : 'they\u2019re ordinary codes'}.`);
  return { codes: out, themes: themesOut, added, matched, themesAdded, themesUpdated, notices };
}
