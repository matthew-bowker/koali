/**
 * KoaliStorage — small helpers over the open project folder (File System
 * Access API) and the per-browser parse cache. Saving project data is the
 * sync session's job (sync/session.js); this only reads and writes files.
 */
export class KoaliStorage {
  constructor(state) {
    this.state = state;
    this.dirHandle = null;
    this._autosaveTimer = null;
    this._db = null;
  }

  get hasFileSystemAccess() {
    return 'showDirectoryPicker' in window;
  }

  // ── File System Access API ──

  async pickFolder() {
    this.dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    return this.dirHandle;
  }

  async ensureDir(parentHandle, name) {
    return parentHandle.getDirectoryHandle(name, { create: true });
  }

  async writeJSON(relativePath, data) {
    const parts = relativePath.split('/');
    let dir = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await this.ensureDir(dir, parts[i]);
    }
    const fileName = parts[parts.length - 1];
    const fileHandle = await dir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(data, null, 2));
    await writable.close();
  }

  /** Write text or bytes to a file in the project folder, creating folders on the way. */
  async writeFile(relativePath, data) {
    const parts = relativePath.split('/');
    let dir = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await this.ensureDir(dir, parts[i]);
    }
    const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(data);
      await writable.close();
    } catch (e) {
      try { await writable.abort(); } catch { /* already closed */ }
      throw e;
    }
  }

  async readJSON(relativePath) {
    try {
      const parts = relativePath.split('/');
      let dir = this.dirHandle;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      const fileName = parts[parts.length - 1];
      const fileHandle = await dir.getFileHandle(fileName);
      const file = await fileHandle.getFile();
      const text = await file.text();
      return JSON.parse(text);
    } catch (e) {
      if (e.name === 'NotFoundError') return null;
      throw e;
    }
  }

  async readFile(relativePath) {
    const parts = relativePath.split('/');
    let dir = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i]);
    }
    const fileName = parts[parts.length - 1];
    const fileHandle = await dir.getFileHandle(fileName);
    return fileHandle.getFile();
  }

  async fileExists(relativePath) {
    try {
      const parts = relativePath.split('/');
      let dir = this.dirHandle;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      await dir.getFileHandle(parts[parts.length - 1]);
      return true;
    } catch {
      return false;
    }
  }

  async listFiles(subdirPath) {
    let dir = this.dirHandle;
    if (subdirPath) {
      for (const part of subdirPath.split('/')) {
        dir = await dir.getDirectoryHandle(part);
      }
    }
    const files = [];
    for await (const [name, handle] of dir) {
      files.push({ name, kind: handle.kind });
    }
    return files;
  }

  async deleteFile(relativePath) {
    const parts = relativePath.split('/');
    let dir = this.dirHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i]);
    }
    await dir.removeEntry(parts[parts.length - 1]);
  }

  // ── Old-format projects (read only, for updating them to the current format) ──

  async openProject() {
    const manifest = await this.readJSON('koali.json');
    if (!manifest) throw new Error('Not a Koali project (missing koali.json)');

    const codebook = await this.readJSON('codebook.json') || { version: 1, codes: [] };
    const sourcesManifest = await this.readJSON('sources/manifest.json') || { sources: [] };
    const notesManifest = await this.readJSON('notes/manifest.json') || { notes: [] };
    const savedQueries = await this.readJSON('queries/saved-queries.json') || { queries: [] };
    const themesData = await this.readJSON('themes.json') || { version: 1, themes: [] };
    const syncLog = await this.readJSON('.koali/sync-log.json') || { lastSync: null, users: {}, pendingConflicts: [] };

    // Load all coding files
    const codings = {};
    for (const source of sourcesManifest.sources) {
      const codingFile = `coding/${source.id}.coding.json`;
      const data = await this.readJSON(codingFile);
      if (data) {
        codings[source.id] = data;
      } else {
        codings[source.id] = { sourceId: source.id, version: 0, modified: null, segments: [] };
      }
    }

    // Load all notes
    const noteItems = {};
    for (const noteRef of notesManifest.notes) {
      const data = await this.readJSON(`notes/${noteRef.id}.json`);
      if (data) noteItems[noteRef.id] = data;
    }

    return {
      project: manifest,
      codebook,
      sources: { manifest: sourcesManifest.sources, activeSourceId: null, groups: Array.isArray(sourcesManifest.groups) ? sourcesManifest.groups : [] },
      codings,
      notes: { manifest: notesManifest.notes, items: noteItems },
      themes: themesData,
      queries: { saved: savedQueries.queries },
      conflicts: syncLog.pendingConflicts || []
    };
  }

  /**
   * A name for a new file in sources/ that can't overwrite anything already
   * there: "Interview.docx", then "Interview (2).docx", … Compared without case,
   * because most Mac and Windows disks treat "a.txt" and "A.txt" as one file.
   * "manifest.json" is reserved: it is the project's list of sources.
   */
  async uniqueSourceName(name) {
    const sourcesDir = await this.ensureDir(this.dirHandle, 'sources');
    const taken = new Set(['manifest.json']);
    for await (const [existing] of sourcesDir) taken.add(existing.toLowerCase());
    if (!taken.has(name.toLowerCase())) return name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 2; ; i++) {
      const candidate = `${stem} (${i})${ext}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  /** Copy an imported file into sources/ without overwriting anything. Returns the name it was stored under. */
  async importSourceFile(file) {
    const name = await this.uniqueSourceName(file.name);
    const sourcesDir = await this.ensureDir(this.dirHandle, 'sources');
    const fileHandle = await sourcesDir.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(await file.arrayBuffer());
    await writable.close();
    return name;
  }

  // Original files are never deleted by Koali: removing a document from a project
  // keeps its file, so Undo (and other coders' copies of the project) still work.

  // ── IndexedDB Cache ──

  async _openDB() {
    if (this._db) return this._db;
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('koali-cache', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('parsed-documents')) {
          db.createObjectStore('parsed-documents');
        }
        if (!db.objectStoreNames.contains('preferences')) {
          db.createObjectStore('preferences');
        }
      };
      req.onsuccess = () => { this._db = req.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  }

  async getCached(key) {
    const db = await this._openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('parsed-documents', 'readonly');
      const req = tx.objectStore('parsed-documents').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async setCached(key, value) {
    const db = await this._openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('parsed-documents', 'readwrite');
      tx.objectStore('parsed-documents').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async clearCache() {
    const db = await this._openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('parsed-documents', 'readwrite');
      tx.objectStore('parsed-documents').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
