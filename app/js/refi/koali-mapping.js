/**
 * Koali data → REFI-QDA model + package files.
 *
 * Input is Koali's in-memory shape with canonical offsets (UTF-16 into each
 * source's canonical text). Output is the REFI model for serialize.js, the
 * files for the .qdpx, Koali's extras (data REFI can't hold) and a report.
 *
 * Resilience rules: real projects contain leftovers from older versions and
 * hand-edited or merged files, so nothing here throws on messy data.
 *  - Duplicate ids keep the first object; later ones get a stable new GUID.
 *  - Non-array collections are treated as empty.
 *  - Anything that can't be exported is reported in plain language.
 *
 * IDs are deterministic: Koali ids are already UUIDs, and every extra REFI
 * object (text file, representation, link, variable, …) gets a v5 UUID derived
 * from the Koali id, so re-exporting the same project yields the same GUIDs.
 */
import { positionMapper, toRefiRange } from '../text/positions.js';
import { uuidv5, normalizeGuid } from '../utils/uuid.js';
import { safeColor } from '../utils/html-safety.js';
import { bubbleRadius, chipWidth, CHIP_H } from '../themagic/geometry.js';

export const EXTRAS_PATH = 'koali/extras.json';
export const renderPath = (sourceGuid) => `koali/render/${sourceGuid}.json`;

const arr = (v) => (Array.isArray(v) ? v : []);
const MAX_CODE_DEPTH = 100;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const quote = (s) => `\u201C${s}\u201D`;

/** Hands out GUIDs, never the same one twice: a clash gets a stable derived GUID instead. */
function guidRegistry() {
  const taken = new Set();
  let clashes = 0;
  return {
    claim(preferred, seed) {
      let g = normalizeGuid(preferred) || uuidv5(`generated:${seed}`);
      if (taken.has(g)) { clashes++; g = uuidv5(`dedup:${seed}:${g}`); }
      while (taken.has(g)) g = uuidv5(`dedup:${g}`);
      taken.add(g);
      return g;
    },
    get clashes() { return clashes; },
  };
}

/** Keep the first item per id (or the first that `prefer` likes). Returns [items, droppedCount]. */
function dedupeById(items, prefer = () => false) {
  const byId = new Map();
  let dropped = 0;
  for (const item of arr(items)) {
    if (!item || item.id == null) { dropped++; continue; }
    const existing = byId.get(item.id);
    if (!existing) byId.set(item.id, item);
    else { dropped++; if (!prefer(existing) && prefer(item)) byId.set(item.id, item); }
  }
  return [[...byId.values()], dropped];
}

/**
 * @param {object} input
 *   project   { projectId, name, description, created, modified, creators, settings, members }
 *   users     [{ id, name, color }]        known coders (others found in data get placeholder names)
 *   codes     [{ id, name, description, color, parentId, deleted, mergedInto }]
 *   sources   [{ id, title, type, description, attributes, imported, importedBy, text, render, originalBytes, speakers }]
 *   codings   { [sourceId]: { segments: [{ id, codeId, start:{offset}, end:{offset}, selectionId, created, createdBy, unplaced }] } }
 *   notes     [{ id, title, type, content, linkedTo, linkedNotes, tags, created, createdBy, modified, modifiedBy, deleted }]
 *   themes    [{ id, name, description, color, codeIds, parentId, deleted }]
 *   map       { themes: {id: {x,y}}, codes: {id: {x,y}} }  Themagic positions (absolute), optional
 *   groups    [{ id, name, sourceIds }]
 *   queries   [...]
 * @param {object} opts
 *   origin           string written to Project@origin
 *   pdfAsText        true: PDFs become plain TextSources (most compatible); false: PDFSource + Representation
 *   includeDocx      include the original .docx as richTextPath
 *   crlf             write .txt files with CRLF line endings (MAXQDA); positions are unchanged
 *   htmlToText       (html) => plain text, for note bodies
 */
export function koaliToRefi(input, opts = {}) {
  const { origin = 'Koali', pdfAsText = true, includeDocx = true, crlf = false } = opts;
  const htmlToText = opts.htmlToText || ((h) => String(h ?? '').replace(/<[^>]*>/g, ''));
  const report = [];
  const warn = (message) => report.push({ level: 'warn', message });
  const info = (message) => report.push({ level: 'info', message });
  const projectId = input.project?.projectId || 'koali-project';
  const files = [];
  const guids = guidRegistry();

  // ── Users ──
  const users = new Map();
  for (const u of arr(input.users)) {
    const g = normalizeGuid(u?.id);
    if (g && !users.has(g)) users.set(g, { guid: guids.claim(g, `user:${u.id}`), name: u.name || 'Coder' });
  }
  const userRef = (id) => {
    const g = normalizeGuid(id);
    if (!g) return undefined;
    if (!users.has(g)) users.set(g, { guid: guids.claim(g, `user:${id}`), name: `Coder ${g.slice(0, 4)}` });
    return users.get(g).guid;
  };

  // ── Codes: drop deleted (and their descendants), redirect merged codes ──
  const isLiveFlag = (c) => !c.deleted && !c.mergedInto;
  const [codesIn, dupCodes] = dedupeById(input.codes, isLiveFlag);
  const codeById = new Map(codesIn.map(c => [c.id, c]));
  const liveCache = new Map();
  // A code is live if neither it nor any ancestor is deleted or merged away (cycles count as roots).
  function isLive(c) {
    if (liveCache.has(c)) return liveCache.get(c);
    const chain = [];
    const seen = new Set();
    let cur = c, live = true;
    while (cur && !seen.has(cur)) {
      if (liveCache.has(cur)) { live = liveCache.get(cur); break; }
      seen.add(cur); chain.push(cur);
      if (!isLiveFlag(cur)) { live = false; break; }
      cur = cur.parentId != null ? codeById.get(cur.parentId) : null;
    }
    for (const x of chain) liveCache.set(x, live);
    return live;
  }
  const resolveCode = (id) => {
    const seen = new Set();
    let c = codeById.get(id);
    while (c && c.mergedInto && !seen.has(c)) { seen.add(c); c = codeById.get(c.mergedInto); }
    return c && isLive(c) ? c : null;
  };
  const liveCodes = codesIn.filter(isLive);
  const liveIds = new Set(liveCodes.map(c => c.id));
  const codeGuid = new Map(liveCodes.map(c => [c.id, guids.claim(c.id, `code:${c.id}`)]));

  // ── Notes (claimed before sources so their GUIDs are stable) ──
  const [notesIn] = dedupeById(input.notes, n => !n.deleted);
  const liveNotes = notesIn.filter(n => !n.deleted);
  const noteGuid = new Map(liveNotes.map(n => [n.id, guids.claim(n.id, `note:${n.id}`)]));
  const notesByTarget = new Map(); // "type:id" → [note guid]
  for (const n of liveNotes) {
    const t = n.linkedTo;
    if (!t || t.id == null) continue;
    const key = `${t.type}:${t.id}`;
    if (!notesByTarget.has(key)) notesByTarget.set(key, []);
    notesByTarget.get(key).push(noteGuid.get(n.id));
  }
  const notesFor = (type, id) => notesByTarget.get(`${type}:${id}`) || [];

  // Code tree (parent missing/dead/cycle → root).
  const childrenOf = new Map();
  for (const c of liveCodes) {
    const parent = c.parentId != null && liveIds.has(c.parentId) && !createsCycle(c, codeById) ? c.parentId : null;
    if (!childrenOf.has(parent)) childrenOf.set(parent, []);
    childrenOf.get(parent).push(c);
  }
  // Built without recursion. Codes nested deeper than MAX_CODE_DEPTH are kept but
  // placed at that depth: most XML readers refuse documents nested much deeper.
  const codeNode = (c) => ({
    guid: codeGuid.get(c.id),
    name: c.name || 'Unnamed code',
    isCodable: true,
    color: safeColor(c.color, null) || undefined,
    description: c.description || undefined,
    noteGuids: notesFor('code', c.id),
    children: [],
  });
  const codes = [];
  let flattened = 0;
  const stack = [...(childrenOf.get(null) || [])].reverse().map(c => ({ c, parent: null, depth: 1 }));
  while (stack.length) {
    const { c, parent, depth } = stack.pop();
    const node = codeNode(c);
    (parent ? parent.children : codes).push(node);
    const kids = [...(childrenOf.get(c.id) || [])].reverse();
    for (const k of kids) {
      if (depth >= MAX_CODE_DEPTH) { flattened++; stack.push({ c: k, parent: parent, depth }); }
      else stack.push({ c: k, parent: node, depth: depth + 1 });
    }
  }
  if (flattened) warn(`${plural(flattened, 'code was', 'codes were')} nested more than ${MAX_CODE_DEPTH} levels deep, so ${flattened === 1 ? 'it was' : 'they were'} placed at level ${MAX_CODE_DEPTH} in the export.`);

  // ── Variables from source attributes ──
  const variables = new Map();
  const variableFor = (name) => {
    if (!variables.has(name)) variables.set(name, { guid: guids.claim(uuidv5(`variable:${projectId}:${name}`), `variable:${name}`), name, type: 'Text' });
    return variables.get(name).guid;
  };
  const attrValue = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

  // ── Sources ──
  const sources = [];
  const extrasSources = {};
  const sourceGuid = new Map();
  const exportedSegmentIds = new Set();
  const deletedCodeSegmentIds = new Set();
  const unplacedSegmentIds = new Set();
  const seenSegmentIds = new Set();
  const allSegmentIds = new Set();
  let duplicateSegments = 0;
  const [sourcesIn, dupSources] = dedupeById(input.sources, s => !s.deleted);

  for (const src of sourcesIn) {
    if (src.deleted) continue;
    const segs = arr(input.codings?.[src.id]?.segments);
    for (const seg of segs) if (seg && seg.id != null) allSegmentIds.add(seg.id);
    if (typeof src.text !== 'string') {
      // Segments of an unreadable document: tell deleted-code ones apart so the report counts them correctly.
      for (const seg of segs) if (seg && !seg.deleted && seg.id != null && !resolveCode(seg.codeId)) deletedCodeSegmentIds.add(seg.id);
      // The caller usually explains why (e.g. the original file is missing); only say so if it didn't.
      if (!src.textMissingReported) warn(`${quote(src.title)} wasn\u2019t exported because Koali couldn\u2019t read its text.`);
      continue;
    }
    const guid = guids.claim(src.id, `source:${src.id}`);
    sourceGuid.set(src.id, guid);
    // A leading U+FEFF would be stripped as a byte-order mark by whoever reads the
    // .txt, shifting every position; U+2060 means the same and has the same length.
    const text = src.text.replace(/^\uFEFF/, '\u2060');
    const mapper = positionMapper(text);

    // Group live segments into selections (same selectionId and same span).
    const selections = new Map();
    let badPositions = 0;
    for (const seg of segs) {
      if (!seg || seg.deleted) continue;
      if (seg.id == null || seenSegmentIds.has(seg.id)) { duplicateSegments++; continue; }
      seenSegmentIds.add(seg.id);
      // A deleted code is the researcher's own choice, so it takes precedence over "text not found".
      const code = resolveCode(seg.codeId);
      if (!code) { deletedCodeSegmentIds.add(seg.id); continue; }
      if (seg.unplaced) { unplacedSegmentIds.add(seg.id); continue; }
      const s = seg.start?.offset, e = seg.end?.offset;
      if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e > text.length || s >= e) { badPositions++; continue; }
      const key = String(seg.selectionId ?? `segment:${seg.id}`);
      let sel = selections.get(key);
      if (sel && (sel.uStart !== s || sel.uEnd !== e)) sel = selections.get(`segment:${seg.id}`); // same id, different span
      if (!sel) {
        const selKey = selections.has(key) ? `segment:${seg.id}` : key;
        const r = toRefiRange(mapper, s, e);
        sel = {
          guid: guids.claim(seg.selectionId ?? uuidv5(`selection:${seg.id}`), `selection:${seg.id}`),
          uStart: s, uEnd: e, start: r.startPosition, end: r.endPosition,
          creatingUser: userRef(seg.createdBy), creationDateTime: seg.created,
          codings: [], noteGuids: [],
        };
        selections.set(selKey, sel);
      }
      sel.codings.push({ guid: guids.claim(seg.id, `coding:${seg.id}`), codeGuid: codeGuid.get(code.id), creatingUser: userRef(seg.createdBy), creationDateTime: seg.created });
      for (const ng of notesFor('segment', seg.id)) if (!sel.noteGuids.includes(ng)) sel.noteGuids.push(ng);
      exportedSegmentIds.add(seg.id);
    }
    if (badPositions) warn(`${plural(badPositions, 'coded segment', 'coded segments')} in ${quote(src.title)} couldn\u2019t be exported because ${badPositions === 1 ? 'its position in the document isn\u2019t valid' : 'their positions in the document aren\u2019t valid'}.`);
    const selectionList = [...selections.values()].sort((a, b) => a.uStart - b.uStart || a.uEnd - b.uEnd)
      .map(({ uStart, uEnd, ...rest }) => rest);

    // Attributes: trimmed names; duplicates after trimming keep the last value.
    const attrs = new Map();
    for (const [k, v] of Object.entries(src.attributes && typeof src.attributes === 'object' ? src.attributes : {})) {
      const name = String(k).trim();
      if (name) attrs.set(name, attrValue(v));
    }
    const variableValues = [...attrs].map(([k, v]) => ({ variableGuid: variableFor(k), type: 'Text', value: v }));

    const common = {
      name: src.title || src.originalName || 'Untitled source',
      description: src.description || undefined,
      creatingUser: userRef(src.importedBy), creationDateTime: src.imported,
      modifyingUser: userRef(src.modifiedBy), modifiedDateTime: src.modified,
      noteGuids: notesFor('source', src.id),
      variableValues,
    };
    const txtData = crlf ? text.replace(/\n/g, '\r\n') : text;

    if (src.type === 'pdf' && !pdfAsText && src.originalBytes) {
      const repGuid = guids.claim(uuidv5(`representation:${src.id}`), `representation:${src.id}`);
      const pdfGuid = uuidv5(`pdf:${src.id}`);
      files.push({ path: `sources/${pdfGuid}.pdf`, data: src.originalBytes });
      files.push({ path: `sources/${repGuid}.txt`, data: txtData });
      sources.push({
        type: 'pdf', guid, ...common, path: `internal://${pdfGuid}.pdf`,
        representation: { type: 'text', guid: repGuid, plainTextPath: `internal://${repGuid}.txt`, textLength: mapper.codePointLength, selections: selectionList },
      });
    } else {
      if (src.type === 'pdf' && !pdfAsText) info(`${quote(src.title)} was exported as text because its PDF file isn\u2019t available.`);
      const textSource = { type: 'text', guid, ...common, plainTextPath: `internal://${guid}.txt`, textLength: mapper.codePointLength, selections: selectionList };
      if (src.type === 'docx' && includeDocx && src.originalBytes) {
        const docxGuid = uuidv5(`richtext:${src.id}`);
        files.push({ path: `sources/${docxGuid}.docx`, data: src.originalBytes });
        textSource.richTextPath = `internal://${docxGuid}.docx`;
      }
      files.push({ path: `sources/${guid}.txt`, data: txtData });
      sources.push(textSource);
    }
    if (src.render) files.push({ path: renderPath(guid), data: JSON.stringify(src.render) });
    extrasSources[guid] = { type: src.type, speakers: arr(src.speakers), originalName: src.originalName || null };
  }
  if (deletedCodeSegmentIds.size) {
    const n = deletedCodeSegmentIds.size;
    info(`${plural(n, 'coded segment uses a code', 'coded segments use codes')} you\u2019ve deleted, so ${n === 1 ? 'it wasn\u2019t' : 'they weren\u2019t'} exported.`);
  }
  const exportedSourceIds = new Set(sourceGuid.keys());

  // ── Notes ──
  const notes = liveNotes.map(n => ({
    guid: noteGuid.get(n.id),
    name: n.title || 'Untitled note',
    plainTextContent: htmlToText(n.content || ''),
    creatingUser: userRef(n.createdBy), creationDateTime: n.created,
    modifyingUser: userRef(n.modifiedBy), modifiedDateTime: n.modified,
  }));
  for (const n of liveNotes) {
    const t = n.linkedTo;
    if (!t || t.id == null) continue;
    if (t.type === 'segment' && !exportedSegmentIds.has(t.id)) {
      info(allSegmentIds.has(t.id)
        ? `The note ${quote(n.title)} is about a coded segment that wasn\u2019t exported, so it\u2019s exported as a general note.`
        : `The note ${quote(n.title)} was attached to something you\u2019ve since deleted, so it\u2019s exported as a general note.`);
    } else if ((t.type === 'code' && !liveIds.has(t.id)) || (t.type === 'source' && !exportedSourceIds.has(t.id))) {
      info(`The note ${quote(n.title)} was attached to something that wasn\u2019t exported, so it\u2019s exported as a general note.`);
    }
  }

  // ── Links between notes (one per pair, no self-links) ──
  const links = [];
  const linked = new Set();
  for (const n of liveNotes) {
    for (const target of arr(n.linkedNotes)) {
      if (!noteGuid.has(target) || target === n.id || linked.has(`${n.id}\u0000${target}`)) continue;
      linked.add(`${n.id}\u0000${target}`);
      links.push({ guid: guids.claim(uuidv5(`link:${n.id}:${target}`), `link:${n.id}:${target}`), direction: 'OneWay', originGUID: noteGuid.get(n.id), targetGUID: noteGuid.get(target) });
    }
  }

  // ── Sets: themes (codes) and source groups ──
  const sets = [];
  const extrasSets = {};
  const [themesIn] = dedupeById(input.themes, t => !t.deleted);
  // Subthemes are separate sets with their own codes (REFI-QDA sets can't
  // nest); which theme each one is part of, and the map, go in Koali's extras
  // and in a graph other programs can show.
  const liveThemes = themesIn.filter(t => !t.deleted);
  const themeGuid = new Map(liveThemes.map(t => [t.id, guids.claim(t.id, `theme:${t.id}`)]));
  const mapIn = input.map && typeof input.map === 'object' ? input.map : null;
  const posOf = (kind, id) => { const p = mapIn?.[kind]?.[id]; return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: Math.round(p.x), y: Math.round(p.y) } : null; };
  for (const t of liveThemes) {
    const members = [...new Set(arr(t.codeIds).map(resolveCode).filter(Boolean).map(c => codeGuid.get(c.id)))];
    const guid = themeGuid.get(t.id);
    sets.push({ guid, name: t.name || 'Theme', description: t.description || undefined, memberCodes: members });
    const parent = t.parentId && t.parentId !== t.id ? themeGuid.get(t.parentId) : null;
    const pos = posOf('themes', t.id);
    extrasSets[guid] = { kind: 'theme', color: safeColor(t.color, null), ...(parent ? { parent } : {}), ...(pos ? { pos } : {}) };
  }
  const mapCodes = {};
  for (const c of liveCodes) { const pos = posOf('codes', c.id); if (pos) mapCodes[codeGuid.get(c.id)] = pos; }
  const graphs = mapIn ? mapGraph({ liveThemes, themeGuid, liveCodes, codeGuid, resolveCode, posOf, projectId }) : [];
  const [groupsIn] = dedupeById(input.groups, g => !g.deleted);
  for (const g of groupsIn) {
    if (g.deleted) continue;
    const guid = guids.claim(g.id, `group:${g.id}`);
    const members = [...new Set(arr(g.sourceIds).filter(id => sourceGuid.has(id)).map(id => sourceGuid.get(id)))];
    sets.push({ guid, name: g.name || 'Group', memberSources: members });
    extrasSets[guid] = { kind: 'group' };
  }

  const duplicates = dupCodes + dupSources + duplicateSegments + guids.clashes;
  if (duplicates) warn(`Koali found ${plural(duplicates, 'item', 'items')} sharing an ID with something else in this project and exported the first of each. This can happen after merging or copying project files.`);

  const p = input.project || {};
  const model = {
    name: p.name || 'Untitled Project',
    origin,
    description: p.description || undefined,
    creatingUserGUID: userRef(arr(p.creators)[0]),
    creationDateTime: p.created,
    modifiedDateTime: p.modified,
    users: [...users.values()],
    codes,
    variables: [...variables.values()],
    sources,
    notes,
    links,
    sets,
    graphs,
  };

  const extras = {
    format: 'koali-extras', version: 1,
    project: { projectId, settings: p.settings || {}, members: arr(p.members), independentCoding: !!p.independentCoding },
    users: Object.fromEntries(arr(input.users).filter(u => u?.id && users.has(normalizeGuid(u.id)))
      .map(u => [users.get(normalizeGuid(u.id)).guid, { color: safeColor(u.color, null) }])),
    sources: extrasSources,
    sets: extrasSets,
    notes: Object.fromEntries(liveNotes.map(n => [noteGuid.get(n.id), { type: n.type || null, tags: arr(n.tags), html: n.content || '' }])),
    queries: arr(input.queries),
    ...(Object.keys(mapCodes).length || graphs.length ? { map: { version: 1, codes: mapCodes, graph: graphs[0]?.guid || null } } : {}),
  };
  files.push({ path: EXTRAS_PATH, data: JSON.stringify(extras, null, 2) });

  return { model, files, extras, report, exportedSegmentIds, deletedCodeSegmentIds, unplacedSegmentIds };
}

/**
 * The Themagic map as a REFI-QDA graph: a vertex per theme (an oval) and per
 * code on the map (a rounded rectangle), an edge per string (theme–code,
 * associative) and per branch (parent → subtheme). Coordinates are whole
 * numbers, shifted so none is negative; first = top-left, second =
 * bottom-right, y downwards. GUIDs are derived from Koali ids, so re-exporting
 * gives the same graph.
 */
function mapGraph({ liveThemes, themeGuid, liveCodes, codeGuid, resolveCode, posOf, projectId }) {
  const vertices = [], edges = [];
  const vOfTheme = new Map(), vOfCode = new Map();
  const byId = new Map(liveThemes.map(t => [t.id, t]));
  const depth = (t) => { let d = 0; const seen = new Set(); for (let p = t.parentId; p && byId.has(p) && !seen.has(p) && d < 10; p = byId.get(p).parentId) { seen.add(p); d++; } return d; };
  for (const t of liveThemes) {
    const p = posOf('themes', t.id);
    if (!p) continue;
    const r = bubbleRadius(t.name, arr(t.codeIds).length, depth(t));
    const guid = uuidv5(`graph-vertex:theme:${t.id}`);
    vOfTheme.set(t.id, guid);
    vertices.push({ guid, representedGUID: themeGuid.get(t.id), name: t.name || 'Theme', firstX: p.x - r, firstY: p.y - r, secondX: p.x + r, secondY: p.y + r, shape: 'Oval', color: safeColor(t.color, null) });
  }
  for (const c of liveCodes) {
    const p = posOf('codes', c.id);
    if (!p) continue;
    const w = chipWidth(c.name), h = CHIP_H;
    const guid = uuidv5(`graph-vertex:code:${c.id}`);
    vOfCode.set(c.id, guid);
    vertices.push({ guid, representedGUID: codeGuid.get(c.id), name: c.name || 'Code', firstX: p.x - Math.round(w / 2), firstY: p.y - h / 2, secondX: p.x + Math.round(w / 2), secondY: p.y + h / 2, shape: 'RoundedRectangle', color: safeColor(c.color, null) });
  }
  if (!vertices.length) return [];
  for (const t of liveThemes) {
    const tv = vOfTheme.get(t.id);
    if (!tv) continue;
    for (const cid of new Set(arr(t.codeIds).map(resolveCode).filter(Boolean).map(c => c.id))) {
      const cv = vOfCode.get(cid);
      if (cv) edges.push({ guid: uuidv5(`graph-edge:${t.id}:${cid}`), sourceVertex: tv, targetVertex: cv, direction: 'Associative', lineStyle: 'solid', color: safeColor(t.color, null) });
    }
    const pv = t.parentId ? vOfTheme.get(t.parentId) : null;
    if (pv) edges.push({ guid: uuidv5(`graph-branch:${t.parentId}:${t.id}`), sourceVertex: pv, targetVertex: tv, direction: 'OneWay', lineStyle: 'solid', color: safeColor(byId.get(t.parentId)?.color, null) });
  }
  const minX = Math.min(...vertices.map(v => v.firstX)), minY = Math.min(...vertices.map(v => v.firstY));
  const dx = 20 - minX, dy = 20 - minY;
  for (const v of vertices) { v.firstX = Math.round(v.firstX + dx); v.secondX = Math.round(v.secondX + dx); v.firstY = Math.round(v.firstY + dy); v.secondY = Math.round(v.secondY + dy); }
  return [{ guid: uuidv5(`graph:${projectId}`), name: 'Thematic map', vertices, edges }];
}

function createsCycle(code, byId) {
  const seen = new Set([code.id]);
  let p = code.parentId;
  while (p != null) {
    if (seen.has(p)) return true;
    seen.add(p);
    p = byId.get(p)?.parentId;
  }
  return false;
}

/** Codebook (.qdc) model from Koali codes and themes. */
export function koaliToQdcModel({ codes, themes }, { origin = 'Koali' } = {}) {
  const { model } = koaliToRefi({ codes, themes, sources: [], notes: [] }, { origin });
  // The codebook schema has no notes; walk without recursion.
  const stack = [...model.codes];
  while (stack.length) { const c = stack.pop(); c.noteGuids = []; stack.push(...c.children); }
  return { origin, codes: model.codes, sets: model.sets.filter(s => (s.memberCodes || []).length) };
}
