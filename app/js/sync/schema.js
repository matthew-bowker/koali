/**
 * The shared data model: entities, their fields, and the files they live in.
 *
 * An entity is identified by a key ("code:<id>", "seg:<id>", "project", ...).
 * Each mutable field is stored as [value, hlc, baseHlc]: the value, the clock
 * of the write, and the clock of the value the writer saw when it wrote (used
 * to tell a deliberate overwrite from a concurrent edit). Data fixed at
 * creation lives in `_i`, with its creation clock in `_ic`.
 *
 * Set-like data is one field per member ("m.<codeId>": true/false,
 * "a.<attribute>": value/null, "t.<tag>", "l.<noteId>"), so two people adding
 * different members never overwrite each other.
 */

export const SCHEMA = 1;
export const JOURNAL_FORMAT = 'koali-journal';
export const BASELINE_FORMAT = 'koali-baseline';
export const FOLDER_FORMAT = 'koali-folder';
export const FOLDER_VERSION = 2;

export const KINDS = ['project', 'user', 'code', 'source', 'seg', 'note', 'theme', 'group', 'query'];

export const keyOf = (kind, id) => (kind === 'project' ? 'project' : `${kind}:${id}`);

export function splitKey(key) {
  if (key === 'project') return { kind: 'project', id: 'project' };
  const i = key.indexOf(':');
  return i > 0 ? { kind: key.slice(0, i), id: key.slice(i + 1) } : { kind: null, id: null };
}

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

const HLC_RE = /^\d{13}:\d{4}:./;
const isHlc = (h) => typeof h === 'string' && HLC_RE.test(h);

/** A stored field: [value, hlc, baseHlc?]. */
export const isFieldTuple = (t) => Array.isArray(t) && t.length >= 2 && isHlc(t[1]) && (t[2] == null || typeof t[2] === 'string');

// What each field's value may be (null always allowed: "not set").
const str = (v) => typeof v === 'string';
const bool = (v) => typeof v === 'boolean';
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const isMapPos = (v) => isObj(v) && num(v.x) && num(v.y) && Math.abs(v.x) <= 1e6 && Math.abs(v.y) <= 1e6 && (v.f == null || (str(v.f) && v.f.length <= 64)) && (v.over == null || (str(v.over) && v.over.length <= 128));
const FIELD_TYPES = {
  name: str, title: str, description: str, color: str, type: str, content: str,
  deleted: bool, checked: bool, independentCoding: bool,
  parentId: str, mergedInto: str, lead: str, noteId: str, sameAs: str,
  parentOff: str, // a theme's parent link switched off: the clock of the parentId it hides
  order: num,
  settings: isObj, def: isObj,
  linkedTo: (v) => isObj(v) && str(v.type) && (v.id == null || str(v.id)),
  // A place on the Themagic map: whole numbers, relative to the frame `f` names
  // (a subtheme's parent, or a code's themes); absolute when there's no `f`.
  pos: isMapPos,
  // Where Koali placed it automatically, kept so it doesn't jump; any `pos` (placed by someone) wins,
  // except over a nudge: an `apos` whose `over` names the clock of the very `pos` it moved.
  apos: isMapPos,
};
const PREFIX_TYPES = { 'm.': bool, 't.': bool, 'l.': bool, 'a.': (v) => str(v) || num(v) || bool(v) };
const pos = (p) => p == null || (isObj(p) && num(p.offset));
// Creation data the projection relies on.
const CREATION_TYPES = {
  seg: (i) => str(i.sourceId) && str(i.codeId) && (i.unplaced === true || (pos(i.start) && pos(i.end))) && (i.legacyText == null || str(i.legacyText)),
  source: (i) => str(i.textFile) && (i.originalName == null || str(i.originalName)),
};

/** Whether creation data has what the projection relies on. */
export function validCreation(key, i) {
  if (!isObj(i)) return false;
  const check = CREATION_TYPES[splitKey(key).kind];
  return !check || check(i);
}

/** Whether a field's value has the type Koali expects (unknown fields pass). */
export function validField(name, value) {
  if (value == null) return true;
  if (typeof name !== 'string') return false;
  // Own properties only: a field called "valueOf" must not find Object.prototype.valueOf.
  const prefix = name.slice(0, 2);
  const check = Object.hasOwn(FIELD_TYPES, name) ? FIELD_TYPES[name] : Object.hasOwn(PREFIX_TYPES, prefix) ? PREFIX_TYPES[prefix] : null;
  return !check || check(value);
}

/**
 * Check the shape of an entities map read from a file written by someone else.
 * Invalid entries are dropped (never thrown on), and counted.
 */
export function cleanEntities(entities) {
  const out = {};
  let dropped = 0;
  if (!isObj(entities)) return { entities: out, dropped: 0 };
  for (const [key, fields] of Object.entries(entities)) {
    const { kind } = splitKey(key);
    if (!KINDS.includes(kind) || !isObj(fields)) { dropped++; continue; }
    const clean = {};
    for (const [name, t] of Object.entries(fields)) {
      if (name === '_i') { if (isObj(t) && (CREATION_TYPES[kind] || isObj)(t)) clean._i = t; else dropped++; continue; }
      if (name === '_ic') { if (isHlc(t)) clean._ic = t; else dropped++; continue; }
      if (isFieldTuple(t) && validField(name, t[0])) clean[name] = t; else dropped++;
    }
    if (clean._i && !clean._ic) { delete clean._i; dropped++; }
    out[key] = clean;
  }
  return { entities: out, dropped };
}

/**
 * Parse a journal file. Returns { ok, journal, reason }.
 *  - reason 'torn': the end marker doesn't match (a partial write or a partly
 *    synced file); keep using the last good copy.
 *  - reason 'newer': written by a newer Koali; the project should become read-only.
 */
export function parseJournal(text) {
  let j;
  try { j = JSON.parse(text); } catch { return { ok: false, reason: 'torn' }; }
  if (!isObj(j) || j.format !== JOURNAL_FORMAT) return { ok: false, reason: 'not-journal' };
  if (typeof j.schema !== 'number' || j.schema > SCHEMA) return { ok: false, reason: 'newer' };
  const count = isObj(j.entities) ? Object.keys(j.entities).length : -1;
  if (!isObj(j.end) || j.end.seq !== j.seq || j.end.count !== count) return { ok: false, reason: 'torn' };
  const { entities, dropped } = cleanEntities(j.entities);
  return {
    ok: true,
    dropped,
    journal: {
      projectId: typeof j.projectId === 'string' ? j.projectId : null,
      device: typeof j.device === 'string' ? j.device : null,
      writer: typeof j.writer === 'string' ? j.writer : null,
      user: typeof j.user === 'string' ? j.user : null,
      seq: Number.isInteger(j.seq) ? j.seq : 0,
      sealed: Number.isInteger(j.sealed) ? j.sealed : 0,
      written: typeof j.written === 'string' ? j.written : null,
      entities,
    },
  };
}

export function serializeJournal({ projectId, device, writer, user, seq, sealed = 0, written, entities }) {
  return JSON.stringify({
    format: JOURNAL_FORMAT, schema: SCHEMA, projectId, device, writer, user, seq, sealed,
    written: written || new Date().toISOString(),
    entities,
    end: { seq, count: Object.keys(entities).length },
  });
}

export function parseBaseline(text) {
  let b;
  try { b = JSON.parse(text); } catch { return { ok: false, reason: 'torn' }; }
  if (!isObj(b) || b.format !== BASELINE_FORMAT) return { ok: false, reason: 'not-baseline' };
  if (typeof b.schema !== 'number' || b.schema > SCHEMA) return { ok: false, reason: 'newer' };
  const count = isObj(b.entities) ? Object.keys(b.entities).length : -1;
  if (!isObj(b.end) || b.end.count !== count) return { ok: false, reason: 'torn' };
  const { entities, dropped } = cleanEntities(b.entities);
  return { ok: true, dropped, baseline: { projectId: b.projectId || null, entities } };
}

export function serializeBaseline({ projectId, entities }) {
  return JSON.stringify({ format: BASELINE_FORMAT, schema: SCHEMA, projectId, entities, end: { count: Object.keys(entities).length } });
}

export function parseFormat(text) {
  let f;
  try { f = JSON.parse(text); } catch { return null; }
  if (!isObj(f) || f.format !== FOLDER_FORMAT || typeof f.projectId !== 'string') return null;
  return {
    version: f.version,
    projectId: f.projectId,
    created: f.created || null,
    baseline: isObj(f.baseline) ? f.baseline : null,
    files: Array.isArray(f.files) ? f.files.filter(x => isObj(x) && typeof x.path === 'string') : [],
    newer: typeof f.version === 'number' && f.version > FOLDER_VERSION,
  };
}
