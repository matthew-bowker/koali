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

export function createHistory(engine, { usedByOthers = () => false, beforeWrite = () => {}, limit = 100 } = {}) {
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
      const undone = record.undoneAt || {};
      // Only what the undo actually changed is redone (not what it left for a teammate).
      for (const key of record.created) if (`${key}\u0000deleted` in undone) changes.push({ key, field: 'deleted', value: false });
      for (const c of record.changes) {
        if (createdKeys.has(c.key)) continue;
        const k = `${c.key}\u0000${c.field}`;
        if (!(k in undone)) continue;
        const cur = store.field(c.key, c.field);
        if (cur && cur.h !== undone[k]) { skipped.push(c); continue; }
        changes.push({ key: c.key, field: c.field, value: c.after });
      }
    }
    if (changes.length) beforeWrite(changes); // e.g. keep subtheme loops broken the way they're shown
    const applied = changes.length ? engine.write(changes, { label: `${direction === 'undo' ? 'Undo' : 'Redo'}: ${record.label}`, history: true }) : null;
    return { applied, skipped, refused };
  }

  /**
   * After undo/redo writes a field, the nearest earlier step touching that field
   * now expects the new clock (it was us, not a teammate), so it can still be undone/redone.
   */
  function retarget(stack, applied, which) {
    for (const w of applied?.changes || []) {
      const v = JSON.stringify(w.after);
      for (let i = stack.length - 1; i >= 0; i--) {
        const rec = stack[i];
        const c = rec.changes.find(x => x.key === w.key && x.field === w.field);
        if (!c) continue;
        if (which === 'undo' && JSON.stringify(c.after) === v) c.h = w.h;
        const k = `${w.key}\u0000${w.field}`;
        if (which === 'redo' && rec.undoneAt && k in rec.undoneAt && JSON.stringify(c.before === undefined ? defaultFor(c.field) : c.before) === v) rec.undoneAt[k] = w.h;
        break;
      }
    }
  }

  return {
    push(record) {
      undoStack.push(record);
      if (undoStack.length > limit) undoStack.shift();
      redoStack.length = 0;
    },
    get canUndo() { return undoStack.length > 0; },
    /** The step Ctrl+Z would undo now (so an Undo button can check it's still the latest). */
    get last() { return undoStack[undoStack.length - 1] || null; },
    get canRedo() { return redoStack.length > 0; },
    undo() {
      const record = undoStack.pop();
      if (!record) return null;
      const out = revert(record, 'undo');
      // Remember the clocks the undo wrote, so a redo can tell if a teammate changed them since.
      record.undoneAt = {};
      for (const c of out.applied?.changes || []) record.undoneAt[`${c.key}\u0000${c.field}`] = c.h;
      retarget(undoStack, out.applied, 'undo');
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
      retarget(redoStack, out.applied, 'redo');
      undoStack.push(record);
      return { label: record.label, ...out };
    },
    clear() { undoStack.length = 0; redoStack.length = 0; },
    /**
     * Housekeeping that belongs to an earlier step (e.g. a nudged chip's place,
     * saved when it's later moved on purpose): each change joins the latest
     * undoable step with a change `belongs` to, so undoing that step undoes it too.
     */
    adopt(changes, belongs) {
      for (const c of changes) {
        for (let i = undoStack.length - 1; i >= 0; i--) {
          if (!undoStack[i].changes.some(x => belongs(x, c))) continue;
          undoStack[i].changes.push({ ...c });
          break;
        }
      }
    },
  };
}
