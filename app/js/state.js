/**
 * KoaliState — path-based pub/sub state container.
 * Components subscribe to dot-separated paths (e.g. 'codebook.codes').
 * Mutations via set() notify all matching subscribers.
 *
 * Project data (project, codebook, sources, codings, notes, themes, queries)
 * is written only by the sync session, from the merged view of everyone's
 * work (inside `batch`). Components change it through operations
 * (sync/ops.js), never with set(); a set() on those paths from anywhere else
 * is a bug and is reported (and throws in tests).
 */
const PROJECT_ROOTS = new Set(['project', 'codebook', 'sources', 'codings', 'notes', 'themes', 'themeMap', 'queries']);
// UI choices that happen to live under a project path.
const UI_PATHS = new Set(['sources.activeSourceId']);

export class KoaliState {
  constructor() {
    this._data = {
      user: { id: null, displayName: '', color: '#2196F3' },
      project: null,
      codebook: { version: 1, codes: [] },
      sources: { manifest: [], activeSourceId: null, groups: [] },
      codings: {},
      notes: { manifest: [], items: {} },
      themes: { version: 1, themes: [] },
      themeMap: { themes: {}, codes: {} },
      queries: { saved: [] },
      review: { unplaced: [], toCheck: [] },
      coders: [],
      ui: {
        view: 'home',
        panels: { left: true, right: true },
        selectedText: null,
        activeCodeId: null,
        modal: null,
        status: '',
        activeTab: 'sources',
        sync: null,
        coderFilter: 'all',
      }
    };
    this._subscribers = new Map();
    this._projecting = 0;
    /** Set to true (tests) to make writes that bypass operations throw. */
    this.strict = false;
  }

  get(path) {
    if (!path) return this._data;
    const parts = path.split('.');
    let current = this._data;
    for (const part of parts) {
      if (current == null) return undefined;
      current = current[part];
    }
    return current;
  }

  /** Run `fn` as the sync session applying the merged view (the only writer of project data). */
  batch(fn) {
    this._projecting++;
    try { return fn(); } finally { this._projecting--; }
  }

  set(path, value, { silent = false } = {}) {
    if (!this._projecting && PROJECT_ROOTS.has(path.split('.')[0]) && !UI_PATHS.has(path)) {
      const msg = `[koali] "${path}" was changed directly instead of through an operation; the change won't be saved.`;
      if (this.strict) throw new Error(msg);
      console.error(msg);
    }
    const parts = path.split('.');
    let current = this._data;
    for (let i = 0; i < parts.length - 1; i++) {
      if (current[parts[i]] == null) {
        current[parts[i]] = {};
      }
      current = current[parts[i]];
    }
    const lastKey = parts[parts.length - 1];
    const oldValue = current[lastKey];
    current[lastKey] = value;

    if (!silent) {
      this._notify(path, value, oldValue);
    }
  }

  subscribe(path, callback) {
    if (!this._subscribers.has(path)) {
      this._subscribers.set(path, new Set());
    }
    this._subscribers.get(path).add(callback);
    return () => this.unsubscribe(path, callback);
  }

  unsubscribe(path, callback) {
    const subs = this._subscribers.get(path);
    if (subs) subs.delete(callback);
  }

  _notify(changedPath, newValue, oldValue) {
    for (const [subPath, callbacks] of this._subscribers) {
      // A change notifies subscribers of that path, of anything inside it, and of
      // anything containing it ("ui.modalLocked" is not inside "ui.modal").
      if (changedPath === subPath || changedPath.startsWith(subPath + '.') || subPath.startsWith(changedPath + '.')) {
        for (const cb of callbacks) {
          try {
            cb(this.get(subPath), oldValue, changedPath);
          } catch (e) {
            console.error(`State subscriber error for path "${subPath}":`, e);
          }
        }
      }
    }
  }

  /** Clear project data (closing a project). */
  resetProject() {
    this.batch(() => {
      this.set('project', null);
      this.set('codebook', { version: 1, codes: [] });
      this.set('sources', { manifest: [], activeSourceId: null, groups: [] });
      this.set('codings', {});
      this.set('notes', { manifest: [], items: {} });
      this.set('themes', { version: 1, themes: [] });
      this.set('themeMap', { themes: {}, codes: {} });
      this.set('queries', { saved: [] });
    });
  }
}
