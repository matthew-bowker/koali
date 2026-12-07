/**
 * The sync engine for one open project on one device: the merged store, this
 * device's journal and clock, and the single function every local change goes
 * through (`write`). Remote files are merged with `mergeFile`.
 *
 * Listeners are told { local: record } after a local write and { remote: n }
 * after remote data changed something.
 */
import { createStore } from './store.js';
import { createClock } from './hlc.js';
import { createJournal } from './journal.js';
import { validField, validCreation } from './schema.js';

const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

export function createEngine({ projectId, device, user, writer, now = () => Date.now() }) {
  const store = createStore();
  let clock = createClock(device, now);
  const journal = createJournal({ projectId, device, user, writer });
  const listeners = new Set();
  let readOnly = null; // null, or a reason string
  let me = user;

  const emit = (ev) => { for (const l of listeners) l(ev); };

  return {
    store,
    journal,
    get projectId() { return projectId; },
    get device() { return journal.device; },
    get user() { return me; },
    get readOnly() { return readOnly; },
    setReadOnly(reason) { readOnly = reason || null; emit({ readOnly }); },
    setUser(u) { me = u; journal.setUser(u); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /**
     * Apply local changes: [{ key, field, value }] and/or [{ key, create: {...} }].
     * Returns an undo record, or null if read-only.
     */
    write(changes, meta = {}) {
      if (readOnly) return null;
      // Teammates drop values of the wrong type when they read this journal,
      // so refuse them here, before anything is written.
      for (const c of changes) {
        const ok = c.create ? validCreation(c.key, c.create) : validField(c.field, c.value);
        if (!ok) throw new TypeError(`Koali tried to save an invalid value for ${c.key} ${c.create ? '(new)' : c.field}`);
      }
      const record = { label: meta.label || '', changes: [], created: [] };
      for (const c of changes) {
        if (c.create) {
          if (store.get(c.key)?.ic) continue; // already exists (e.g. created by a teammate with the same id)
          const ic = clock.next();
          const i = clone(c.create);
          journal.setCreation(c.key, i, ic);
          store.mergeCreation(c.key, i, ic);
          record.created.push(c.key);
          continue;
        }
        const cur = store.field(c.key, c.field);
        const value = clone(c.value);
        if (cur && JSON.stringify(cur.v) === JSON.stringify(value)) continue; // no change
        const h = clock.next(cur?.h);
        const t = [value, h, cur?.h ?? null];
        journal.setField(c.key, c.field, t);
        store.mergeField(c.key, c.field, t, journal.device, me);
        record.changes.push({ key: c.key, field: c.field, before: cur ? clone(cur.v) : undefined, after: value, h });
      }
      if (record.changes.length || record.created.length) emit({ local: record, meta });
      return record;
    },

    /** Merge a baseline or another device's journal. */
    mergeFile(entities, { device: d, user: u = null, seq, written } = {}) {
      if (d && d !== 'baseline') store.noteDevice(d, { user: u, seq, written });
      const n = store.mergeEntities(entities, { device: d, user: u });
      if (n) emit({ remote: n });
      return n;
    },

    /** Continue this device's own journal from its head file (fields kept, clock moved past them). */
    adoptOwn(head) {
      journal.adopt(head.entities, head);
      for (const fields of Object.values(head.entities)) {
        for (const [name, t] of Object.entries(fields)) if (name !== '_i' && name !== '_ic') clock.observe(t[1]);
        if (fields._ic) clock.observe(fields._ic);
      }
      store.mergeEntities(head.entities, { device: journal.device, user: head.user ?? me });
    },

    /** Another session writes this device's head: continue as a new device. */
    fork(newDevice, newWriter) {
      const old = clock;
      journal.fork(newDevice, newWriter);
      clock = createClock(newDevice, now);
      // Keep later writes after everything the old clock handed out.
      clock.observe(old.next());
    },
  };
}
