/**
 * Project data in Koali's ordinary shapes → a baseline: every entity with every
 * field at the fixed baseline clock (so any real edit beats it). Used when a
 * project is imported from REFI-QDA and when an old-format project is converted.
 *
 * Repairs on the way (all counted in `report`):
 *  - duplicate ids keep the first object;
 *  - codes whose parent is missing or deleted move to the top level (that's
 *    where the old viewer showed them);
 *  - codes keep their old order (number keys 1–9 keep pointing at the same codes);
 *  - a passage's note, previously stored on the passage (`noteId`), becomes the
 *    note's link to that passage, unless the note already links elsewhere.
 */
import { BASELINE_HLC } from './hlc.js';
import { keyOf } from './schema.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const B = (value) => [value === undefined ? null : value, BASELINE_HLC, null];
/** A Themagic position, if it's a valid one. */
const mapPos = (p) => (p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e6 && Math.abs(p.y) <= 1e6
  ? { x: Math.round(p.x), y: Math.round(p.y), ...(typeof p.f === 'string' && p.f ? { f: p.f.slice(0, 64) } : {}) } : null);
// Old files can hold numbers where text belongs: store what journals accept
// (see validField in schema.js), so nothing is dropped when it's read back.
const S = (v, dflt) => (v == null || v === '' ? dflt : typeof v === 'string' ? v : String(v));
const Sn = (v) => (v == null || v === '' ? null : String(v));
const O = (v, dflt) => (v && typeof v === 'object' && !Array.isArray(v) ? v : dflt);
const link = (v) => (O(v, null) && typeof v.type === 'string' ? { ...v, ...(v.id != null ? { id: String(v.id) } : {}) } : null);

function dedupe(items, report) {
  const seen = new Set();
  const out = [];
  for (const x of arr(items)) {
    if (!x || x.id == null || x.id === '' || seen.has(String(x.id))) { report.duplicates++; continue; }
    seen.add(String(x.id));
    out.push(typeof x.id === 'string' ? x : { ...x, id: String(x.id) });
  }
  return out;
}

/**
 * @param shape {
 *   project: { name, description, settings, lead, independentCoding, created },
 *   users: [{ id, name, color }],
 *   codes: [code], sources: [manifest entry incl. textFile/textSha/…],
 *   segments: [segment incl. sourceId], notes: [note], themes: [theme],
 *   groups: [{ id, name, sourceIds }], queries: [{ id, name, query, created }]
 * }
 */
export function shapeToBaseline(shape) {
  const report = { duplicates: 0, orphanCodes: 0, noteLinksMoved: 0, noteLinkConflicts: 0, invalidPassages: 0 };
  const entities = {};
  const put = (kind, id, fields) => { entities[keyOf(kind, id)] = fields; };

  const p = shape.project || {};
  entities.project = {
    _i: { created: p.created || null }, _ic: BASELINE_HLC,
    name: B(S(p.name, 'Untitled Project')), description: B(S(p.description, '')), settings: B(O(p.settings, {})),
    lead: B(Sn(p.lead)), independentCoding: B(!!p.independentCoding),
  };

  for (const u of dedupe(shape.users, report)) {
    put('user', u.id, { name: B(Sn(u.name)), ...(u.color ? { color: B(S(u.color)) } : {}) });
  }

  const codes = dedupe(shape.codes, report);
  const live = new Map(codes.filter(c => !c.deleted).map(c => [c.id, c]));
  codes.forEach((c, index) => {
    let parentId = Sn(c.parentId);
    if (parentId != null && (!live.has(parentId) || parentId === c.id)) { if (!c.deleted) report.orphanCodes++; parentId = null; }
    put('code', c.id, {
      _i: { created: c.created || null, createdBy: c.createdBy || null, modified: c.modified || null, modifiedBy: c.modifiedBy || null }, _ic: BASELINE_HLC,
      name: B(S(c.name, 'Unnamed code')), description: B(S(c.description, '')), color: B(S(c.color, '#999999')),
      parentId: B(parentId), order: B(typeof c.order === 'number' && Number.isFinite(c.order) ? c.order : index + 1), deleted: B(!!c.deleted),
      ...(c.mergedInto ? { mergedInto: B(String(c.mergedInto)) } : {}),
      ...(mapPos(c.pos) ? { pos: B(mapPos(c.pos)) } : {}),
    });
  });

  for (const s of dedupe(shape.sources, report)) {
    const attrs = s.attributes && typeof s.attributes === 'object' ? s.attributes : {};
    const fields = {
      _i: {
        type: S(s.type, 'text'), textFile: s.textFile, textSha: s.textSha || null, renderFile: s.renderFile || null,
        originalFile: s.originalFile || null, originalName: Sn(s.originalName) || Sn(s.title),
        imported: s.imported || null, importedBy: s.importedBy || null, size: s.size || 0,
        pageCount: s.pageCount ?? null, speakers: arr(s.speakers),
        ...(s.textMissing ? { textMissing: true } : {}),
        ...(s.created ? { created: s.created } : {}), ...(s.createdBy ? { createdBy: s.createdBy } : {}),
      },
      _ic: BASELINE_HLC,
      title: B(S(s.title, 'Untitled document')), description: B(S(s.description, '')), deleted: B(!!s.deleted),
    };
    for (const [k, v] of Object.entries(attrs)) fields[`a.${k}`] = B(v == null ? null : String(v));
    put('source', s.id, fields);
  }

  const notes = dedupe(shape.notes, report);
  const noteById = new Map(notes.map(n => [n.id, n]));
  const segments = dedupe(shape.segments, report);
  // A passage's note: old projects stored it on the passage; now the note's link is the record.
  const linkOverride = new Map();
  for (const seg of segments) {
    if (!seg.noteId || !noteById.has(seg.noteId)) continue;
    const n = noteById.get(seg.noteId);
    const lt = linkOverride.get(n.id) || n.linkedTo;
    if (lt?.type === 'segment' && lt.id === seg.id) continue;
    if (lt?.type === 'segment' && lt.id && lt.id !== seg.id) { report.noteLinkConflicts++; continue; }
    linkOverride.set(n.id, { type: 'segment', id: seg.id, sourceId: seg.sourceId });
    report.noteLinksMoved++;
  }
  for (let seg of segments) {
    // A passage must say which document and code it belongs to; one without
    // usable positions is kept as "couldn't be placed", with its text.
    if (seg.sourceId == null || seg.codeId == null) { report.invalidPassages++; continue; }
    const at = (p) => p && typeof p === 'object' && typeof p.offset === 'number' && Number.isFinite(p.offset);
    if (!seg.unplaced && !(at(seg.start) && at(seg.end))) seg = { ...seg, unplaced: true, legacyText: seg.legacyText ?? seg.text ?? '' };
    put('seg', seg.id, {
      _i: {
        sourceId: Sn(seg.sourceId), codeId: Sn(seg.codeId), start: seg.start ?? null, end: seg.end ?? null,
        speaker: seg.speaker ?? null, selectionId: seg.selectionId || null,
        created: seg.created || null, createdBy: seg.createdBy || null,
        ...(seg.unplaced ? { unplaced: true } : {}),
        ...(seg.legacyText != null ? { legacyText: String(seg.legacyText) } : {}),
        ...(seg.status && seg.status !== 'exact' ? { status: seg.status } : {}),
      },
      _ic: BASELINE_HLC,
      deleted: B(!!seg.deleted),
    });
  }
  for (const n of notes) {
    const fields = {
      _i: { created: n.created || null, createdBy: n.createdBy || null, modified: n.modified || null, modifiedBy: n.modifiedBy || null }, _ic: BASELINE_HLC,
      title: B(S(n.title, 'Untitled Note')), type: B(S(n.type, 'analytic')), content: B(S(n.content, '')),
      linkedTo: B(link(linkOverride.get(n.id) || n.linkedTo)), deleted: B(!!n.deleted),
    };
    for (const t of new Set(arr(n.tags))) if (typeof t === 'string') fields[`t.${t}`] = B(true);
    for (const l of new Set(arr(n.linkedNotes))) if (typeof l === 'string' && l !== n.id) fields[`l.${l}`] = B(true);
    put('note', n.id, fields);
  }
  const themeList = dedupe(shape.themes, report);
  const themeIds = new Set(themeList.filter(t => !t.deleted).map(t => String(t.id)));
  for (const t of themeList) {
    const parent = Sn(t.parentId);
    const fields = {
      _i: { created: t.created || null, createdBy: t.createdBy || null, modified: t.modified || null, modifiedBy: t.modifiedBy || null }, _ic: BASELINE_HLC,
      name: B(S(t.name, 'Theme')), description: B(S(t.description, '')), color: B(S(t.color, '#8B5CF6')),
      noteId: B(Sn(t.noteId)), deleted: B(!!t.deleted),
      ...(parent && parent !== String(t.id) && themeIds.has(parent) ? { parentId: B(parent) } : {}),
      ...(mapPos(t.pos) ? { pos: B(mapPos(t.pos)) } : {}),
    };
    for (const c of new Set(arr(t.codeIds).filter(x => x != null).map(String))) fields[`m.${c}`] = B(true);
    put('theme', t.id, fields);
  }
  for (const g of dedupe(shape.groups, report)) {
    const fields = { _i: { created: g.created || null }, _ic: BASELINE_HLC, name: B(S(g.name, 'Group')), deleted: B(!!g.deleted) };
    for (const s of new Set(arr(g.sourceIds).filter(x => x != null).map(String))) fields[`m.${s}`] = B(true);
    put('group', g.id, fields);
  }
  for (const q of dedupe(shape.queries, report)) {
    put('query', q.id, { _i: { created: q.created || null }, _ic: BASELINE_HLC, name: B(S(q.name, 'Query')), def: B(O(q.query, null) || O(q.def, {})), deleted: B(!!q.deleted) });
  }
  return { entities, report };
}
