/**
 * This device's own journal: every field it has written, ready to be saved as
 * koali/coders/<device>/head.json. Only this device ever writes that file.
 */
import { serializeJournal } from './schema.js';

export function createJournal({ projectId, device, user, writer }) {
  let entities = {};
  let seq = 0, sealed = 0, dirty = false;

  return {
    get device() { return device; },
    get writer() { return writer; },
    get dirty() { return dirty; },
    get seq() { return seq; },
    get sealed() { return sealed; },
    get entities() { return entities; },
    setUser(u) { user = u; },

    setField(key, name, tuple) {
      (entities[key] ||= {})[name] = tuple;
      dirty = true;
    },
    setCreation(key, i, ic) {
      const e = (entities[key] ||= {});
      if (!e._ic || ic < e._ic) { e._i = i; e._ic = ic; dirty = true; }
    },

    /**
     * Take over the fields already in this device's head file (from an earlier
     * session), so rewriting the head never drops them. Higher clocks win.
     */
    adopt(other, { seq: otherSeq = 0, sealed: otherSealed = 0 } = {}) {
      for (const [key, fields] of Object.entries(other || {})) {
        const mine = (entities[key] ||= {});
        for (const [name, t] of Object.entries(fields)) {
          if (name === '_i' || name === '_ic') continue;
          if (!mine[name] || t[1] > mine[name][1]) mine[name] = t;
        }
        if (fields._ic && (!mine._ic || fields._ic < mine._ic)) { mine._i = fields._i; mine._ic = fields._ic; }
      }
      seq = Math.max(seq, otherSeq);
      sealed = Math.max(sealed, otherSealed);
    },

    /** The head file's text; bumps the sequence number. */
    serialize() {
      seq++;
      return serializeJournal({ projectId, device, writer, user, seq, sealed, entities });
    },
    markClean() { dirty = false; },
    markDirty() { dirty = true; },

    /** A copy of the current fields, to seal (anything written after this stays in the head). */
    snapshot() { return JSON.parse(JSON.stringify(entities)); },

    /**
     * After `snapshot` was written as sealed-<n>.json: drop from the head what
     * that part now holds, keeping anything written meanwhile.
     */
    sealed_(n, snapshot) {
      sealed = n;
      const next = {};
      for (const [key, fields] of Object.entries(entities)) {
        const old = snapshot?.[key] || {};
        const keep = {};
        for (const [name, t] of Object.entries(fields)) {
          if (name === '_i' || name === '_ic') continue;
          if (!old[name] || old[name][1] !== t[1]) keep[name] = t;
        }
        if (fields._ic && old._ic !== fields._ic) { keep._i = fields._i; keep._ic = fields._ic; }
        if (Object.keys(keep).length) next[key] = keep;
      }
      entities = next;
      dirty = true;
    },

    /** Move to a new device id (another session was found writing this device's head). */
    fork(newDevice, newWriter) { device = newDevice; writer = newWriter; seq = 0; sealed = 0; dirty = true; },
  };
}
