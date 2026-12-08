/**
 * REFI-QDA model → XML (project.qde and codebook .qdc).
 *
 * This module knows the XSD (element order, required attributes, which
 * containers must be omitted when empty). It knows nothing about Koali; the
 * Koali ↔ REFI mapping lives in koali-mapping.js.
 *
 * Output is always schema-valid:
 *  - optional values that are invalid (colour, link direction, dates, user
 *    references, typed variable values) are left out rather than written;
 *  - required names that are empty get a neutral fallback;
 *  - structural problems that would make the file wrong (dangling code/note/
 *    variable references, duplicate GUIDs, impossible positions) fail loudly
 *    via the integrity check, because silently dropping them would lose data.
 *
 * REFI model (positions are Unicode code points, endPosition exclusive):
 * {
 *   name, origin, description, creatingUserGUID, creationDateTime, modifyingUserGUID, modifiedDateTime,
 *   users:     [{ guid, name }],
 *   codes:     [{ guid, name, isCodable, color, description, noteGuids, children: [code…] }],   // tree
 *   variables: [{ guid, name, type, description }],
 *   sources:   [ TextSrc | PdfSrc ],
 *   notes:     [{ guid, name, plainTextContent, creatingUser, creationDateTime, modifyingUser, modifiedDateTime }],
 *   links:     [{ guid, name, direction, color, originGUID, targetGUID, noteGuids }],
 *   sets:      [{ guid, name, description, memberCodes, memberSources, memberNotes }],
 *   projectNoteGuids: [guid],
 * }
 * TextSrc  = { type:'text', guid, name, description, plainTextPath | plainTextContent, richTextPath, textLength,
 *              creatingUser, creationDateTime, modifyingUser, modifiedDateTime,
 *              selections: [Sel], codings: [Coding], noteGuids, variableValues: [{ variableGuid, type, value }] }
 * PdfSrc   = { type:'pdf', guid, name, description, path, …dates/users, representation: TextSrc, codings, noteGuids, variableValues }
 * Sel      = { guid, name, description, start, end, creatingUser, creationDateTime, modifyingUser, modifiedDateTime,
 *              codings: [Coding], noteGuids }
 * Coding   = { guid, codeGuid, creatingUser, creationDateTime, noteGuids }
 */
import { el, textEl, serializeDocument, xmlDateTime } from './xml-writer.js';

export const PROJECT_NS = 'urn:QDA-XML:project:1.0';
export const CODEBOOK_NS = 'urn:QDA-XML:codebook:1.0';

const GUID_RE = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\})$/;
const RGB_RE = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;
const DIRECTIONS = new Set(['Associative', 'OneWay', 'Bidirectional']);
const SHAPES = new Set(['Person', 'Oval', 'Rectangle', 'RoundedRectangle', 'Star', 'LeftTriangle', 'RightTriangle', 'UpTriangle', 'DownTriangle', 'Note']);
const LINE_STYLES = new Set(['dotted', 'dashed', 'solid']);
const VALUE_ELEMENT = {
  Text: 'TextValue', Boolean: 'BooleanValue', Integer: 'IntegerValue',
  Float: 'FloatValue', Date: 'DateValue', DateTime: 'DateTimeValue',
};
// Lexical forms the XSD accepts for each typed value (xsd:boolean, integer, decimal, date).
const VALUE_FORMS = {
  Boolean: /^(true|false|1|0)$/,
  Integer: /^[+-]?\d+$/,
  Float: /^[+-]?(\d+(\.\d*)?|\.\d+)$/,
  Date: /^\d{4}-\d{2}-\d{2}(Z|[+-]\d{2}:\d{2})?$/,
};

const guidKey = (g) => String(g ?? '').replace(/^\{|\}$/g, '').toLowerCase();
const color = (c) => (typeof c === 'string' && RGB_RE.test(c.trim()) ? c.trim() : undefined);
const nameOr = (n, fallback) => (n != null && String(n).trim() !== '' ? String(n) : fallback);

/** Per-document context: lets attributes referring to users be dropped if the user isn't listed. */
function makeContext(model) {
  const users = new Set((model.users || []).map(u => guidKey(u.guid)));
  return { user: (g) => (g && users.has(guidKey(g)) ? g : undefined) };
}

const noteRefs = (guids) => (guids || []).map(g => el('NoteRef', { targetGUID: g }));

function codingEl(c, ctx) {
  return el('Coding', { guid: c.guid, creatingUser: ctx.user(c.creatingUser), creationDateTime: xmlDateTime(c.creationDateTime) }, [
    el('CodeRef', { targetGUID: c.codeGuid }),
    ...noteRefs(c.noteGuids),
  ]);
}

function selectionEl(s, ctx) {
  return el('PlainTextSelection', {
    guid: s.guid, name: s.name, startPosition: s.start, endPosition: s.end,
    creatingUser: ctx.user(s.creatingUser), creationDateTime: xmlDateTime(s.creationDateTime),
    modifyingUser: ctx.user(s.modifyingUser), modifiedDateTime: xmlDateTime(s.modifiedDateTime),
  }, [
    textEl('Description', s.description),
    ...(s.codings || []).map(c => codingEl(c, ctx)),
    ...noteRefs(s.noteGuids),
  ]);
}

/** A VariableValue whose value doesn't fit its type is left out (it would make the file invalid). */
function variableValueEl(v) {
  const type = VALUE_ELEMENT[v.type] ? v.type : 'Text';
  let value = v.value == null ? '' : String(v.value);
  if (type === 'DateTime') value = xmlDateTime(value) || '';
  else if (VALUE_FORMS[type]) value = value.trim();
  if (type !== 'Text' && !(type === 'DateTime' ? value : VALUE_FORMS[type].test(value))) return null;
  return el('VariableValue', {}, [
    el('VariableRef', { targetGUID: v.variableGuid }),
    textEl(VALUE_ELEMENT[type], value, {}, { allowEmpty: true }),
  ]);
}

const sourceDateAttrs = (s, ctx) => ({
  creatingUser: ctx.user(s.creatingUser), creationDateTime: xmlDateTime(s.creationDateTime),
  modifyingUser: ctx.user(s.modifyingUser), modifiedDateTime: xmlDateTime(s.modifiedDateTime),
});

/**
 * TextSourceType content, used for TextSource, PDF Representation and Note.
 * The spec requires exactly one of plainTextPath or PlainTextContent.
 */
function textSourceEl(tag, s, ctx) {
  const hasPath = !!s.plainTextPath;
  return el(tag, {
    guid: s.guid, name: s.name, richTextPath: s.richTextPath, plainTextPath: s.plainTextPath, ...sourceDateAttrs(s, ctx),
  }, [
    textEl('Description', s.description),
    hasPath ? null : textEl('PlainTextContent', s.plainTextContent ?? '', {}, { allowEmpty: true }),
    ...(s.selections || []).map(sel => selectionEl(sel, ctx)),
    ...(s.codings || []).map(c => codingEl(c, ctx)),
    ...noteRefs(s.noteGuids),
    ...(s.variableValues || []).map(variableValueEl),
  ]);
}

function sourceEl(s, ctx) {
  if (s.type === 'pdf') {
    return el('PDFSource', { guid: s.guid, name: s.name, path: s.path, currentPath: s.currentPath, ...sourceDateAttrs(s, ctx) }, [
      textEl('Description', s.description),
      s.representation ? textSourceEl('Representation', s.representation, ctx) : null,
      ...(s.codings || []).map(c => codingEl(c, ctx)),
      ...noteRefs(s.noteGuids),
      ...(s.variableValues || []).map(variableValueEl),
    ]);
  }
  return textSourceEl('TextSource', s, ctx);
}

/** Code elements for a code tree, built without recursion (depth is unbounded in input). */
function codeEls(codes, { withNotes }) {
  const roots = [];
  const stack = [...(codes || [])].reverse().map(c => ({ c, parent: null }));
  while (stack.length) {
    const { c, parent } = stack.pop();
    const e = el('Code', { guid: c.guid, name: nameOr(c.name, 'Unnamed code'), isCodable: c.isCodable !== false, color: color(c.color) }, [
      textEl('Description', c.description),
      ...(withNotes ? noteRefs(c.noteGuids) : []),
    ]);
    (parent ? parent.children : roots).push(e); // child Codes come after Description and NoteRefs, as the XSD requires
    for (const ch of [...(c.children || [])].reverse()) stack.push({ c: ch, parent: e });
  }
  return roots;
}

const nonEmpty = (name, items) => (items && items.length ? el(name, {}, items) : null);

function failIfProblems(problems, what) {
  if (!problems.length) return;
  const err = new Error(`${what} failed its integrity check:\n- ${problems.slice(0, 20).join('\n- ')}`);
  err.problems = problems;
  throw err;
}

/** Build project.qde. Throws if the integrity check finds structural problems. */
export function toQde(model) {
  failIfProblems(checkIntegrity(model), 'REFI-QDA project');
  const ctx = makeContext(model);
  const root = el('Project', {
    xmlns: PROJECT_NS,
    name: nameOr(model.name, 'Untitled Project'),
    origin: model.origin,
    creatingUserGUID: ctx.user(model.creatingUserGUID),
    creationDateTime: xmlDateTime(model.creationDateTime),
    modifyingUserGUID: ctx.user(model.modifyingUserGUID),
    modifiedDateTime: xmlDateTime(model.modifiedDateTime),
  }, [
    nonEmpty('Users', (model.users || []).map(u => el('User', { guid: u.guid, name: u.name }))),
    model.codes && model.codes.length ? el('CodeBook', {}, [el('Codes', {}, codeEls(model.codes, { withNotes: true }))]) : null,
    nonEmpty('Variables', (model.variables || []).map(v =>
      el('Variable', { guid: v.guid, name: nameOr(v.name, 'Variable'), typeOfVariable: VALUE_ELEMENT[v.type] ? v.type : 'Text' }, [textEl('Description', v.description)]))),
    nonEmpty('Sources', (model.sources || []).map(s => sourceEl(s, ctx))),
    nonEmpty('Notes', (model.notes || []).map(n => textSourceEl('Note', n, ctx))),
    nonEmpty('Links', (model.links || []).map(l => el('Link', {
      guid: l.guid, name: l.name, direction: DIRECTIONS.has(l.direction) ? l.direction : undefined, color: color(l.color),
      originGUID: l.originGUID, targetGUID: l.targetGUID,
    }, noteRefs(l.noteGuids)))),
    nonEmpty('Sets', (model.sets || []).map(s => el('Set', { guid: s.guid, name: nameOr(s.name, 'Set') }, [
      textEl('Description', s.description),
      ...(s.memberCodes || []).map(g => el('MemberCode', { targetGUID: g })),
      ...(s.memberSources || []).map(g => el('MemberSource', { targetGUID: g })),
      ...(s.memberNotes || []).map(g => el('MemberNote', { targetGUID: g })),
    ]))),
    nonEmpty('Graphs', (model.graphs || []).map(g => el('Graph', { guid: g.guid, name: g.name }, [
      ...(g.vertices || []).map(v => el('Vertex', {
        guid: v.guid, representedGUID: v.representedGUID || undefined, name: v.name,
        firstX: String(Math.round(v.firstX)), firstY: String(Math.round(v.firstY)),
        secondX: v.secondX == null ? undefined : String(Math.round(v.secondX)), secondY: v.secondY == null ? undefined : String(Math.round(v.secondY)),
        shape: SHAPES.has(v.shape) ? v.shape : undefined, color: color(v.color),
      })),
      ...(g.edges || []).map(e => el('Edge', {
        guid: e.guid, representedGUID: e.representedGUID || undefined, name: e.name,
        sourceVertex: e.sourceVertex, targetVertex: e.targetVertex, color: color(e.color),
        direction: DIRECTIONS.has(e.direction) ? e.direction : undefined, lineStyle: LINE_STYLES.has(e.lineStyle) ? e.lineStyle : undefined,
      })),
    ]))),
    textEl('Description', model.description),
    ...noteRefs(model.projectNoteGuids),
  ]);
  return serializeDocument(root);
}

/** Build a codebook .qdc (codes and code sets only; the codebook schema has no notes). */
export function toQdc({ origin, codes, sets }) {
  const problems = [];
  const seen = new Set();
  walkCodes(codes, c => checkGuid(c.guid, `code "${c.name}"`, problems, seen));
  const codeGuids = new Set(); walkCodes(codes, c => codeGuids.add(guidKey(c.guid)));
  for (const s of sets || []) {
    checkGuid(s.guid, `set "${s.name}"`, problems, seen);
    for (const g of s.memberCodes || []) if (!codeGuids.has(guidKey(g))) problems.push(`set "${s.name}" refers to a code that doesn't exist (${g})`);
  }
  if (!codes || !codes.length) problems.push('there are no codes to export');
  failIfProblems(problems, 'REFI-QDA codebook');
  const root = el('CodeBook', { xmlns: CODEBOOK_NS, origin }, [
    el('Codes', {}, codeEls(codes, { withNotes: false })),
    nonEmpty('Sets', (sets || []).map(s => el('Set', { guid: s.guid, name: nameOr(s.name, 'Set') }, [
      textEl('Description', s.description),
      ...(s.memberCodes || []).map(g => el('MemberCode', { guid: g })),
    ]))),
  ]);
  return serializeDocument(root);
}

// ── Integrity check (the XSD has no key/keyref, so xmllint can't catch these) ──

function walkCodes(codes, fn) {
  const stack = [...(codes || [])].reverse();
  while (stack.length) {
    const c = stack.pop();
    fn(c);
    for (const ch of [...(c.children || [])].reverse()) stack.push(ch);
  }
}

function checkGuid(guid, what, problems, seen) {
  if (!guid || !GUID_RE.test(guid)) problems.push(`${what} has an invalid GUID: ${guid}`);
  else if (seen.has(guidKey(guid))) problems.push(`duplicate GUID ${guid} (${what})`);
  else seen.add(guidKey(guid));
}

const validPosition = (n) => Number.isSafeInteger(n) && n >= 0;

/** Structural problems that would make the file wrong. Optional bad values are handled by omission instead. */
export function checkIntegrity(model) {
  const problems = [];
  const seen = new Set();
  const codes = new Set(), notes = new Set(), sources = new Set(), variables = new Set();
  const has = (set, g) => set.has(guidKey(g));

  for (const u of model.users || []) checkGuid(u.guid, `user "${u.name}"`, problems, seen);
  walkCodes(model.codes, c => { checkGuid(c.guid, `code "${c.name}"`, problems, seen); codes.add(guidKey(c.guid)); });
  for (const v of model.variables || []) { checkGuid(v.guid, `variable "${v.name}"`, problems, seen); variables.add(guidKey(v.guid)); }
  for (const n of model.notes || []) { checkGuid(n.guid, `note "${n.name}"`, problems, seen); notes.add(guidKey(n.guid)); }

  const checkNotes = (guids, what) => { for (const g of guids || []) if (!has(notes, g)) problems.push(`${what} refers to a note that doesn't exist (${g})`); };
  walkCodes(model.codes, c => checkNotes(c.noteGuids, `code "${c.name}"`));
  const checkCoding = (c, what) => {
    checkGuid(c.guid, `coding in ${what}`, problems, seen);
    if (!has(codes, c.codeGuid)) problems.push(`a coding in ${what} refers to a code that doesn't exist (${c.codeGuid})`);
    checkNotes(c.noteGuids, `coding ${c.guid}`);
  };
  const checkTextSource = (s, what) => {
    for (const sel of s.selections || []) {
      checkGuid(sel.guid, `selection in ${what}`, problems, seen);
      if (!(validPosition(sel.start) && validPosition(sel.end) && sel.start <= sel.end)) {
        problems.push(`a selection in ${what} has invalid positions ${sel.start}\u2013${sel.end}`);
      } else if (Number.isInteger(s.textLength) && sel.end > s.textLength) {
        problems.push(`a selection in ${what} ends at ${sel.end}, beyond the text length ${s.textLength}`);
      }
      for (const c of sel.codings || []) checkCoding(c, what);
      checkNotes(sel.noteGuids, `selection ${sel.guid}`);
    }
    for (const c of s.codings || []) checkCoding(c, what);
    checkNotes(s.noteGuids, what);
    for (const vv of s.variableValues || []) if (!has(variables, vv.variableGuid)) problems.push(`${what} refers to a variable that doesn't exist (${vv.variableGuid})`);
  };

  for (const s of model.sources || []) {
    const what = `source "${s.name}"`;
    checkGuid(s.guid, what, problems, seen); sources.add(guidKey(s.guid));
    if (s.type === 'pdf') {
      if (!s.path) problems.push(`${what} has no file path`);
      if (s.representation) {
        checkGuid(s.representation.guid, `text of ${what}`, problems, seen);
        checkTextSource(s.representation, `text of ${what}`);
      }
      for (const c of s.codings || []) checkCoding(c, what);
      checkNotes(s.noteGuids, what);
    } else {
      checkTextSource(s, what);
    }
  }
  const all = new Set(seen);
  for (const l of model.links || []) {
    checkGuid(l.guid, `link ${l.guid}`, problems, seen);
    for (const g of [l.originGUID, l.targetGUID]) if (!all.has(guidKey(g))) problems.push(`link ${l.guid} refers to something that doesn't exist (${g})`);
    checkNotes(l.noteGuids, `link ${l.guid}`);
  }
  for (const s of model.sets || []) {
    checkGuid(s.guid, `set "${s.name}"`, problems, seen);
    for (const g of s.memberCodes || []) if (!has(codes, g)) problems.push(`set "${s.name}" refers to a code that doesn't exist (${g})`);
    for (const g of s.memberSources || []) if (!has(sources, g)) problems.push(`set "${s.name}" refers to a document that doesn't exist (${g})`);
    for (const g of s.memberNotes || []) if (!has(notes, g)) problems.push(`set "${s.name}" refers to a note that doesn't exist (${g})`);
  }
  const everything = new Set(seen);
  for (const g of model.graphs || []) {
    checkGuid(g.guid, `graph "${g.name}"`, problems, seen);
    const vs = new Set();
    for (const v of g.vertices || []) {
      checkGuid(v.guid, `a shape in graph "${g.name}"`, problems, seen);
      vs.add(guidKey(v.guid));
      if (v.representedGUID && !everything.has(guidKey(v.representedGUID))) problems.push(`a shape in graph "${g.name}" stands for something that doesn't exist (${v.representedGUID})`);
      if (![v.firstX, v.firstY].every(Number.isFinite)) problems.push(`a shape in graph "${g.name}" has no position`);
    }
    for (const e of g.edges || []) {
      checkGuid(e.guid, `a line in graph "${g.name}"`, problems, seen);
      for (const end of [e.sourceVertex, e.targetVertex]) if (!vs.has(guidKey(end))) problems.push(`a line in graph "${g.name}" joins a shape that doesn't exist (${end})`);
    }
  }
  checkNotes(model.projectNoteGuids, 'the project');
  return problems;
}
