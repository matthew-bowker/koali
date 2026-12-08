/**
 * Every change to project data goes through these operations. Each one turns
 * an intent ("rename this code") into field writes on the sync engine, so it
 * lands in this device's journal, merges with teammates' work, and gets one
 * undo record.
 *
 * Validation lives here (not in the UI): codes can't be moved under their own
 * sub-codes, themes only hold codes that exist, the lead alone switches
 * independent coding, and so on. Rejected operations return null.
 */
import { keyOf } from './schema.js';
import { uuid } from '../utils/uuid.js';
import { nextColor } from '../models/codebook.js';
import { nextThemeColor } from '../models/theme.js';

const nowIso = () => new Date().toISOString();

export function createOps(engine, { view, onRecord = () => {} }) {
  const me = () => engine.user;
  const write = (changes, label, meta = {}) => {
    const rec = engine.write(changes, { label, ...meta });
    if (rec && (rec.changes.length || rec.created.length)) onRecord(rec, meta);
    return rec;
  };
  const f = (kind, id, field, value) => ({ key: keyOf(kind, id), field, value });
  const liveCodes = () => view().codebook.codes;
  const codeById = (id) => liveCodes().find(c => c.id === id) || null;
  const isLead = () => { const v = view(); return v.canon(me()) === v.canon(v.project.lead); };
  const independentBlocks = () => { const v = view(); return v.project.independentCoding && !isLead(); };

  function isSelfOrDescendant(ancestorId, id) {
    const byId = new Map(liveCodes().map(c => [c.id, c]));
    const seen = new Set();
    for (let cur = id; cur != null && !seen.has(cur); cur = byId.get(cur)?.parentId) {
      if (cur === ancestorId) return true;
      seen.add(cur);
    }
    return false;
  }
  const nextOrder = () => liveCodes().reduce((m, c) => (typeof c.order === 'number' && c.order > m ? c.order : m), 0) + 1;

  const ops = {
    // ── Codes ──
    createCode({ id = uuid(), name, description = '', color, parentId = null, order } = {}) {
      if (parentId && !codeById(parentId)) parentId = null;
      const changes = [
        { key: keyOf('code', id), create: { created: nowIso(), createdBy: me() } },
        f('code', id, 'name', String(name || 'New Code')),
        f('code', id, 'description', description || ''),
        f('code', id, 'color', color || nextColor(liveCodes())),
        f('code', id, 'parentId', parentId),
        f('code', id, 'order', typeof order === 'number' ? order : nextOrder()),
      ];
      return write(changes, `Create code \u201C${name}\u201D`) ? id : null;
    },
    updateCode(id, changes) {
      if (!codeById(id)) return null;
      const out = [];
      for (const k of ['name', 'description', 'color']) if (k in changes) out.push(f('code', id, k, changes[k]));
      return write(out, 'Edit code');
    },
    moveCode(id, newParentId) {
      if (!codeById(id)) return null;
      if (newParentId != null && (!codeById(newParentId) || isSelfOrDescendant(id, newParentId))) return null;
      return write([f('code', id, 'parentId', newParentId || null)], 'Move code');
    },
    deleteCode(id) {
      if (!codeById(id) || independentBlocks()) return null;
      return write([f('code', id, 'deleted', true)], 'Delete code');
    },
    restoreCode(id) { return independentBlocks() ? null : write([f('code', id, 'deleted', false)], 'Restore code'); },
    /** Merge `sourceId` into `targetId`: its passages show under the target; its sub-codes move. */
    mergeCodes(sourceId, targetId) {
      const src = codeById(sourceId), tgt = codeById(targetId);
      if (!src || !tgt || sourceId === targetId || independentBlocks()) return null;
      const changes = [f('code', sourceId, 'mergedInto', targetId)];
      for (const child of liveCodes().filter(c => c.parentId === sourceId)) {
        const onPath = isSelfOrDescendant(child.id, targetId);
        changes.push(f('code', child.id, 'parentId', onPath ? src.parentId || null : targetId));
      }
      return write(changes, `Merge \u201C${src.name}\u201D into \u201C${tgt.name}\u201D`);
    },

    // ── Coded passages ──
    addSegment({ sourceId, codeId, start, end, speaker = null, selectionId = null }) {
      if (!codeById(codeId) || !view().sources.manifest.some(s => s.id === sourceId)) return null;
      const id = uuid();
      return write([{ key: keyOf('seg', id), create: { sourceId, codeId, start, end, speaker, selectionId, created: nowIso(), createdBy: me() } }], 'Code passage') ? id : null;
    },
    removeSegment(id) { return write([f('seg', id, 'deleted', true)], 'Remove code from passage'); },
    restoreSegment(id) { return write([f('seg', id, 'deleted', false)], 'Restore passage'); },
    markChecked(id, checked = true) { return write([f('seg', id, 'checked', !!checked)], 'Mark passage as checked'); },

    // ── Notes ──
    createNote({ title, type = 'analytic', content = '', linkedTo = null, tags = [], linkedNotes = [] } = {}) {
      const id = uuid();
      const changes = [
        { key: keyOf('note', id), create: { created: nowIso(), createdBy: me() } },
        f('note', id, 'title', title || 'Untitled Note'),
        f('note', id, 'type', type),
        f('note', id, 'content', content),
        f('note', id, 'linkedTo', linkedTo),
        ...[...new Set(tags)].map(t => f('note', id, `t.${t}`, true)),
        ...[...new Set(linkedNotes)].filter(n => n !== id).map(n => f('note', id, `l.${n}`, true)),
      ];
      return write(changes, `Create note \u201C${title}\u201D`) ? id : null;
    },
    /** Only the fields given are written, so a teammate's edit to another field survives. */
    updateNote(id, changes) {
      const cur = view().notes.items[id];
      if (!cur) return null;
      const out = [];
      for (const k of ['title', 'type', 'content', 'linkedTo']) if (k in changes) out.push(f('note', id, k, changes[k]));
      if ('tags' in changes) {
        const next = new Set(changes.tags);
        for (const t of next) if (!cur.tags.includes(t)) out.push(f('note', id, `t.${t}`, true));
        for (const t of cur.tags) if (!next.has(t)) out.push(f('note', id, `t.${t}`, false));
      }
      if ('linkedNotes' in changes) {
        const next = new Set(changes.linkedNotes.filter(n => n !== id));
        for (const n of next) if (!cur.linkedNotes.includes(n)) out.push(f('note', id, `l.${n}`, true));
        for (const n of cur.linkedNotes) if (!next.has(n)) out.push(f('note', id, `l.${n}`, false));
      }
      return write(out, 'Edit note');
    },
    deleteNote(id) { return write([f('note', id, 'deleted', true)], 'Delete note'); },
    restoreNote(id) { return write([f('note', id, 'deleted', false)], 'Restore note'); },

    // ── Themes ──
    createTheme({ name, description = '', color, codeIds = [] } = {}) {
      const id = uuid();
      color = color || nextThemeColor(view().themes.themes);
      const valid = codeIds.filter(c => codeById(c));
      const rec = write([
        { key: keyOf('theme', id), create: { created: nowIso(), createdBy: me() } },
        f('theme', id, 'name', name || 'New Theme'),
        f('theme', id, 'description', description),
        f('theme', id, 'color', color),
        ...[...new Set(valid)].map(c => f('theme', id, `m.${c}`, true)),
      ], `Create theme \u201C${name}\u201D`);
      return rec ? id : null;
    },
    updateTheme(id, changes) {
      const cur = view().themes.themes.find(t => t.id === id);
      if (!cur) return null;
      const out = [];
      for (const k of ['name', 'description', 'color']) if (k in changes) out.push(f('theme', id, k, changes[k]));
      if ('codeIds' in changes) {
        const next = new Set(changes.codeIds.filter(c => codeById(c)));
        for (const c of next) if (!cur.codeIds.includes(c)) out.push(f('theme', id, `m.${c}`, true));
        const v = view();
        const members = engine.store.prefixed(keyOf('theme', id), 'm.').filter(([, r]) => r.v === true).map(([c]) => c);
        for (const c of members) { const r = v.resolveCode ? v.resolveCode(c) : c; if (!r || !next.has(r)) out.push(f('theme', id, `m.${c}`, false)); }
      }
      return write(out, 'Edit theme');
    },
    addCodesToTheme(id, codeIds) {
      const valid = codeIds.filter(c => codeById(c));
      if (!valid.length) return null;
      return write(valid.map(c => f('theme', id, `m.${c}`, true)), 'Add code to theme');
    },
    removeCodesFromTheme(id, codeIds) {
      // A theme can hold a code through codes later merged into it: clear those too.
      const v = view();
      const gone = new Set(codeIds);
      const members = engine.store.prefixed(keyOf('theme', id), 'm.').filter(([, r]) => r.v === true).map(([c]) => c);
      const out = new Set(codeIds);
      for (const c of members) if (gone.has(v.resolveCode ? v.resolveCode(c) : c)) out.add(c);
      return write([...out].map(c => f('theme', id, `m.${c}`, false)), 'Remove code from theme');
    },
    deleteTheme(id) { return write([f('theme', id, 'deleted', true)], 'Delete theme'); },
    restoreTheme(id) { return write([f('theme', id, 'deleted', false)], 'Restore theme'); },

    // ── Documents and groups ──
    /** `info`: what's fixed at import (type, files, sha, sizes…); the text file must already be written. */
    createSource({ id = uuid(), title, description = '', attributes = {}, info }) {
      const rec = write([
        { key: keyOf('source', id), create: { imported: nowIso(), importedBy: me(), ...info } },
        f('source', id, 'title', title),
        f('source', id, 'description', description),
        ...Object.entries(attributes).map(([k, v]) => f('source', id, `a.${k}`, v == null ? null : String(v))),
      ], `Add document \u201C${title}\u201D`);
      return rec ? id : null;
    },
    updateSource(id, { title, description, attributes } = {}) {
      const cur = view().sources.manifest.find(s => s.id === id);
      if (!cur) return null;
      const out = [];
      if (title !== undefined) out.push(f('source', id, 'title', title));
      if (description !== undefined) out.push(f('source', id, 'description', description));
      if (attributes) {
        for (const [k, v] of Object.entries(attributes)) out.push(f('source', id, `a.${k}`, v == null ? null : String(v)));
        for (const k of Object.keys(cur.attributes || {})) if (!Object.hasOwn(attributes, k)) out.push(f('source', id, `a.${k}`, null));
      }
      return write(out, 'Edit document');
    },
    deleteSource(id) { return write([f('source', id, 'deleted', true)], 'Remove document'); },
    restoreSource(id) { return write([f('source', id, 'deleted', false)], 'Restore document'); },
    createGroup({ name, sourceIds = [] }) {
      const id = uuid();
      return write([{ key: keyOf('group', id), create: { created: nowIso(), createdBy: me() } }, f('group', id, 'name', name || 'Group'), ...sourceIds.map(s => f('group', id, `m.${s}`, true))], `Create group \u201C${name}\u201D`) ? id : null;
    },
    renameGroup(id, name) { return write([f('group', id, 'name', name)], 'Rename group'); },
    addToGroup(id, sourceId) { return write([f('group', id, `m.${sourceId}`, true)], 'Add to group'); },
    removeFromGroup(id, sourceId) { return write([f('group', id, `m.${sourceId}`, false)], 'Remove from group'); },
    deleteGroup(id) { return write([f('group', id, 'deleted', true)], 'Delete group'); },

    // ── Saved queries ──
    saveQuery({ name, query }) {
      const id = uuid();
      return write([{ key: keyOf('query', id), create: { created: nowIso(), createdBy: me() } }, f('query', id, 'name', name || 'Query'), f('query', id, 'def', query || {})], `Save query \u201C${name}\u201D`) ? id : null;
    },
    renameQuery(id, name) { return write([f('query', id, 'name', name)], 'Rename query'); },
    deleteQuery(id) { return write([f('query', id, 'deleted', true)], 'Delete query'); },

    // ── Project, coders, lead ──
    setProjectInfo({ name, description, settings } = {}) {
      const out = [];
      if (name !== undefined) out.push(f('project', 'project', 'name', name));
      if (description !== undefined) out.push(f('project', 'project', 'description', description));
      if (settings !== undefined) out.push(f('project', 'project', 'settings', settings));
      return write(out, 'Edit project details');
    },
    setUserName(userId, name) { return write([f('user', userId, 'name', String(name || '').trim() || null)], 'Name a coder'); },
    setUserColor(userId, color) { return write([f('user', userId, 'color', color)], 'Coder colour'); },
    /** Record that `userId` is the same person as `otherId` (null to undo). */
    setSameAs(userId, otherId) {
      if (otherId === userId) return null;
      return write([f('user', userId, 'sameAs', otherId || null)], 'Join coders');
    },
    takeLead() { return write([f('project', 'project', 'lead', me())], 'Become the lead'); },
    setIndependentCoding(on) {
      if (!isLead()) return null;
      return write([f('project', 'project', 'independentCoding', !!on)], on ? 'Turn on independent coding' : 'Turn off independent coding');
    },

    /** "Use this version" / "Restore" in Recent changes: set one of a short list of fields back. */
    useVersion(key, field, value) {
      const ALLOWED = new Set(['title', 'content', 'name', 'description', 'color', 'deleted']);
      if (!ALLOWED.has(field)) return null;
      if (key.startsWith('code:') && field === 'deleted' && independentBlocks()) return null; // only the lead, while coding independently
      return write([{ key, field, value }], field === 'deleted' ? 'Restore' : 'Use another version');
    },
    /** Codebook import: the merge result's new codes and themes, and new theme members, as one change. */
    importCodebook(merged) {
      const curCodes = new Set(liveCodes().map(c => c.id));
      const curThemes = new Map(view().themes.themes.map(t => [t.id, t]));
      const changes = [];
      let order = nextOrder();
      for (const c of merged.codes) {
        if (curCodes.has(c.id) || c.deleted) continue;
        changes.push(
          { key: keyOf('code', c.id), create: { created: c.created || nowIso(), createdBy: me() } },
          f('code', c.id, 'name', c.name), f('code', c.id, 'description', c.description || ''),
          f('code', c.id, 'color', c.color), f('code', c.id, 'parentId', c.parentId || null), f('code', c.id, 'order', order++),
        );
      }
      for (const t of merged.themes) {
        if (t.deleted) continue;
        const cur = curThemes.get(t.id);
        if (!cur) {
          changes.push({ key: keyOf('theme', t.id), create: { created: nowIso(), createdBy: me() } }, f('theme', t.id, 'name', t.name), f('theme', t.id, 'description', t.description || ''), f('theme', t.id, 'color', t.color));
          for (const c of t.codeIds) changes.push(f('theme', t.id, `m.${c}`, true));
        } else {
          for (const c of t.codeIds) if (!cur.codeIds.includes(c)) changes.push(f('theme', t.id, `m.${c}`, true));
        }
      }
      return changes.length ? write(changes, 'Import codebook') : null;
    },
  };
  return ops;
}
