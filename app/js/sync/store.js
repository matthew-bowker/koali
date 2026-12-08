/**
 * The merged view of every baseline and journal: for each entity field, the
 * value with the highest clock wins; for creation data (`_i`), the lowest
 * creation clock wins (deterministic whichever order files arrive in).
 *
 * Merging only ever moves a field forward, so a file that disappears or goes
 * back to an older copy mid-session never takes anything away.
 *
 * Values that lost to a *concurrent* edit (the winner's writer hadn't seen
 * them) are kept as `alts`, so "Recent changes" can offer the other version.
 */
import { splitKey } from './schema.js';

const MAX_ALTS = 5;

export function createStore() {
  const entities = new Map(); // key → { fields: Map(name → rec), i, ic, stamp }
  const byKind = new Map();   // kind → Set(key)
  const devices = new Map();  // device → { user, seq, written }
  let stamp = 0;
  const changed = new Set();  // keys changed since takeChanged()

  function entity(key, create) {
    let e = entities.get(key);
    if (!e && create) {
      e = { fields: new Map(), i: null, ic: null, stamp: 0 };
      entities.set(key, e);
      const { kind } = splitKey(key);
      if (!byKind.has(kind)) byKind.set(kind, new Set());
      byKind.get(kind).add(key);
    }
    return e;
  }

  const concurrent = (winner, loser) => loser.d !== winner.d && loser.d !== 'baseline' && (winner.b == null || winner.b < loser.h);

  /** Merge one field write. Returns true if the winning value changed. */
  function mergeField(key, name, [v, h, b], d, u) {
    const e = entity(key, true);
    const cur = e.fields.get(name);
    const rec = { v, h, b: b ?? null, d, u };
    if (!cur) { e.fields.set(name, rec); bump(key, e); return true; }
    if (h === cur.h) {
      // Same clock, different value: only possible between two baselines (e.g. a
      // project converted twice at once). Pick by value, so every device agrees.
      const a = JSON.stringify(v), b = JSON.stringify(cur.v);
      if (a <= b) return false;
      e.fields.set(name, cur.alts ? { ...rec, alts: cur.alts } : rec);
      bump(key, e);
      return true;
    }
    if (h > cur.h) {
      const alts = [cur, ...(cur.alts || [])].filter(a => concurrent(rec, a));
      if (alts.length) rec.alts = dedupe(alts);
      e.fields.set(name, rec);
      bump(key, e);
      return true;
    }
    if (concurrent(cur, rec) && !(cur.alts || []).some(a => a.h === h)) {
      cur.alts = dedupe([...(cur.alts || []), rec]);
      bump(key, e);
    }
    return false;
  }

  function dedupe(alts) {
    const seen = new Set();
    return alts.filter(a => !seen.has(a.h) && seen.add(a.h)).sort((x, y) => (x.h < y.h ? 1 : -1)).slice(0, MAX_ALTS)
      .map(({ alts: _drop, ...a }) => a);
  }

  function mergeCreation(key, i, ic) {
    const e = entity(key, true);
    if (e.ic == null || ic < e.ic || (ic === e.ic && JSON.stringify(i) > JSON.stringify(e.i))) { e.i = i; e.ic = ic; bump(key, e); return true; }
    return false;
  }

  function bump(key, e) { e.stamp = ++stamp; changed.add(key); }

  /**
   * Merge an entities map from a file. `device`/`user` say who wrote it
   * ('baseline' for baselines). Returns the number of entities that changed.
   */
  function mergeEntities(ents, { device, user = null } = {}) {
    let n = 0;
    for (const [key, fields] of Object.entries(ents || {})) {
      let touched = false;
      if (fields._i && fields._ic) touched = mergeCreation(key, fields._i, fields._ic) || touched;
      for (const [name, t] of Object.entries(fields)) {
        if (name === '_i' || name === '_ic') continue;
        touched = mergeField(key, name, t, device, user) || touched;
      }
      if (touched) n++;
    }
    return n;
  }

  return {
    mergeEntities,
    mergeField,
    mergeCreation,
    noteDevice(device, info) { devices.set(device, { ...(devices.get(device) || {}), ...info }); },
    devices: () => devices,
    has: (key) => entities.has(key),
    get: (key) => entities.get(key) || null,
    field: (key, name) => entities.get(key)?.fields.get(name) || null,
    value: (key, name) => entities.get(key)?.fields.get(name)?.v,
    keys: (kind) => byKind.get(kind) || new Set(),
    /** All field records of an entity whose name starts with `prefix` (set members, attributes). */
    prefixed(key, prefix) {
      const out = [];
      const e = entities.get(key);
      if (e) for (const [name, rec] of e.fields) if (name.startsWith(prefix)) out.push([name.slice(prefix.length), rec]);
      return out;
    },
    get stamp() { return stamp; },
    takeChanged() { const c = [...changed]; changed.clear(); return c; },
    size: () => entities.size,
  };
}
