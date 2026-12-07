/**
 * REFI-QDA XML → REFI model (the same shape serialize.js writes, plus the
 * import-only kinds Koali can't fully use: cases, picture/audio/video sources,
 * PDF area selections). Positions stay in code points; koali-mapping.js
 * converts them once it has each source's text.
 *
 * Works with any DOMParser (the browser's, or @xmldom/xmldom in Node tests):
 * it walks childNodes by localName and ignores the namespace version, so files
 * declaring urn:QDA-XML:project:1.0 or later variants both load.
 *
 * Every GUID is passed through normalizeGuid, so braces/case are tidied and
 * non-UUID ids from other tools become stable UUIDs consistently everywhere.
 */
import { normalizeGuid, uuidv5 } from '../utils/uuid.js';

function parseXml(xml, DP) {
  const Parser = DP || globalThis.DOMParser;
  if (!Parser) throw new Error('No DOMParser available');
  const text = String(xml).replace(/^\uFEFF/, '');
  // REFI-QDA files never need a DOCTYPE. Refusing it rules out entity
  // expansion and external-entity tricks, and keeps browser and Node parsing identical.
  if (/<!DOCTYPE/i.test(text.slice(0, 4096)) || /<!ENTITY/i.test(text)) {
    throw new Error('This file contains a DOCTYPE or entity declaration, which REFI-QDA files don\u2019t use, so it wasn\u2019t opened.');
  }
  let doc;
  try {
    doc = new Parser().parseFromString(text, 'application/xml');
  } catch (e) {
    throw new Error(`The file is not valid XML: ${e.message}`);
  }
  const root = doc && doc.documentElement;
  if (!root || root.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length) {
    // Chrome wraps the message in boilerplate; the detail is in the first <div>.
    const pe = doc?.getElementsByTagName('parsererror')[0];
    const msg = (pe?.getElementsByTagName('div')[0] || pe)?.textContent || 'parse error';
    throw new Error(`The file is not valid XML: ${msg.trim().slice(0, 300)}`);
  }
  return root;
}

const kids = (node, name) => {
  const out = [];
  for (const c of node.childNodes || []) if (c.nodeType === 1 && (!name || c.localName === name)) out.push(c);
  return out;
};
const kid = (node, name) => kids(node, name)[0] || null;
const attr = (node, name) => (node.hasAttribute && node.hasAttribute(name) ? node.getAttribute(name) : null);

// Objects with a missing or empty guid get a distinct id derived from their
// position in the file (stable across re-imports of the same file). Empty
// references stay null: there is nothing they could point to.
let missingGuidCounter = 0;
const guidAttr = (node, name = 'guid') => {
  const raw = attr(node, name);
  if (raw == null || raw.trim() === '') {
    return name === 'guid' ? uuidv5(`refi-missing-guid:${node.localName}:${++missingGuidCounter}`) : null;
  }
  return normalizeGuid(raw);
};
const textOf = (node) => (node ? node.textContent : null);
const intAttr = (node, name) => {
  const v = attr(node, name);
  if (v == null || !/^\s*[+-]?\d+\s*$/.test(v)) return null;
  const n = parseInt(v, 10);
  return Number.isSafeInteger(n) ? n : null;
};
// xsd:boolean: "true"/"1" or "false"/"0", whitespace allowed.
const boolAttr = (node, name, fallback) => {
  const v = (attr(node, name) ?? '').trim();
  return v === 'false' || v === '0' ? false : v === 'true' || v === '1' ? true : fallback;
};

function userDates(node) {
  return {
    creatingUser: guidAttr(node, 'creatingUser'),
    creationDateTime: attr(node, 'creationDateTime'),
    modifyingUser: guidAttr(node, 'modifyingUser'),
    modifiedDateTime: attr(node, 'modifiedDateTime'),
  };
}

const noteRefs = (node) => kids(node, 'NoteRef').map(n => guidAttr(n, 'targetGUID')).filter(Boolean);

function parseCoding(node) {
  return {
    guid: guidAttr(node),
    codeGuid: guidAttr(kid(node, 'CodeRef') || node, 'targetGUID'),
    creatingUser: guidAttr(node, 'creatingUser'),
    creationDateTime: attr(node, 'creationDateTime'),
    noteGuids: noteRefs(node),
  };
}

function parseVariableValue(node) {
  const ref = kid(node, 'VariableRef');
  const valueNode = kids(node).find(k => k.localName !== 'VariableRef');
  const type = valueNode ? valueNode.localName.replace(/Value$/, '') : 'Text';
  return { variableGuid: guidAttr(ref || node, 'targetGUID'), type, value: textOf(valueNode) ?? '' };
}

function parseTextSource(node, report, where) {
  const selections = [];
  for (const s of kids(node, 'PlainTextSelection')) {
    const start = intAttr(s, 'startPosition'), end = intAttr(s, 'endPosition');
    if (start == null || end == null) {
      report.warn(`Skipped a selection in ${where} with unreadable positions.`);
      continue;
    }
    selections.push({
      guid: guidAttr(s), name: attr(s, 'name'), description: textOf(kid(s, 'Description')),
      start, end, ...userDates(s),
      codings: kids(s, 'Coding').map(parseCoding),
      noteGuids: noteRefs(s),
    });
  }
  return {
    type: 'text',
    guid: guidAttr(node),
    name: attr(node, 'name'),
    description: textOf(kid(node, 'Description')),
    plainTextContent: kid(node, 'PlainTextContent') ? textOf(kid(node, 'PlainTextContent')) : null,
    plainTextPath: attr(node, 'plainTextPath'),
    richTextPath: attr(node, 'richTextPath'),
    ...userDates(node),
    selections,
    codings: kids(node, 'Coding').map(parseCoding),
    noteGuids: noteRefs(node),
    variableValues: kids(node, 'VariableValue').map(parseVariableValue),
  };
}

function parseMediaSource(node, type, report) {
  const where = `${type} source "${attr(node, 'name') || ''}"`;
  const base = {
    type,
    guid: guidAttr(node),
    name: attr(node, 'name'),
    path: attr(node, 'path'),
    currentPath: attr(node, 'currentPath'),
    description: textOf(kid(node, 'Description')),
    ...userDates(node),
    codings: kids(node, 'Coding').map(parseCoding),
    noteGuids: noteRefs(node),
    variableValues: kids(node, 'VariableValue').map(parseVariableValue),
  };
  if (type === 'pdf') {
    const rep = kid(node, 'Representation');
    return {
      ...base,
      representation: rep ? parseTextSource(rep, report, `the text of ${where}`) : null,
      pdfSelections: kids(node, 'PDFSelection').map(s => ({
        guid: guidAttr(s), page: intAttr(s, 'page'),
        firstX: intAttr(s, 'firstX'), firstY: intAttr(s, 'firstY'), secondX: intAttr(s, 'secondX'), secondY: intAttr(s, 'secondY'),
        codings: kids(s, 'Coding').map(parseCoding), noteGuids: noteRefs(s),
        representation: kid(s, 'Representation') ? parseTextSource(kid(s, 'Representation'), report, where) : null,
      })),
    };
  }
  if (type === 'audio' || type === 'video') {
    return {
      ...base,
      mediaSelections: kids(node, type === 'audio' ? 'AudioSelection' : 'VideoSelection').length,
      mediaSelectionCodings: kids(node, type === 'audio' ? 'AudioSelection' : 'VideoSelection').reduce((n, sel) => n + kids(sel, 'Coding').length, 0),
      transcripts: kids(node, 'Transcript').map(t => ({
        guid: guidAttr(t), name: attr(t, 'name'),
        plainTextPath: attr(t, 'plainTextPath'), richTextPath: attr(t, 'richTextPath'),
        plainTextContent: kid(t, 'PlainTextContent') ? textOf(kid(t, 'PlainTextContent')) : null,
        ...userDates(t),
        syncPoints: kids(t, 'SyncPoint').map(p => ({ guid: guidAttr(p), timeStamp: intAttr(p, 'timeStamp'), position: intAttr(p, 'position') })),
        transcriptSelections: kids(t, 'TranscriptSelection').map(s => ({
          guid: guidAttr(s), name: attr(s, 'name'), description: textOf(kid(s, 'Description')),
          fromSyncPoint: guidAttr(s, 'fromSyncPoint'), toSyncPoint: guidAttr(s, 'toSyncPoint'),
          ...userDates(s), codings: kids(s, 'Coding').map(parseCoding), noteGuids: noteRefs(s),
        })),
        noteGuids: noteRefs(t),
      })),
    };
  }
  // picture
  return { ...base, pictureSelections: kids(node, 'PictureSelection').length };
}

function codeFields(node) {
  return {
    guid: guidAttr(node),
    name: attr(node, 'name') || 'Unnamed code',
    isCodable: boolAttr(node, 'isCodable', true),
    color: attr(node, 'color'),
    description: textOf(kid(node, 'Description')),
    noteGuids: noteRefs(node),
    children: [],
  };
}

/** Parse a list of <Code> elements into a tree, without recursion. */
function parseCodes(nodes) {
  const roots = [];
  const stack = [...nodes].reverse().map(node => ({ node, parent: null }));
  while (stack.length) {
    const { node, parent } = stack.pop();
    const code = codeFields(node);
    (parent ? parent.children : roots).push(code);
    for (const ch of kids(node, 'Code').reverse()) stack.push({ node: ch, parent: code });
  }
  return roots;
}

function makeReport() {
  const items = [];
  return {
    items,
    info: (message) => items.push({ level: 'info', message }),
    warn: (message) => items.push({ level: 'warn', message }),
  };
}

const SOURCE_TYPES = { TextSource: 'text', PDFSource: 'pdf', PictureSource: 'picture', AudioSource: 'audio', VideoSource: 'video' };

/** Parse project.qde. Returns { model, report: [{level, message}] }. */
export function fromQde(xml, { DOMParser } = {}) {
  missingGuidCounter = 0;
  const root = parseXml(xml, DOMParser);
  if (root.localName !== 'Project' || !/^urn:QDA-XML:project:/.test(root.namespaceURI || '')) {
    throw new Error('This is not a REFI-QDA project file (expected a <Project> element in the urn:QDA-XML:project namespace).');
  }
  const report = makeReport();
  const model = {
    name: attr(root, 'name') || 'Imported project',
    origin: attr(root, 'origin'),
    basePath: attr(root, 'basePath'),
    creatingUserGUID: guidAttr(root, 'creatingUserGUID'),
    creationDateTime: attr(root, 'creationDateTime'),
    modifyingUserGUID: guidAttr(root, 'modifyingUserGUID'),
    modifiedDateTime: attr(root, 'modifiedDateTime'),
    description: textOf(kid(root, 'Description')),
    users: [], codes: [], variables: [], cases: [], sources: [], notes: [], links: [], sets: [],
    projectNoteGuids: noteRefs(root),
    graphCount: 0,
  };

  const users = kid(root, 'Users');
  if (users) model.users = kids(users, 'User').map(u => ({ guid: guidAttr(u), name: attr(u, 'name') || attr(u, 'id') || 'Unknown user' }));

  const codes = kid(kid(root, 'CodeBook') || root, 'Codes');
  if (codes && kid(root, 'CodeBook')) model.codes = parseCodes(kids(codes, 'Code'));

  const vars = kid(root, 'Variables');
  if (vars) model.variables = kids(vars, 'Variable').map(v => ({
    guid: guidAttr(v), name: attr(v, 'name') || 'Variable', type: attr(v, 'typeOfVariable') || 'Text',
    description: textOf(kid(v, 'Description')),
  }));

  const cases = kid(root, 'Cases');
  if (cases) model.cases = kids(cases, 'Case').map(c => ({
    guid: guidAttr(c), name: attr(c, 'name') || 'Case', description: textOf(kid(c, 'Description')),
    codeGuids: kids(c, 'CodeRef').map(r => guidAttr(r, 'targetGUID')),
    variableValues: kids(c, 'VariableValue').map(parseVariableValue),
    sourceGuids: kids(c, 'SourceRef').map(r => guidAttr(r, 'targetGUID')),
    selectionGuids: kids(c, 'SelectionRef').map(r => guidAttr(r, 'targetGUID')),
  }));

  const sources = kid(root, 'Sources');
  if (sources) {
    for (const s of kids(sources)) {
      const type = SOURCE_TYPES[s.localName];
      if (!type) { report.warn(`Skipped an unknown source element <${s.localName}>.`); continue; }
      model.sources.push(type === 'text' ? parseTextSource(s, report, `"${attr(s, 'name') || ''}"`) : parseMediaSource(s, type, report));
    }
  }

  const notes = kid(root, 'Notes');
  if (notes) model.notes = kids(notes, 'Note').map(n => parseTextSource(n, report, 'a note'));

  const links = kid(root, 'Links');
  if (links) model.links = kids(links, 'Link').map(l => ({
    guid: guidAttr(l), name: attr(l, 'name'), direction: attr(l, 'direction'), color: attr(l, 'color'),
    originGUID: guidAttr(l, 'originGUID'), targetGUID: guidAttr(l, 'targetGUID'), noteGuids: noteRefs(l),
  }));

  const sets = kid(root, 'Sets');
  if (sets) model.sets = kids(sets, 'Set').map(parseSet);

  const graphs = kid(root, 'Graphs');
  if (graphs) model.graphCount = kids(graphs, 'Graph').length;

  return { model, report: report.items };
}

function parseSet(s) {
  // Project sets use targetGUID; codebook sets use guid on MemberCode. Accept both.
  const member = (m) => {
    const raw = [attr(m, 'targetGUID'), attr(m, 'guid')].find(v => v != null && v.trim() !== '');
    return raw ? normalizeGuid(raw) : null;
  };
  return {
    guid: guidAttr(s), name: attr(s, 'name') || 'Set', description: textOf(kid(s, 'Description')),
    memberCodes: kids(s, 'MemberCode').map(member).filter(Boolean),
    memberSources: kids(s, 'MemberSource').map(member).filter(Boolean),
    memberNotes: kids(s, 'MemberNote').map(member).filter(Boolean),
  };
}

/** Parse a codebook .qdc. Returns { model: { origin, codes, sets }, report }. */
export function fromQdc(xml, { DOMParser } = {}) {
  missingGuidCounter = 0;
  const root = parseXml(xml, DOMParser);
  if (root.localName !== 'CodeBook' || !/^urn:QDA-XML:(codebook|project):/.test(root.namespaceURI || '')) {
    throw new Error('This is not a REFI-QDA codebook file (expected a <CodeBook> element in the urn:QDA-XML:codebook namespace).');
  }
  const report = makeReport();
  const codes = kid(root, 'Codes');
  const sets = kid(root, 'Sets');
  return {
    model: {
      origin: attr(root, 'origin'),
      codes: codes ? parseCodes(kids(codes, 'Code')) : [],
      sets: sets ? kids(sets, 'Set').map(parseSet) : [],
    },
    report: report.items,
  };
}
