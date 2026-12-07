/**
 * One open project on this device: the sync engine, file I/O, the merged view
 * applied to the app's state, timers, and the one-writer-per-device lock.
 *
 *  - Your changes (ops) apply at once.
 *  - Teammates' changes are checked for every 3 s (15 s in a background tab)
 *    and applied when you aren't in the middle of something: a text selection,
 *    a drag, an open menu or dialog.
 *  - Your journal is saved every 5 s while there are changes, when the tab is
 *    hidden, and on Ctrl+S; leaving with unsaved changes asks first.
 *  - Only one tab per device writes; a second tab is read-only until the
 *    first closes.
 */
import { createEngine } from './engine.js';
import { createJournalIO } from './journal-io.js';
import { createProjector } from './projection.js';
import { createOps } from './ops.js';
import { createHistory } from './undo.js';
import { parseJournal } from './schema.js';
import { readPath, readText, getDir, sha256 } from './fs.js';
import { deviceId, userFor, namespace, rememberIdentity } from './identity.js';
import { splitKey } from './schema.js';
import { saveMirror, loadMirror, sameFolder } from './mirror.js';
import { uuid } from '../utils/uuid.js';

const FLUSH_MS = 5000, POLL_VISIBLE_MS = 3000, POLL_HIDDEN_MS = 15000, HEARTBEAT_MS = 30000;

export async function openSession({ root, state, format, user, confirmRestore = async () => false, onEvent = () => {} }) {
  const projectId = format.projectId;
  const device = deviceId();
  const engine = createEngine({ projectId, device, user: userFor(projectId, user), writer: uuid() });
  const events = [];
  const io = createJournalIO({ root, engine, onEvent: (e) => { events.push(e); onEvent(e); } });
  await io.readBaselines();
  await io.openOwn();
  await io.poll({ full: true });

  // Your own work saved in this browser but missing from the folder (a cloud mishap)?
  const mirror = await loadMirror(projectId, engine.device);
  if (mirror && await sameFolder(mirror, root)) {
    const folderHead = await readPath(root, `koali/coders/${engine.device}/head.json`).catch(() => null);
    const folderSeq = folderHead ? (parseJournal(folderHead.text).journal?.seq ?? 0) : -1;
    const m = parseJournal(mirror.text);
    if (m.ok && m.journal.seq > folderSeq && await confirmRestore({ savedAt: mirror.savedAt })) {
      engine.adoptOwn(m.journal);
      engine.journal.markDirty();
    }
  }

  // ── View ──
  const projector = createProjector();
  const texts = new Map();
  const textProblems = new Map(); // sourceId \u2192 'mismatch' | 'missing'
  let view = null;
  const project = () => (view = projector.project(engine.store, { texts, me: engine.user, coderFilter: state.get('ui.coderFilter') || 'all' }));
  const usedByOthers = (key) => {
    const v = view || project();
    const me = v.canon(engine.user);
    const [kind, id] = key.split(':');
    const segs = Object.values(v.codingsAll).flatMap(c => c.segments);
    if (kind === 'code') return segs.some(s => s.codeId === id && s.createdBy !== me) || v.codebook.codes.some(c => c.parentId === id && c.createdBy !== me);
    if (kind === 'source') return (v.codingsAll[id]?.segments || []).some(s => s.createdBy !== me);
    return false;
  };
  const history = createHistory(engine, { usedByOthers });
  const ops = createOps(engine, { view: () => view || project(), onRecord: (rec, meta) => { if (!meta.history) history.push(rec); } });

  let last = {};
  function applyToState() {
    const v = view || project();
    state.batch(() => {
      const projectState = { ...v.project, projectId, koaliVersion: '2.0', created: v.project.created || format.created };
      if (v.project !== last.project) state.set('project', projectState);
      if (v.codebook.codes !== last.codes) state.set('codebook', v.codebook);
      if (v.sources.manifest !== last.manifest || v.sources.groups !== last.groups) {
        state.set('sources', { ...v.sources, activeSourceId: state.get('sources.activeSourceId') ?? null });
      }
      // Notes before passages: a passage's note marker needs its note to be there.
      if (v.notes.manifest !== last.notesManifest || v.notes.items !== last.notesItems) state.set('notes', v.notes);
      const ids = Object.keys(v.codings);
      const prevIds = last.codings ? Object.keys(last.codings) : null;
      if (!prevIds || ids.length !== prevIds.length || ids.some(id => !last.codings[id])) state.set('codings', v.codings);
      else for (const id of ids) if (v.codings[id] !== last.codings[id]) state.set(`codings.${id}`, v.codings[id]);
      if (v.themes.themes !== last.themes) state.set('themes', v.themes);
      if (v.queries.saved !== last.queries) state.set('queries', v.queries);
      if (v.review !== last.review) state.set('review', v.review);
      if (v.coders !== last.coders) state.set('coders', v.coders);
    });
    last = {
      project: v.project, codes: v.codebook.codes, manifest: v.sources.manifest, groups: v.sources.groups,
      codings: v.codings, notesManifest: v.notes.manifest, notesItems: v.notes.items, themes: v.themes.themes,
      queries: v.queries.saved, review: v.review, coders: v.coders,
    };
  }

  // ── Teammates' changes wait while you're busy ──
  let pendingRemote = false;
  let dragging = false;
  const busy = () => {
    if (typeof document === 'undefined') return false;
    if (dragging) return true;
    if (!document.getElementById('modal-overlay')?.classList.contains('hidden')) return true;
    if (!document.getElementById('context-menu')?.classList.contains('hidden')) return true;
    if (document.querySelector('.segment-popover')) return true;
    if (state.get('ui.selectedText')) return true;
    const sel = window.getSelection?.();
    if (sel && !sel.isCollapsed && document.getElementById('document-viewer')?.contains(sel.anchorNode)) return true;
    return false;
  };
  function applyRemoteWhenFree() {
    if (!pendingRemote || busy()) return;
    pendingRemote = false;
    project();
    applyToState();
    loadMissingTexts();
  }
  engine.onChange((ev) => {
    if (ev.local) { project(); applyToState(); loadMissingTexts(); setStatus(); }
    else if (ev.remote) { pendingRemote = true; applyRemoteWhenFree(); }
    else if ('readOnly' in ev) setStatus();
  });

  // ── Document texts ──
  const loading = new Set();
  async function loadText(source) {
    if (texts.has(source.id) || loading.has(source.id)) return;
    loading.add(source.id);
    try {
      const dir = await getDir(root, 'sources');
      const r = dir ? await readText(dir, source.textFile) : null;
      if (!r) { textProblems.set(source.id, 'missing'); return; }
      if (source.textSha && (await sha256(r.text)) !== source.textSha) textProblems.set(source.id, 'mismatch');
      else textProblems.delete(source.id);
      texts.set(source.id, r.text);
    } catch {
      textProblems.set(source.id, 'missing');
    } finally {
      loading.delete(source.id);
    }
  }
  let textsTimer = null;
  function loadMissingTexts() {
    const v = view || project();
    const todo = v.sources.manifest.filter(s => !texts.has(s.id) && !loading.has(s.id));
    if (!todo.length) return Promise.resolve();
    return Promise.all(todo.map(loadText)).then(() => {
      clearTimeout(textsTimer);
      textsTimer = setTimeout(() => { project(); applyToState(); }, 0);
    });
  }

  // ── Status ──
  function setStatus(extra = {}) {
    const here = io.here();
    state.set('ui.sync', {
      readOnly: engine.readOnly,
      dirty: engine.journal.dirty,
      lastPoll: io.status.lastPoll, lastFlush: io.status.lastFlush,
      unreadable: io.status.unreadable.size, torn: io.status.torn.size,
      here, missingTexts: [...textProblems].filter(([, p]) => p === 'missing').map(([id]) => id),
      mismatch: [...textProblems].filter(([, p]) => p === 'mismatch').map(([id]) => id),
      ...extra,
    }, { trackDirty: false });
  }

  // ── Saving ──
  let flushing = null;
  async function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      try {
        const wrote = await io.flush();
        if (wrote) {
          const head = await readPath(root, `koali/coders/${engine.device}/head.json`).catch(() => null);
          if (head) saveMirror(projectId, engine.device, root, head.text, engine.journal.seq);
        }
        setStatus({ error: null });
        return wrote;
      } catch (e) {
        console.error('Saving failed:', e);
        setStatus({ error: e.message || String(e) });
        return false;
      } finally { flushing = null; }
    })();
    return flushing;
  }

  async function poll(opts) {
    try { await io.poll(opts); } catch (e) { console.warn('Checking for changes failed:', e); }
    setStatus();
  }

  // ── One writer per device ──
  let closed = false;
  let releaseLock = null;
  async function takeLock() {
    if (typeof navigator === 'undefined' || !navigator.locks?.request) return;
    const name = `koali:${namespace()}${projectId}:${engine.device}`;
    const got = await new Promise((resolve) => {
      navigator.locks.request(name, { ifAvailable: true }, (lock) => {
        if (!lock) { resolve(false); return undefined; }
        resolve(true);
        return new Promise((release) => { releaseLock = release; });
      }).catch(() => resolve(true));
    });
    if (got) return;
    engine.setReadOnly('other-tab');
    navigator.locks.request(name, async () => {
      if (closed) return;
      // The other tab closed: pick up everything it saved before we write.
      await io.openOwn();
      await io.poll({ full: true });
      engine.setReadOnly(null);
      return new Promise((release) => { releaseLock = release; });
    });
  }
  await takeLock();

  // ── Timers and page events ──
  const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
  let pollTimer;
  const schedulePoll = () => { pollTimer = setTimeout(async () => { if (closed) return; await poll(); schedulePoll(); }, visible() ? POLL_VISIBLE_MS : POLL_HIDDEN_MS); };
  const flushTimer = setInterval(() => { if (engine.journal.dirty) flush(); }, FLUSH_MS);
  const myName = () => state.get('coders')?.find(c => c.id === engine.user)?.name || user?.displayName || null;
  const heartbeatTimer = setInterval(() => { if (!engine.readOnly) io.heartbeat(myName()).catch(() => {}); }, HEARTBEAT_MS);
  const freeTimer = setInterval(applyRemoteWhenFree, 1000);
  const onVisibility = () => { if (!visible()) flush(); };
  const onBeforeUnload = (e) => { if (engine.journal.dirty) { flush(); e.preventDefault(); e.returnValue = ''; } };
  const onDragStart = () => { dragging = true; };
  const onDragEnd = () => { dragging = false; setTimeout(applyRemoteWhenFree, 0); };
  const onFree = () => setTimeout(applyRemoteWhenFree, 0);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('dragstart', onDragStart, true);
    document.addEventListener('dragend', onDragEnd, true);
    document.addEventListener('drop', onDragEnd, true);
    document.addEventListener('mouseup', onFree, true);
    document.addEventListener('keyup', onFree, true);
  }
  schedulePoll();

  // First view, then texts.
  project();
  applyToState();
  await loadMissingTexts();
  project();
  applyToState();
  setStatus();
  if (!engine.readOnly) io.heartbeat(myName()).catch(() => {});

  return {
    root, engine, io, ops, history, projectId, format, events,
    get view() { return view || project(); },
    get readOnly() { return engine.readOnly; },
    text: (sourceId) => texts.get(sourceId),
    textProblem: (sourceId) => textProblems.get(sourceId) || null,
    /** Use this coder identity in this project on this browser (the "Which of these is you?" choice). */
    setIdentity(userId) {
      rememberIdentity(projectId, userId);
      engine.setUser(userId);
      history.clear();
      project(); applyToState(); setStatus();
    },
    /** Give yourself a name in this project if you don't have one yet (never overwrites a name). */
    ensureMyName(name) {
      const v = view || project();
      if (engine.readOnly || !name || v.project.users.some(u => u.id === engine.user && u.name)) return;
      engine.write([{ key: `user:${engine.user}`, field: 'name', value: name }], { label: 'Your name' });
    },
    /**
     * Values that lost to a teammate's edit made at the same time (they hadn't
     * seen yours, or you theirs), for "Recent changes". Newest first.
     */
    otherVersions() {
      const v = view || project();
      const FIELDS = { note: ['title', 'content'], code: ['name', 'description', 'color'], source: ['title', 'description'], theme: ['name', 'description'], group: ['name'], query: ['name'], project: ['name', 'description'] };
      const out = [];
      for (const [kind, fields] of Object.entries(FIELDS)) {
        const keys = kind === 'project' ? ['project'] : [...engine.store.keys(kind)];
        for (const key of keys) {
          const e = engine.store.get(key);
          if (!e || e.fields.get('deleted')?.v === true) continue;
          for (const field of fields) {
            const rec = e.fields.get(field);
            if (!rec?.alts?.length) continue;
            out.push({ key, kind, id: splitKey(key).id, field, label: labelOf(v, kind, splitKey(key).id, e), current: { v: rec.v, u: v.canon(rec.u), h: rec.h }, others: rec.alts.map(a => ({ v: a.v, u: v.canon(a.u), h: a.h })) });
          }
        }
      }
      return out.sort((a, b) => (a.current.h < b.current.h ? 1 : -1));
    },
    /** Things deleted in the last `days` days, newest first, so they can be restored. */
    recentlyDeleted({ days = 30 } = {}) {
      const v = view || project();
      const since = Date.now() - days * 86400000;
      const out = [];
      for (const kind of ['code', 'note', 'source', 'theme', 'group', 'query']) {
        for (const key of engine.store.keys(kind)) {
          const e = engine.store.get(key);
          const d = e.fields.get('deleted');
          if (d?.v !== true) continue;
          const ms = Number(String(d.h).slice(0, 13));
          if (!(ms >= since)) continue;
          out.push({ key, kind, id: splitKey(key).id, label: labelOf(v, kind, splitKey(key).id, e), by: v.canon(d.u), at: new Date(ms).toISOString() });
        }
      }
      return out.sort((a, b) => b.at.localeCompare(a.at));
    },
    /** Forget a document's text and read it again (after it was repaired). */
    async reloadText(sourceId) {
      texts.delete(sourceId);
      textProblems.delete(sourceId);
      const src = (view || project()).sources.manifest.find(s => s.id === sourceId);
      if (src) await loadText(src);
      project(); applyToState(); setStatus();
      return texts.get(sourceId);
    },
    async loadText(sourceId) {
      const src = (view || project()).sources.manifest.find(s => s.id === sourceId);
      if (src) await loadText(src);
      return texts.get(sourceId);
    },
    /** Passages for exports: everyone's, unless you're coding independently and aren't the lead. */
    exportCodings() { const v = view || project(); return v.project.independentForMe ? v.codings : v.codingsAll; },
    refresh() { project(); applyToState(); },
    flush, poll,
    async close() {
      closed = true;
      clearTimeout(pollTimer); clearInterval(flushTimer); clearInterval(heartbeatTimer); clearInterval(freeTimer); clearTimeout(textsTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('beforeunload', onBeforeUnload);
        document.removeEventListener('dragstart', onDragStart, true);
        document.removeEventListener('dragend', onDragEnd, true);
        document.removeEventListener('drop', onDragEnd, true);
        document.removeEventListener('mouseup', onFree, true);
        document.removeEventListener('keyup', onFree, true);
      }
      await flush();
      releaseLock?.();
    },
  };
}

function labelOf(v, kind, id, e) {
  const f = (name) => e.fields.get(name)?.v;
  if (kind === 'project') return 'the project';
  if (kind === 'note') return `the note \u201C${f('title') || 'Untitled'}\u201D`;
  if (kind === 'code') return `the code \u201C${f('name') || 'Unnamed'}\u201D`;
  if (kind === 'source') return `the document \u201C${f('title') || e.i?.originalName || 'Untitled'}\u201D`;
  if (kind === 'theme') return `the theme \u201C${f('name') || 'Theme'}\u201D`;
  if (kind === 'group') return `the group \u201C${f('name') || 'Group'}\u201D`;
  if (kind === 'query') return `the saved query \u201C${f('name') || 'Query'}\u201D`;
  return kind;
}
