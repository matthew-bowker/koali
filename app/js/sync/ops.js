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

export function createOps(engine, { view, onRecord = () => {}, onSettle = () => {} }) {
  const me = () => engine.user;
  const write = (changes, label, meta = {}) => {
    guardLoops(changes);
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
   * Subtheme loops. Two people can nest themes inside each other at once; the
   * projection breaks the loop by hiding its newest link. That link is still
   * stored, so anything that later breaks the loop (a new parent, a deletion,
   * an undo, a restore) would bring it back and quietly re-nest a theme the
   * other way up. Before any such write, every hidden link it would bring back,
   * and every hidden link of a theme it deletes (undo or restore brings the
   * theme back), is switched off: `parentOff` = the clock of that `parentId`,
   * written in a record of its own, outside undo. It only holds while that
   * link is unchanged, so a teammate re-nesting the theme meanwhile still wins.
   * Worked out from what's stored, not the view (which lags while a dialog is open).
   */
  function guardLoops(changes) {
    const wanted = new Map(), deleting = new Set(), restoring = new Set(), created = new Set();
    for (const c of changes) {
      if (typeof c.key !== 'string' || !c.key.startsWith('theme:')) continue;
      const id = c.key.slice(6);
      if (c.create) created.add(id);
      else if (c.field === 'parentId') wanted.set(id, typeof c.value === 'string' ? c.value : null);
      else if (c.field === 'deleted') (c.value ? deleting : restoring).add(id);
    }
    if (!wanted.size && !deleting.size && !restoring.size) return;
    const store = engine.store;
    const liveNow = new Set();
    for (const key of store.keys('theme')) {
      const e = store.get(key);
      if (e && !store.value(key, 'deleted') && e.fields.has('name')) liveNow.add(splitKey(key).id);
    }
    const graph = (live) => {
      const m = new Map();
      for (const id of live) { const e = parentEdge(id); if (e && live.has(e.to)) m.set(id, e); }
      return m;
    };
    const now = graph(liveNow);
    const shown = new Map(now);
    breakCycles(shown);
    const hidden = [...now.keys()].filter(id => !shown.has(id) && !wanted.has(id));
    if (!hidden.length) return;
    const liveAfter = new Set([...liveNow, ...restoring, ...created]);
    for (const id of deleting) liveAfter.delete(id);
    const after = graph(liveAfter);
    for (const [id, p] of wanted) {
      if (p && p !== id && liveAfter.has(id) && liveAfter.has(p)) after.set(id, { to: p, h: '\uffff' }); // newest of all
      else after.delete(id);
    }
    breakCycles(after);
    const off = hidden.filter(id => after.has(id) || deleting.has(id));
    if (off.length) engine.write(off.map(id => f('theme', id, 'parentOff', store.field(keyOf('theme', id), 'parentId').h)), { label: 'Keep subthemes as they are shown', noUndo: true });
  }
  /** A theme's stored parent link (unless switched off), as the projection reads it. */
  function parentEdge(id) {
    const key = keyOf('theme', id);
    const r = engine.store.field(key, 'parentId');
    if (!r || typeof r.v !== 'string' || r.v === id) return null;
    if (engine.store.value(key, 'parentOff') === r.h) return null;
    return { to: r.v, h: r.h || '' };
  }
  /**
   * Changes that give a theme a new parent. A switched-off link is first made a
   * plain "no parent" (in `pre`, written outside undo just before the change),
   * so undo comes back to what was shown (top level) rather than switching the
   * hidden link back on, and writing the same parent again isn't skipped.
   */
  function setParentChanges(id, parentId, pre) {
    const key = keyOf('theme', id);
    const off = engine.store.value(key, 'parentOff');
    if (off != null) {
      if (off === engine.store.field(key, 'parentId')?.h) pre.push(f('theme', id, 'parentId', null));
      pre.push(f('theme', id, 'parentOff', null));
    }
    return [f('theme', id, 'parentId', parentId)];
  }
  const writePre = (pre) => { if (pre.length) engine.write(pre, { label: 'Keep subthemes as they are shown', noUndo: true }); };
  /**
   * Where an item is placed, read from the store (the view can lag): the place
   * someone chose, or a nudge standing over it; and Koali's own placement.
   */
  function storedPlace(kind, id) {
    const key = keyOf(kind, id);
    const pr = engine.store.field(key, 'pos'), a = engine.store.value(key, 'apos');
    const ok = (p) => p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y);
    let chosen = ok(pr?.v) ? pr.v : null, nudged = false;
    if (chosen && ok(a) && a.over === pr.h && (a.f || '') === (chosen.f || '')) { chosen = a; nudged = true; }
    return { chosen, auto: ok(a) ? a : null, nudged, over: nudged ? pr.h : null };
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
      const out = [], pre = [];
      for (const k of ['name', 'description', 'color']) if (k in changes) out.push(f('theme', id, k, changes[k]));
      if ('parentId' in changes && (changes.parentId || null) !== (cur.parentId || null)) {
        // Refuse a parent that's missing or inside this theme (a loop).
        const themes = view().themes.themes;
        const p = changes.parentId || null;
        let ok = !p || themes.some(t => t.id === p);
        for (let x = p, n = 0; ok && x && n < 1000; x = themes.find(t => t.id === x)?.parentId, n++) if (x === id) ok = false;
        if (ok) out.push(...setParentChanges(id, p, pre));
      }
      if ('codeIds' in changes) {
        const next = new Set(changes.codeIds.filter(c => codeById(c)));
        for (const c of next) if (!cur.codeIds.includes(c)) out.push(f('theme', id, `m.${c}`, true));
        const v = view();
        const members = engine.store.prefixed(keyOf('theme', id), 'm.').filter(([, r]) => r.v === true).map(([c]) => c);
        for (const c of members) { const r = v.resolveCode ? v.resolveCode(c) : c; if (!r || !next.has(r)) out.push(f('theme', id, `m.${c}`, false)); }
      }
      if (out.length) writePre(pre);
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
        const placed = (tid, frame) => {
          const { chosen, auto } = storedPlace('theme', tid);
          for (const p of [chosen, auto]) if (p && (p.f || '') === frame) return p;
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
    /** Before undo/redo writes: keep subtheme loops broken the way they're shown (see guardLoops). */
    guardLoops,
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
      const changes = [], pre = [];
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
      for (const pc of wantParents) {
        const p = pc.parentId || null;
        if (!liveTheme(pc.themeId) || (p && !liveTheme(p))) { dropped.push({ kind: 'parent', id: pc.themeId, reason: 'gone' }); continue; }
        let loop = false;
        for (let cur = p, n = 0; cur && n < 1000; cur = parentOf.get(cur), n++) if (cur === pc.themeId) { loop = true; break; }
        if (loop) { dropped.push({ kind: 'parent', id: pc.themeId, reason: 'loop' }); continue; }
        parentOf.set(pc.themeId, p);
        changes.push(...(created.has(pc.themeId) ? [f('theme', pc.themeId, 'parentId', p)] : setParentChanges(pc.themeId, p, pre)));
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
      // A chosen place written over a standing nudge: first make the nudged place (what's shown) the chosen
      // one, outside undo, so undo comes back to it and a place equal to the old one isn't skipped as unchanged.
      // That write belongs with the step that made the nudge (onSettle), so undoing that step puts the chip back.
      const settled = [], overOf = new Map();
      for (const c of changes) {
        if (c.field !== 'pos' || !(c.key.startsWith('code:') || c.key.startsWith('theme:'))) continue;
        const { chosen, nudged, over } = storedPlace(c.key.startsWith('code:') ? 'code' : 'theme', c.key.slice(c.key.indexOf(':') + 1));
        if (!nudged) continue;
        settled.push({ key: c.key, field: 'pos', value: chosen.f ? { x: chosen.x, y: chosen.y, f: chosen.f } : { x: chosen.x, y: chosen.y } });
        overOf.set(c.key, over);
      }
      writePre(pre);
      if (settled.length) { const srec = engine.write(settled, { label: 'Keep nudged places', noUndo: true }); if (srec) onSettle(srec, overOf); }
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
