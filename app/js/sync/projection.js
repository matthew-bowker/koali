/**
 * Merged entities → the state shapes Koali's components read:
 *   project, codebook.codes, sources.{manifest,groups}, codings[sourceId].segments,
 *   notes.{manifest,items}, themes.themes (with subthemes), themeMap, queries.saved
 * plus review lists (passages to check / that couldn't be placed) and coders.
 *
 * Rules (see the plan for why):
 *  - a code is hidden if it or an ancestor is deleted; a code merged into
 *    another is retired and its passages show under the live target;
 *  - parent and merge cycles are broken by ignoring the newest edge;
 *  - passages are hidden when their code, document or they themselves are gone;
 *  - a passage's note is the first live note linked to it (by creation clock);
 *  - views: independent coding (non-leads see only their own passages and the
 *    notes on them), then "show coding from".
 *
 * Objects are reused between runs when nothing about them changed, so the
 * caller can skip re-rendering anything that's identical (===).
 */
import { splitKey } from './schema.js';
import { parseHlc } from './hlc.js';

const hlcIso = (h) => { const p = parseHlc(h); return p && p.ms > 0 ? new Date(p.ms).toISOString() : null; };
// The newest change to an entity (its "modified"). Moving it on the map doesn't count.
// Map places and housekeeping don't count as changing something.
const HOUSEKEEPING = new Set(['pos', 'apos', 'parentOff']);
const latest = (e) => { let best = null; for (const [name, r] of e.fields) if (!HOUSEKEEPING.has(name) && (!best || r.h > best.h)) best = r; return best; };
const isPos = (p) => p != null && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y);
const val = (e, name, dflt = undefined) => { const r = e.fields.get(name); return r === undefined || r.v === null || r.v === undefined ? dflt : r.v; };
const fieldH = (e, name) => e.fields.get(name)?.h || '';
const byId = (k) => splitKey(k).id;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createProjector() {
  let prev = { segs: new Map(), notes: new Map(), codings: new Map(), parts: {} };

  function project(store, { texts = new Map(), me = null, coderFilter = 'all' } = {}) {
    let skipped = 0; // entities that couldn't be shown (malformed data from a newer or broken app)
    // ── Users and identity ──
    const users = new Map();
    for (const key of [...store.keys('user')].sort()) {
      const e = store.get(key);
      users.set(byId(key), { id: byId(key), name: val(e, 'name', null), color: val(e, 'color', null), sameAs: val(e, 'sameAs', null) });
    }
    const canonCache = new Map();
    const canon = (id) => {
      if (!id) return id;
      if (canonCache.has(id)) return canonCache.get(id);
      const seen = new Set();
      let cur = id;
      while (users.get(cur)?.sameAs && !seen.has(cur)) { seen.add(cur); cur = users.get(cur).sameAs; }
      const out = seen.has(cur) ? id : cur; // a loop: keep the id itself
      canonCache.set(id, out);
      return out;
    };

    // ── Project ──
    const pe = store.get('project');
    const project = {
      name: pe ? val(pe, 'name', 'Untitled Project') : 'Untitled Project',
      description: pe ? val(pe, 'description', '') : '',
      settings: pe ? val(pe, 'settings', {}) : {},
      lead: pe ? val(pe, 'lead', null) : null,
      independentCoding: pe ? !!val(pe, 'independentCoding', false) : false,
      created: pe?.i?.created || null,
    };
    const meC = canon(me);
    const leadC = canon(project.lead);
    const independentForMe = project.independentCoding && meC !== leadC;

    // ── Codes ──
    const rawCodes = new Map();
    for (const key of store.keys('code')) {
      const e = store.get(key);
      if (!e.fields.has('name') && !e.i) continue; // nothing known yet
      rawCodes.set(byId(key), e);
    }
    // Merge edges, ignoring the newest edge of any cycle.
    const mergeEdge = new Map();
    for (const [id, e] of rawCodes) { const t = val(e, 'mergedInto', null); if (t && t !== id && rawCodes.has(t)) mergeEdge.set(id, { to: t, h: fieldH(e, 'mergedInto') }); }
    breakCycles(mergeEdge);
    // Follow merges to the code a passage or theme now belongs to.
    const resolveMerge = (id) => { const seen = new Set(); let cur = id; while (mergeEdge.has(cur) && !seen.has(cur)) { seen.add(cur); cur = mergeEdge.get(cur).to; } return cur; };
    // Parent edges point at the code the parent now lives on (after merges),
    // so a cycle made through a merge is found and broken like any other.
    const parentEdge = new Map();
    for (const [id, e] of rawCodes) {
      const raw = val(e, 'parentId', null);
      if (!raw || !rawCodes.has(raw)) continue;
      const p = resolveMerge(raw);
      if (p !== id) parentEdge.set(id, { to: p, h: fieldH(e, 'parentId') });
    }
    breakCycles(parentEdge);

    const deleted = (id) => !!val(rawCodes.get(id), 'deleted', false);
    const retired = (id) => mergeEdge.has(id);
    const parentOf = (id) => parentEdge.get(id)?.to || null;
    const hiddenCache = new Map();
    const hidden = (id) => {
      if (hiddenCache.has(id)) return hiddenCache.get(id);
      const seen = new Set();
      let cur = id, out = false;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        if (!rawCodes.has(cur) || deleted(cur)) { out = true; break; }
        cur = parentOf(cur);
      }
      hiddenCache.set(id, out);
      return out;
    };
    const liveCode = (id) => rawCodes.has(id) && !retired(id) && !hidden(id);
    const resolveCode = (id) => { const r = resolveMerge(id); return liveCode(r) ? r : null; };

    const codes = [];
    for (const [id, e] of rawCodes) {
      if (!liveCode(id)) continue;
      const last = latest(e);
      const p = parentOf(id);
      codes.push({
        id,
        name: val(e, 'name', 'Unnamed code'),
        description: val(e, 'description', ''),
        color: val(e, 'color', '#999999'),
        parentId: p && liveCode(p) ? p : null,
        order: val(e, 'order', null),
        created: e.i?.created || hlcIso(e.ic) || null,
        createdBy: canon(e.i?.createdBy) || null,
        modified: hlcIso(last?.h) || e.i?.modified || null, modifiedBy: canon(last?.u) || canon(e.i?.modifiedBy) || null,
        children: [],
        deleted: false,
      });
    }
    codes.sort((a, b) => ord(a.order) - ord(b.order) || String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
    const codeIndex = new Map(codes.map(c => [c.id, c]));
    const codeOrder = new Map(codes.map((c, k) => [c.id, k]));
    for (const c of codes) if (c.parentId) codeIndex.get(c.parentId)?.children.push(c.id);

    // ── Sources and groups ──
    const manifest = [];
    const liveSources = new Set();
    for (const key of store.keys('source')) {
      const e = store.get(key);
      if (!e.i || val(e, 'deleted', false)) continue;
      try {
        const id = byId(key);
        const attributes = {};
        for (const [name, rec] of store.prefixed(key, 'a.').sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) if (rec.v != null) Object.defineProperty(attributes, name, { value: String(rec.v), enumerable: true, writable: true, configurable: true });
        manifest.push({
          id,
          ...e.i,
          filename: e.i.textFile,
          textModel: 'canonical',
          title: val(e, 'title', e.i.originalName || 'Untitled document'),
          description: val(e, 'description', ''),
          attributes,
          importedBy: canon(e.i.importedBy) || null,
          duration: null,
          textAvailable: texts.has(id),
        });
        liveSources.add(id);
      } catch { skipped++; }
    }
    manifest.sort((a, b) => String(a.imported).localeCompare(String(b.imported)) || a.id.localeCompare(b.id));
    const sourceOrder = new Map(manifest.map((m, k) => [m.id, k]));
    const groups = [];
    for (const key of store.keys('group')) {
      const e = store.get(key);
      if (val(e, 'deleted', false) || !e.fields.has('name')) continue;
      const sourceIds = store.prefixed(key, 'm.').filter(([sid, r]) => r.v === true && liveSources.has(sid)).map(([sid]) => sid)
        .sort((x, y) => sourceOrder.get(x) - sourceOrder.get(y));
      groups.push({ id: byId(key), name: val(e, 'name', 'Group'), sourceIds, created: e.i?.created || hlcIso(e.fields.get('name')?.h) });
    }
    groups.sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));

    // ── Views ──
    const filter = independentForMe ? 'me' : coderFilter || 'all';
    const visible = (seg) => filter === 'all' ? true : filter === 'me' ? seg.createdBy === meC : seg.createdBy === canon(filter);

    // ── Notes (before segments: a passage's badge comes from its notes) ──
    const noteRaw = [];
    const noteForSeg = new Map(); // segId → { id, ic }
    for (const key of store.keys('note')) {
      const e = store.get(key);
      if (val(e, 'deleted', false) || (!e.i && !e.fields.has('title'))) continue;
      const id = byId(key);
      noteRaw.push([key, e]);
      const linkedTo = val(e, 'linkedTo', null);
      if (linkedTo?.type === 'segment' && typeof linkedTo.id === 'string') {
        const cur = noteForSeg.get(linkedTo.id);
        const mine = { id, ic: e.ic || '' };
        if (!cur || mine.ic < cur.ic || (mine.ic === cur.ic && id < cur.id)) noteForSeg.set(linkedTo.id, mine);
      }
    }
    const liveNotes = new Set(noteRaw.map(([k]) => byId(k)));
    const noteList = [];
    const nextNotes = new Map();
    for (const [key, e] of noteRaw) {
      try {
        const id = byId(key);
        const last = latest(e);
        const createdBy = canon(e.i?.createdBy) || null;
        const modifiedBy = canon(last?.u) || canon(e.i?.modifiedBy) || null;
        const linkedNotes = store.prefixed(key, 'l.').filter(([n, r]) => r.v === true && liveNotes.has(n)).map(([n]) => n).sort();
        // A note is rebuilt only when it (or who wrote it, or which linked notes still exist) changed.
        const fp = `${e.stamp}|${createdBy}|${modifiedBy}|${linkedNotes.join(',')}`;
        let note = prev.notes.get(id);
        if (!note || note._fp !== fp) {
          note = {
            id,
            type: val(e, 'type', 'analytic'),
            title: val(e, 'title', 'Untitled Note'),
            content: val(e, 'content', ''),
            linkedTo: val(e, 'linkedTo', null),
            created: e.i?.created || hlcIso(e.ic),
            createdBy,
            modified: hlcIso(last?.h) || e.i?.modified || null, modifiedBy,
            tags: store.prefixed(key, 't.').filter(([, r]) => r.v === true).map(([t]) => t).sort(),
            linkedNotes,
          };
          Object.defineProperty(note, '_fp', { value: fp, enumerable: false });
        }
        nextNotes.set(id, note);
        noteList.push({ note, ic: e.ic || '' });
      } catch { skipped++; }
    }

    // ── Segments ──
    const allBySource = new Map(); // unfiltered (for IRR, the lead's exports)
    const review = { unplaced: [], toCheck: [] };
    const missingTexts = new Set();
    const visibleSegIds = new Set();
    let pendingSegments = 0;
    const nextSegs = new Map();
    for (const key of store.keys('seg')) {
      try {
        const e = store.get(key);
        if (!e.i || val(e, 'deleted', false)) continue;
        const i = e.i;
        if (!liveSources.has(i.sourceId)) continue;
        const codeId = resolveCode(i.codeId);
        if (!codeId) { if (!rawCodes.has(resolveMerge(i.codeId))) pendingSegments++; continue; }
        const id = byId(key);
        const text = texts.get(i.sourceId);
        if (text === undefined) missingTexts.add(i.sourceId);
        const checked = !!val(e, 'checked', false);
        const noteId = noteForSeg.get(id)?.id || null;
        const createdBy = canon(i.createdBy) || null;
        const segText = i.unplaced ? (i.legacyText || '') : text === undefined ? (i.legacyText || '') : text.slice(i.start?.offset ?? 0, i.end?.offset ?? 0);
        const fp = `${e.stamp}|${codeId}|${noteId}|${createdBy}|${segText.length}|${segText.slice(0, 32)}`;
        let seg = prev.segs.get(id);
        if (!seg || seg._fp !== fp) {
          seg = {
            id, codeId,
            start: i.start, end: i.end,
            text: segText,
            speaker: i.speaker ?? null,
            created: i.created || hlcIso(e.ic), createdBy,
            noteId,
            selectionId: i.selectionId || null,
            ...(i.unplaced ? { unplaced: true } : {}),
            ...(i.legacyText != null ? { legacyText: i.legacyText } : {}),
            ...(i.status ? { status: i.status } : {}),
            checked,
          };
          Object.defineProperty(seg, '_fp', { value: fp, enumerable: false });
        }
        nextSegs.set(id, seg);
        const shown = visible(seg);
        if (shown) visibleSegIds.add(id);
        if (i.unplaced) { if (shown && !checked) review.unplaced.push({ sourceId: i.sourceId, segment: seg }); continue; }
        if (shown && i.status === 'ambiguous' && !checked) review.toCheck.push({ sourceId: i.sourceId, segment: seg });
        if (!allBySource.has(i.sourceId)) allBySource.set(i.sourceId, []);
        allBySource.get(i.sourceId).push(seg);
      } catch { skipped++; }
    }
    review.unplaced.sort((a, b) => a.segment.id.localeCompare(b.segment.id));
    review.toCheck.sort((a, b) => a.segment.id.localeCompare(b.segment.id));

    const codings = {};
    const nextCodings = new Map();
    for (const src of manifest) {
      const all = (allBySource.get(src.id) || []).sort((a, b) => (a.start?.offset ?? 0) - (b.start?.offset ?? 0) || a.id.localeCompare(b.id));
      const segs = filter === 'all' ? all : all.filter(visible);
      const old = prev.codings.get(src.id);
      const reuse = old && old.segments.length === segs.length && old.segments.every((s, k) => s === segs[k]);
      const obj = reuse ? old : { sourceId: src.id, version: segs.length, segments: segs };
      codings[src.id] = obj;
      nextCodings.set(src.id, obj);
    }
    // Notes on passages you can't see are hidden in independent coding.
    const notesShown = noteList.filter(({ note: n }) => !(independentForMe && n.linkedTo?.type === 'segment' && !visibleSegIds.has(n.linkedTo.id)));
    notesShown.sort((a, b) => String(a.ic).localeCompare(String(b.ic)) || a.note.id.localeCompare(b.note.id));
    const items = {};
    for (const { note } of notesShown) items[note.id] = note;

    // ── Themes (with subthemes) and queries ──
    const themes = [];
    const liveThemes = new Map();
    for (const key of store.keys('theme')) {
      const e = store.get(key);
      if (val(e, 'deleted', false) || !e.fields.has('name')) continue;
      liveThemes.set(byId(key), e);
    }
    // A subtheme's parent must be a live theme (a deleted or missing parent
    // means top level, as older Koali shows it); loops lose their newest edge.
    const themeParent = new Map();
    for (const [id, e] of liveThemes) {
      const p = val(e, 'parentId', null);
      // `parentOff`: this link was hidden by a loop and switched off (ops.guardLoops), for as long as it's unchanged.
      if (p && val(e, 'parentOff', null) === fieldH(e, 'parentId')) continue;
      if (p && p !== id && liveThemes.has(p)) themeParent.set(id, { to: p, h: fieldH(e, 'parentId') });
    }
    breakCycles(themeParent);
    for (const [id, e] of liveThemes) {
      const codeIds = [...new Set(store.prefixed(`theme:${id}`, 'm.').filter(([, r]) => r.v === true).map(([cid]) => resolveCode(cid)).filter(Boolean))]
        .sort((x, y) => codeOrder.get(x) - codeOrder.get(y));
      const last = latest(e);
      themes.push({
        id, name: val(e, 'name', 'Theme'), description: val(e, 'description', ''), color: val(e, 'color', '#8B5CF6'),
        codeIds, noteId: val(e, 'noteId', null),
        parentId: themeParent.get(id)?.to || null, childIds: [], depth: 0, allCodeIds: codeIds,
        created: e.i?.created || hlcIso(e.fields.get('name')?.h), createdBy: canon(e.i?.createdBy) || canon(e.fields.get('name')?.u) || null,
        modified: hlcIso(last?.h) || e.i?.modified || null, modifiedBy: canon(last?.u) || canon(e.i?.modifiedBy) || null, deleted: false,
      });
    }
    themes.sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
    const themeIndex = new Map(themes.map(t => [t.id, t]));
    for (const t of themes) if (t.parentId) themeIndex.get(t.parentId).childIds.push(t.id);
    for (const t of themes) { let d = 0; for (let p = t.parentId; p && d < 100; p = themeIndex.get(p)?.parentId) d++; t.depth = d; }
    // A theme's codes including its subthemes' (for counts, charts and queries).
    const rollup = (t, seen = new Set()) => {
      if (seen.has(t.id)) return [];
      seen.add(t.id);
      const out = new Set(t.codeIds);
      for (const ch of t.childIds) for (const c of rollup(themeIndex.get(ch), seen)) out.add(c);
      return [...out];
    };
    for (const t of themes) if (t.childIds.length) t.allCodeIds = rollup(t).sort((x, y) => codeOrder.get(x) - codeOrder.get(y));

    // ── Where things are on the Themagic map (stored positions of live items) ──
    // `pos` was set by someone; `apos` is where Koali placed it automatically (used only without a `pos`).
    // A nudge (Koali moving a chip out of the way of a drop) is an `apos` that names the place it
    // moved (`over`: that `pos`'s clock). It stands only while that place does: anyone placing the
    // item since, or at the same time, wins.
    const placed = (e) => {
      const p = val(e, 'pos', null), a = val(e, 'apos', null);
      if (isPos(p) && isPos(a) && typeof a.over === 'string' && a.over === fieldH(e, 'pos') && (a.f || '') === (p.f || '')) return a.f ? { x: a.x, y: a.y, f: a.f } : { x: a.x, y: a.y };
      return p;
    };
    const mapThemes = {}, mapCodes = {}, autoThemes = {}, autoCodes = {};
    for (const t of themes) {
      const e = liveThemes.get(t.id);
      const p = placed(e), a = val(e, 'apos', null);
      if (isPos(p)) mapThemes[t.id] = p;
      if (isPos(a)) autoThemes[t.id] = a;
    }
    for (const c of codes) {
      const e = rawCodes.get(c.id);
      const p = placed(e), a = val(e, 'apos', null);
      if (isPos(p)) mapCodes[c.id] = p;
      if (isPos(a)) autoCodes[c.id] = a;
    }
    const saved = [];
    for (const key of store.keys('query')) {
      const e = store.get(key);
      if (val(e, 'deleted', false) || !e.fields.has('name')) continue;
      saved.push({ id: byId(key), name: val(e, 'name', 'Query'), query: val(e, 'def', {}), created: e.i?.created || hlcIso(e.fields.get('name')?.h) });
    }
    saved.sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));

    // ── Coders: everyone named, writing, or coding ──
    const coderMap = new Map();
    const addCoder = (id) => { const c = canon(id); if (c && !coderMap.has(c)) coderMap.set(c, { id: c, name: users.get(c)?.name || null, color: users.get(c)?.color || null, segments: 0, aliases: [] }); return c; };
    for (const u of users.keys()) { const c = addCoder(u); if (c !== u) coderMap.get(c).aliases.push(u); }
    for (const info of store.devices().values()) if (info.user) addCoder(info.user);
    // In independent coding you don't learn how much others have coded.
    for (const segs of allBySource.values()) for (const s of segs) { const c = addCoder(s.createdBy); if (c && (!independentForMe || c === meC)) coderMap.get(c).segments++; }
    if (me) addCoder(me);
    for (const c of coderMap.values()) c.aliases.sort();
    const coders = [...coderMap.values()].sort((a, b) => (a.name || '\uFFFF').localeCompare(b.name || '\uFFFF') || a.id.localeCompare(b.id));

    const parts = {
      project: { ...project, users: [...users.values()], independentForMe, coderFilter: filter },
      codes,
      manifest, groups,
      notesManifest: notesShown.map(({ note }) => ({ id: note.id })), items,
      themes, saved,
      review, coders,
      themeMap: { themes: mapThemes, codes: mapCodes, autoThemes, autoCodes },
    };
    // Reuse identical parts so callers can compare by identity.
    for (const k of Object.keys(parts)) {
      const old = prev.parts[k];
      if (!old) continue;
      // Notes are compared one by one (each is rebuilt only when it changed).
      const unchanged = k === 'items' ? sameMembers(old, parts[k]) : same(old, parts[k]);
      if (unchanged) parts[k] = old;
    }
    prev = { segs: nextSegs, notes: nextNotes, codings: nextCodings, parts };

    return {
      project: parts.project,
      codebook: { version: 1, codes: parts.codes },
      sources: { manifest: parts.manifest, groups: parts.groups },
      codings,
      codingsAll: Object.fromEntries([...allBySource].map(([sid, segs]) => [sid, { sourceId: sid, segments: segs }])),
      notes: { manifest: parts.notesManifest, items: parts.items },
      themes: { version: 1, themes: parts.themes },
      themeMap: parts.themeMap,
      queries: { saved: parts.saved },
      review: parts.review,
      coders: parts.coders,
      pending: { missingTexts: [...missingTexts], segments: pendingSegments, skipped },
      canon,
      resolveCode,
    };
  }

  return { project };
}

const sameMembers = (a, b) => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k, n) => k === kb[n] && a[k] === b[k]);
};

const ord = (o) => (typeof o === 'number' && Number.isFinite(o) ? o : Number.MAX_SAFE_INTEGER);

/** Remove the newest edge of every cycle in a map id → { to, h }. */
export function breakCycles(edges) {
  const state = new Map(); // id → 1 visiting, 2 done
  for (const start of [...edges.keys()]) {
    if (state.get(start) === 2) continue;
    const path = [];
    let cur = start;
    while (cur && edges.has(cur) && state.get(cur) !== 2) {
      if (state.get(cur) === 1) {
        // A cycle: from cur back round to cur along the path.
        const at = path.indexOf(cur);
        const cycle = path.slice(at);
        let newest = cycle[0];
        for (const id of cycle) if (edges.get(id).h > edges.get(newest).h) newest = id;
        edges.delete(newest);
        break;
      }
      state.set(cur, 1);
      path.push(cur);
      cur = edges.get(cur).to;
    }
    for (const id of path) state.set(id, 2);
  }
}
