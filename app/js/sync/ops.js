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
import { keyOf, splitKey } from './schema.js';
import { breakCycles } from './projection.js';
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
  /**
   * Two people can nest themes inside each other at once; the loop is broken
   * by hiding its newest link. That link is still stored, so a change that
   * breaks the loop (a new parent, a deletion) would bring it back and quietly
   * re-nest a theme. Work out from what's stored (the screen can lag behind
   * while a dialog is open) which hidden links `wanted` would bring back, so
   * they can be cleared first.
   * @param wanted  theme id → its new parent id (null: top level)
   * @returns theme ids whose stored parent should be cleared
   */
  function revivedParents(wanted, { deleting = new Set(), created = new Set() } = {}) {
    const store = engine.store;
    const live = new Set(created);
    for (const key of store.keys('theme')) {
      const e = store.get(key);
      const id = splitKey(key).id;
      if (!e || deleting.has(id) || store.value(key, 'deleted') || !e.fields.has('name')) continue;
      live.add(id);
    }
    const stored = new Map();
    for (const id of live) {
      const r = store.field(keyOf('theme', id), 'parentId');
      if (r && typeof r.v === 'string' && r.v !== id && live.has(r.v)) stored.set(id, { to: r.v, h: r.h || '' });
    }
    const shown = new Map(stored);
    breakCycles(shown);
    const hidden = [...stored.keys()].filter(id => !shown.has(id) && !wanted.has(id));
    if (!hidden.length) return [];
    const after = new Map(stored);
    for (const [id, p] of wanted) {
      if (p && p !== id && live.has(p)) after.set(id, { to: p, h: '\uffff' }); // newest of all
      else after.delete(id);
    }
    breakCycles(after);
    return hidden.filter(id => after.has(id));
  }
  /** Clear revived links in a record of their own, before the change and outside undo (undo must not bring them back). */
  function clearRevived(ids) {
    if (ids.length) write(ids.map(id => f('theme', id, 'parentId', null)), 'Keep subthemes as they are shown', { noUndo: true });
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
    createTheme({ name, description = '', color, codeIds = [], parentId = null } = {}) {
      const id = uuid();
      color = color || nextThemeColor(view().themes.themes);
      const valid = codeIds.filter(c => codeById(c));
      const parent = parentId && view().themes.themes.some(t => t.id === parentId) ? parentId : null;
      const rec = write([
        { key: keyOf('theme', id), create: { created: nowIso(), createdBy: me() } },
        f('theme', id, 'name', name || 'New Theme'),
        f('theme', id, 'description', description),
        f('theme', id, 'color', color),
        ...(parent ? [f('theme', id, 'parentId', parent)] : []),
        ...[...new Set(valid)].map(c => f('theme', id, `m.${c}`, true)),
      ], `Create theme \u201C${name}\u201D`);
      return rec ? id : null;
    },
    updateTheme(id, changes) {
      const cur = view().themes.themes.find(t => t.id === id);
      if (!cur) return null;
      const out = [];
      let revived = [];
      for (const k of ['name', 'description', 'color']) if (k in changes) out.push(f('theme', id, k, changes[k]));
      if ('parentId' in changes && (changes.parentId || null) !== (cur.parentId || null)) {
        // Refuse a parent that's missing or inside this theme (a loop).
        const themes = view().themes.themes;
        const p = changes.parentId || null;
        let ok = !p || themes.some(t => t.id === p);
        for (let x = p, n = 0; ok && x && n < 1000; x = themes.find(t => t.id === x)?.parentId, n++) if (x === id) ok = false;
        if (ok) { out.push(f('theme', id, 'parentId', p)); revived = revivedParents(new Map([[id, p]])); }
      }
      if ('codeIds' in changes) {
        const next = new Set(changes.codeIds.filter(c => codeById(c)));
        for (const c of next) if (!cur.codeIds.includes(c)) out.push(f('theme', id, `m.${c}`, true));
        const v = view();
        const members = engine.store.prefixed(keyOf('theme', id), 'm.').filter(([, r]) => r.v === true).map(([c]) => c);
        for (const c of members) { const r = v.resolveCode ? v.resolveCode(c) : c; if (!r || !next.has(r)) out.push(f('theme', id, `m.${c}`, false)); }
      }
      if (out.length) clearRevived(revived);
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
    /**
     * Delete a theme. Its subthemes are deleted too (withSubthemes) or move up
     * a level, into its parent (or to the top level); either way it's written
     * out, so every version of Koali agrees and undo brings it all back. Kept
     * subthemes stay where they are on the map: `moves` (from the map, which
     * knows where everything is shown) or worked out from the stored places.
     */
    deleteTheme(id, { withSubthemes = false, moves = null } = {}) {
      const v = view();
      const themes = v.themes.themes;
      const t = themes.find(x => x.id === id);
      if (!t) return write([f('theme', id, 'deleted', true)], 'Delete theme'); // already gone here: still record it
      const family = [];
      const stack = [id];
      while (stack.length) { const cur = stack.pop(); if (family.includes(cur)) continue; family.push(cur); stack.push(...(themes.find(x => x.id === cur)?.childIds || [])); }
      if (!moves) {
        // A kept subtheme's place was relative to this theme; this theme's is relative to the new frame.
        moves = [];
        const map = v.themeMap || {};
        const placed = (tid, frame) => {
          for (const src of [map.themes, map.autoThemes]) {
            const p = src?.[tid];
            if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.f || '') === frame) return p;
          }
          return null;
        };
        const frame = t.parentId ? `t:${t.parentId}` : '';
        const here = placed(id, frame);
        for (const c of withSubthemes ? [] : t.childIds || []) {
          const there = placed(c, `t:${id}`);
          if (!here || !there) continue;
          // Saved as a chosen place (part of this deliberate change): an older place in the new frame mustn't win.
          const pos = { x: here.x + there.x, y: here.y + there.y };
          if (frame) pos.f = frame;
          moves.push({ kind: 'theme', id: c, pos });
        }
      }
      const r = ops.editMap({
        deletes: withSubthemes ? family : [id],
        // Kept subthemes move up a level (to its parent, or the top level).
        parents: withSubthemes ? [] : (t.childIds || []).map(c => ({ themeId: c, parentId: t.parentId || null })),
        moves,
        label: `Delete theme \u201C${t.name}\u201D${withSubthemes && family.length > 1 ? ` and its subthemes` : ''}`,
      });
      return r?.rec || null;
    },
    restoreTheme(id) { return write([f('theme', id, 'deleted', false)], 'Restore theme'); },
    /** Make a theme a subtheme of another (null: top level). Refused if it would go inside itself. */
    setThemeParent(id, parentId) {
      const r = ops.editMap({ parents: [{ themeId: id, parentId: parentId || null }], label: parentId ? 'Make subtheme' : 'Move theme to top level' });
      return r && !r.dropped.length ? r.rec : null;
    },

    /**
     * Every change made on the Themagic map, as one undo step: positions
     * (moves), codes tied to or untied from themes, subtheme parents, new
     * themes, deleted themes. Checked against what's here now (a teammate may
     * have deleted something a moment ago): parts that can't apply are left out
     * and reported in `dropped`, never written.
     * @returns { rec, dropped: [{ kind, id, reason }] } or null when read-only
     */
    editMap({ moves = [], ties = [], unties = [], parents = [], creates = [], deletes = [], label = 'Arrange the map', noUndo = false } = {}) {
      const v = view();
      const dropped = [];
      const changes = [];
      const themeList = v.themes.themes;
      const deleting = new Set(deletes.filter(id => themeList.some(t => t.id === id)));
      const created = new Set();
      for (const c of creates) {
        if (!c?.id || themeList.some(t => t.id === c.id)) { dropped.push({ kind: 'theme', id: c?.id, reason: 'exists' }); continue; }
        created.add(c.id);
        changes.push(
          { key: keyOf('theme', c.id), create: { created: nowIso(), createdBy: me() } },
          f('theme', c.id, 'name', String(c.name || 'New Theme')),
          f('theme', c.id, 'description', c.description || ''),
          f('theme', c.id, 'color', c.color || nextThemeColor(themeList)),
        );
      }
      const liveTheme = (id) => created.has(id) || (themeList.some(t => t.id === id) && !deleting.has(id));
      // Parents: start from what's here, apply each change in turn, refuse loops.
      const parentOf = new Map(themeList.map(t => [t.id, t.parentId || null]));
      for (const c of creates) if (created.has(c.id)) parentOf.set(c.id, null);
      const wantParents = [...parents, ...creates.filter(c => created.has(c.id) && c.parentId).map(c => ({ themeId: c.id, parentId: c.parentId }))];
      const parentChanges = new Map();
      for (const pc of wantParents) {
        const p = pc.parentId || null;
        if (!liveTheme(pc.themeId) || (p && !liveTheme(p))) { dropped.push({ kind: 'parent', id: pc.themeId, reason: 'gone' }); continue; }
        let loop = false;
        for (let cur = p, n = 0; cur && n < 1000; cur = parentOf.get(cur), n++) if (cur === pc.themeId) { loop = true; break; }
        if (loop) { dropped.push({ kind: 'parent', id: pc.themeId, reason: 'loop' }); continue; }
        parentOf.set(pc.themeId, p);
        parentChanges.set(pc.themeId, p);
        changes.push(f('theme', pc.themeId, 'parentId', p));
      }
      for (const t of ties) {
        if (!liveTheme(t.themeId) || !codeById(t.codeId)) { dropped.push({ kind: 'tie', id: t.codeId, themeId: t.themeId, reason: 'gone' }); continue; }
        changes.push(f('theme', t.themeId, `m.${t.codeId}`, true));
      }
      for (const u of unties) {
        if (!themeList.some(t => t.id === u.themeId)) continue; // gone already: nothing to untie
        const key = keyOf('theme', u.themeId);
        const raw = engine.store.prefixed(key, 'm.').filter(([, r]) => r.v === true).map(([c]) => c);
        const out = new Set([u.codeId]);
        for (const c of raw) if ((v.resolveCode ? v.resolveCode(c) : c) === u.codeId) out.add(c);
        for (const c of out) changes.push(f('theme', u.themeId, `m.${c}`, false));
      }
      for (const m of moves) {
        const live = m.kind === 'theme' ? liveTheme(m.id) : m.kind === 'code' ? !!codeById(m.id) : false;
        if (!live) { dropped.push({ kind: m.kind, id: m.id, reason: 'gone' }); continue; }
        let pos = null;
        if (m.pos) {
          const x = Number(m.pos.x), y = Number(m.pos.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) { dropped.push({ kind: m.kind, id: m.id, reason: 'bad' }); continue; }
          const clamp = (n) => Math.max(-1e6, Math.min(1e6, Math.round(n)));
          pos = { x: clamp(x), y: clamp(y) };
          if (typeof m.pos.f === 'string' && m.pos.f) pos.f = m.pos.f.slice(0, 64);
          // A nudge names the place it moves (see the projection); only automatic placements can.
          if (m.auto && typeof m.pos.over === 'string' && m.pos.over && m.pos.over.length <= 128) pos.over = m.pos.over;
        }
        // `auto`: Koali's own placement (housekeeping), kept apart so it never beats a place someone chose.
        changes.push(f(m.kind, m.id, m.auto ? 'apos' : 'pos', pos));
      }
      for (const id of deleting) changes.push(f('theme', id, 'deleted', true));
      if (!changes.length) return { rec: null, dropped };
      if (parentChanges.size || deleting.size) clearRevived(revivedParents(parentChanges, { deleting, created }));
      const rec = write(changes, label, { noUndo });
      return rec ? { rec, dropped } : null;
    },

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
          const parentKnown = t.parentId && t.parentId !== t.id && (curThemes.has(t.parentId) || merged.themes.some(x => x.id === t.parentId && !x.deleted));
          if (parentKnown) changes.push(f('theme', t.id, 'parentId', t.parentId));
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
