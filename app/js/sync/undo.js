/**
 * Undo and redo, one operation at a time.
 *
 * Undo writes the values from before the operation with fresh clocks (so it
 * syncs like any other change). It never overrides a teammate:
 *  - a field someone else has changed since is skipped;
 *  - something you created that others have since used (a code with their
 *    coded passages, a document they've coded) isn't removed.
 * Both are reported so the user knows what wasn't undone.
 */
const SET_FIELD = /^(m|t|l)\./;
const defaultFor = (field) => (field === 'deleted' || field === 'checked' || SET_FIELD.test(field) ? false : null);

export function createHistory(engine, { usedByOthers = () => false, limit = 100 } = {}) {
  const undoStack = [];
  const redoStack = [];

  function revert(record, direction) {
    const store = engine.store;
    const createdKeys = new Set(record.created);
    const changes = [];
    const skipped = [], refused = [];
    if (direction === 'undo') {
      for (const key of record.created) {
        if (usedByOthers(key)) refused.push(key);
        else changes.push({ key, field: 'deleted', value: true });
      }
      for (const c of [...record.changes].reverse()) {
        if (createdKeys.has(c.key)) continue; // the whole entity is being removed
        const cur = store.field(c.key, c.field);
        if (cur && cur.h !== c.h) { skipped.push(c); continue; }
        changes.push({ key: c.key, field: c.field, value: c.before === undefined ? defaultFor(c.field) : c.before });
      }
    } else {
      for (const key of record.created) changes.push({ key, field: 'deleted', value: false });
      for (const c of record.changes) {
        if (createdKeys.has(c.key)) continue;
        const cur = store.field(c.key, c.field);
        if (cur && record.undoneAt?.[`${c.key}\u0000${c.field}`] && cur.h !== record.undoneAt[`${c.key}\u0000${c.field}`]) { skipped.push(c); continue; }
        changes.push({ key: c.key, field: c.field, value: c.after });
      }
    }
    const applied = changes.length ? engine.write(changes, { label: `${direction === 'undo' ? 'Undo' : 'Redo'}: ${record.label}`, history: true }) : null;
    return { applied, skipped, refused };
  }

  return {
    push(record) {
      undoStack.push(record);
      if (undoStack.length > limit) undoStack.shift();
      redoStack.length = 0;
    },
    get canUndo() { return undoStack.length > 0; },
    get canRedo() { return redoStack.length > 0; },
    undo() {
      const record = undoStack.pop();
      if (!record) return null;
      const out = revert(record, 'undo');
      // Remember the clocks the undo wrote, so a redo can tell if a teammate changed them since.
      record.undoneAt = {};
      for (const c of out.applied?.changes || []) record.undoneAt[`${c.key}\u0000${c.field}`] = c.h;
      redoStack.push(record);
      return { label: record.label, ...out };
    },
    redo() {
      const record = redoStack.pop();
      if (!record) return null;
      const out = revert(record, 'redo');
      // The redo wrote new clocks: a later undo compares against these.
      const written = new Map((out.applied?.changes || []).map(c => [`${c.key}\u0000${c.field}`, c.h]));
      for (const c of record.changes) { const h = written.get(`${c.key}\u0000${c.field}`); if (h) c.h = h; }
      undoStack.push(record);
      return { label: record.label, ...out };
    },
    clear() { undoStack.length = 0; redoStack.length = 0; },
  };
}
