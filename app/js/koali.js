(() => {
  // app/js/state.js
  var KoaliState = class {
    constructor() {
      this._data = {
        user: { id: null, displayName: "", color: "#2196F3" },
        project: null,
        codebook: { version: 1, modified: null, modifiedBy: null, codes: [] },
        sources: { manifest: [], activeSourceId: null, groups: [] },
        codings: {},
        notes: { manifest: [], items: {} },
        themes: { version: 1, themes: [] },
        queries: { saved: [] },
        activityLog: [],
        conflicts: [],
        ui: {
          view: "home",
          panels: { left: true, right: true },
          selectedText: null,
          activeCodeId: null,
          modal: null,
          status: "",
          activeTab: "sources"
        }
      };
      this._subscribers = /* @__PURE__ */ new Map();
      this._dirty = /* @__PURE__ */ new Set();
      this._undoStack = [];
      this._redoStack = [];
    }
    get(path) {
      if (!path) return this._data;
      const parts = path.split(".");
      let current = this._data;
      for (const part of parts) {
        if (current == null) return void 0;
        current = current[part];
      }
      return current;
    }
    set(path, value, { silent = false, trackDirty = true } = {}) {
      const parts = path.split(".");
      let current = this._data;
      for (let i2 = 0; i2 < parts.length - 1; i2++) {
        if (current[parts[i2]] == null) {
          current[parts[i2]] = {};
        }
        current = current[parts[i2]];
      }
      const lastKey = parts[parts.length - 1];
      const oldValue = current[lastKey];
      current[lastKey] = value;
      if (trackDirty && !path.startsWith("ui.")) {
        this._markDirty(path);
      }
      if (!silent) {
        this._notify(path, value, oldValue);
      }
    }
    subscribe(path, callback) {
      if (!this._subscribers.has(path)) {
        this._subscribers.set(path, /* @__PURE__ */ new Set());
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
        if (changedPath.startsWith(subPath) || subPath.startsWith(changedPath)) {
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
    _markDirty(path) {
      const root = path.split(".")[0];
      this._dirty.add(root);
      if (path.startsWith("codings.")) {
        const sourceId = path.split(".")[1];
        this._dirty.add(`codings.${sourceId}`);
      }
    }
    getDirtyPaths() {
      return new Set(this._dirty);
    }
    clearDirty() {
      this._dirty.clear();
    }
    get isDirty() {
      return this._dirty.size > 0;
    }
    logActivity(action, summary) {
      const log = this._data.activityLog || [];
      log.push({
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        userId: this._data.user?.id || null,
        action,
        summary
      });
      if (log.length > 500) log.splice(0, log.length - 500);
      this._data.activityLog = log;
    }
    canEdit() {
      const project = this._data.project;
      if (!project || !project.members || project.members.length === 0) return true;
      const userId = this._data.user?.id;
      const member = project.members.find((m) => m.userId === userId);
      if (!member) return true;
      return member.role !== "viewer";
    }
    snapshot() {
      return JSON.parse(JSON.stringify(this._data));
    }
    /**
     * Restore project data from an undo/redo snapshot. The current user and UI
     * state are kept (undo shouldn't change who you are or what's on screen), and
     * every saved part of the project is marked changed so autosave writes the
     * restored state; otherwise an undo would vanish on the next reload.
     */
    restore(snapshot) {
      this._data = { ...snapshot, user: this._data.user, ui: this._data.ui };
      for (const key of ["project", "codebook", "sources", "codings", "notes", "themes", "queries"]) this._dirty.add(key);
      for (const sourceId of Object.keys(this._data.codings || {})) this._dirty.add(`codings.${sourceId}`);
      this._notify("", this._data, null);
    }
    pushUndo() {
      this._undoStack.push(this.snapshot());
      if (this._undoStack.length > 50) this._undoStack.shift();
      this._redoStack = [];
    }
    undo() {
      if (this._undoStack.length === 0) return false;
      this._redoStack.push(this.snapshot());
      this.restore(this._undoStack.pop());
      return true;
    }
    redo() {
      if (this._redoStack.length === 0) return false;
      this._undoStack.push(this.snapshot());
      this.restore(this._redoStack.pop());
      return true;
    }
  };

  // app/js/storage.js
  var KoaliStorage = class {
    constructor(state2) {
      this.state = state2;
      this.dirHandle = null;
      this._autosaveTimer = null;
      this._db = null;
    }
    get hasFileSystemAccess() {
      return "showDirectoryPicker" in window;
    }
    // ── File System Access API ──
    async pickFolder() {
      this.dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
      return this.dirHandle;
    }
    async ensureDir(parentHandle, name) {
      return parentHandle.getDirectoryHandle(name, { create: true });
    }
    async writeJSON(relativePath, data) {
      const parts = relativePath.split("/");
      let dir = this.dirHandle;
      for (let i2 = 0; i2 < parts.length - 1; i2++) {
        dir = await this.ensureDir(dir, parts[i2]);
      }
      const fileName = parts[parts.length - 1];
      const fileHandle = await dir.getFileHandle(fileName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(JSON.stringify(data, null, 2));
      await writable.close();
    }
    async readJSON(relativePath) {
      try {
        const parts = relativePath.split("/");
        let dir = this.dirHandle;
        for (let i2 = 0; i2 < parts.length - 1; i2++) {
          dir = await dir.getDirectoryHandle(parts[i2]);
        }
        const fileName = parts[parts.length - 1];
        const fileHandle = await dir.getFileHandle(fileName);
        const file = await fileHandle.getFile();
        const text = await file.text();
        return JSON.parse(text);
      } catch (e) {
        if (e.name === "NotFoundError") return null;
        throw e;
      }
    }
    async readFile(relativePath) {
      const parts = relativePath.split("/");
      let dir = this.dirHandle;
      for (let i2 = 0; i2 < parts.length - 1; i2++) {
        dir = await dir.getDirectoryHandle(parts[i2]);
      }
      const fileName = parts[parts.length - 1];
      const fileHandle = await dir.getFileHandle(fileName);
      return fileHandle.getFile();
    }
    async fileExists(relativePath) {
      try {
        const parts = relativePath.split("/");
        let dir = this.dirHandle;
        for (let i2 = 0; i2 < parts.length - 1; i2++) {
          dir = await dir.getDirectoryHandle(parts[i2]);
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
        for (const part of subdirPath.split("/")) {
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
      const parts = relativePath.split("/");
      let dir = this.dirHandle;
      for (let i2 = 0; i2 < parts.length - 1; i2++) {
        dir = await dir.getDirectoryHandle(parts[i2]);
      }
      await dir.removeEntry(parts[parts.length - 1]);
    }
    // ── Project Operations ──
    async createProject(manifest) {
      await this.writeJSON("koali.json", manifest);
      await this.writeJSON("settings.json", { users: {} });
      await this.writeJSON("codebook.json", { version: 1, modified: manifest.created, modifiedBy: manifest.creators[0], codes: [] });
      await this.ensureDir(this.dirHandle, "sources");
      await this.writeJSON("sources/manifest.json", { sources: [] });
      await this.ensureDir(this.dirHandle, "coding");
      await this.ensureDir(this.dirHandle, "notes");
      await this.writeJSON("notes/manifest.json", { notes: [] });
      await this.ensureDir(this.dirHandle, "queries");
      await this.writeJSON("queries/saved-queries.json", { queries: [] });
      await this.writeJSON("themes.json", { version: 1, themes: [] });
      const koaliDir = await this.ensureDir(this.dirHandle, ".koali");
      await this.writeJSON(".koali/sync-log.json", {
        lastSync: manifest.created,
        users: {},
        pendingConflicts: []
      });
    }
    async openProject() {
      const manifest = await this.readJSON("koali.json");
      if (!manifest) throw new Error("Not a Koali project (missing koali.json)");
      const codebook = await this.readJSON("codebook.json") || { version: 1, codes: [] };
      const sourcesManifest = await this.readJSON("sources/manifest.json") || { sources: [] };
      const notesManifest = await this.readJSON("notes/manifest.json") || { notes: [] };
      const savedQueries = await this.readJSON("queries/saved-queries.json") || { queries: [] };
      const themesData = await this.readJSON("themes.json") || { version: 1, themes: [] };
      const syncLog = await this.readJSON(".koali/sync-log.json") || { lastSync: null, users: {}, pendingConflicts: [] };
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
      const noteItems = {};
      for (const noteRef of notesManifest.notes) {
        const data = await this.readJSON(`notes/${noteRef.id}.json`);
        if (data) noteItems[noteRef.id] = data;
      }
      return {
        project: manifest,
        codebook,
        sources: { manifest: sourcesManifest.sources, activeSourceId: null },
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
      const sourcesDir = await this.ensureDir(this.dirHandle, "sources");
      const taken = /* @__PURE__ */ new Set(["manifest.json"]);
      for await (const [existing] of sourcesDir) taken.add(existing.toLowerCase());
      if (!taken.has(name.toLowerCase())) return name;
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : "";
      for (let i2 = 2; ; i2++) {
        const candidate = `${stem} (${i2})${ext}`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
      }
    }
    /** Copy an imported file into sources/ without overwriting anything. Returns the name it was stored under. */
    async importSourceFile(file) {
      const name = await this.uniqueSourceName(file.name);
      const sourcesDir = await this.ensureDir(this.dirHandle, "sources");
      const fileHandle = await sourcesDir.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(await file.arrayBuffer());
      await writable.close();
      return name;
    }
    // Original files are never deleted by Koali: removing a document from a project
    // keeps its file, so Undo (and other coders' copies of the project) still work.
    // ── Autosave ──
    startAutosave(intervalMs = 2e3) {
      if (this._autosaveTimer) clearInterval(this._autosaveTimer);
      this._autosaveTimer = setInterval(() => this.saveIfDirty(), intervalMs);
    }
    stopAutosave() {
      if (this._autosaveTimer) {
        clearInterval(this._autosaveTimer);
        this._autosaveTimer = null;
      }
    }
    async saveIfDirty() {
      if (!this.state.isDirty || !this.dirHandle) return;
      const dirty = this.state.getDirtyPaths();
      this.state.clearDirty();
      try {
        const promises = [];
        if (dirty.has("project")) {
          promises.push(this.writeJSON("koali.json", this.state.get("project")));
        }
        if (dirty.has("codebook")) {
          promises.push(this.writeJSON("codebook.json", this.state.get("codebook")));
        }
        if (dirty.has("sources")) {
          promises.push(this.writeJSON("sources/manifest.json", { sources: this.state.get("sources.manifest") }));
        }
        if (dirty.has("notes")) {
          promises.push(this.writeJSON("notes/manifest.json", { notes: this.state.get("notes.manifest") }));
          for (const [id, note] of Object.entries(this.state.get("notes.items") || {})) {
            promises.push(this.writeJSON(`notes/${id}.json`, note));
          }
        }
        if (dirty.has("themes")) {
          promises.push(this.writeJSON("themes.json", this.state.get("themes")));
        }
        if (dirty.has("queries")) {
          promises.push(this.writeJSON("queries/saved-queries.json", { queries: this.state.get("queries.saved") }));
        }
        for (const path of dirty) {
          if (path.startsWith("codings.")) {
            const sourceId = path.split(".")[1];
            if (sourceId) {
              const data = this.state.get(`codings.${sourceId}`);
              if (data) {
                promises.push(this.writeJSON(`coding/${sourceId}.coding.json`, data));
              }
            }
          }
        }
        await Promise.all(promises);
        this.state.set("ui.status", "Saved", { trackDirty: false });
      } catch (e) {
        console.error("Autosave failed:", e);
        this.state.set("ui.status", "Save failed!", { trackDirty: false });
        for (const p of dirty) this.state._dirty.add(p);
      }
    }
    async saveAll() {
      for (const key of ["project", "codebook", "sources", "codings", "notes", "themes", "queries"]) {
        this.state._dirty.add(key);
      }
      for (const sourceId of Object.keys(this.state.get("codings") || {})) {
        this.state._dirty.add(`codings.${sourceId}`);
      }
      await this.saveIfDirty();
    }
    // ── Backup ──
    async backupProject() {
      const backup = {
        _format: "koali-backup",
        _version: 1,
        _created: (/* @__PURE__ */ new Date()).toISOString(),
        project: this.state.get("project"),
        codebook: this.state.get("codebook"),
        sources: { manifest: this.state.get("sources.manifest"), groups: this.state.get("sources.groups") },
        codings: this.state.get("codings"),
        notes: { manifest: this.state.get("notes.manifest"), items: this.state.get("notes.items") },
        themes: this.state.get("themes"),
        queries: { saved: this.state.get("queries.saved") },
        activityLog: this.state.get("activityLog") || []
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${this.state.get("project.name") || "koali-project"}.koali-backup.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
    // ── IndexedDB Cache ──
    async _openDB() {
      if (this._db) return this._db;
      return new Promise((resolve, reject) => {
        const req = indexedDB.open("koali-cache", 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("parsed-documents")) {
            db.createObjectStore("parsed-documents");
          }
          if (!db.objectStoreNames.contains("preferences")) {
            db.createObjectStore("preferences");
          }
        };
        req.onsuccess = () => {
          this._db = req.result;
          resolve(this._db);
        };
        req.onerror = () => reject(req.error);
      });
    }
    async getCached(key) {
      const db = await this._openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("parsed-documents", "readonly");
        const req = tx.objectStore("parsed-documents").get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    async setCached(key, value) {
      const db = await this._openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("parsed-documents", "readwrite");
        tx.objectStore("parsed-documents").put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    async clearCache() {
      const db = await this._openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("parsed-documents", "readwrite");
        tx.objectStore("parsed-documents").clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
  };

  // app/js/utils/uuid.js
  function uuid() {
    return crypto.randomUUID();
  }
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  function isUuid(s) {
    return typeof s === "string" && UUID_RE.test(s);
  }
  var KOALI_NAMESPACE = "a0e5662d-caed-52f3-8aae-5cd0fb695f22";
  function uuidv5(name, namespace = KOALI_NAMESPACE) {
    const ns = String(namespace).replace(/[{}-]/g, "");
    const bytes = [];
    for (let i2 = 0; i2 < 32; i2 += 2) bytes.push(parseInt(ns.slice(i2, i2 + 2), 16));
    bytes.push(...new TextEncoder().encode(String(name)));
    const hash = sha1(bytes);
    hash[6] = hash[6] & 15 | 80;
    hash[8] = hash[8] & 63 | 128;
    const hex = hash.slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }
  function sha1(bytes) {
    const ml = bytes.length * 8;
    const msg = bytes.slice();
    msg.push(128);
    while (msg.length % 64 !== 56) msg.push(0);
    for (let i2 = 7; i2 >= 0; i2--) msg.push(i2 >= 4 ? 0 : ml >>> i2 * 8 & 255);
    let h0 = 1732584193, h1 = 4023233417, h2 = 2562383102, h3 = 271733878, h4 = 3285377520;
    const w = new Array(80);
    for (let off = 0; off < msg.length; off += 64) {
      for (let i2 = 0; i2 < 16; i2++) {
        w[i2] = msg[off + i2 * 4] << 24 | msg[off + i2 * 4 + 1] << 16 | msg[off + i2 * 4 + 2] << 8 | msg[off + i2 * 4 + 3];
      }
      for (let i2 = 16; i2 < 80; i2++) {
        const x2 = w[i2 - 3] ^ w[i2 - 8] ^ w[i2 - 14] ^ w[i2 - 16];
        w[i2] = x2 << 1 | x2 >>> 31;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let i2 = 0; i2 < 80; i2++) {
        const f = i2 < 20 ? b & c | ~b & d : i2 < 40 ? b ^ c ^ d : i2 < 60 ? b & c | b & d | c & d : b ^ c ^ d;
        const k = i2 < 20 ? 1518500249 : i2 < 40 ? 1859775393 : i2 < 60 ? 2400959708 : 3395469782;
        const t = (a << 5 | a >>> 27) + f + e + k + w[i2] | 0;
        e = d;
        d = c;
        c = b << 30 | b >>> 2;
        b = a;
        a = t;
      }
      h0 = h0 + a | 0;
      h1 = h1 + b | 0;
      h2 = h2 + c | 0;
      h3 = h3 + d | 0;
      h4 = h4 + e | 0;
    }
    const out = [];
    for (const h of [h0, h1, h2, h3, h4]) out.push(h >>> 24 & 255, h >>> 16 & 255, h >>> 8 & 255, h & 255);
    return out;
  }
  function normalizeGuid(raw) {
    if (raw == null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    let s = trimmed.replace(/^urn:uuid:/i, "").replace(/^\{|\}$/g, "").toLowerCase();
    if (/^[0-9a-f]{32}$/.test(s)) s = `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
    return isUuid(s) ? s : uuidv5(`refi-guid:${trimmed}`);
  }

  // app/js/models/project.js
  function createProject(name, description, userId) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    return {
      koaliVersion: "1.0",
      projectId: uuid(),
      name: name || "Untitled Project",
      description: description || "",
      created: now,
      modified: now,
      creators: [userId],
      settings: {
        defaultLanguage: "en",
        timestampFormat: "ISO8601"
      }
    };
  }

  // app/js/utils/html-safety.js
  function toText(value) {
    try {
      return String(value ?? "");
    } catch {
      return "";
    }
  }
  function escapeHtml(text) {
    return toText(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  var escapeAttr = escapeHtml;
  var HEX_COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
  function safeColor(color2, fallback = "#999999") {
    if (typeof color2 !== "string" || !HEX_COLOR.test(color2.trim())) return fallback;
    let c = color2.trim().slice(1);
    if (c.length === 3) c = c.split("").map((ch) => ch + ch).join("");
    return "#" + c.toUpperCase();
  }
  var LIST_TYPES = /* @__PURE__ */ new Set(["bullet", "ordered", "checked", "unchecked"]);
  var ALLOWED_TAGS = /* @__PURE__ */ new Set([
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "sub",
    "sup",
    "code",
    "pre",
    "ol",
    "ul",
    "li",
    "blockquote",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "span",
    "div",
    "a",
    "img"
  ]);
  var compactUrl = (u) => String(u ?? "").replace(/[\u0000-\u0020\u007F]/g, "");
  var SAFE_LINK = /^(https?:|mailto:)/i;
  var SAFE_IMAGE = /^(data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=]*$|https?:)/i;
  var COLOUR_VALUE = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(,\s*(0|1|0?\.\d+)\s*)?\)|[a-z]{3,20})$/i;
  function safeStyle(style) {
    const kept = [];
    for (const decl of String(style ?? "").split(";")) {
      const m = decl.match(/^\s*(color|background-color)\s*:\s*(.+?)\s*$/i);
      if (m && COLOUR_VALUE.test(m[2])) kept.push(`${m[1].toLowerCase()}: ${m[2]}`);
    }
    return kept.join("; ");
  }
  function parseInert(html) {
    return new DOMParser().parseFromString(String(html ?? ""), "text/html");
  }
  function copySafeAttributes(from, to, tag) {
    const cls = (from.getAttribute("class") || "").split(/\s+/).filter((c) => /^ql-[\w-]+$/.test(c)).join(" ");
    if (cls) to.setAttribute("class", cls);
    const style = safeStyle(from.getAttribute("style"));
    if (style) to.setAttribute("style", style);
    if (tag === "li" && LIST_TYPES.has(from.getAttribute("data-list"))) to.setAttribute("data-list", from.getAttribute("data-list"));
    if (tag === "div" && /^[\w+#-]{1,30}$/.test(from.getAttribute("data-language") || "")) to.setAttribute("data-language", from.getAttribute("data-language"));
    if (tag === "span" && from.hasAttribute("data-value")) to.setAttribute("data-value", from.getAttribute("data-value"));
    if (tag === "a") {
      const href = compactUrl(from.getAttribute("href"));
      if (SAFE_LINK.test(href)) {
        to.setAttribute("href", href);
        to.setAttribute("rel", "noopener noreferrer");
        to.setAttribute("target", "_blank");
      }
    }
    if (tag === "img") {
      const src = compactUrl(from.getAttribute("src"));
      if (SAFE_IMAGE.test(src)) to.setAttribute("src", src);
      if (from.hasAttribute("alt")) to.setAttribute("alt", from.getAttribute("alt"));
      for (const k of ["width", "height"]) if (/^\d{1,5}$/.test(from.getAttribute(k) || "")) to.setAttribute(k, from.getAttribute(k));
    }
  }
  function sanitizeNoteHtml(html) {
    const doc = parseInert(html);
    const out = document.createElement("div");
    function copy(node, target) {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          target.appendChild(document.createTextNode(child.textContent));
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const tag = child.tagName.toLowerCase();
          if (tag === "script" || tag === "style" || tag === "template") continue;
          if (tag === "iframe") {
            const src = compactUrl(child.getAttribute("src"));
            if (SAFE_LINK.test(src)) {
              const a = document.createElement("a");
              a.setAttribute("href", src);
              a.setAttribute("rel", "noopener noreferrer");
              a.setAttribute("target", "_blank");
              a.textContent = src;
              target.appendChild(a);
            }
            continue;
          }
          if (ALLOWED_TAGS.has(tag)) {
            const el2 = document.createElement(tag);
            copySafeAttributes(child, el2, tag);
            copy(child, el2);
            target.appendChild(el2);
          } else {
            copy(child, target);
          }
        }
      }
    }
    copy(doc.body, out);
    return out.innerHTML;
  }
  var BLOCK_TAGS = /* @__PURE__ */ new Set(["p", "div", "li", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "tr"]);
  var CELL_TAGS = /* @__PURE__ */ new Set(["td", "th"]);
  function htmlToPlainText(html) {
    const doc = parseInert(html);
    let text = "";
    function walk(node) {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          text += child.textContent;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const tag = child.tagName.toLowerCase();
          if (tag === "script" || tag === "style") continue;
          if (tag === "br") {
            text += "\n";
            continue;
          }
          walk(child);
          if (BLOCK_TAGS.has(tag) && !text.endsWith("\n")) text += "\n";
          else if (CELL_TAGS.has(tag) && text && !/[\t\n]$/.test(text)) text += "	";
        }
      }
    }
    walk(doc.body);
    return text.replace(/\n+$/, "");
  }

  // app/js/components/project-home.js
  function initProjectHome(state2, storage2) {
    const btnCreate = document.getElementById("btn-create-project");
    const btnOpen = document.getElementById("btn-open-project");
    const nameInput = document.getElementById("input-user-name");
    const recentEl = document.getElementById("recent-projects");
    const warningEl = document.getElementById("no-fs-warning");
    if (!storage2.hasFileSystemAccess) {
      warningEl.classList.remove("hidden");
      btnCreate.disabled = true;
      btnOpen.disabled = true;
      return;
    }
    const savedUser = localStorage.getItem("koali-user");
    if (savedUser) {
      const user = JSON.parse(savedUser);
      state2.set("user", user, { trackDirty: false });
      nameInput.value = user.displayName || "";
    } else {
      const user = { id: uuid(), displayName: "", color: "#2196F3" };
      state2.set("user", user, { trackDirty: false });
    }
    nameInput.addEventListener("change", () => {
      const user = state2.get("user");
      user.displayName = nameInput.value.trim();
      state2.set("user", user, { trackDirty: false });
      localStorage.setItem("koali-user", JSON.stringify(user));
    });
    renderRecent();
    btnCreate.addEventListener("click", async () => {
      try {
        ensureUser();
        await storage2.pickFolder();
        const manifest = createProject("Untitled Project", "", state2.get("user.id"));
        const name = prompt("Project name:", "My Research Project");
        if (name === null) return;
        manifest.name = name || "Untitled Project";
        await storage2.createProject(manifest);
        state2.set("project", manifest);
        state2.set("codebook", { version: 1, modified: manifest.created, modifiedBy: state2.get("user.id"), codes: [] });
        state2.set("sources", { manifest: [], activeSourceId: null });
        state2.set("codings", {});
        state2.set("notes", { manifest: [], items: {} });
        state2.set("themes", { version: 1, themes: [] });
        state2.set("queries", { saved: [] });
        state2.set("ui.view", "workspace", { trackDirty: false });
        addRecent(manifest.name);
      } catch (e) {
        if (e.name !== "AbortError") {
          console.error("Create project failed:", e);
          alert("Failed to create project: " + e.message);
        }
      }
    });
    btnOpen.addEventListener("click", async () => {
      try {
        ensureUser();
        await storage2.pickFolder();
        const data = await storage2.openProject();
        state2.set("project", data.project);
        state2.set("codebook", data.codebook);
        state2.set("sources", data.sources);
        state2.set("codings", data.codings);
        state2.set("notes", data.notes);
        state2.set("themes", data.themes);
        state2.set("queries", data.queries);
        state2.set("conflicts", data.conflicts);
        state2.set("ui.view", "workspace", { trackDirty: false });
        addRecent(data.project.name);
        if (data.conflicts.length > 0) {
          state2.set("ui.modal", "conflicts", { trackDirty: false });
        }
      } catch (e) {
        if (e.name !== "AbortError") {
          console.error("Open project failed:", e);
          alert("Failed to open project: " + e.message);
        }
      }
    });
    function ensureUser() {
      const user = state2.get("user");
      if (!user.displayName) {
        const name = nameInput.value.trim() || prompt("Enter your name:");
        if (!name) throw new Error("Name required");
        user.displayName = name;
        nameInput.value = name;
        state2.set("user", user, { trackDirty: false });
        localStorage.setItem("koali-user", JSON.stringify(user));
      }
    }
    function addRecent(name) {
      const recent = JSON.parse(localStorage.getItem("koali-recent") || "[]");
      const filtered = recent.filter((r) => r.name !== name);
      filtered.unshift({ name, lastOpened: (/* @__PURE__ */ new Date()).toISOString() });
      localStorage.setItem("koali-recent", JSON.stringify(filtered.slice(0, 10)));
      renderRecent();
    }
    function renderRecent() {
      const recent = JSON.parse(localStorage.getItem("koali-recent") || "[]");
      if (recent.length === 0) {
        recentEl.innerHTML = "";
        return;
      }
      recentEl.innerHTML = `<h3>Recent Projects</h3>` + recent.map((r) => `<div class="recent-item">${escapeHtml(r.name)}</div>`).join("");
    }
  }

  // app/js/models/source.js
  var TYPE_MAP = {
    ".pdf": "pdf",
    ".docx": "docx",
    ".doc": "doc",
    ".txt": "text",
    ".vtt": "transcript-vtt",
    ".srt": "transcript-srt",
    ".json": "transcript-zoom-json"
  };
  var ICON_MAP = {
    "pdf": "📄",
    "docx": "📄",
    "doc": "📄",
    "text": "📝",
    "transcript-vtt": "🎙",
    "transcript-srt": "🎙",
    "transcript-zoom-json": "🎙",
    "transcript-teams-docx": "🎙"
  };
  function detectSourceType(filename) {
    const ext = "." + filename.split(".").pop().toLowerCase();
    return TYPE_MAP[ext] || "text";
  }
  function getSourceIcon(type) {
    return ICON_MAP[type] || "📄";
  }
  function createSourceEntry(filename, originalName, type, userId, extra = {}) {
    return {
      id: uuid(),
      filename,
      originalName: originalName || filename,
      title: originalName || filename,
      type,
      imported: (/* @__PURE__ */ new Date()).toISOString(),
      importedBy: userId,
      size: extra.size || 0,
      pageCount: extra.pageCount || null,
      duration: extra.duration || null,
      speakers: extra.speakers || [],
      attributes: extra.attributes || {}
    };
  }
  function isTranscriptType(type) {
    return type.startsWith("transcript-");
  }

  // app/js/parsers/text.js
  async function parseText(file) {
    const text = await file.text();
    return {
      type: "text",
      text,
      pages: [{ pageNum: 1, text }]
    };
  }

  // app/js/parsers/vtt.js
  async function parseVTT(file) {
    const text = typeof file === "string" ? file : await file.text();
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const cues = [];
    const speakerSet = /* @__PURE__ */ new Set();
    let i2 = 0;
    if (lines[i2] && lines[i2].startsWith("WEBVTT")) {
      i2++;
      while (i2 < lines.length && lines[i2].trim() !== "") i2++;
      i2++;
    }
    while (i2 < lines.length) {
      while (i2 < lines.length && lines[i2].trim() === "") i2++;
      if (i2 >= lines.length) break;
      let cueId = null;
      if (i2 + 1 < lines.length && lines[i2 + 1].includes("-->")) {
        cueId = lines[i2].trim();
        i2++;
      }
      if (!lines[i2] || !lines[i2].includes("-->")) {
        i2++;
        continue;
      }
      const tsMatch = lines[i2].match(
        /(\d{1,2}:?\d{2}:\d{2}[.,]\d{3})\s*-->\s*(\d{1,2}:?\d{2}:\d{2}[.,]\d{3})/
      );
      if (!tsMatch) {
        i2++;
        continue;
      }
      const startTime = normalizeTimestamp(tsMatch[1]);
      const endTime = normalizeTimestamp(tsMatch[2]);
      i2++;
      const textLines = [];
      while (i2 < lines.length && lines[i2].trim() !== "") {
        textLines.push(lines[i2]);
        i2++;
      }
      const rawText = textLines.join(" ");
      const { speaker, text: cueText } = extractSpeaker(rawText);
      if (speaker) speakerSet.add(speaker);
      cues.push({
        index: cues.length,
        cueId,
        startTime,
        endTime,
        speaker: speaker || null,
        text: cueText
      });
    }
    return {
      type: "transcript-vtt",
      cues,
      speakers: Array.from(speakerSet),
      text: cues.map((c) => c.text).join("\n")
    };
  }
  function extractSpeaker(text) {
    if (text.trimStart().startsWith("<v ")) {
      const closeAngle = text.indexOf(">");
      if (closeAngle > 3) {
        const speaker = text.substring(text.indexOf("<v ") + 3, closeAngle).trim();
        const rest = text.substring(closeAngle + 1);
        return { speaker, text: stripHtml(rest).trim() };
      }
    }
    const cleaned = stripHtml(text);
    const match = cleaned.match(/^([^:]{1,50}):\s*(.+)$/s);
    if (match) {
      return { speaker: match[1].trim(), text: match[2].trim() };
    }
    return { speaker: null, text: cleaned.trim() };
  }
  function stripHtml(text) {
    return text.replace(/<[^>]*>/g, "");
  }
  function normalizeTimestamp(ts) {
    const parts = ts.replace(",", ".").split(":");
    if (parts.length === 2) {
      return "00:" + parts.join(":");
    }
    return parts.join(":");
  }

  // app/js/parsers/srt.js
  async function parseSRT(file) {
    const text = typeof file === "string" ? file : await file.text();
    const blocks = text.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/);
    const cues = [];
    const speakerSet = /* @__PURE__ */ new Set();
    for (const block of blocks) {
      const lines = block.trim().split("\n");
      if (lines.length < 3) continue;
      const tsMatch = lines[1].match(
        /(\d{2}:\d{2}:\d{2}[.,]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[.,]\d{3})/
      );
      if (!tsMatch) continue;
      const startTime = tsMatch[1].replace(",", ".");
      const endTime = tsMatch[2].replace(",", ".");
      const rawText = lines.slice(2).join(" ").replace(/<[^>]*>/g, "");
      const { speaker, text: cueText } = extractSpeaker2(rawText);
      if (speaker) speakerSet.add(speaker);
      cues.push({
        index: cues.length,
        startTime,
        endTime,
        speaker: speaker || null,
        text: cueText
      });
    }
    return {
      type: "transcript-srt",
      cues,
      speakers: Array.from(speakerSet),
      text: cues.map((c) => c.text).join("\n")
    };
  }
  function extractSpeaker2(text) {
    const match = text.match(/^([^:]{1,50}):\s*(.+)$/s);
    if (match) {
      return { speaker: match[1].trim(), text: match[2].trim() };
    }
    return { speaker: null, text: text.trim() };
  }

  // app/js/parsers/zoom-json.js
  async function parseZoomJSON(file) {
    const text = typeof file === "string" ? file : await file.text();
    const data = JSON.parse(text);
    const speakerSet = /* @__PURE__ */ new Set();
    const cues = [];
    const timeline = data.timeline || data.segments || data.results || [];
    for (let i2 = 0; i2 < timeline.length; i2++) {
      const entry = timeline[i2];
      const speaker = entry.speaker_name || entry.speaker || entry.username || null;
      if (speaker) speakerSet.add(speaker);
      const startMs = entry.start_time || entry.start || entry.startTime || 0;
      const endMs = entry.end_time || entry.end || entry.endTime || 0;
      cues.push({
        index: i2,
        startTime: msToTimestamp(startMs),
        endTime: msToTimestamp(endMs),
        speaker,
        text: (entry.text || entry.content || "").trim()
      });
    }
    return {
      type: "transcript-zoom-json",
      cues,
      speakers: Array.from(speakerSet),
      meetingTopic: data.meeting_topic || data.topic || "",
      text: cues.map((c) => c.text).join("\n")
    };
  }
  function msToTimestamp(ms) {
    const totalSec = Math.floor(ms / 1e3);
    const hours = String(Math.floor(totalSec / 3600)).padStart(2, "0");
    const minutes = String(Math.floor(totalSec % 3600 / 60)).padStart(2, "0");
    const seconds = String(totalSec % 60).padStart(2, "0");
    const millis = String(ms % 1e3).padStart(3, "0");
    return `${hours}:${minutes}:${seconds}.${millis}`;
  }

  // app/js/parsers/docx.js
  async function parseDOCX(file) {
    const arrayBuffer = await file.arrayBuffer();
    const result = await mammoth.convertToHtml({ arrayBuffer });
    const textResult = await mammoth.extractRawText({ arrayBuffer });
    const text = textResult.value;
    if (isTeamsTranscript(text)) {
      return parseTeamsTranscript(text);
    }
    return {
      type: "docx",
      html: result.value,
      text,
      messages: result.messages,
      pages: [{ pageNum: 1, text }]
    };
  }
  function isTeamsTranscript(text) {
    const lines = text.split("\n").slice(0, 30);
    const tsPattern = /^\d+:\d+:\d+\.\d+\s*-->\s*\d+:\d+:\d+\.\d+/;
    if (lines.some((l) => l.trim() === "WEBVTT")) return false;
    const matches = lines.filter((l) => tsPattern.test(l.trim()));
    return matches.length >= 2;
  }
  function parseTeamsTranscript(text) {
    const lines = text.split("\n");
    const cues = [];
    const speakerSet = /* @__PURE__ */ new Set();
    const tsPattern = /^(\d+:\d+:\d+\.\d+)\s*-->\s*(\d+:\d+:\d+\.\d+)/;
    let i2 = 0;
    while (i2 < lines.length) {
      const line = lines[i2].trim();
      if (!line) {
        i2++;
        continue;
      }
      const tsMatch = line.match(tsPattern);
      if (!tsMatch) {
        i2++;
        continue;
      }
      const startTime = normalizeTeamsTimestamp(tsMatch[1]);
      const endTime = normalizeTeamsTimestamp(tsMatch[2]);
      i2++;
      while (i2 < lines.length && !lines[i2].trim()) i2++;
      const speaker = i2 < lines.length ? lines[i2].trim() : "";
      if (speaker) speakerSet.add(speaker);
      i2++;
      const textLines = [];
      while (i2 < lines.length) {
        const nextLine = lines[i2].trim();
        if (!nextLine || tsPattern.test(nextLine)) break;
        textLines.push(nextLine);
        i2++;
      }
      cues.push({
        index: cues.length,
        startTime,
        endTime,
        speaker: speaker || null,
        text: textLines.join(" ")
      });
    }
    return {
      type: "transcript-teams-docx",
      cues,
      speakers: Array.from(speakerSet),
      text: cues.map((c) => c.text).join("\n")
    };
  }
  function normalizeTeamsTimestamp(ts) {
    const parts = ts.split(":");
    while (parts.length < 3) parts.unshift("0");
    const [h, m, sAndMs] = parts;
    const [sec, ms] = sAndMs.split(".");
    return `${h.padStart(2, "0")}:${m.padStart(2, "0")}:${sec.padStart(2, "0")}.${(ms || "0").padEnd(3, "0")}`;
  }

  // app/js/parsers/pdf.js
  async function parsePDF(file) {
    const arrayBuffer = await file.arrayBuffer();
    const pdfjsLib = window.pdfjsLib;
    if (!pdfjsLib) throw new Error("PDF.js library not loaded");
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const pages = [];
    const allText = [];
    for (let i2 = 1; i2 <= pdf.numPages; i2++) {
      const page = await pdf.getPage(i2);
      const textContent = await page.getTextContent();
      const viewport = page.getViewport({ scale: 1 });
      const items = textContent.items.map((item) => ({
        str: item.str,
        x: item.transform[4],
        y: viewport.height - item.transform[5],
        width: item.width,
        height: item.height,
        fontName: item.fontName
      }));
      const pageText = textContent.items.map((item) => item.str).join(" ");
      allText.push(pageText);
      pages.push({
        pageNum: i2,
        text: pageText,
        items,
        width: viewport.width,
        height: viewport.height
      });
    }
    return {
      type: "pdf",
      pages,
      text: allText.join("\n\n"),
      pageCount: pdf.numPages
    };
  }

  // app/js/components/source-panel.js
  var parserMap = {
    "text": parseText,
    "transcript-vtt": parseVTT,
    "transcript-srt": parseSRT,
    "transcript-zoom-json": parseZoomJSON,
    "docx": parseDOCX,
    "pdf": parsePDF
  };
  function initSourcePanel(state2, storage2) {
    const listEl = document.getElementById("source-list");
    const noteListEl = document.getElementById("note-list");
    const btnImport = document.getElementById("btn-import");
    const btnNewNote = document.getElementById("btn-new-note");
    let sourceSearchQuery = "";
    function renderSources() {
      const sources = state2.get("sources.manifest") || [];
      const activeId = state2.get("sources.activeSourceId");
      const groups = state2.get("sources.groups") || [];
      if (sources.length === 0 && !sourceSearchQuery) {
        listEl.innerHTML = '<div class="empty-state" style="height:80px;font-size:13px;">No sources yet. Click Import to add documents.</div>';
        return;
      }
      const filtered = sourceSearchQuery ? sources.filter((s) => s.title.toLowerCase().includes(sourceSearchQuery)) : sources;
      const groupedSourceIds = new Set(groups.flatMap((g) => g.sourceIds));
      const ungrouped = filtered.filter((s) => !groupedSourceIds.has(s.id));
      let html = "";
      html += `<div style="padding:4px 8px;"><input type="search" id="source-search-input" placeholder="Search sources..." class="search-input" value="${escapeHtml(sourceSearchQuery)}" /></div>`;
      for (const group of groups) {
        const groupSources = filtered.filter((s) => group.sourceIds.includes(s.id));
        if (groupSources.length === 0 && sourceSearchQuery) continue;
        html += `<div class="source-group-header" data-group-id="${escapeAttr(group.id)}">
        <span>▼ ${escapeHtml(group.name)} (${groupSources.length})</span>
      </div>`;
        html += groupSources.map((s) => renderSourceItem(s, activeId)).join("");
      }
      if (ungrouped.length > 0 || !sourceSearchQuery && groups.length > 0) {
        if (groups.length > 0) {
          html += `<div class="source-group-header"><span>Ungrouped (${ungrouped.length})</span></div>`;
        }
        html += ungrouped.map((s) => renderSourceItem(s, activeId)).join("");
      }
      listEl.innerHTML = html;
      const searchInput = listEl.querySelector("#source-search-input");
      if (searchInput) {
        searchInput.addEventListener("input", (e) => {
          sourceSearchQuery = e.target.value.trim().toLowerCase();
          renderSources();
        });
      }
      listEl.querySelectorAll(".source-item").forEach((el2) => {
        el2.addEventListener("click", () => {
          state2.set("sources.activeSourceId", el2.dataset.id, { trackDirty: false });
        });
        el2.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          showSourceContextMenu(e, el2.dataset.id);
        });
      });
    }
    function renderSourceItem(s, activeId) {
      return `<div class="source-item ${s.id === activeId ? "active" : ""}" data-id="${escapeAttr(s.id)}">
      <span class="source-icon">${getSourceIcon(s.type)}</span>
      <span class="source-name" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</span>
    </div>`;
    }
    let noteSearchQuery = "";
    function renderNotes() {
      const notes = state2.get("notes.manifest") || [];
      const items = state2.get("notes.items") || {};
      if (notes.length === 0 && !noteSearchQuery) {
        noteListEl.innerHTML = '<div class="empty-state" style="height:60px;font-size:13px;">No notes yet.</div>';
        return;
      }
      const allNotes = notes.map((ref) => items[ref.id]).filter(Boolean);
      const filtered = noteSearchQuery ? allNotes.filter((m) => m.title.toLowerCase().includes(noteSearchQuery) || (m.tags || []).some((t) => t.toLowerCase().includes(noteSearchQuery))) : allNotes;
      let html = `<div style="padding:4px 8px;"><input type="search" id="note-search-input" placeholder="Search notes..." class="search-input" value="${escapeHtml(noteSearchQuery)}" /></div>`;
      html += filtered.map((note) => {
        const date = note.modified ? new Date(note.modified).toLocaleDateString() : "";
        const author = note.createdBy || "";
        const meta = [date, author].filter(Boolean).join(" · ");
        return `<div class="note-item" data-id="${escapeAttr(note.id)}">
        <div>📝 ${escapeHtml(note.title)}</div>
        ${meta ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">${escapeHtml(meta)}</div>` : ""}
      </div>`;
      }).join("");
      noteListEl.innerHTML = html;
      const searchInput = noteListEl.querySelector("#note-search-input");
      if (searchInput) {
        searchInput.addEventListener("input", (e) => {
          noteSearchQuery = e.target.value.trim().toLowerCase();
          renderNotes();
        });
      }
      noteListEl.querySelectorAll(".note-item").forEach((el2) => {
        el2.addEventListener("click", () => {
          window.dispatchEvent(new CustomEvent("koali-edit-note", { detail: { noteId: el2.dataset.id } }));
        });
      });
    }
    state2.subscribe("sources", renderSources);
    state2.subscribe("notes", renderNotes);
    btnImport.addEventListener("click", async () => {
      try {
        const fileHandles = await window.showOpenFilePicker({
          multiple: true,
          types: [
            {
              description: "Documents",
              accept: {
                "application/pdf": [".pdf"],
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
                "text/plain": [".txt"],
                "text/vtt": [".vtt"],
                "application/x-subrip": [".srt"],
                "application/json": [".json"]
              }
            }
          ]
        });
        for (const handle of fileHandles) {
          await importFile(handle);
        }
      } catch (e) {
        if (e.name !== "AbortError") {
          console.error("Import failed:", e);
          alert("Import failed: " + e.message);
        }
      }
    });
    async function importFile(handle) {
      const file = await handle.getFile();
      const type = detectSourceType(file.name);
      state2.set("ui.status", `Importing ${file.name}...`, { trackDirty: false });
      const parser = parserMap[type];
      if (!parser) {
        alert(`Unsupported file type: ${file.name}`);
        return;
      }
      let parsed;
      try {
        parsed = await parser(file);
      } catch (e) {
        console.error("Parse error:", e);
        alert(`Failed to parse ${file.name}: ${e.message}`);
        return;
      }
      const actualType = parsed.type || type;
      const storedName = await storage2.importSourceFile(file);
      const entry = createSourceEntry(storedName, file.name, actualType, state2.get("user.id"), {
        size: file.size,
        pageCount: parsed.pageCount || parsed.pages?.length || null,
        speakers: parsed.speakers || []
      });
      await storage2.setCached(`parsed-${entry.id}`, parsed);
      const manifest = [...state2.get("sources.manifest") || [], entry];
      state2.set("sources.manifest", manifest);
      state2.set(`codings.${entry.id}`, {
        sourceId: entry.id,
        version: 0,
        modified: null,
        segments: []
      });
      state2.set("ui.status", `Imported ${file.name}`, { trackDirty: false });
    }
    function showSourceContextMenu(e, sourceId) {
      const menu = document.getElementById("context-menu");
      const sources = state2.get("sources.manifest") || [];
      const source = sources.find((s) => s.id === sourceId);
      if (!source) return;
      const groups = state2.get("sources.groups") || [];
      menu.innerHTML = `
      <div class="context-menu-item" data-action="rename">Rename</div>
      <div class="context-menu-item" data-action="metadata">Edit Metadata</div>
      <div class="context-menu-sep"></div>
      ${groups.length > 0 ? groups.map((g) => `<div class="context-menu-item" data-action="add-to-group" data-group-id="${escapeAttr(g.id)}">Add to "${escapeHtml(g.name)}"</div>`).join("") : ""}
      <div class="context-menu-item" data-action="new-group">Create Group...</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item danger" data-action="delete">Delete</div>
    `;
      menu.style.left = e.clientX + "px";
      menu.style.top = e.clientY + "px";
      menu.classList.remove("hidden");
      menu.querySelectorAll(".context-menu-item").forEach((item) => {
        item.addEventListener("click", () => {
          menu.classList.add("hidden");
          const action = item.dataset.action;
          if (action === "rename") {
            const newTitle = prompt("Rename document:", source.title);
            if (newTitle && newTitle !== source.title) {
              source.title = newTitle;
              state2.set("sources.manifest", [...sources]);
            }
          } else if (action === "metadata") {
            showMetadataDialog(source);
          } else if (action === "add-to-group") {
            const groupId = item.dataset.groupId;
            const groups2 = state2.get("sources.groups") || [];
            const group = groups2.find((g) => g.id === groupId);
            if (group && !group.sourceIds.includes(sourceId)) {
              group.sourceIds.push(sourceId);
              state2.set("sources.groups", [...groups2]);
            }
          } else if (action === "new-group") {
            const name = prompt("Group name:");
            if (!name) return;
            const groups2 = state2.get("sources.groups") || [];
            groups2.push({ id: crypto.randomUUID(), name, sourceIds: [sourceId] });
            state2.set("sources.groups", groups2);
          } else if (action === "delete") {
            if (confirm(`Remove “${source.title}” from this project? Its coded segments are removed too. You can undo this with Ctrl+Z, and the original file stays in the project folder.`)) {
              state2.pushUndo();
              const filtered = sources.filter((s) => s.id !== sourceId);
              state2.set("sources.manifest", filtered);
              if (state2.get("sources.activeSourceId") === sourceId) {
                state2.set("sources.activeSourceId", null, { trackDirty: false });
              }
              const codings = state2.get("codings");
              delete codings[sourceId];
              state2.set("codings", codings);
            }
          }
        }, { once: true });
      });
    }
    function showMetadataDialog(source) {
      const modal = document.getElementById("modal-content");
      const attrs = source.attributes || {};
      const attrRows = Object.entries(attrs).map(
        ([k, v]) => `<div class="form-row" style="margin-bottom:6px;"><input type="text" class="attr-key" value="${escapeHtml(k)}" placeholder="Key" style="flex:1" /><input type="text" class="attr-val" value="${escapeHtml(v)}" placeholder="Value" style="flex:1" /></div>`
      ).join("");
      modal.innerHTML = `
      <div class="modal-header"><h2>Edit Metadata</h2><button class="modal-close" id="meta-close">&times;</button></div>
      <div class="modal-body">
        <div class="form-group"><label>Title</label><input type="text" id="meta-title" value="${escapeHtml(source.title)}" /></div>
        <div class="form-group"><label>Description</label><textarea id="meta-desc" rows="2">${escapeHtml(source.description || "")}</textarea></div>
        <div class="form-group"><label>Custom Attributes</label>
          <div id="meta-attrs">${attrRows}</div>
          <button class="btn btn-small" id="meta-add-attr" style="margin-top:6px;">+ Add Attribute</button>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="meta-cancel">Cancel</button>
        <button class="btn btn-primary" id="meta-save">Save</button>
      </div>
    `;
      state2.set("ui.modal", "metadata", { trackDirty: false });
      modal.querySelector("#meta-close").addEventListener("click", () => state2.set("ui.modal", null, { trackDirty: false }));
      modal.querySelector("#meta-cancel").addEventListener("click", () => state2.set("ui.modal", null, { trackDirty: false }));
      modal.querySelector("#meta-add-attr").addEventListener("click", () => {
        const div = document.createElement("div");
        div.className = "form-row";
        div.style.marginBottom = "6px";
        div.innerHTML = '<input type="text" class="attr-key" placeholder="Key" style="flex:1" /><input type="text" class="attr-val" placeholder="Value" style="flex:1" />';
        modal.querySelector("#meta-attrs").appendChild(div);
      });
      modal.querySelector("#meta-save").addEventListener("click", () => {
        source.title = modal.querySelector("#meta-title").value.trim() || source.title;
        source.description = modal.querySelector("#meta-desc").value.trim();
        const newAttrs = {};
        const keys = modal.querySelectorAll(".attr-key");
        const vals = modal.querySelectorAll(".attr-val");
        keys.forEach((k, i2) => {
          const key = k.value.trim();
          if (key) newAttrs[key] = vals[i2]?.value || "";
        });
        source.attributes = newAttrs;
        state2.set("sources.manifest", [...state2.get("sources.manifest") || []]);
        state2.set("ui.modal", null, { trackDirty: false });
      });
    }
    btnNewNote.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("koali-new-note"));
    });
    renderSources();
    renderNotes();
  }

  // app/js/text/canonical.js
  var TEXT_VERSION = 1;
  var ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
  function replaceIllegalChars(text) {
    return String(text ?? "").replace(ILLEGAL, "�").replace(/^\uFEFF/, "⁠");
  }
  function normalizeNewlines(text) {
    text = String(text ?? "");
    if (!text.includes("\r")) return { text, mapOffset: (o) => o };
    const removedBefore = [];
    let out = "";
    for (let i2 = 0; i2 < text.length; i2++) {
      const ch = text[i2];
      if (ch === "\r") {
        if (text[i2 + 1] === "\n") {
          removedBefore.push(i2);
          continue;
        }
        out += "\n";
      } else {
        out += ch;
      }
    }
    const mapOffset = (o) => o - countLessThan(removedBefore, o);
    return { text: out, mapOffset };
  }
  function countLessThan(sorted, value) {
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (sorted[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function sanitizeText(text) {
    const nl = normalizeNewlines(text);
    return { text: replaceIllegalChars(nl.text), mapOffset: nl.mapOffset };
  }
  function buildPlain(rawText) {
    const { text, mapOffset } = sanitizeText(rawText);
    return { text, render: { v: 1, kind: "plain", textVersion: TEXT_VERSION }, mapOffset };
  }
  function formatCueTime(t) {
    const ms = typeof t === "number" ? t : parseTimestampMs(t);
    if (ms == null) return "00:00:00";
    const total = Math.floor(ms / 1e3);
    const h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  function parseTimestampMs(ts) {
    if (typeof ts !== "string") return null;
    const m = ts.trim().replace(",", ".").match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
    if (!m) return null;
    const [, h = "0", mi, s, frac = "0"] = m;
    return ((+h * 60 + +mi) * 60 + +s) * 1e3 + +frac.padEnd(3, "0");
  }
  var SPEAKER_LABEL = /^([^:\n]{1,200}): /;
  var NO_SPEAKER_MARK = "– ";
  function buildTranscript(cues) {
    const lines = [];
    const renderCues = [];
    let pos = 0;
    for (const cue of cues || []) {
      const time = `[${formatCueTime(cue.startTime)}] `;
      const speakerName = cue.speaker ? replaceIllegalChars(String(cue.speaker).replace(/[\r\n]/g, " ").replace(/:/g, "∶")) : "";
      const body = replaceIllegalChars(String(cue.text ?? "").replace(/[\r\n]/g, " "));
      const speaker = speakerName ? `${speakerName}: ` : SPEAKER_LABEL.test(body) ? NO_SPEAKER_MARK : "";
      const line = time + speaker + body;
      if (lines.length) pos += 1;
      renderCues.push({
        start: pos,
        // line start
        speakerStart: pos + time.length,
        // == textStart when no speaker
        textStart: pos + time.length + speaker.length,
        end: pos + line.length,
        // line end (exclusive, before "\n")
        startMs: parseTimestampMs(cue.startTime),
        endMs: parseTimestampMs(cue.endTime),
        speaker: speakerName || null
      });
      lines.push(line);
      pos += line.length;
    }
    return {
      text: lines.join("\n"),
      render: { v: 1, kind: "transcript", textVersion: TEXT_VERSION, cues: renderCues }
    };
  }
  function buildPdf(pages) {
    const parts = [];
    const renderPages = [];
    let pos = 0;
    for (const page of pages || []) {
      const body = replaceIllegalChars(String(page.text ?? "").replace(/\r\n?/g, "\n"));
      if (parts.length) pos += 2;
      renderPages.push({ pageNum: page.pageNum, start: pos, end: pos + body.length });
      parts.push(body);
      pos += body.length;
    }
    return {
      text: parts.join("\n\n"),
      render: { v: 1, kind: "pdf", textVersion: TEXT_VERSION, pages: renderPages }
    };
  }
  var BLOCK_CLOSE = /* @__PURE__ */ new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "td", "th", "blockquote", "div", "pre", "dt", "dd", "caption"]);
  var BLOCK_OPEN = /* @__PURE__ */ new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol", "table", "blockquote", "div", "pre", "dl", "dt", "dd"]);
  var browserText = (s) => s.replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  var escapeAttrValue = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  function safeTag(t) {
    if (t.closing) return `</${t.name}>`;
    const attrs = {};
    for (const m of t.raw.matchAll(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
      attrs[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? "");
    }
    let out = `<${t.name}`;
    if (t.name === "img") {
      if (/^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(attrs.src || "")) out += ` src="${escapeAttrValue(attrs.src)}"`;
      if (attrs.alt) out += ` alt="${escapeAttrValue(attrs.alt)}"`;
    } else if (t.name === "td" || t.name === "th") {
      for (const k of ["colspan", "rowspan"]) if (/^\d{1,3}$/.test(attrs[k] || "")) out += ` ${k}="${attrs[k]}"`;
    }
    return out + (/\/\s*>$/.test(t.raw) ? " />" : ">");
  }
  var NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
      if (e[0] === "#") {
        const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try {
          return String.fromCodePoint(cp);
        } catch {
          return m;
        }
      }
      return NAMED_ENTITIES[e] ?? m;
    });
  }
  function escapeText(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function tokenizeHtml(html) {
    const tokens = [];
    const re = /<!--[\s\S]*?-->|<\/?[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>/g;
    let last = 0, m;
    while (m = re.exec(html)) {
      if (m.index > last) tokens.push({ type: "text", raw: html.slice(last, m.index) });
      const raw = m[0];
      if (raw.startsWith("<!--")) tokens.push({ type: "comment", raw });
      else {
        const tm = raw.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/);
        tokens.push({ type: "tag", raw, closing: tm[1] === "/", name: tm[2].toLowerCase() });
      }
      last = re.lastIndex;
    }
    if (last < html.length) tokens.push({ type: "text", raw: html.slice(last) });
    return tokens;
  }
  var NEUTRALISE = /* @__PURE__ */ new Set(["script", "style", "iframe", "object", "embed", "frame", "frameset", "form", "input", "button", "textarea", "select", "link", "meta", "base", "svg", "math"]);
  function sanitizeHtmlForDisplay(rawHtml) {
    let out = "";
    for (const t of tokenizeHtml(String(rawHtml ?? ""))) {
      if (t.type === "text") out += t.raw;
      else if (t.type === "comment") continue;
      else if (NEUTRALISE.has(t.name)) out += t.closing ? "</span>" : "<span hidden>";
      else out += safeTag(t);
    }
    return out;
  }
  var DROPS_LEADING_NEWLINE = /* @__PURE__ */ new Set(["pre", "listing", "textarea"]);
  function* textTokens(tokens) {
    let dropNewline = false;
    for (const t of tokens) {
      if (t.type === "text") {
        let raw = t.raw;
        if (dropNewline) raw = raw.replace(/^(\r\n|\r|\n)/, "");
        dropNewline = false;
        yield { token: t, raw };
      } else {
        dropNewline = t.type === "tag" && !t.closing && DROPS_LEADING_NEWLINE.has(t.name);
        yield { token: t, raw: null };
      }
    }
  }
  function htmlTextContent(html) {
    let text = "";
    for (const { token, raw } of textTokens(tokenizeHtml(String(html ?? "")))) if (token.type === "text") text += browserText(decodeEntities(raw));
    return text;
  }
  function buildDocx(rawHtml) {
    let html = "";
    let text = "";
    let origPos = 0;
    const insertions = [];
    const insertNewline = () => {
      html += "\n";
      text += "\n";
      insertions.push(origPos);
    };
    let skipping = null;
    for (const { token: t, raw: textRaw } of textTokens(tokenizeHtml(String(rawHtml ?? "")))) {
      if (skipping) {
        if (t.type === "tag" && t.closing && t.name === skipping) skipping = null;
        else if (t.type === "text") origPos += browserText(decodeEntities(textRaw)).length;
        continue;
      }
      if (t.type === "tag" && !t.closing && (t.name === "script" || t.name === "style")) {
        skipping = t.name;
        continue;
      }
      if (t.type === "text") {
        const decoded = browserText(decodeEntities(textRaw));
        origPos += decoded.length;
        const clean = replaceIllegalChars(decoded);
        html += escapeText(clean);
        text += clean;
      } else if (t.type === "comment") {
        continue;
      } else if (t.closing && BLOCK_CLOSE.has(t.name)) {
        if (text && !text.endsWith("\n")) insertNewline();
        html += safeTag(t);
      } else if (!t.closing && t.name === "br") {
        html += safeTag(t);
        insertNewline();
      } else {
        if (!t.closing && BLOCK_OPEN.has(t.name) && text && !text.endsWith("\n")) insertNewline();
        html += safeTag(t);
      }
    }
    return {
      text,
      render: { v: 1, kind: "html", textVersion: TEXT_VERSION, html },
      insertions
    };
  }

  // app/js/components/document-viewer.js
  var parserMap2 = {
    "text": parseText,
    "transcript-vtt": parseVTT,
    "transcript-srt": parseSRT,
    "transcript-zoom-json": parseZoomJSON,
    "docx": parseDOCX,
    // parseDOCX detects Teams transcripts and returns this type, so the
    // stored source type must map back to the same parser.
    "transcript-teams-docx": parseDOCX,
    "pdf": parsePDF
  };
  function initDocumentViewer(state2, storage2) {
    const viewer = document.getElementById("document-viewer");
    const toolbar = document.getElementById("document-toolbar");
    const titleEl = document.getElementById("doc-title");
    const searchEl = document.getElementById("doc-search");
    let currentParsed = null;
    let currentSourceId = null;
    let contentRoot = null;
    state2.subscribe("sources.activeSourceId", async (sourceId) => {
      if (!sourceId) {
        viewer.innerHTML = '<div class="empty-state">Select a document from the left panel to begin coding.</div>';
        toolbar.classList.add("hidden");
        currentParsed = null;
        currentSourceId = null;
        return;
      }
      const sources = state2.get("sources.manifest") || [];
      const source = sources.find((s) => s.id === sourceId);
      if (!source) return;
      currentSourceId = sourceId;
      toolbar.classList.remove("hidden");
      titleEl.textContent = source.title;
      viewer.innerHTML = '<div class="empty-state">Loading...</div>';
      let parsed = await storage2.getCached(`parsed-${sourceId}`);
      if (!parsed) {
        try {
          const file = await storage2.readFile(`sources/${source.filename}`);
          const parser = parserMap2[source.type];
          if (!parser) {
            viewer.innerHTML = `<div class="empty-state">Unsupported file type: ${escapeHtml(source.type)}</div>`;
            return;
          }
          parsed = await parser(file);
          await storage2.setCached(`parsed-${sourceId}`, parsed);
        } catch (e) {
          console.error("Failed to load document:", e);
          viewer.innerHTML = `<div class="empty-state">Failed to load document: ${escapeHtml(e.message)}</div>`;
          return;
        }
      }
      currentParsed = parsed;
      renderDocument(parsed, source);
    });
    state2.subscribe("codings", () => {
      if (currentSourceId && contentRoot) {
        renderHighlights();
      }
    });
    function renderDocument(parsed, source) {
      viewer.innerHTML = "";
      const container = document.createElement("div");
      container.className = "doc-content";
      contentRoot = container;
      if (isTranscriptType(source.type) || parsed.cues) {
        renderTranscript(container, parsed);
      } else if (parsed.html) {
        renderHTML(container, parsed);
      } else if (parsed.pages && parsed.pages.length > 1) {
        renderPages(container, parsed);
      } else {
        renderPlainText(container, parsed);
      }
      viewer.appendChild(container);
      setupSelectionHandler();
      renderHighlights();
    }
    function renderTranscript(container, parsed) {
      const cues = parsed.cues || [];
      for (const cue of cues) {
        const row = document.createElement("div");
        row.className = "transcript-cue";
        row.dataset.cueIndex = cue.index;
        const timeEl = document.createElement("span");
        timeEl.className = "cue-time";
        timeEl.textContent = cue.startTime || "";
        const speakerEl = document.createElement("span");
        speakerEl.className = "cue-speaker";
        speakerEl.textContent = cue.speaker || "";
        const textEl2 = document.createElement("span");
        textEl2.className = "cue-text";
        textEl2.textContent = cue.text;
        row.appendChild(timeEl);
        row.appendChild(speakerEl);
        row.appendChild(textEl2);
        container.appendChild(row);
      }
    }
    function renderHTML(container, parsed) {
      const div = document.createElement("div");
      div.className = "doc-html-content";
      div.innerHTML = sanitizeHtmlForDisplay(parsed.html);
      container.appendChild(div);
    }
    function renderPages(container, parsed) {
      for (const page of parsed.pages) {
        const pageDiv = document.createElement("div");
        pageDiv.className = "doc-page";
        pageDiv.dataset.page = page.pageNum;
        const numEl = document.createElement("div");
        numEl.className = "doc-page-num";
        numEl.textContent = `Page ${page.pageNum}`;
        const textEl2 = document.createElement("div");
        textEl2.className = "doc-page-text";
        textEl2.textContent = page.text;
        pageDiv.appendChild(numEl);
        pageDiv.appendChild(textEl2);
        container.appendChild(pageDiv);
      }
    }
    function renderPlainText(container, parsed) {
      const pre = document.createElement("div");
      pre.className = "doc-plain-text";
      pre.style.whiteSpace = "pre-wrap";
      pre.textContent = parsed.text || "";
      container.appendChild(pre);
    }
    function setupSelectionHandler() {
      viewer.addEventListener("mouseup", handleSelection);
      contentRoot.addEventListener("click", (e) => {
        const mark = e.target.closest(".code-highlight");
        if (!mark) return;
        e.stopPropagation();
        const codeId = mark.dataset.codeId;
        if (codeId) {
          state2.set("ui.activeCodeId", codeId, { trackDirty: false });
        }
      });
      contentRoot.addEventListener("contextmenu", (e) => {
        const mark = e.target.closest(".code-highlight");
        if (!mark) return;
        e.preventDefault();
        e.stopPropagation();
        const segmentId = mark.dataset.segmentId;
        const codeId = mark.dataset.codeId;
        if (!segmentId || !codeId) return;
        const codings = state2.get(`codings.${currentSourceId}`);
        const segment = codings?.segments?.find((s) => s.id === segmentId);
        const codes = state2.get("codebook.codes") || [];
        const code = codes.find((c) => c.id === codeId);
        if (segment && code) {
          showSegmentPopover(e, segment, code);
        }
      });
    }
    function handleSelection() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !contentRoot) {
        return;
      }
      if (!contentRoot.contains(sel.anchorNode) || !contentRoot.contains(sel.focusNode)) {
        return;
      }
      const range = sel.getRangeAt(0);
      const text = sel.toString().trim();
      if (!text) return;
      const startOffset = computeOffset(contentRoot, range.startContainer, range.startOffset);
      const endOffset = computeOffset(contentRoot, range.endContainer, range.endOffset);
      if (startOffset < 0 || endOffset < 0 || endOffset <= startOffset) return;
      const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
      const endEl = range.endContainer.nodeType === Node.ELEMENT_NODE ? range.endContainer : range.endContainer.parentElement;
      let cueInfo = null;
      const startCue = startEl?.closest(".transcript-cue");
      const endCue = endEl?.closest(".transcript-cue");
      if (startCue) {
        cueInfo = {
          startCueIndex: parseInt(startCue.dataset.cueIndex),
          endCueIndex: endCue ? parseInt(endCue.dataset.cueIndex) : parseInt(startCue.dataset.cueIndex)
        };
      }
      let pageInfo = null;
      const startPage = startEl?.closest(".doc-page");
      if (startPage) {
        pageInfo = { page: parseInt(startPage.dataset.page) };
      }
      let speaker = null;
      if (startCue) {
        const speakerEl = startCue.querySelector(".cue-speaker");
        if (speakerEl) speaker = speakerEl.textContent;
      }
      state2.set("ui.selectedText", {
        sourceId: currentSourceId,
        start: { offset: startOffset, ...pageInfo, ...cueInfo ? { cueIndex: cueInfo.startCueIndex } : {} },
        end: { offset: endOffset, ...cueInfo ? { cueIndex: cueInfo.endCueIndex } : {} },
        text,
        speaker
      }, { trackDirty: false });
    }
    function computeOffset(root, node, offset) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (offset < node.childNodes.length) {
          node = node.childNodes[offset];
          offset = 0;
          if (node.nodeType === Node.ELEMENT_NODE) {
            const inner = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            if (inner.nextNode()) {
              node = inner.currentNode;
              offset = 0;
            }
          }
        } else {
          const inner = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let last = null;
          while (inner.nextNode()) last = inner.currentNode;
          if (last) {
            node = last;
            offset = last.textContent.length;
          }
        }
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let charCount = 0;
      while (walker.nextNode()) {
        if (walker.currentNode === node) {
          return charCount + offset;
        }
        charCount += walker.currentNode.textContent.length;
      }
      return -1;
    }
    function renderHighlights() {
      contentRoot.querySelectorAll(".code-highlight").forEach((el2) => {
        const parent = el2.parentNode;
        while (el2.firstChild) parent.insertBefore(el2.firstChild, el2);
        parent.removeChild(el2);
      });
      contentRoot.querySelectorAll(".highlight-tag").forEach((el2) => el2.remove());
      contentRoot.normalize();
      const codings = state2.get(`codings.${currentSourceId}`);
      if (!codings || !codings.segments || codings.segments.length === 0) return;
      const codes = state2.get("codebook.codes") || [];
      const codeMap = {};
      for (const c of codes) codeMap[c.id] = c;
      const sortedSegments = [...codings.segments].sort((a, b) => {
        return (b.start?.offset || 0) - (a.start?.offset || 0);
      });
      for (const segment of sortedSegments) {
        const code = codeMap[segment.codeId];
        if (!code) continue;
        try {
          const range = offsetToRange(contentRoot, segment.start.offset, segment.end.offset);
          if (!range) continue;
          const mark = document.createElement("mark");
          mark.className = "code-highlight";
          mark.style.backgroundColor = hexToRGBA(safeColor(code.color, "#FFD700"), 0.3);
          mark.dataset.segmentId = segment.id;
          mark.dataset.codeId = segment.codeId;
          mark.title = code.name;
          highlightRange(range, mark);
          if (segment.noteId) {
            const domMark = contentRoot.querySelector(`.code-highlight[data-segment-id="${escapeAttr(segment.id)}"]`);
            if (domMark) {
              const noteTag = document.createElement("span");
              noteTag.className = "highlight-tag highlight-note-tag";
              noteTag.textContent = "📝";
              noteTag.dataset.noteId = segment.noteId;
              noteTag.addEventListener("click", (ev) => {
                ev.stopPropagation();
                window.dispatchEvent(new CustomEvent("koali-edit-note", { detail: { noteId: segment.noteId } }));
              });
              noteTag.addEventListener("mouseenter", (ev) => showNoteTooltip(ev, segment.noteId));
              noteTag.addEventListener("mouseleave", hideNoteTooltip);
              domMark.style.position = "relative";
              domMark.appendChild(noteTag);
            }
          }
        } catch (e) {
          console.warn("Could not highlight segment:", segment.id, e.message);
        }
      }
    }
    function highlightRange(range, mark) {
      try {
        range.surroundContents(mark);
        return;
      } catch (_) {
      }
      const doc = range.startContainer.ownerDocument;
      const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (range.intersectsNode(node)) {
          textNodes.push(node);
        }
      }
      for (const node of textNodes) {
        const clone = mark.cloneNode(false);
        let target = node;
        if (node === range.startContainer && range.startOffset > 0) {
          target = node.splitText(range.startOffset);
        }
        if (target === range.endContainer && range.endOffset < target.textContent.length) {
          target.splitText(range.endOffset);
        } else if (node === range.endContainer && range.endOffset < node.textContent.length) {
          node.splitText(range.endOffset);
          target = node;
        }
        target.parentNode.insertBefore(clone, target);
        clone.appendChild(target);
      }
    }
    function offsetToRange(root, startOffset, endOffset) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let charCount = 0;
      let startNode = null, startOff = 0;
      let endNode = null, endOff = 0;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const len = node.textContent.length;
        if (!startNode && charCount + len > startOffset) {
          startNode = node;
          startOff = startOffset - charCount;
        }
        if (!endNode && charCount + len >= endOffset) {
          endNode = node;
          endOff = endOffset - charCount;
          break;
        }
        charCount += len;
      }
      if (!startNode || !endNode) return null;
      const range = document.createRange();
      range.setStart(startNode, startOff);
      range.setEnd(endNode, endOff);
      return range;
    }
    function showSegmentPopover(e, segment, code) {
      document.querySelectorAll(".segment-popover").forEach((el2) => el2.remove());
      const popover = document.createElement("div");
      popover.className = "segment-popover";
      popover.style.left = e.clientX + "px";
      popover.style.top = e.clientY + "px";
      const hasNote = !!segment.noteId;
      popover.innerHTML = `
      <div class="segment-popover-header">
        <span class="code-color" style="background:${safeColor(code.color)}"></span>
        <strong>${escapeHtml(code.name)}</strong>
      </div>
      <div class="segment-popover-text">${escapeHtml((segment.text || "").slice(0, 80))}${(segment.text || "").length > 80 ? "..." : ""}</div>
      <div class="segment-popover-actions">
        <button class="btn btn-small segment-note-btn">${hasNote ? "View Note" : "Add Note"}</button>
        <button class="btn btn-small btn-danger segment-uncode-btn">Remove Code</button>
      </div>
    `;
      document.body.appendChild(popover);
      popover.querySelector(".segment-note-btn").addEventListener("click", () => {
        popover.remove();
        if (segment.noteId) {
          window.dispatchEvent(new CustomEvent("koali-edit-note", { detail: { noteId: segment.noteId } }));
        } else {
          window.dispatchEvent(new CustomEvent("koali-new-note", {
            detail: { segmentId: segment.id, sourceId: currentSourceId, segmentText: segment.text }
          }));
        }
      });
      popover.querySelector(".segment-uncode-btn").addEventListener("click", () => {
        state2.pushUndo();
        const coding = state2.get(`codings.${currentSourceId}`);
        if (coding) {
          coding.segments = coding.segments.filter((s) => s.id !== segment.id);
          coding.version++;
          coding.modified = (/* @__PURE__ */ new Date()).toISOString();
          state2.set(`codings.${currentSourceId}`, { ...coding });
        }
        popover.remove();
      });
      const closeHandler = (ev) => {
        if (!popover.contains(ev.target)) {
          popover.remove();
          document.removeEventListener("click", closeHandler);
        }
      };
      setTimeout(() => document.addEventListener("click", closeHandler), 0);
    }
    let noteTooltipEl = null;
    function showNoteTooltip(e, noteId) {
      hideNoteTooltip();
      const note = state2.get(`notes.items.${noteId}`);
      if (!note) return;
      noteTooltipEl = document.createElement("div");
      noteTooltipEl.className = "note-tooltip";
      const plainContent = htmlToPlainText(note.content || "");
      const preview = plainContent.slice(0, 200) + (plainContent.length > 200 ? "..." : "");
      noteTooltipEl.innerHTML = `<div class="note-tooltip-title">${escapeHtml(note.title || "Untitled Note")}</div>` + (preview ? `<div class="note-tooltip-content">${escapeHtml(preview)}</div>` : "") + (note.type ? `<div class="note-tooltip-type">${escapeHtml(note.type)}</div>` : "");
      document.body.appendChild(noteTooltipEl);
      const rect = e.target.getBoundingClientRect();
      noteTooltipEl.style.left = Math.min(rect.left, window.innerWidth - 320) + "px";
      noteTooltipEl.style.top = rect.bottom + 6 + "px";
    }
    function hideNoteTooltip() {
      if (noteTooltipEl) {
        noteTooltipEl.remove();
        noteTooltipEl = null;
      }
    }
    searchEl.addEventListener("input", () => {
      const query = searchEl.value.trim().toLowerCase();
      if (!query || !contentRoot) return;
      const walker = document.createTreeWalker(contentRoot, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const idx = walker.currentNode.textContent.toLowerCase().indexOf(query);
        if (idx !== -1) {
          const range = document.createRange();
          range.setStart(walker.currentNode, idx);
          range.setEnd(walker.currentNode, idx + query.length);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          walker.currentNode.parentElement.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
      }
    });
  }
  function hexToRGBA(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // app/js/models/codebook.js
  var DEFAULT_COLORS = [
    "#E63946",
    "#457B9D",
    "#2A9D8F",
    "#E9C46A",
    "#F4A261",
    "#264653",
    "#6A4C93",
    "#1982C4",
    "#8AC926",
    "#FF595E",
    "#FFCA3A",
    "#6A0572",
    "#AB83A1",
    "#F15BB5",
    "#00BBF9",
    "#00F5D4",
    "#9B5DE5",
    "#FEE440",
    "#F72585",
    "#4CC9F0"
  ];
  var colorIndex = 0;
  function nextColor() {
    const color2 = DEFAULT_COLORS[colorIndex % DEFAULT_COLORS.length];
    colorIndex++;
    return color2;
  }
  function createCode(name, description, color2, parentId, userId) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    return {
      id: uuid(),
      name: name || "New Code",
      description: description || "",
      color: color2 || nextColor(),
      parentId: parentId || null,
      created: now,
      createdBy: userId,
      modified: now,
      modifiedBy: userId,
      children: [],
      deleted: false
    };
  }
  function addCodeToList(codes, newCode) {
    const updated = [...codes, newCode];
    if (newCode.parentId) {
      const parent = updated.find((c) => c.id === newCode.parentId);
      if (parent && !parent.children.includes(newCode.id)) {
        parent.children = [...parent.children, newCode.id];
      }
    }
    return updated;
  }
  function updateCode(codes, codeId, changes, userId) {
    return codes.map((c) => {
      if (c.id === codeId) {
        return { ...c, ...changes, modified: (/* @__PURE__ */ new Date()).toISOString(), modifiedBy: userId };
      }
      return c;
    });
  }
  function deleteCode(codes, codeId) {
    let updated = codes.map((c) => {
      if (c.id === codeId) return { ...c, deleted: true };
      if (c.children.includes(codeId)) {
        return { ...c, children: c.children.filter((id) => id !== codeId) };
      }
      return c;
    });
    const toDelete = [codeId];
    let found = true;
    while (found) {
      found = false;
      for (const c of updated) {
        if (!c.deleted && toDelete.includes(c.parentId)) {
          toDelete.push(c.id);
          found = true;
        }
      }
    }
    return updated.map((c) => toDelete.includes(c.id) ? { ...c, deleted: true } : c);
  }
  function isSelfOrDescendant(codes, ancestorId, id) {
    const byId = new Map(codes.map((c) => [c.id, c]));
    const seen = /* @__PURE__ */ new Set();
    for (let cur = id; cur != null && !seen.has(cur); cur = byId.get(cur)?.parentId) {
      if (cur === ancestorId) return true;
      seen.add(cur);
    }
    return false;
  }
  function withChildrenFromParents(codes) {
    const kids = /* @__PURE__ */ new Map();
    for (const c of codes) if (!c.deleted && c.parentId != null) {
      if (!kids.has(c.parentId)) kids.set(c.parentId, []);
      kids.get(c.parentId).push(c.id);
    }
    return codes.map((c) => {
      const next = kids.get(c.id) || [];
      const prev = c.children || [];
      return prev.length === next.length && prev.every((id, i2) => id === next[i2]) ? c : { ...c, children: next };
    });
  }
  function moveCode(codes, codeId, newParentId) {
    if (newParentId != null && isSelfOrDescendant(codes, codeId, newParentId)) return codes;
    return withChildrenFromParents(codes.map((c) => c.id === codeId ? { ...c, parentId: newParentId || null } : c));
  }
  function mergeCodes(codes, sourceCodeId, targetCodeId) {
    const source = codes.find((c) => c.id === sourceCodeId);
    const sourceParent = source ? source.parentId ?? null : null;
    const updated = codes.map((c) => {
      if (c.id === sourceCodeId) return { ...c, deleted: true };
      if (c.parentId === sourceCodeId) {
        const onPathToTarget = isSelfOrDescendant(codes, c.id, targetCodeId);
        return { ...c, parentId: onPathToTarget ? sourceParent : targetCodeId };
      }
      return c;
    });
    return { codes: withChildrenFromParents(updated), remapping: { [sourceCodeId]: targetCodeId } };
  }
  function codesToTree(codes) {
    const active = codes.filter((c) => !c.deleted);
    const byId = new Map(active.map((c) => [c.id, c]));
    const inLoop = (c) => {
      const seen = /* @__PURE__ */ new Set();
      for (let cur = byId.get(c.parentId); cur; cur = byId.get(cur.parentId)) {
        if (cur.id === c.id) return true;
        if (seen.has(cur.id)) return false;
        seen.add(cur.id);
      }
      return false;
    };
    const effectiveParent = (c) => c.parentId != null && byId.has(c.parentId) && !inLoop(c) ? c.parentId : null;
    const childrenOf = /* @__PURE__ */ new Map();
    for (const c of active) {
      const p = effectiveParent(c);
      if (!childrenOf.has(p)) childrenOf.set(p, []);
      childrenOf.get(p).push(c);
    }
    function buildNode(code) {
      return { ...code, childNodes: (childrenOf.get(code.id) || []).map(buildNode) };
    }
    return (childrenOf.get(null) || []).map(buildNode);
  }
  function codesToCSV(codes, segmentCounts = {}) {
    const header = "Code ID,Code Name,Parent,Description,Color,Created,Created By,Segment Count";
    const rows = codes.filter((c) => !c.deleted).map((c) => {
      const parent = c.parentId ? codes.find((p) => p.id === c.parentId)?.name || "" : "";
      const count = segmentCounts[c.id] || 0;
      return [c.id, csvEscape(c.name), csvEscape(parent), csvEscape(c.description), c.color, c.created, c.createdBy, count].join(",");
    });
    return [header, ...rows].join("\n");
  }
  function csvEscape(str2) {
    if (!str2) return "";
    if (str2.includes(",") || str2.includes('"') || str2.includes("\n")) {
      return '"' + str2.replace(/"/g, '""') + '"';
    }
    return str2;
  }

  // app/js/models/coding.js
  function createSegment(codeId, start, end, text, userId, speaker = null) {
    return {
      id: uuid(),
      codeId,
      start,
      end,
      text,
      speaker,
      created: (/* @__PURE__ */ new Date()).toISOString(),
      createdBy: userId,
      noteId: null
    };
  }
  function remapCode(segments, oldCodeId, newCodeId) {
    return segments.map((s) => {
      if (s.codeId === oldCodeId) return { ...s, codeId: newCodeId };
      return s;
    });
  }
  function countSegmentsByCode(allCodings) {
    const counts = {};
    for (const coding of Object.values(allCodings)) {
      for (const seg of coding.segments || []) {
        counts[seg.codeId] = (counts[seg.codeId] || 0) + 1;
      }
    }
    return counts;
  }

  // app/js/models/theme.js
  var THEME_COLORS = [
    "#8B5CF6",
    "#EC4899",
    "#14B8A6",
    "#F59E0B",
    "#6366F1",
    "#EF4444",
    "#10B981",
    "#3B82F6",
    "#F97316",
    "#84CC16"
  ];
  var themeColorIndex = 0;
  function nextThemeColor() {
    const color2 = THEME_COLORS[themeColorIndex % THEME_COLORS.length];
    themeColorIndex++;
    return color2;
  }
  function createTheme(name, description, color2, codeIds, userId) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    return {
      id: uuid(),
      name: name || "New Theme",
      description: description || "",
      color: color2 || nextThemeColor(),
      codeIds: codeIds || [],
      created: now,
      createdBy: userId,
      modified: now,
      modifiedBy: userId,
      noteId: null,
      deleted: false
    };
  }
  function updateTheme(themes, themeId, changes, userId) {
    return themes.map((t) => {
      if (t.id === themeId) {
        return { ...t, ...changes, modified: (/* @__PURE__ */ new Date()).toISOString(), modifiedBy: userId };
      }
      return t;
    });
  }
  function deleteTheme(themes, themeId) {
    return themes.map((t) => t.id === themeId ? { ...t, deleted: true } : t);
  }
  function addCodesToTheme(themes, themeId, codeIds, userId) {
    return themes.map((t) => {
      if (t.id === themeId) {
        const merged = [.../* @__PURE__ */ new Set([...t.codeIds, ...codeIds])];
        return { ...t, codeIds: merged, modified: (/* @__PURE__ */ new Date()).toISOString(), modifiedBy: userId };
      }
      return t;
    });
  }
  function removeCodesFromTheme(themes, themeId, codeIds, userId) {
    return themes.map((t) => {
      if (t.id === themeId) {
        return {
          ...t,
          codeIds: t.codeIds.filter((id) => !codeIds.includes(id)),
          modified: (/* @__PURE__ */ new Date()).toISOString(),
          modifiedBy: userId
        };
      }
      return t;
    });
  }
  function getThemeSegments(theme, codings, codes) {
    const codeIdSet = new Set(theme.codeIds);
    const segments = [];
    for (const [sourceId, coding] of Object.entries(codings)) {
      for (const seg of coding.segments || []) {
        if (codeIdSet.has(seg.codeId)) {
          segments.push({ ...seg, sourceId });
        }
      }
    }
    return segments;
  }
  function getThemesForCode(themes, codeId) {
    return themes.filter((t) => !t.deleted && t.codeIds.includes(codeId));
  }

  // app/js/utils/export.js
  function notesToCSV(notes) {
    const header = "Note ID,Title,Type,Tags,Linked Type,Linked ID,Content,Created By,Created,Modified By,Modified";
    const active = (notes || []).filter((n) => !n.deleted);
    const rows = active.map((n) => [
      n.id,
      csvEscape2(n.title || ""),
      csvEscape2(n.type || ""),
      csvEscape2((n.tags || []).join("; ")),
      csvEscape2(n.linkedTo?.type || ""),
      csvEscape2(n.linkedTo?.id || ""),
      csvEscape2(n.content || ""),
      csvEscape2(n.createdBy || ""),
      n.created || "",
      csvEscape2(n.modifiedBy || ""),
      n.modified || ""
    ].join(","));
    return [header, ...rows].join("\n");
  }
  function themesToCSV(themes, codes, codings) {
    const codeMap = {};
    for (const c of codes || []) codeMap[c.id] = c;
    const segCounts = {};
    for (const coding of Object.values(codings || {})) {
      for (const seg of coding.segments || []) {
        const cid = seg.codeId;
        segCounts[cid] = (segCounts[cid] || 0) + 1;
      }
    }
    const header = "Theme ID,Name,Description,Color,Code Count,Segment Count,Codes,Created By,Created,Modified By,Modified";
    const active = (themes || []).filter((t) => !t.deleted);
    const rows = active.map((t) => {
      const codeNames = (t.codeIds || []).map((id) => codeMap[id]?.name || "").filter(Boolean);
      const segCount = (t.codeIds || []).reduce((sum, id) => sum + (segCounts[id] || 0), 0);
      return [
        t.id,
        csvEscape2(t.name || ""),
        csvEscape2(t.description || ""),
        t.color || "",
        (t.codeIds || []).length,
        segCount,
        csvEscape2(codeNames.join("; ")),
        csvEscape2(t.createdBy || ""),
        t.created || "",
        csvEscape2(t.modifiedBy || ""),
        t.modified || ""
      ].join(",");
    });
    return [header, ...rows].join("\n");
  }
  function allCodedSegmentsToCSV(codings, sources, codes) {
    const sourceMap = {};
    for (const s of sources || []) sourceMap[s.id] = s;
    const codeMap = {};
    for (const c of codes || []) codeMap[c.id] = c;
    const header = "Segment ID,Document,Location,Speaker,Text,Code,Code Color,Coded By,Coded At";
    const rows = [];
    for (const [sourceId, coding] of Object.entries(codings || {})) {
      const src = sourceMap[sourceId];
      const docName = src ? src.title : sourceId;
      for (const seg of coding.segments || []) {
        if (seg.deleted) continue;
        const code = codeMap[seg.codeId];
        const location = seg.start?.page ? `Page ${seg.start.page}` : seg.start?.cueIndex != null ? `Cue ${seg.start.cueIndex}` : `Offset ${seg.start?.offset || 0}`;
        rows.push([
          seg.id,
          csvEscape2(docName),
          csvEscape2(location),
          csvEscape2(seg.speaker || ""),
          csvEscape2(seg.text || ""),
          csvEscape2(code?.name || ""),
          code?.color || "",
          csvEscape2(seg.createdBy || ""),
          seg.created || ""
        ].join(","));
      }
    }
    return [header, ...rows].join("\n");
  }
  function queryResultsToCSV(results, query, sources) {
    const sourceMap = {};
    for (const s of sources || []) sourceMap[s.id] = s;
    const header = "Segment ID,Document,Location,Speaker,Text,Code,Coded By,Coded At";
    const rows = results.map((r) => {
      const src = sourceMap[r.sourceId];
      const docName = src ? src.title : r.sourceId;
      const location = r.segment.start?.page ? `Page ${r.segment.start.page}` : r.segment.start?.cueIndex != null ? `Cue ${r.segment.start.cueIndex}` : `Offset ${r.segment.start?.offset || 0}`;
      return [
        r.segment.id,
        csvEscape2(docName),
        csvEscape2(location),
        csvEscape2(r.segment.speaker || ""),
        csvEscape2(r.segment.text),
        csvEscape2(r.code?.name || ""),
        r.segment.createdBy,
        r.segment.created
      ].join(",");
    });
    return [header, ...rows].join("\n");
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  function downloadCSV(csvString, filename) {
    const blob = new Blob([csvString], { type: "text/csv;charset=utf-8;" });
    downloadBlob(blob, filename);
  }
  function downloadDataURL(dataURL, filename) {
    const a = document.createElement("a");
    a.href = dataURL;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
  function printCodebookPDF(codes, segmentCounts = {}) {
    const active = codes.filter((c) => !c.deleted);
    const codeMap = {};
    for (const c of active) codeMap[c.id] = c;
    function renderCodeRow(code, depth) {
      const parent = code.parentId ? codeMap[code.parentId]?.name || "" : "";
      const count = segmentCounts[code.id] || 0;
      const indent = depth * 20;
      return `
      <tr>
        <td style="padding-left:${indent + 8}px;">
          <span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${safeColor(code.color)};margin-right:6px;vertical-align:middle;"></span>
          <strong>${esc(code.name)}</strong>
        </td>
        <td>${esc(parent)}</td>
        <td>${esc(code.description)}</td>
        <td style="text-align:center;">${count}</td>
      </tr>
    `;
    }
    function buildTree(codes2) {
      const roots = codes2.filter((c) => !c.parentId);
      function children(parentId) {
        return codes2.filter((c) => c.parentId === parentId);
      }
      function renderNode(code, depth) {
        let html2 = renderCodeRow(code, depth);
        for (const child of children(code.id)) {
          html2 += renderNode(child, depth + 1);
        }
        return html2;
      }
      return roots.map((c) => renderNode(c, 0)).join("");
    }
    const html = `<!DOCTYPE html><html><head><title>Codebook</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 13px; padding: 24px; }
      h1 { font-size: 20px; margin-bottom: 16px; }
      table { width: 100%; border-collapse: collapse; }
      th { text-align: left; font-size: 11px; text-transform: uppercase; color: #666; padding: 6px 8px; border-bottom: 2px solid #ddd; }
      td { padding: 6px 8px; border-bottom: 1px solid #eee; font-size: 13px; vertical-align: top; }
      @media print { body { padding: 0; } }
    </style></head><body>
    <h1>Codebook</h1>
    <p style="color:#666;margin-bottom:16px;">Generated ${(/* @__PURE__ */ new Date()).toLocaleDateString()} &mdash; ${active.length} codes</p>
    <table>
      <thead><tr><th>Code</th><th>Parent</th><th>Description</th><th>Segments</th></tr></thead>
      <tbody>${buildTree(active)}</tbody>
    </table>
  </body></html>`;
    const win = window.open("", "_blank");
    win.document.write(html);
    win.document.close();
    win.print();
  }
  function esc(str2) {
    if (!str2) return "";
    return str2.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function csvEscape2(str2) {
    if (!str2) return "";
    str2 = String(str2);
    if (str2.includes(",") || str2.includes('"') || str2.includes("\n")) {
      return '"' + str2.replace(/"/g, '""') + '"';
    }
    return str2;
  }

  // app/js/components/code-panel.js
  function initCodePanel(state2, storage2) {
    const treeEl = document.getElementById("code-tree");
    const searchEl = document.getElementById("code-search");
    const btnNewCode = document.getElementById("btn-new-code");
    const selectionCtx = document.getElementById("selection-context");
    const selectionText = document.getElementById("selection-text");
    const quickSearch = document.getElementById("quick-code-search");
    const quickList = document.getElementById("quick-code-list");
    const expandedNodes = /* @__PURE__ */ new Set();
    function renderTree() {
      const codes = state2.get("codebook.codes") || [];
      const filter = searchEl.value.trim().toLowerCase();
      const tree = codesToTree(codes);
      const counts = countSegmentsByCode(state2.get("codings") || {});
      const activeCodeId = state2.get("ui.activeCodeId");
      treeEl.innerHTML = "";
      for (const node of tree) {
        if (filter && !matchesFilter(node, filter)) continue;
        treeEl.appendChild(renderNode(node, 0, counts, activeCodeId, filter));
      }
      if (tree.length === 0) {
        treeEl.innerHTML = '<div class="empty-state" style="height:80px;font-size:13px;">No codes yet. Click + New Code to start.</div>';
      }
    }
    function matchesFilter(node, filter) {
      if (node.name.toLowerCase().includes(filter)) return true;
      return (node.childNodes || []).some((child) => matchesFilter(child, filter));
    }
    function renderNode(node, depth, counts, activeCodeId, filter) {
      if (filter && !matchesFilter(node, filter)) return document.createDocumentFragment();
      const div = document.createElement("div");
      div.className = "code-node";
      div.dataset.codeId = node.id;
      const row = document.createElement("div");
      row.className = "code-node-row" + (node.id === activeCodeId ? " active" : "");
      row.style.paddingLeft = 8 + depth * 16 + "px";
      const hasChildren = node.childNodes && node.childNodes.length > 0;
      const isExpanded = expandedNodes.has(node.id);
      const expander = document.createElement("span");
      expander.className = "code-expander";
      expander.textContent = hasChildren ? isExpanded ? "▼" : "▶" : "";
      expander.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isExpanded) expandedNodes.delete(node.id);
        else expandedNodes.add(node.id);
        renderTree();
      });
      const colorDot = document.createElement("span");
      colorDot.className = "code-color";
      colorDot.style.backgroundColor = node.color || "#999";
      const name = document.createElement("span");
      name.className = "code-name";
      name.textContent = node.name;
      const count = document.createElement("span");
      count.className = "code-count";
      count.textContent = counts[node.id] || 0;
      const themes = getThemesForCode(state2.get("themes.themes") || [], node.id);
      const themeBadges = document.createElement("span");
      themeBadges.className = "code-theme-badges";
      for (const theme of themes) {
        const badge = document.createElement("span");
        badge.className = "code-theme-badge";
        badge.style.backgroundColor = theme.color + "30";
        badge.style.color = theme.color;
        badge.textContent = theme.name.length > 8 ? theme.name.slice(0, 8) + "…" : theme.name;
        badge.title = theme.name;
        themeBadges.appendChild(badge);
      }
      row.appendChild(expander);
      row.appendChild(colorDot);
      row.appendChild(name);
      row.appendChild(themeBadges);
      row.appendChild(count);
      row.addEventListener("click", () => {
        const sel = state2.get("ui.selectedText");
        if (sel) {
          applyCode(node.id);
        } else {
          state2.set("ui.activeCodeId", node.id, { trackDirty: false });
          renderTree();
        }
      });
      row.addEventListener("dblclick", () => editCodeDialog(node.id));
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showCodeContextMenu(e, node.id);
      });
      row.draggable = true;
      row.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", node.id);
        row.classList.add("dragging");
      });
      row.addEventListener("dragend", () => row.classList.remove("dragging"));
      row.addEventListener("dragover", (e) => {
        e.preventDefault();
        row.classList.add("drag-over");
      });
      row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.classList.remove("drag-over");
        const draggedId = e.dataTransfer.getData("text/plain");
        if (draggedId && isSelfOrDescendant(state2.get("codebook.codes") || [], draggedId, node.id)) {
          state2.set("ui.status", "A code can’t be moved inside one of its own sub-codes", { trackDirty: false });
          return;
        }
        if (draggedId && draggedId !== node.id) {
          state2.pushUndo();
          const codes = moveCode(state2.get("codebook.codes"), draggedId, node.id);
          state2.set("codebook.codes", codes);
        }
      });
      div.appendChild(row);
      if (hasChildren) {
        const childContainer = document.createElement("div");
        childContainer.className = "code-children" + (isExpanded ? "" : " collapsed");
        for (const child of node.childNodes) {
          childContainer.appendChild(renderNode(child, depth + 1, counts, activeCodeId, filter));
        }
        div.appendChild(childContainer);
      }
      return div;
    }
    function applyCode(codeId) {
      const sel = state2.get("ui.selectedText");
      if (!sel) return;
      state2.pushUndo();
      const segment = createSegment(codeId, sel.start, sel.end, sel.text, state2.get("user.id"), sel.speaker);
      const coding = state2.get(`codings.${sel.sourceId}`) || { sourceId: sel.sourceId, version: 0, segments: [] };
      coding.segments = [...coding.segments, segment];
      coding.version++;
      coding.modified = (/* @__PURE__ */ new Date()).toISOString();
      state2.set(`codings.${sel.sourceId}`, { ...coding });
      window.getSelection()?.removeAllRanges();
      state2.set("ui.selectedText", null, { trackDirty: false });
    }
    window.addEventListener("koali-apply-code", (e) => {
      applyCode(e.detail.codeId);
    });
    document.getElementById("selection-add-note").addEventListener("click", () => {
      const sel = state2.get("ui.selectedText");
      if (!sel) return;
      window.dispatchEvent(new CustomEvent("koali-new-note", {
        detail: { sourceId: sel.sourceId, segmentText: sel.text }
      }));
    });
    state2.subscribe("ui.selectedText", (sel) => {
      if (sel) {
        selectionCtx.classList.remove("hidden");
        selectionText.textContent = sel.text.length > 200 ? sel.text.slice(0, 200) + "..." : sel.text;
        renderQuickCodeList("");
      } else {
        selectionCtx.classList.add("hidden");
        quickSearch.value = "";
      }
    });
    let quickSelectedIndex = -1;
    quickSearch.addEventListener("input", () => {
      quickSelectedIndex = -1;
      renderQuickCodeList(quickSearch.value.trim().toLowerCase());
    });
    quickSearch.addEventListener("keydown", (e) => {
      const items = quickList.querySelectorAll(".quick-code-item");
      if (e.key === "ArrowDown") {
        e.preventDefault();
        quickSelectedIndex = Math.min(quickSelectedIndex + 1, items.length - 1);
        updateQuickSelection(items);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        quickSelectedIndex = Math.max(quickSelectedIndex - 1, 0);
        updateQuickSelection(items);
      } else if (e.key === "Enter" && quickSelectedIndex >= 0 && items[quickSelectedIndex]) {
        e.preventDefault();
        applyCode(items[quickSelectedIndex].dataset.codeId);
      }
    });
    function updateQuickSelection(items) {
      items.forEach((el2, i2) => el2.classList.toggle("quick-code-selected", i2 === quickSelectedIndex));
    }
    function renderQuickCodeList(filter) {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const codings = state2.get("codings") || {};
      const usageCounts = {};
      for (const coding of Object.values(codings)) {
        for (const seg of coding.segments || []) {
          usageCounts[seg.codeId] = (usageCounts[seg.codeId] || 0) + 1;
        }
      }
      let filtered = filter ? codes.filter((c) => c.name.toLowerCase().includes(filter)) : codes;
      filtered = filtered.sort((a, b) => (usageCounts[b.id] || 0) - (usageCounts[a.id] || 0));
      quickList.innerHTML = filtered.slice(0, 15).map((c) => `
      <div class="quick-code-item" data-code-id="${escapeAttr(c.id)}">
        <span class="code-color" style="background:${safeColor(c.color)}"></span>
        <span>${escapeHtml(c.name)}</span>
        <span style="font-size:10px;color:var(--text-muted);margin-left:auto;">${usageCounts[c.id] || 0}</span>
      </div>
    `).join("");
      quickList.querySelectorAll(".quick-code-item").forEach((el2) => {
        el2.addEventListener("click", () => applyCode(el2.dataset.codeId));
      });
    }
    btnNewCode.addEventListener("click", () => newCodeDialog());
    window.addEventListener("koali-new-code", () => newCodeDialog());
    const DESCRIPTION_TEMPLATES = {
      "none": "",
      "inductive": "Definition:\n\nWhen to use:\n\nWhen not to use:\n\nExample:",
      "deductive": "Theoretical basis:\n\nDefinition:\n\nIndicators:\n\nExample:",
      "in-vivo": "Participant quote:\n\nMeaning in context:\n\nRelated concepts:"
    };
    function showCodeFormDialog(options = {}) {
      const { title, nameVal, descVal, onSave } = options;
      const modal = document.getElementById("modal-content");
      modal.innerHTML = `
      <div class="modal-header"><h2>${title || "New Code"}</h2><button class="modal-close" id="code-form-close">&times;</button></div>
      <div class="modal-body">
        <div class="form-group"><label>Code Name</label><input type="text" id="code-form-name" value="${escapeHtml(nameVal || "")}" placeholder="Enter code name" /></div>
        <div class="form-group">
          <label>Description Template</label>
          <select id="code-form-template" style="margin-bottom:6px;">
            <option value="none">None</option>
            <option value="inductive">Inductive</option>
            <option value="deductive">Deductive</option>
            <option value="in-vivo">In Vivo</option>
          </select>
        </div>
        <div class="form-group"><label>Description</label><textarea id="code-form-desc" rows="5" placeholder="Describe this code...">${escapeHtml(descVal || "")}</textarea></div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="code-form-cancel">Cancel</button>
        <button class="btn btn-primary" id="code-form-save">Save</button>
      </div>
    `;
      state2.set("ui.modal", "code-form", { trackDirty: false });
      const descField = modal.querySelector("#code-form-desc");
      modal.querySelector("#code-form-template").addEventListener("change", (e) => {
        const tmpl = DESCRIPTION_TEMPLATES[e.target.value];
        if (tmpl && !descField.value.trim()) descField.value = tmpl;
      });
      modal.querySelector("#code-form-close").addEventListener("click", () => state2.set("ui.modal", null, { trackDirty: false }));
      modal.querySelector("#code-form-cancel").addEventListener("click", () => state2.set("ui.modal", null, { trackDirty: false }));
      modal.querySelector("#code-form-save").addEventListener("click", () => {
        const name = modal.querySelector("#code-form-name").value.trim();
        if (!name) {
          alert("Please enter a code name.");
          return;
        }
        const description = descField.value.trim();
        state2.set("ui.modal", null, { trackDirty: false });
        onSave(name, description);
      });
      setTimeout(() => modal.querySelector("#code-form-name")?.focus(), 50);
    }
    function newCodeDialog(parentId = null) {
      showCodeFormDialog({
        title: "New Code",
        onSave: (name, description) => {
          state2.pushUndo();
          const code = createCode(name, description, null, parentId, state2.get("user.id"));
          const codes = addCodeToList(state2.get("codebook.codes") || [], code);
          state2.set("codebook.codes", codes);
          if (parentId) expandedNodes.add(parentId);
        }
      });
    }
    function editCodeDialog(codeId) {
      const codes = state2.get("codebook.codes") || [];
      const code = codes.find((c) => c.id === codeId);
      if (!code) return;
      showCodeFormDialog({
        title: "Edit Code",
        nameVal: code.name,
        descVal: code.description,
        onSave: (name, description) => {
          state2.pushUndo();
          const updated = updateCode(codes, codeId, { name, description }, state2.get("user.id"));
          state2.set("codebook.codes", updated);
        }
      });
    }
    function showCodeContextMenu(e, codeId) {
      const menu = document.getElementById("context-menu");
      menu.innerHTML = `
      <div class="context-menu-item" data-action="edit">Edit</div>
      <div class="context-menu-item" data-action="add-child">Add Child Code</div>
      <div class="context-menu-item" data-action="merge">Merge Into...</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item" data-action="export">Export Codebook (CSV)</div>
      <div class="context-menu-item" data-action="export-pdf">Export Codebook (PDF)</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item danger" data-action="delete">Delete</div>
    `;
      menu.style.left = e.clientX + "px";
      menu.style.top = e.clientY + "px";
      menu.classList.remove("hidden");
      menu.querySelectorAll(".context-menu-item").forEach((item) => {
        item.addEventListener("click", () => {
          menu.classList.add("hidden");
          handleCodeAction(item.dataset.action, codeId);
        }, { once: true });
      });
    }
    function handleCodeAction(action, codeId) {
      const codes = state2.get("codebook.codes") || [];
      const code = codes.find((c) => c.id === codeId);
      if (!code) return;
      switch (action) {
        case "edit":
          editCodeDialog(codeId);
          break;
        case "add-child":
          newCodeDialog(codeId);
          break;
        case "merge": {
          const targets = codes.filter((c) => c.id !== codeId && !c.deleted);
          const targetName = prompt("Merge into which code? Enter name:\n" + targets.map((c) => `  - ${c.name}`).join("\n"));
          if (!targetName) return;
          const target = targets.find((c) => c.name.toLowerCase() === targetName.toLowerCase());
          if (!target) {
            alert("Code not found.");
            return;
          }
          state2.pushUndo();
          const result = mergeCodes(codes, codeId, target.id);
          state2.set("codebook.codes", result.codes);
          const codings = state2.get("codings");
          for (const [srcId, coding] of Object.entries(codings)) {
            coding.segments = remapCode(coding.segments, codeId, target.id);
            state2.set(`codings.${srcId}`, { ...coding });
          }
          break;
        }
        case "delete":
          if (!confirm(`Delete code "${code.name}"? This will remove all associated coded segments.`)) return;
          state2.pushUndo();
          const updated = deleteCode(codes, codeId);
          state2.set("codebook.codes", updated);
          break;
        case "export": {
          const counts = countSegmentsByCode(state2.get("codings") || {});
          const csv = codesToCSV(codes, counts);
          const blob = new Blob([csv], { type: "text/csv" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "codebook.csv";
          a.click();
          URL.revokeObjectURL(url);
          break;
        }
        case "export-pdf": {
          const counts = countSegmentsByCode(state2.get("codings") || {});
          printCodebookPDF(codes, counts);
          break;
        }
      }
    }
    searchEl.addEventListener("input", renderTree);
    state2.subscribe("codebook.codes", renderTree);
    state2.subscribe("codings", renderTree);
    treeEl.addEventListener("dragover", (e) => e.preventDefault());
    treeEl.addEventListener("drop", (e) => {
      e.preventDefault();
      const draggedId = e.dataTransfer.getData("text/plain");
      if (draggedId && e.target === treeEl) {
        state2.pushUndo();
        const codes = moveCode(state2.get("codebook.codes"), draggedId, null);
        state2.set("codebook.codes", codes);
      }
    });
    renderTree();
  }

  // app/js/models/note.js
  function createNote(title, type, linkedTo, userId) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    return {
      id: uuid(),
      type: type || "analytic",
      title: title || "Untitled Note",
      content: "",
      linkedTo: linkedTo || null,
      // { type: 'code'|'source'|'segment'|null, id: string }
      created: now,
      createdBy: userId,
      modified: now,
      modifiedBy: userId,
      tags: [],
      linkedNotes: []
    };
  }
  var NOTE_TYPES = [
    { value: "analytic", label: "Analytic" },
    { value: "reflexive", label: "Reflexive" },
    { value: "procedural", label: "Procedural" },
    { value: "theoretical", label: "Theoretical" },
    { value: "other", label: "Other" }
  ];

  // app/js/components/note-editor.js
  function initNoteEditor(state2, storage2) {
    window.addEventListener("koali-new-note", (e) => openNoteModal(null, e.detail || null));
    window.addEventListener("koali-edit-note", (e) => openNoteModal(e.detail.noteId));
    function openNoteModal(noteId = null, segmentContext = null) {
      const modal = document.getElementById("modal-content");
      const existing = noteId ? state2.get(`notes.items.${noteId}`) : null;
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const sources = state2.get("sources.manifest") || [];
      const allNoteItems = state2.get("notes.items") || {};
      const allNotes = (state2.get("notes.manifest") || []).map((r) => allNoteItems[r.id]).filter(Boolean);
      modal.innerHTML = `
      <div class="modal-header">
        <h2>${existing ? "Edit Note" : "New Note"}</h2>
        <button class="modal-close" id="note-close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label>Title</label>
          <input type="text" id="note-title" value="${escapeAttr(existing?.title || "")}" placeholder="Note title..." />
        </div>
        <div class="form-row">
          <div class="form-group" style="flex:1">
            <label>Type</label>
            <select id="note-type">
              ${NOTE_TYPES.map((t) => `<option value="${t.value}" ${existing?.type === t.value ? "selected" : ""}>${t.label}</option>`).join("")}
            </select>
          </div>
          <div class="form-group" style="flex:1">
            <label>Linked To</label>
            <select id="note-link-type">
              <option value="">Standalone</option>
              <option value="code" ${existing?.linkedTo?.type === "code" ? "selected" : ""}>Code</option>
              <option value="source" ${existing?.linkedTo?.type === "source" ? "selected" : ""}>Document</option>
              <option value="segment" ${existing?.linkedTo?.type === "segment" || segmentContext?.segmentId ? "selected" : ""}>Text Segment</option>
            </select>
          </div>
          <div class="form-group" style="flex:1" id="note-link-target-group">
            <label>Target</label>
            <select id="note-link-target">
              <option value="">None</option>
            </select>
          </div>
        </div>
        ${segmentContext?.segmentText ? `<div class="form-group"><label>Linked Text</label><div class="segment-excerpt">${escapeHtml(segmentContext.segmentText.slice(0, 200))}${segmentContext.segmentText.length > 200 ? "..." : ""}</div></div>` : ""}
        <div class="form-group">
          <label>Tags (comma-separated)</label>
          <input type="text" id="note-tags" value="${escapeAttr(existing?.tags?.join(", ") || "")}" placeholder="tag1, tag2..." />
        </div>
        <div class="form-group">
          <label>Linked Notes</label>
          <select id="note-linked-notes" multiple style="height:80px;">
            ${allNotes.filter((m) => m.id !== noteId).map((m) => `<option value="${escapeAttr(m.id)}" ${(existing?.linkedNotes || []).includes(m.id) ? "selected" : ""}>${escapeHtml(m.title)}</option>`).join("")}
          </select>
          <small style="color:var(--text-secondary);font-size:11px;">Ctrl/Cmd+click to select multiple</small>
        </div>
        <div class="form-group">
          <label>Content</label>
          <div id="note-editor-quill" style="height:200px;"></div>
        </div>
      </div>
      <div class="modal-footer">
        ${existing ? '<button class="btn btn-danger" id="note-delete">Delete</button>' : ""}
        <button class="btn" id="note-cancel">Cancel</button>
        <button class="btn btn-primary" id="note-save">Save</button>
      </div>
    `;
      document.getElementById("modal-overlay").classList.remove("hidden");
      let quill = null;
      const editorEl = document.getElementById("note-editor-quill");
      if (window.Quill) {
        quill = new Quill(editorEl, {
          theme: "snow",
          modules: {
            toolbar: [
              ["bold", "italic", "underline"],
              [{ list: "ordered" }, { list: "bullet" }],
              ["clean"]
            ]
          }
        });
        if (existing?.content) {
          quill.root.innerHTML = sanitizeNoteHtml(existing.content);
        }
      } else {
        editorEl.innerHTML = `<textarea id="note-textarea" style="width:100%;height:200px;font-family:inherit;padding:8px;">${escapeHtml(existing?.content || "")}</textarea>`;
      }
      const linkTypeEl = document.getElementById("note-link-type");
      const linkTargetEl = document.getElementById("note-link-target");
      function updateLinkTargets() {
        const type = linkTypeEl.value;
        if (type === "code") {
          linkTargetEl.innerHTML = '<option value="">Select code...</option>' + codes.map((c) => `<option value="${escapeAttr(c.id)}" ${existing?.linkedTo?.id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("");
        } else if (type === "source") {
          linkTargetEl.innerHTML = '<option value="">Select document...</option>' + sources.map((s) => `<option value="${escapeAttr(s.id)}" ${existing?.linkedTo?.id === s.id ? "selected" : ""}>${escapeHtml(s.title)}</option>`).join("");
        } else if (type === "segment") {
          const activeSourceId = segmentContext?.sourceId || existing?.linkedTo?.sourceId || state2.get("sources.activeSourceId");
          const codings = activeSourceId ? state2.get(`codings.${activeSourceId}`) : null;
          const segments = codings?.segments || [];
          const preselectedId = segmentContext?.segmentId || existing?.linkedTo?.id;
          linkTargetEl.innerHTML = '<option value="">Select segment...</option>' + segments.map((s) => {
            const label = (s.text || "").slice(0, 60) + ((s.text || "").length > 60 ? "..." : "");
            return `<option value="${escapeAttr(s.id)}" data-source-id="${escapeAttr(activeSourceId)}" ${s.id === preselectedId ? "selected" : ""}>${escapeHtml(label)}</option>`;
          }).join("");
        } else {
          linkTargetEl.innerHTML = '<option value="">None</option>';
        }
      }
      linkTypeEl.addEventListener("change", updateLinkTargets);
      updateLinkTargets();
      const close = () => {
        document.getElementById("modal-overlay").classList.add("hidden");
        modal.innerHTML = "";
      };
      document.getElementById("note-close").addEventListener("click", close);
      document.getElementById("note-cancel").addEventListener("click", close);
      document.getElementById("note-save").addEventListener("click", () => {
        const title = document.getElementById("note-title").value.trim() || "Untitled Note";
        const type = document.getElementById("note-type").value;
        const tags = document.getElementById("note-tags").value.split(",").map((t) => t.trim()).filter(Boolean);
        const linkType = linkTypeEl.value;
        const linkTarget = linkTargetEl.value;
        const content = quill ? quill.root.innerHTML : document.getElementById("note-textarea")?.value || "";
        let linkedTo = null;
        if (linkType && linkTarget) {
          linkedTo = { type: linkType, id: linkTarget };
          if (linkType === "segment") {
            const selectedOption = linkTargetEl.selectedOptions[0];
            linkedTo.sourceId = selectedOption?.dataset?.sourceId || segmentContext?.sourceId || state2.get("sources.activeSourceId");
          }
        }
        const linkedNotes = Array.from(document.getElementById("note-linked-notes").selectedOptions).map((o) => o.value);
        let savedNoteId;
        if (existing) {
          const updated = {
            ...existing,
            title,
            type,
            content,
            linkedTo,
            tags,
            linkedNotes,
            modified: (/* @__PURE__ */ new Date()).toISOString(),
            modifiedBy: state2.get("user.id")
          };
          const items = { ...state2.get("notes.items"), [noteId]: updated };
          state2.set("notes.items", items);
          savedNoteId = noteId;
        } else {
          const note = createNote(title, type, linkedTo, state2.get("user.id"));
          note.content = content;
          note.tags = tags;
          note.linkedNotes = linkedNotes;
          const manifest = [...state2.get("notes.manifest") || [], { id: note.id }];
          const items = { ...state2.get("notes.items"), [note.id]: note };
          state2.set("notes.manifest", manifest);
          state2.set("notes.items", items);
          savedNoteId = note.id;
        }
        if (linkedTo?.type === "segment" && linkedTo.id && linkedTo.sourceId) {
          const coding = state2.get(`codings.${linkedTo.sourceId}`);
          if (coding) {
            const seg = coding.segments.find((s) => s.id === linkedTo.id);
            if (seg) {
              seg.noteId = savedNoteId;
              coding.modified = (/* @__PURE__ */ new Date()).toISOString();
              state2.set(`codings.${linkedTo.sourceId}`, { ...coding });
            }
          }
        }
        close();
      });
      if (existing) {
        document.getElementById("note-delete").addEventListener("click", () => {
          if (!confirm("Delete this note?")) return;
          const manifest = (state2.get("notes.manifest") || []).filter((m) => m.id !== noteId);
          const items = { ...state2.get("notes.items") };
          delete items[noteId];
          state2.set("notes.manifest", manifest);
          state2.set("notes.items", items);
          close();
        });
      }
    }
  }

  // app/js/models/query.js
  function executeQuery(allCodings, codebook, query) {
    const { codes: codeIds, operator, documentFilter } = query;
    if (!codeIds || codeIds.length === 0) return [];
    const results = [];
    const codeMap = {};
    for (const c of codebook.codes || []) codeMap[c.id] = c;
    const sourcesToSearch = documentFilter && documentFilter.length > 0 ? Object.entries(allCodings).filter(([id]) => documentFilter.includes(id)) : Object.entries(allCodings);
    switch (operator) {
      case "OR": {
        const codeSet = new Set(codeIds);
        for (const [sourceId, coding] of sourcesToSearch) {
          for (const seg of coding.segments || []) {
            if (codeSet.has(seg.codeId)) {
              results.push({ sourceId, segment: seg, code: codeMap[seg.codeId] });
            }
          }
        }
        break;
      }
      case "AND": {
        for (const [sourceId, coding] of sourcesToSearch) {
          const segs = coding.segments || [];
          const presentCodes = new Set(segs.map((s) => s.codeId));
          if (codeIds.every((id) => presentCodes.has(id))) {
            for (const seg of segs) {
              if (codeIds.includes(seg.codeId)) {
                results.push({ sourceId, segment: seg, code: codeMap[seg.codeId] });
              }
            }
          }
        }
        break;
      }
      case "COOCCUR": {
        const codeSet = new Set(codeIds);
        for (const [sourceId, coding] of sourcesToSearch) {
          const segs = (coding.segments || []).filter((s) => codeSet.has(s.codeId));
          for (let a = 0; a < segs.length; a++) {
            const sa = segs[a];
            const aStart = sa.start?.offset || 0;
            const aEnd = sa.end?.offset || 0;
            for (let b = a + 1; b < segs.length; b++) {
              const sb = segs[b];
              if (sa.codeId === sb.codeId) continue;
              const bStart = sb.start?.offset || 0;
              const bEnd = sb.end?.offset || 0;
              if (aStart < bEnd && aEnd > bStart) {
                results.push({ sourceId, segment: sa, code: codeMap[sa.codeId], overlaps: sb });
                break;
              }
            }
          }
        }
        break;
      }
      case "PROXIMITY": {
        const distance = query.proximityDistance || 500;
        const codeSet = new Set(codeIds);
        for (const [sourceId, coding] of sourcesToSearch) {
          const segs = (coding.segments || []).filter((s) => codeSet.has(s.codeId));
          for (let a = 0; a < segs.length; a++) {
            const sa = segs[a];
            const aEnd = sa.end?.offset || 0;
            for (let b = a + 1; b < segs.length; b++) {
              const sb = segs[b];
              if (sa.codeId === sb.codeId) continue;
              const bStart = sb.start?.offset || 0;
              const gap = Math.abs(bStart - aEnd);
              if (gap <= distance) {
                results.push({ sourceId, segment: sa, code: codeMap[sa.codeId], nearby: sb });
                break;
              }
            }
          }
        }
        break;
      }
      case "NOT": {
        const primaryCode = codeIds[0];
        const excludeSet = new Set(codeIds.slice(1));
        for (const [sourceId, coding] of sourcesToSearch) {
          const segs = coding.segments || [];
          const excludedRanges = segs.filter((s) => excludeSet.has(s.codeId)).map((s) => ({ start: s.start?.offset || 0, end: s.end?.offset || 0 }));
          for (const seg of segs) {
            if (seg.codeId === primaryCode) {
              const segStart = seg.start?.offset || 0;
              const segEnd = seg.end?.offset || 0;
              const overlaps = excludedRanges.some(
                (r) => segStart < r.end && segEnd > r.start
              );
              if (!overlaps) {
                results.push({ sourceId, segment: seg, code: codeMap[seg.codeId] });
              }
            }
          }
        }
        break;
      }
    }
    return results;
  }
  function createSavedQuery(name, query) {
    return {
      id: uuid(),
      name: name || "Untitled Query",
      query,
      created: (/* @__PURE__ */ new Date()).toISOString()
    };
  }

  // app/js/components/query-builder.js
  function initQueryBuilder(state2, storage2) {
    const container = document.getElementById("query-builder");
    function render() {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const sources = state2.get("sources.manifest") || [];
      const savedQueries = state2.get("queries.saved") || [];
      const themes = (state2.get("themes.themes") || []).filter((t) => !t.deleted);
      container.innerHTML = `
      <h2 style="margin-bottom:16px;">Query Builder</h2>

      ${themes.length > 0 ? `
        <div style="margin-bottom:12px;">
          <label style="font-size:13px;color:var(--text-secondary);display:block;margin-bottom:4px;">Quick: Select by Theme</label>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${themes.map((t) => `
              <button class="btn btn-small theme-select-btn" data-theme-id="${escapeAttr(t.id)}" style="border-left:3px solid ${safeColor(t.color)}">
                ${escapeHtml(t.name)} (${t.codeIds.length})
              </button>
            `).join("")}
          </div>
        </div>
      ` : ""}

      <div class="form-row" style="margin-bottom:16px;">
        <div class="form-group" style="flex:2">
          <label>Select Codes</label>
          <select id="query-codes" multiple size="6" style="width:100%">
            ${codes.map((c) => `<option value="${escapeAttr(c.id)}">${escapeHtml(c.name)}</option>`).join("")}
          </select>
          <div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Hold Ctrl/Cmd to select multiple</div>
        </div>
        <div class="form-group" style="flex:1">
          <label>Operator</label>
          <select id="query-operator">
            <option value="OR">OR (any of selected)</option>
            <option value="AND">AND (all in same document)</option>
            <option value="NOT">NOT (first minus others)</option>
            <option value="COOCCUR">CO-OCCUR (overlapping ranges)</option>
            <option value="PROXIMITY">PROXIMITY (near each other)</option>
          </select>
          <div id="proximity-opts" style="margin-top:6px;display:none;">
            <label style="font-size:12px;">Max distance (chars)</label>
            <input type="number" id="query-proximity-dist" value="500" min="1" max="10000" style="width:100px;" />
          </div>
        </div>
        <div class="form-group" style="flex:1">
          <label>Filter Documents</label>
          <select id="query-docs" multiple size="6">
            <option value="" selected>All documents</option>
            ${sources.map((s) => `<option value="${escapeAttr(s.id)}">${escapeHtml(s.title)}</option>`).join("")}
          </select>
        </div>
      </div>

      <div style="margin-bottom:16px;display:flex;gap:8px;">
        <button class="btn btn-primary" id="query-run">Run Query</button>
        <button class="btn" id="query-save">Save Query</button>
        <button class="btn" id="query-export" disabled>Export CSV</button>
      </div>

      ${savedQueries.length > 0 ? `
        <div style="margin-bottom:16px;">
          <label style="font-size:13px;color:var(--text-secondary);">Saved Queries</label>
          <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;">
            ${savedQueries.map((sq) => `
              <span style="display:inline-flex;align-items:center;gap:2px;">
                <button class="btn btn-small saved-query-btn" data-query-id="${escapeAttr(sq.id)}">${escapeHtml(sq.name)}</button>
                <button class="btn btn-small saved-query-rename" data-query-id="${escapeAttr(sq.id)}" title="Rename" style="padding:2px 4px;">&#9998;</button>
                <button class="btn btn-small btn-danger saved-query-delete" data-query-id="${escapeAttr(sq.id)}" title="Delete" style="padding:2px 4px;">&times;</button>
              </span>
            `).join("")}
          </div>
        </div>
      ` : ""}

      <div id="query-results"></div>
    `;
      document.getElementById("query-run").addEventListener("click", runQuery);
      document.getElementById("query-save").addEventListener("click", saveQuery);
      document.getElementById("query-export").addEventListener("click", exportResults);
      container.querySelectorAll(".theme-select-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const theme = themes.find((t) => t.id === btn.dataset.themeId);
          if (!theme) return;
          const codesEl = document.getElementById("query-codes");
          const codeIdSet = new Set(theme.codeIds);
          Array.from(codesEl.options).forEach((o) => o.selected = codeIdSet.has(o.value));
        });
      });
      const opEl = document.getElementById("query-operator");
      const proxOpts = document.getElementById("proximity-opts");
      opEl.addEventListener("change", () => {
        proxOpts.style.display = opEl.value === "PROXIMITY" ? "block" : "none";
      });
      container.querySelectorAll(".saved-query-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sq = savedQueries.find((q) => q.id === btn.dataset.queryId);
          if (sq) {
            applyQuery(sq.query);
            runQuery();
          }
        });
      });
      container.querySelectorAll(".saved-query-rename").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sq = savedQueries.find((q) => q.id === btn.dataset.queryId);
          if (!sq) return;
          const name = prompt("Rename query:", sq.name);
          if (name && name !== sq.name) {
            sq.name = name;
            state2.set("queries.saved", [...savedQueries]);
          }
        });
      });
      container.querySelectorAll(".saved-query-delete").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!confirm("Delete this saved query?")) return;
          const filtered = savedQueries.filter((q) => q.id !== btn.dataset.queryId);
          state2.set("queries.saved", filtered);
        });
      });
    }
    let lastResults = null;
    let lastQuery = null;
    function getQuery() {
      const codesEl = document.getElementById("query-codes");
      const codeIds = Array.from(codesEl.selectedOptions).map((o) => o.value);
      const operator = document.getElementById("query-operator").value;
      const docsEl = document.getElementById("query-docs");
      const docFilter = Array.from(docsEl.selectedOptions).map((o) => o.value).filter(Boolean);
      const proximityDistance = operator === "PROXIMITY" ? parseInt(document.getElementById("query-proximity-dist")?.value || "500") : void 0;
      return { codes: codeIds, operator, documentFilter: docFilter.length > 0 ? docFilter : null, proximityDistance };
    }
    function applyQuery(query) {
      const codesEl = document.getElementById("query-codes");
      Array.from(codesEl.options).forEach((o) => o.selected = query.codes.includes(o.value));
      document.getElementById("query-operator").value = query.operator;
    }
    function runQuery() {
      const query = getQuery();
      if (query.codes.length === 0) {
        document.getElementById("query-results").innerHTML = '<p style="color:var(--text-muted)">Select at least one code.</p>';
        return;
      }
      lastQuery = query;
      lastResults = executeQuery(state2.get("codings") || {}, state2.get("codebook") || {}, query);
      document.getElementById("query-export").disabled = lastResults.length === 0;
      renderResults(lastResults);
    }
    function renderResults(results) {
      const el2 = document.getElementById("query-results");
      const sources = state2.get("sources.manifest") || [];
      const sourceMap = {};
      for (const s of sources) sourceMap[s.id] = s;
      if (results.length === 0) {
        el2.innerHTML = '<p style="color:var(--text-muted)">No results found.</p>';
        return;
      }
      el2.innerHTML = `
      <h3 style="margin-bottom:8px;">${results.length} result(s)</h3>
      <table>
        <thead>
          <tr><th>Document</th><th>Code</th><th>Speaker</th><th>Text</th></tr>
        </thead>
        <tbody>
          ${results.map((r) => {
        const src = sourceMap[r.sourceId];
        return `<tr>
              <td>${escapeHtml(src?.title || r.sourceId)}</td>
              <td><span class="code-color" style="background:${safeColor(r.code?.color, "#999")};display:inline-block;width:8px;height:8px;border-radius:50;"></span> ${escapeHtml(r.code?.name || "")}</td>
              <td>${escapeHtml(r.segment.speaker || "")}</td>
              <td>${escapeHtml(r.segment.text?.slice(0, 200) || "")}</td>
            </tr>`;
      }).join("")}
        </tbody>
      </table>
    `;
    }
    function saveQuery() {
      const query = getQuery();
      if (query.codes.length === 0) {
        alert("Select codes first.");
        return;
      }
      const name = prompt("Query name:");
      if (!name) return;
      const saved = createSavedQuery(name, query);
      const list = [...state2.get("queries.saved") || [], saved];
      state2.set("queries.saved", list);
      render();
    }
    function exportResults() {
      if (!lastResults || lastResults.length === 0) return;
      const sources = state2.get("sources.manifest") || [];
      const csv = queryResultsToCSV(lastResults, lastQuery, sources);
      downloadCSV(csv, "query-results.csv");
    }
    state2.subscribe("ui.activeTab", (tab) => {
      if (tab === "queries") render();
    });
    render();
  }

  // app/js/components/visualizations.js
  function initVisualizations(state2) {
    const container = document.getElementById("visualizations");
    let chartInstance = null;
    function render() {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const codings = state2.get("codings") || {};
      const sources = state2.get("sources.manifest") || [];
      const counts = countSegmentsByCode(codings);
      const themes = (state2.get("themes.themes") || []).filter((t) => !t.deleted);
      container.innerHTML = `
      <h2 style="margin-bottom:16px;">Visualizations</h2>
      <div class="viz-tabs">
        <button class="btn btn-small active" data-viz="frequency">Code Frequency</button>
        <button class="btn btn-small" data-viz="hierarchy">Code Hierarchy</button>
        <button class="btn btn-small" data-viz="heatmap">Code x Document</button>
        <button class="btn btn-small" data-viz="wordfreq">Word Frequency</button>
        ${themes.length > 0 ? `
          <button class="btn btn-small" data-viz="theme-freq">Theme Frequency</button>
          <button class="btn btn-small" data-viz="theme-heatmap">Theme x Document</button>
          <button class="btn btn-small" data-viz="theme-summary">Theme Summary</button>
        ` : ""}
      </div>
      <div id="viz-content" class="chart-container"></div>
      <div style="margin-top:8px;"><button class="btn btn-small" id="viz-export-png" style="display:none;">Export Chart PNG</button></div>
    `;
      container.querySelectorAll(".viz-tabs button").forEach((btn) => {
        btn.addEventListener("click", () => {
          container.querySelectorAll(".viz-tabs button").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          renderViz(btn.dataset.viz, codes, codings, sources, counts, themes);
        });
      });
      document.getElementById("viz-export-png").addEventListener("click", () => {
        if (!chartInstance) return;
        downloadDataURL(chartInstance.toBase64Image(), "chart.png");
      });
      renderViz("frequency", codes, codings, sources, counts, themes);
    }
    function renderViz(type, codes, codings, sources, counts, themes) {
      const el2 = document.getElementById("viz-content");
      if (chartInstance) {
        chartInstance.destroy();
        chartInstance = null;
      }
      const exportBtn = document.getElementById("viz-export-png");
      switch (type) {
        case "frequency":
          renderFrequency(el2, codes, counts);
          break;
        case "hierarchy":
          renderHierarchy(el2, codes);
          break;
        case "heatmap":
          renderHeatmap(el2, codes, codings, sources);
          break;
        case "wordfreq":
          renderWordFrequency(el2, codings);
          break;
        case "theme-freq":
          renderThemeFrequency(el2, themes, codings);
          break;
        case "theme-heatmap":
          renderThemeHeatmap(el2, themes, codings, sources);
          break;
        case "theme-summary":
          renderThemeSummary(el2, themes, codings, codes, sources);
          break;
      }
      if (exportBtn) exportBtn.style.display = chartInstance ? "inline-block" : "none";
    }
    function renderFrequency(el2, codes, counts) {
      const sorted = codes.filter((c) => counts[c.id]).sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0));
      if (sorted.length === 0) {
        el2.innerHTML = '<p style="color:var(--text-muted)">No coded segments yet.</p>';
        return;
      }
      if (window.Chart) {
        el2.innerHTML = '<canvas id="freq-chart" width="800" height="400"></canvas>';
        const canvas = document.getElementById("freq-chart");
        chartInstance = new Chart(canvas.getContext("2d"), {
          type: "bar",
          data: {
            labels: sorted.map((c) => c.name),
            datasets: [{
              label: "Segment Count",
              data: sorted.map((c) => counts[c.id] || 0),
              backgroundColor: sorted.map((c) => c.color || "#2563eb")
            }]
          },
          options: {
            responsive: true,
            plugins: { legend: { display: false } },
            scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } }
          }
        });
      } else {
        const maxCount = Math.max(...sorted.map((c) => counts[c.id] || 0));
        el2.innerHTML = sorted.map((c) => {
          const count = counts[c.id] || 0;
          const pct = maxCount > 0 ? count / maxCount * 100 : 0;
          return `<div style="margin-bottom:6px;display:flex;align-items:center;gap:8px;">
          <span style="width:140px;font-size:13px;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(c.name)}</span>
          <div style="flex:1;background:var(--bg-secondary);border-radius:4px;height:20px;">
            <div style="width:${pct}%;background:${safeColor(c.color)};height:100%;border-radius:4px;"></div>
          </div>
          <span style="font-size:12px;color:var(--text-muted);width:30px;">${count}</span>
        </div>`;
        }).join("");
      }
    }
    function renderHierarchy(el2, codes) {
      const tree = codesToTree(codes);
      if (tree.length === 0) {
        el2.innerHTML = '<p style="color:var(--text-muted)">No codes defined yet.</p>';
        return;
      }
      function renderTreeNode(node, depth) {
        const indent = depth * 24;
        let html = `<div style="padding:4px 0;padding-left:${indent}px;display:flex;align-items:center;gap:6px;">
        <span class="code-color" style="background:${safeColor(node.color)}"></span>
        <span style="font-size:13px;">${escapeHtml(node.name)}</span>
      </div>`;
        for (const child of node.childNodes || []) {
          html += renderTreeNode(child, depth + 1);
        }
        return html;
      }
      el2.innerHTML = tree.map((n) => renderTreeNode(n, 0)).join("");
    }
    function renderHeatmap(el2, codes, codings, sources) {
      if (codes.length === 0 || sources.length === 0) {
        el2.innerHTML = '<p style="color:var(--text-muted)">Need codes and documents to generate heatmap.</p>';
        return;
      }
      const matrix = {};
      for (const code of codes) {
        matrix[code.id] = {};
        for (const src of sources) {
          const coding = codings[src.id];
          const count = coding ? coding.segments.filter((s) => s.codeId === code.id).length : 0;
          matrix[code.id][src.id] = count;
        }
      }
      const maxVal = Math.max(1, ...codes.flatMap((c) => sources.map((s) => matrix[c.id][s.id])));
      el2.innerHTML = `
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th></th>
              ${sources.map((s) => `<th style="font-size:11px;writing-mode:vertical-rl;text-orientation:mixed;height:100px;">${escapeHtml(s.title)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${codes.map((c) => `
              <tr>
                <td style="white-space:nowrap;">
                  <span class="code-color" style="background:${safeColor(c.color)};display:inline-block;"></span>
                  ${escapeHtml(c.name)}
                </td>
                ${sources.map((s) => {
        const val = matrix[c.id][s.id];
        const intensity = maxVal > 0 ? val / maxVal : 0;
        const bg = `rgba(37,99,235,${intensity * 0.8})`;
        const textColor = intensity > 0.5 ? "white" : "var(--text)";
        return `<td class="heatmap-cell" data-code-id="${escapeAttr(c.id)}" data-source-id="${escapeAttr(s.id)}" style="background:${bg};color:${textColor};cursor:${val ? "pointer" : "default"};">${val || ""}</td>`;
      }).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <div id="heatmap-drilldown"></div>
    `;
      el2.querySelectorAll(".heatmap-cell[data-code-id]").forEach((cell) => {
        cell.addEventListener("click", () => {
          const codeId = cell.dataset.codeId;
          const sourceId = cell.dataset.sourceId;
          const coding = codings[sourceId];
          if (!coding) return;
          const segs = coding.segments.filter((s) => s.codeId === codeId);
          if (segs.length === 0) return;
          const code = codes.find((c) => c.id === codeId);
          const src = sources.find((s) => s.id === sourceId);
          const dd = el2.querySelector("#heatmap-drilldown");
          dd.innerHTML = `
          <div style="margin-top:12px;padding:12px;border:1px solid var(--border);border-radius:var(--radius);">
            <h4>${escapeHtml(code?.name || "")} in ${escapeHtml(src?.title || "")} (${segs.length})</h4>
            <ul style="margin-top:8px;font-size:13px;">
              ${segs.map((s) => `<li style="margin-bottom:4px;">"${escapeHtml((s.text || "").slice(0, 120))}${(s.text || "").length > 120 ? "..." : ""}"</li>`).join("")}
            </ul>
          </div>`;
        });
      });
    }
    let wordFreqScope = "all";
    let wordFreqMinFreq = 3;
    function renderWordFrequency(el2, codings) {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      el2.innerHTML = `
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <label style="font-size:13px;">Scope:</label>
        <select id="wf-scope">
          <option value="all" ${wordFreqScope === "all" ? "selected" : ""}>All coded text</option>
          ${codes.map((c) => `<option value="${escapeAttr(c.id)}" ${wordFreqScope === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
        </select>
        <label style="font-size:13px;">Min freq:</label>
        <input type="number" id="wf-min" value="${wordFreqMinFreq}" min="1" max="100" style="width:60px;" />
      </div>
      <div id="wf-cloud"></div>
    `;
      document.getElementById("wf-scope").addEventListener("change", (e) => {
        wordFreqScope = e.target.value;
        updateWordCloud(codings);
      });
      document.getElementById("wf-min").addEventListener("input", (e) => {
        wordFreqMinFreq = parseInt(e.target.value) || 1;
        updateWordCloud(codings);
      });
      updateWordCloud(codings);
    }
    function updateWordCloud(codings) {
      const cloudEl = document.getElementById("wf-cloud");
      if (!cloudEl) return;
      const allText = [];
      for (const coding of Object.values(codings)) {
        for (const seg of coding.segments || []) {
          if (!seg.text) continue;
          if (wordFreqScope !== "all" && seg.codeId !== wordFreqScope) continue;
          allText.push(seg.text);
        }
      }
      if (allText.length === 0) {
        cloudEl.innerHTML = '<p style="color:var(--text-muted)">No coded text to analyze.</p>';
        return;
      }
      const stopWords = /* @__PURE__ */ new Set([
        "the",
        "a",
        "an",
        "and",
        "or",
        "but",
        "in",
        "on",
        "at",
        "to",
        "for",
        "of",
        "with",
        "by",
        "is",
        "was",
        "are",
        "were",
        "be",
        "been",
        "being",
        "have",
        "has",
        "had",
        "do",
        "does",
        "did",
        "will",
        "would",
        "could",
        "should",
        "may",
        "might",
        "can",
        "shall",
        "that",
        "this",
        "it",
        "i",
        "you",
        "he",
        "she",
        "we",
        "they",
        "me",
        "him",
        "her",
        "us",
        "them",
        "my",
        "your",
        "his",
        "its",
        "our",
        "their",
        "not",
        "no",
        "so",
        "if",
        "as",
        "just",
        "about",
        "than",
        "then",
        "also",
        "very",
        "too",
        "all",
        "any",
        "some",
        "more",
        "other",
        "into",
        "out",
        "up",
        "down",
        "from",
        "what",
        "which",
        "who",
        "when",
        "where",
        "how",
        "why",
        "there",
        "here"
      ]);
      const words = allText.join(" ").toLowerCase().replace(/[^a-z\s]/g, "").split(/\s+/).filter((w) => w.length > 2 && !stopWords.has(w));
      const freq = {};
      for (const w of words) freq[w] = (freq[w] || 0) + 1;
      const sorted = Object.entries(freq).filter(([, c]) => c >= wordFreqMinFreq).sort((a, b) => b[1] - a[1]).slice(0, 50);
      const maxFreq = sorted[0]?.[1] || 1;
      cloudEl.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:8px;padding:16px;">
        ${sorted.map(([word, count]) => {
        const size = 12 + Math.round(count / maxFreq * 24);
        const opacity = 0.4 + count / maxFreq * 0.6;
        return `<span style="font-size:${size}px;opacity:${opacity};cursor:default;" title="${count} occurrences">${word}</span>`;
      }).join("")}
      </div>
    `;
    }
    function renderThemeFrequency(el2, themes, codings) {
      if (!themes || themes.length === 0) {
        el2.innerHTML = '<p style="color:var(--text-muted)">No themes defined yet.</p>';
        return;
      }
      const data = themes.map((t) => ({
        name: t.name,
        color: t.color,
        count: getThemeSegments(t, codings).length
      })).sort((a, b) => b.count - a.count);
      if (window.Chart) {
        el2.innerHTML = '<canvas id="theme-freq-chart" width="800" height="400"></canvas>';
        chartInstance = new Chart(document.getElementById("theme-freq-chart").getContext("2d"), {
          type: "bar",
          data: {
            labels: data.map((d) => d.name),
            datasets: [{
              label: "Segment Count",
              data: data.map((d) => d.count),
              backgroundColor: data.map((d) => d.color)
            }]
          },
          options: {
            responsive: true,
            plugins: { legend: { display: false } },
            scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } }
          }
        });
      } else {
        const maxCount = Math.max(1, ...data.map((d) => d.count));
        el2.innerHTML = data.map((d) => {
          const pct = d.count / maxCount * 100;
          return `<div style="margin-bottom:6px;display:flex;align-items:center;gap:8px;">
          <span style="width:160px;font-size:13px;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(d.name)}</span>
          <div style="flex:1;background:var(--bg-secondary);border-radius:4px;height:20px;">
            <div style="width:${pct}%;background:${safeColor(d.color)};height:100%;border-radius:4px;"></div>
          </div>
          <span style="font-size:12px;color:var(--text-muted);width:30px;">${d.count}</span>
        </div>`;
        }).join("");
      }
    }
    function renderThemeHeatmap(el2, themes, codings, sources) {
      if (!themes || themes.length === 0 || sources.length === 0) {
        el2.innerHTML = '<p style="color:var(--text-muted)">Need themes and documents.</p>';
        return;
      }
      const matrix = {};
      for (const theme of themes) {
        matrix[theme.id] = {};
        const segs = getThemeSegments(theme, codings);
        for (const src of sources) {
          matrix[theme.id][src.id] = segs.filter((s) => s.sourceId === src.id).length;
        }
      }
      const maxVal = Math.max(1, ...themes.flatMap((t) => sources.map((s) => matrix[t.id][s.id])));
      el2.innerHTML = `
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Theme</th>
              ${sources.map((s) => `<th style="font-size:11px;writing-mode:vertical-rl;text-orientation:mixed;height:100px;">${escapeHtml(s.title)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${themes.map((t) => `
              <tr>
                <td style="white-space:nowrap;">
                  <span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${safeColor(t.color)};"></span>
                  ${escapeHtml(t.name)}
                </td>
                ${sources.map((s) => {
        const val = matrix[t.id][s.id];
        const intensity = val / maxVal;
        const bg = `rgba(37,99,235,${intensity * 0.8})`;
        const textColor = intensity > 0.5 ? "white" : "var(--text)";
        return `<td class="heatmap-cell" style="background:${bg};color:${textColor};">${val || ""}</td>`;
      }).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
    }
    function renderThemeSummary(el2, themes, codings, codes, sources) {
      if (!themes || themes.length === 0) {
        el2.innerHTML = '<p style="color:var(--text-muted)">No themes defined yet.</p>';
        return;
      }
      el2.innerHTML = themes.map((theme) => {
        const segs = getThemeSegments(theme, codings);
        const docsSet = new Set(segs.map((s) => s.sourceId));
        const themeCodes = codes.filter((c) => theme.codeIds.includes(c.id));
        const codeSegCounts = {};
        for (const seg of segs) {
          codeSegCounts[seg.codeId] = (codeSegCounts[seg.codeId] || 0) + 1;
        }
        const sortedCodes = themeCodes.sort((a, b) => (codeSegCounts[b.id] || 0) - (codeSegCounts[a.id] || 0));
        return `
        <div style="border:1px solid var(--border);border-radius:var(--radius);padding:16px;margin-bottom:16px;border-left:4px solid ${safeColor(theme.color)};">
          <h3 style="margin-bottom:4px;">${escapeHtml(theme.name)}</h3>
          ${theme.description ? `<p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">${escapeHtml(theme.description)}</p>` : ""}
          <div style="display:flex;gap:20px;font-size:13px;color:var(--text-muted);margin-bottom:8px;">
            <span><strong>${segs.length}</strong> segments</span>
            <span><strong>${docsSet.size}</strong> documents</span>
            <span><strong>${themeCodes.length}</strong> codes</span>
          </div>
          <div style="font-size:12px;">
            <strong style="color:var(--text-secondary);">Codes by frequency:</strong>
            ${sortedCodes.map((c) => `
              <span style="display:inline-flex;align-items:center;gap:3px;margin:2px 6px 2px 0;">
                <span class="code-color" style="background:${safeColor(c.color)}"></span>
                ${escapeHtml(c.name)} (${codeSegCounts[c.id] || 0})
              </span>
            `).join("")}
          </div>
        </div>
      `;
      }).join("");
    }
    state2.subscribe("ui.activeTab", (tab) => {
      if (tab === "visualizations") render();
    });
    render();
  }

  // app/js/utils/irr.js
  function cohensKappa(coder1Segments, coder2Segments, codeIds, docLength, unitSize = 50) {
    const numUnits = Math.ceil(docLength / unitSize);
    if (numUnits === 0) return 1;
    let totalPo = 0;
    let totalPe = 0;
    let numCategories = 0;
    for (const codeId of codeIds) {
      const c1 = buildCodingVector(coder1Segments, codeId, numUnits, unitSize);
      const c2 = buildCodingVector(coder2Segments, codeId, numUnits, unitSize);
      let a = 0, b = 0, c = 0, d = 0;
      for (let i2 = 0; i2 < numUnits; i2++) {
        if (c1[i2] && c2[i2]) a++;
        else if (c1[i2] && !c2[i2]) b++;
        else if (!c1[i2] && c2[i2]) c++;
        else d++;
      }
      const po = (a + d) / numUnits;
      const pe = (a + b) / numUnits * ((a + c) / numUnits) + (c + d) / numUnits * ((b + d) / numUnits);
      totalPo += po;
      totalPe += pe;
      numCategories++;
    }
    if (numCategories === 0) return 1;
    const avgPo = totalPo / numCategories;
    const avgPe = totalPe / numCategories;
    if (avgPe === 1) return 1;
    return (avgPo - avgPe) / (1 - avgPe);
  }
  function percentAgreement(coder1Segments, coder2Segments, codeIds, docLength, unitSize = 50) {
    const numUnits = Math.ceil(docLength / unitSize);
    if (numUnits === 0) return 1;
    let totalAgree = 0;
    let totalUnits = 0;
    for (const codeId of codeIds) {
      const c1 = buildCodingVector(coder1Segments, codeId, numUnits, unitSize);
      const c2 = buildCodingVector(coder2Segments, codeId, numUnits, unitSize);
      for (let i2 = 0; i2 < numUnits; i2++) {
        if (c1[i2] === c2[i2]) totalAgree++;
        totalUnits++;
      }
    }
    return totalUnits > 0 ? totalAgree / totalUnits : 1;
  }
  function disagreementReport(coder1Segments, coder2Segments, codeIds, codes, docLength, unitSize = 50) {
    const numUnits = Math.ceil(docLength / unitSize);
    const codeMap = {};
    for (const c of codes) codeMap[c.id] = c;
    const disagreements = [];
    for (const codeId of codeIds) {
      const c1 = buildCodingVector(coder1Segments, codeId, numUnits, unitSize);
      const c2 = buildCodingVector(coder2Segments, codeId, numUnits, unitSize);
      for (let i2 = 0; i2 < numUnits; i2++) {
        if (c1[i2] !== c2[i2]) {
          const offset = i2 * unitSize;
          disagreements.push({
            codeId,
            codeName: codeMap[codeId]?.name || codeId,
            unitIndex: i2,
            offsetStart: offset,
            offsetEnd: Math.min(offset + unitSize, docLength),
            coder1Applied: c1[i2],
            coder2Applied: c2[i2]
          });
        }
      }
    }
    return disagreements;
  }
  function buildCodingVector(segments, codeId, numUnits, unitSize) {
    const vector = new Uint8Array(numUnits);
    for (const seg of segments) {
      if (seg.codeId !== codeId) continue;
      const start = seg.start?.offset || 0;
      const end = seg.end?.offset || 0;
      const startUnit = Math.floor(start / unitSize);
      const endUnit = Math.min(Math.ceil(end / unitSize), numUnits);
      for (let i2 = startUnit; i2 < endUnit; i2++) {
        vector[i2] = 1;
      }
    }
    return vector;
  }

  // app/js/components/irr-dashboard.js
  function initIRRDashboard(state2) {
    const container = document.getElementById("irr-dashboard");
    function render() {
      const codings = state2.get("codings") || {};
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const sources = state2.get("sources.manifest") || [];
      const coderSet = /* @__PURE__ */ new Set();
      for (const coding of Object.values(codings)) {
        for (const seg of coding.segments || []) {
          if (seg.createdBy) coderSet.add(seg.createdBy);
        }
      }
      const coders = Array.from(coderSet);
      const currentUser = state2.get("user");
      container.innerHTML = `
      <h2 style="margin-bottom:16px;">Inter-Rater Reliability</h2>

      ${coders.length < 2 ? `
        <p style="color:var(--text-muted);">IRR requires coding from at least two different users. Currently ${coders.length} coder(s) found.</p>
      ` : `
        <div class="form-row" style="margin-bottom:16px;">
          <div class="form-group" style="flex:1">
            <label>Coder 1</label>
            <select id="irr-coder1">
              ${coders.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c === currentUser?.id ? currentUser.displayName || c : c)}</option>`).join("")}
            </select>
          </div>
          <div class="form-group" style="flex:1">
            <label>Coder 2</label>
            <select id="irr-coder2">
              ${coders.map((c, i2) => `<option value="${escapeHtml(c)}" ${i2 === 1 ? "selected" : ""}>${escapeHtml(c === currentUser?.id ? currentUser.displayName || c : c)}</option>`).join("")}
            </select>
          </div>
          <div class="form-group" style="flex:1">
            <label>Document</label>
            <select id="irr-source">
              <option value="">All documents</option>
              ${sources.map((s) => `<option value="${escapeAttr(s.id)}">${escapeHtml(s.title)}</option>`).join("")}
            </select>
          </div>
          <div class="form-group" style="flex:0;display:flex;align-items:flex-end;">
            <button class="btn btn-primary" id="irr-calculate">Calculate</button>
          </div>
        </div>

        <div id="irr-results"></div>
      `}
    `;
      if (coders.length >= 2) {
        document.getElementById("irr-calculate").addEventListener("click", () => calculate(codings, codes, sources));
      }
    }
    function calculate(codings, codes, sources) {
      const coder1 = document.getElementById("irr-coder1").value;
      const coder2 = document.getElementById("irr-coder2").value;
      const sourceFilter = document.getElementById("irr-source").value;
      const resultsEl = document.getElementById("irr-results");
      if (coder1 === coder2) {
        resultsEl.innerHTML = '<p style="color:var(--danger)">Select two different coders.</p>';
        return;
      }
      const codeIds = codes.map((c) => c.id);
      const sourcesToCheck = sourceFilter ? Object.entries(codings).filter(([id]) => id === sourceFilter) : Object.entries(codings);
      const seg1 = [], seg2 = [];
      let totalLength = 0;
      for (const [sourceId, coding] of sourcesToCheck) {
        const src = sources.find((s) => s.id === sourceId);
        let maxOffset = 0;
        for (const seg of coding.segments || []) {
          const end = seg.end?.offset || 0;
          if (end > maxOffset) maxOffset = end;
          if (seg.createdBy === coder1) seg1.push(seg);
          else if (seg.createdBy === coder2) seg2.push(seg);
        }
        totalLength += maxOffset || 1e3;
      }
      if (seg1.length === 0 && seg2.length === 0) {
        resultsEl.innerHTML = '<p style="color:var(--text-muted)">No segments found for selected coders.</p>';
        return;
      }
      const kappa = cohensKappa(seg1, seg2, codeIds, totalLength);
      const pctAgree = percentAgreement(seg1, seg2, codeIds, totalLength);
      const perCode = codes.map((c) => {
        const k = cohensKappa(seg1, seg2, [c.id], totalLength);
        const p = percentAgreement(seg1, seg2, [c.id], totalLength);
        const c1Count = seg1.filter((s) => s.codeId === c.id).length;
        const c2Count = seg2.filter((s) => s.codeId === c.id).length;
        return { code: c, kappa: k, agreement: p, c1Count, c2Count };
      }).filter((r) => r.c1Count > 0 || r.c2Count > 0);
      const disagreements = disagreementReport(seg1, seg2, codeIds, codes, totalLength);
      resultsEl.innerHTML = `
      <div style="display:flex;gap:24px;margin-bottom:24px;">
        <div style="text-align:center;padding:16px;background:var(--bg-secondary);border-radius:var(--radius);flex:1;">
          <div style="font-size:32px;font-weight:700;">${kappa.toFixed(3)}</div>
          <div style="font-size:13px;color:var(--text-secondary);">Cohen's Kappa</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${kappaInterpretation(kappa)}</div>
        </div>
        <div style="text-align:center;padding:16px;background:var(--bg-secondary);border-radius:var(--radius);flex:1;">
          <div style="font-size:32px;font-weight:700;">${(pctAgree * 100).toFixed(1)}%</div>
          <div style="font-size:13px;color:var(--text-secondary);">Percent Agreement</div>
        </div>
        <div style="text-align:center;padding:16px;background:var(--bg-secondary);border-radius:var(--radius);flex:1;">
          <div style="font-size:32px;font-weight:700;">${disagreements.length}</div>
          <div style="font-size:13px;color:var(--text-secondary);">Disagreements</div>
        </div>
      </div>

      ${perCode.length > 0 ? `
        <h3 style="margin-bottom:8px;">Per-Code Reliability</h3>
        <table style="margin-bottom:24px;">
          <thead><tr><th>Code</th><th>Kappa</th><th>Agreement</th><th>Coder 1</th><th>Coder 2</th></tr></thead>
          <tbody>
            ${perCode.map((r) => `
              <tr>
                <td><span class="code-color" style="background:${safeColor(r.code.color)};display:inline-block;"></span> ${escapeHtml(r.code.name)}</td>
                <td>${r.kappa.toFixed(3)}</td>
                <td>${(r.agreement * 100).toFixed(1)}%</td>
                <td>${r.c1Count}</td>
                <td>${r.c2Count}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      ` : ""}

      ${disagreements.length > 0 ? `
        <h3 style="margin-bottom:8px;">Disagreement Details (first 50)</h3>
        <button class="btn btn-small" id="irr-export" style="margin-bottom:8px;">Export Disagreements CSV</button>
        <table>
          <thead><tr><th>Code</th><th>Location</th><th>Coder 1</th><th>Coder 2</th></tr></thead>
          <tbody>
            ${disagreements.slice(0, 50).map((d) => `
              <tr>
                <td>${escapeHtml(d.codeName)}</td>
                <td>Chars ${d.offsetStart}-${d.offsetEnd}</td>
                <td>${d.coder1Applied ? "Applied" : "-"}</td>
                <td>${d.coder2Applied ? "Applied" : "-"}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      ` : ""}
    `;
      const fullExportHtml = '<button class="btn btn-small" id="irr-full-export" style="margin:8px 0;">Export Full Report (CSV)</button>';
      resultsEl.insertAdjacentHTML("afterbegin", fullExportHtml);
      document.getElementById("irr-full-export").addEventListener("click", () => {
        const lines = [];
        lines.push("=== IRR Full Report ===");
        lines.push(`Generated,${(/* @__PURE__ */ new Date()).toISOString()}`);
        lines.push(`Coder 1,${document.getElementById("irr-coder1").value}`);
        lines.push(`Coder 2,${document.getElementById("irr-coder2").value}`);
        lines.push("");
        lines.push("=== Overall ===");
        lines.push(`Cohen's Kappa,${kappa.toFixed(4)}`);
        lines.push(`Percent Agreement,${(pctAgree * 100).toFixed(2)}%`);
        lines.push(`Interpretation,${kappaInterpretation(kappa)}`);
        lines.push(`Total Disagreements,${disagreements.length}`);
        lines.push("");
        lines.push("=== Per-Code ===");
        lines.push("Code,Kappa,Agreement,Coder 1 Segments,Coder 2 Segments");
        for (const r of perCode) {
          lines.push(`"${r.code.name}",${r.kappa.toFixed(4)},${(r.agreement * 100).toFixed(2)}%,${r.c1Count},${r.c2Count}`);
        }
        lines.push("");
        lines.push("=== Disagreements ===");
        lines.push("Code,Location Start,Location End,Coder 1 Applied,Coder 2 Applied");
        for (const d of disagreements) {
          lines.push(`"${d.codeName}",${d.offsetStart},${d.offsetEnd},${d.coder1Applied},${d.coder2Applied}`);
        }
        downloadCSV(lines.join("\n"), "irr-full-report.csv");
      });
      const exportBtn = document.getElementById("irr-export");
      if (exportBtn) {
        exportBtn.addEventListener("click", () => {
          const header = "Code,Location Start,Location End,Coder 1 Applied,Coder 2 Applied";
          const rows = disagreements.map(
            (d) => `${d.codeName},${d.offsetStart},${d.offsetEnd},${d.coder1Applied},${d.coder2Applied}`
          );
          downloadCSV([header, ...rows].join("\n"), "irr-disagreements.csv");
        });
      }
    }
    function kappaInterpretation(k) {
      if (k < 0) return "Poor";
      if (k < 0.21) return "Slight";
      if (k < 0.41) return "Fair";
      if (k < 0.61) return "Moderate";
      if (k < 0.81) return "Substantial";
      return "Almost Perfect";
    }
    state2.subscribe("ui.activeTab", (tab) => {
      if (tab === "irr") render();
    });
    render();
  }

  // app/js/project/legacy-remap.js
  var BADGE = "📝";
  var MAX_BADGE_SHIFTS = 40;
  var legacySelectionId = (segmentId) => uuidv5(`koali-legacy-selection:${segmentId}`);
  var str = (v) => v == null ? "" : String(v);
  function legacyKind(sourceType, parsed) {
    if ((sourceType || "").startsWith("transcript-") || parsed.cues) return "transcript";
    if (parsed.html) return "html";
    if (parsed.pages && parsed.pages.length > 1) return "pages";
    return "plain";
  }
  function buildLegacyMapping(sourceType, parsed) {
    const kind = legacyKind(sourceType, parsed);
    if (kind === "transcript") {
      const cues = Array.isArray(parsed.cues) ? parsed.cues.filter(Boolean) : [];
      const built2 = buildTranscript(cues);
      const pieces = [];
      let pos = 0, oldText = "";
      cues.forEach((cue, i2) => {
        const time = str(cue.startTime), speaker = str(cue.speaker), text = str(cue.text);
        const nc = built2.render.cues[i2];
        const newTimeLen = nc.speakerStart - nc.start - 3;
        const newSpeakerLen = nc.textStart - nc.speakerStart - (cue.speaker ? 2 : 0);
        pieces.push({
          oldStart: pos,
          oldSpeakerStart: pos + time.length,
          oldTextStart: pos + time.length + speaker.length,
          oldEnd: pos + time.length + speaker.length + text.length,
          newLine: nc.start,
          newTimeLen,
          newSpeakerStart: nc.speakerStart,
          newSpeakerLen,
          newTextStart: nc.textStart,
          newEnd: nc.end
        });
        oldText += time + speaker + text;
        pos += time.length + speaker.length + text.length;
      });
      const map = (o, isEnd) => {
        const p = findPiece(pieces, o, isEnd);
        if (!p) return isEnd ? built2.text.length : 0;
        if (isEnd ? o <= p.oldSpeakerStart : o < p.oldSpeakerStart) return p.newLine + 1 + Math.min(o - p.oldStart, p.newTimeLen);
        if (isEnd ? o <= p.oldTextStart : o < p.oldTextStart) {
          if (!p.newSpeakerLen) return isEnd ? p.newLine + 1 + p.newTimeLen : p.newTextStart;
          return p.newSpeakerStart + Math.min(o - p.oldSpeakerStart, p.newSpeakerLen);
        }
        return Math.min(p.newTextStart + (o - p.oldTextStart), p.newEnd);
      };
      return { kind, oldText, text: built2.text, render: built2.render, map };
    }
    if (kind === "pages") {
      const pages = parsed.pages.filter(Boolean);
      const built2 = buildPdf(pages);
      const pieces = [];
      let pos = 0, oldText = "";
      pages.forEach((page, i2) => {
        const label = `Page ${str(page.pageNum)}`, text = str(page.text);
        const np = built2.render.pages[i2];
        const prev = i2 > 0 ? built2.render.pages[i2 - 1].end : np.start;
        pieces.push({
          oldStart: pos,
          oldTextStart: pos + label.length,
          oldEnd: pos + label.length + text.length,
          newStart: np.start,
          newPrevEnd: prev,
          newEnd: np.end,
          nl: normalizeNewlines(text).mapOffset
        });
        oldText += label + text;
        pos += label.length + text.length;
      });
      const map = (o, isEnd) => {
        const p = findPiece(pieces, o, isEnd);
        if (!p) return isEnd ? built2.text.length : 0;
        if (isEnd ? o <= p.oldTextStart : o < p.oldTextStart) return isEnd ? p.newPrevEnd : p.newStart;
        return Math.min(p.newStart + p.nl(o - p.oldTextStart), p.newEnd);
      };
      return { kind, oldText, text: built2.text, render: built2.render, map };
    }
    if (kind === "html") {
      const built2 = buildDocx(parsed.html);
      const ins = built2.insertions;
      const map = (o, isEnd) => Math.min(o + (isEnd ? countLess(ins, o) : countLessOrEqual(ins, o)), built2.text.length);
      return { kind, oldText: htmlTextContent(parsed.html), text: built2.text, render: built2.render, map };
    }
    const raw = str(parsed.text ?? parsed.pages?.[0]?.text);
    if (sourceType === "pdf") {
      const pages = Array.isArray(parsed.pages) && parsed.pages.length ? parsed.pages : [{ pageNum: 1, text: raw }];
      const built2 = buildPdf(pages);
      const { mapOffset } = normalizeNewlines(raw);
      return { kind, oldText: raw, text: built2.text, render: built2.render, map: (o) => Math.min(mapOffset(o), built2.text.length) };
    }
    const built = buildPlain(raw);
    return { kind, oldText: raw, text: built.text, render: built.render, map: (o) => Math.min(built.mapOffset(o), built.text.length) };
  }
  function findPiece(pieces, o, isEnd) {
    let lo = 0, hi = pieces.length - 1;
    while (lo <= hi) {
      const mid = lo + hi >> 1, p = pieces[mid];
      if (isEnd ? o <= p.oldStart : o < p.oldStart) hi = mid - 1;
      else if (isEnd ? o > p.oldEnd : o >= p.oldEnd) lo = mid + 1;
      else return p;
    }
    if (!pieces.length) return null;
    return o <= 0 ? pieces[0] : pieces[pieces.length - 1];
  }
  function countLess(sorted, v) {
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const m = lo + hi >> 1;
      if (sorted[m] < v) lo = m + 1;
      else hi = m;
    }
    return lo;
  }
  function countLessOrEqual(sorted, v) {
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const m = lo + hi >> 1;
      if (sorted[m] <= v) lo = m + 1;
      else hi = m;
    }
    return lo;
  }
  var LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
  var squash = (s) => str(s).split(BADGE).join("").replace(LONE_SURROGATE, "").replace(/\s+/g, "");
  var upper = (s) => s.toUpperCase();
  function squashWithIndex(text, toUpper = false) {
    let out = "";
    const idx = [];
    for (let i2 = 0; i2 < text.length; i2++) {
      if (text.startsWith(BADGE, i2)) {
        i2 += BADGE.length - 1;
        continue;
      }
      const code = text.charCodeAt(i2);
      let ch = text[i2];
      if (code >= 55296 && code <= 56319 && i2 + 1 < text.length) {
        const next = text.charCodeAt(i2 + 1);
        if (next >= 56320 && next <= 57343) {
          ch = text.slice(i2, i2 + 2);
        }
      }
      if (ch.length === 1 && (/\s/.test(ch) || code >= 55296 && code <= 57343)) continue;
      const piece = toUpper ? ch.toUpperCase() : ch;
      for (let k = 0; k < piece.length; k++) idx.push(i2);
      out += piece;
      i2 += ch.length - 1;
    }
    idx.push(text.length);
    return { out, idx };
  }
  function keptPrefix(text, toUpper = false) {
    const keep = new Uint32Array(text.length + 1);
    let n = 0;
    for (let i2 = 0; i2 < text.length; i2++) {
      keep[i2] = n;
      if (text.startsWith(BADGE, i2)) {
        keep[i2 + 1] = n;
        i2 += 1;
        continue;
      }
      const code = text.charCodeAt(i2);
      const lone = code >= 55296 && code <= 56319 && !(text.charCodeAt(i2 + 1) >= 56320 && text.charCodeAt(i2 + 1) <= 57343) || code >= 56320 && code <= 57343 && !(text.charCodeAt(i2 - 1) >= 55296 && text.charCodeAt(i2 - 1) <= 56319);
      if (!/\s/.test(text[i2]) && !lone) {
        if (!toUpper) n++;
        else {
          const isPair = code >= 55296 && code <= 56319;
          const ch = isPair ? text.slice(i2, i2 + 2) : text[i2];
          n += ch.toUpperCase().length;
          if (isPair) {
            keep[i2 + 1] = n;
            i2++;
          }
        }
      }
    }
    keep[text.length] = n;
    return keep;
  }
  function trimRange(text, start, end) {
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    return { start, end };
  }
  function remapSegments(mapping, segments, opts = {}) {
    const { oldText, text, map } = mapping;
    const noteCreated = opts.noteCreated || /* @__PURE__ */ new Map();
    const list = (Array.isArray(segments) ? segments : []).filter((s) => s && typeof s === "object");
    const noted = list.filter((s) => s.noteId);
    const K = Math.min(noted.length, MAX_BADGE_SHIFTS);
    const keep = keptPrefix(oldText);
    let keepUpper = null;
    let index = null, indexUpper = null;
    const counts = { exact: 0, shifted: 0, relocated: 0, ambiguous: 0, unplaced: 0 };
    const placed = [];
    const unplaced = [];
    const expectedBadges = (seg) => {
      const when = seg.created ? Date.parse(seg.created) : NaN;
      let n = 0;
      for (const other of noted) {
        if (other === seg || !(other.end?.offset <= seg.start?.offset)) continue;
        const nc = noteCreated.get(other.noteId);
        if (nc && !Number.isNaN(when) && Date.parse(nc) > when) continue;
        n++;
      }
      return Math.min(n, K);
    };
    const unplace = (seg) => {
      counts.unplaced++;
      unplaced.push({ ...seg, legacyText: seg.text, status: "unplaced" });
    };
    for (const seg of list) {
      const target = squash(seg.text);
      const targetUpper = upper(target);
      const oS = seg.start?.offset, oE = seg.end?.offset;
      const hasOffsets = Number.isInteger(oS) && Number.isInteger(oE);
      let found = null, status = null;
      if (!target) {
        if (hasOffsets && oS >= 0 && oE <= oldText.length && oS < oE) {
          found = [oS, oE];
          status = "exact";
        }
      } else if (hasOffsets) {
        const matchesExact = (s, e) => s >= 0 && e <= oldText.length && s < e && keep[e] - keep[s] === target.length && squash(oldText.slice(s, e)) === target;
        const matchesUpper = (s, e) => {
          if (!(s >= 0 && e <= oldText.length && s < e)) return false;
          keepUpper ||= keptPrefix(oldText, true);
          return keepUpper[e] - keepUpper[s] === targetUpper.length && upper(squash(oldText.slice(s, e))) === targetUpper;
        };
        for (const matches of [matchesExact, matchesUpper]) {
          const cands = [];
          for (let a = 0; a <= K; a++) {
            for (let b = a; b <= K; b++) {
              const s = oS - 2 * a, e = oE - 2 * b;
              if (matches(s, e) && !cands.some((c) => c.s === s && c.e === e)) cands.push({ s, e, a });
            }
          }
          if (!cands.length) continue;
          if (cands.length === 1) {
            found = [cands[0].s, cands[0].e];
            status = cands[0].a === 0 && cands[0].e === oE ? "exact" : "shifted";
          } else {
            const want = expectedBadges(seg);
            const pick = cands.reduce((x2, y) => Math.abs(y.a - want) < Math.abs(x2.a - want) ? y : x2);
            found = [pick.s, pick.e];
            status = "ambiguous";
          }
          break;
        }
      }
      if (!found && target) {
        const hint = hasOffsets ? Math.max(0, oS - 2 * expectedBadges(seg)) : 0;
        for (const [useUpper, needle] of [[false, target], [true, targetUpper]]) {
          const ix = useUpper ? indexUpper ||= squashWithIndex(oldText, true) : index ||= squashWithIndex(oldText);
          const hits = [];
          for (let i2 = ix.out.indexOf(needle); i2 !== -1; i2 = ix.out.indexOf(needle, i2 + 1)) hits.push(i2);
          if (!hits.length) continue;
          const best = hits.reduce((b, i2) => Math.abs(ix.idx[i2] - hint) < Math.abs(ix.idx[b] - hint) ? i2 : b, hits[0]);
          const s = ix.idx[best];
          const last = ix.idx[best + needle.length - 1];
          const e = last + (oldText.codePointAt(last) > 65535 ? 2 : 1);
          found = [s, e];
          status = hits.length === 1 ? "relocated" : "ambiguous";
          break;
        }
      }
      if (!found) {
        unplace(seg);
        continue;
      }
      let ns = map(found[0], false), ne = map(found[1], true);
      if (ne < ns) ne = ns;
      ({ start: ns, end: ne } = trimRange(text, ns, ne));
      if (ne <= ns) {
        unplace(seg);
        continue;
      }
      const newText = text.slice(ns, ne);
      counts[status]++;
      const out = {
        ...seg,
        start: { ...seg.start || {}, offset: ns },
        end: { ...seg.end || {}, offset: ne },
        text: newText,
        selectionId: legacySelectionId(seg.id),
        status
      };
      if (status !== "exact" || squash(newText) !== target) out.legacyText = seg.text;
      placed.push(out);
    }
    return { segments: placed, unplaced, counts };
  }

  // app/js/text/positions.js
  var END_EXCLUSIVE = true;
  function hasAstral(text) {
    return /[\uD800-\uDBFF]/.test(text);
  }
  function positionMapper(text) {
    if (!hasAstral(text)) {
      return {
        toCodePoint: (u) => clamp(u, 0, text.length),
        toUtf16: (cp2) => clamp(cp2, 0, text.length),
        codePointLength: text.length
      };
    }
    const cpAtUnit = new Uint32Array(text.length + 1);
    const unitAtCp = [];
    let cp = 0;
    for (let i2 = 0; i2 < text.length; i2++) {
      cpAtUnit[i2] = cp;
      const code = text.charCodeAt(i2);
      const isHighSurrogate = code >= 55296 && code <= 56319;
      const next = text.charCodeAt(i2 + 1);
      const isPair = isHighSurrogate && next >= 56320 && next <= 57343;
      unitAtCp.push(i2);
      if (isPair) {
        cpAtUnit[i2 + 1] = cp;
        i2++;
      }
      cp++;
    }
    cpAtUnit[text.length] = cp;
    unitAtCp.push(text.length);
    return {
      toCodePoint: (u) => cpAtUnit[clamp(u, 0, text.length)],
      toUtf16: (c) => unitAtCp[clamp(c, 0, cp)],
      codePointLength: cp
    };
  }
  function toRefiRange(mapper, start, end) {
    const a = mapper.toCodePoint(start), b = mapper.toCodePoint(end);
    const s = Math.min(a, b), e = Math.max(a, b);
    return { startPosition: s, endPosition: END_EXCLUSIVE ? e : Math.max(s, e - 1) };
  }
  function clamp(n, lo, hi) {
    n = Number(n);
    if (Number.isNaN(n)) return lo;
    n = Math.trunc(n);
    return n < lo ? lo : n > hi ? hi : n;
  }

  // app/js/refi/koali-mapping.js
  var EXTRAS_PATH = "koali/extras.json";
  var renderPath = (sourceGuid) => `koali/render/${sourceGuid}.json`;
  var arr = (v) => Array.isArray(v) ? v : [];
  var MAX_CODE_DEPTH = 100;
  var plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  var quote = (s) => `“${s}”`;
  function guidRegistry() {
    const taken = /* @__PURE__ */ new Set();
    let clashes = 0;
    return {
      claim(preferred, seed) {
        let g = normalizeGuid(preferred) || uuidv5(`generated:${seed}`);
        if (taken.has(g)) {
          clashes++;
          g = uuidv5(`dedup:${seed}:${g}`);
        }
        while (taken.has(g)) g = uuidv5(`dedup:${g}`);
        taken.add(g);
        return g;
      },
      get clashes() {
        return clashes;
      }
    };
  }
  function dedupeById(items, prefer = () => false) {
    const byId = /* @__PURE__ */ new Map();
    let dropped = 0;
    for (const item of arr(items)) {
      if (!item || item.id == null) {
        dropped++;
        continue;
      }
      const existing = byId.get(item.id);
      if (!existing) byId.set(item.id, item);
      else {
        dropped++;
        if (!prefer(existing) && prefer(item)) byId.set(item.id, item);
      }
    }
    return [[...byId.values()], dropped];
  }
  function koaliToRefi(input, opts = {}) {
    const { origin = "Koali", pdfAsText = true, includeDocx = true, crlf = false } = opts;
    const htmlToText = opts.htmlToText || ((h) => String(h ?? "").replace(/<[^>]*>/g, ""));
    const report = [];
    const warn = (message) => report.push({ level: "warn", message });
    const info = (message) => report.push({ level: "info", message });
    const projectId = input.project?.projectId || "koali-project";
    const files = [];
    const guids = guidRegistry();
    const users = /* @__PURE__ */ new Map();
    for (const u of arr(input.users)) {
      const g = normalizeGuid(u?.id);
      if (g && !users.has(g)) users.set(g, { guid: guids.claim(g, `user:${u.id}`), name: u.name || "Coder" });
    }
    const userRef = (id) => {
      const g = normalizeGuid(id);
      if (!g) return void 0;
      if (!users.has(g)) users.set(g, { guid: guids.claim(g, `user:${id}`), name: `Coder ${g.slice(0, 4)}` });
      return users.get(g).guid;
    };
    const isLiveFlag = (c) => !c.deleted && !c.mergedInto;
    const [codesIn, dupCodes] = dedupeById(input.codes, isLiveFlag);
    const codeById = new Map(codesIn.map((c) => [c.id, c]));
    const liveCache = /* @__PURE__ */ new Map();
    function isLive(c) {
      if (liveCache.has(c)) return liveCache.get(c);
      const chain = [];
      const seen = /* @__PURE__ */ new Set();
      let cur = c, live = true;
      while (cur && !seen.has(cur)) {
        if (liveCache.has(cur)) {
          live = liveCache.get(cur);
          break;
        }
        seen.add(cur);
        chain.push(cur);
        if (!isLiveFlag(cur)) {
          live = false;
          break;
        }
        cur = cur.parentId != null ? codeById.get(cur.parentId) : null;
      }
      for (const x2 of chain) liveCache.set(x2, live);
      return live;
    }
    const resolveCode = (id) => {
      const seen = /* @__PURE__ */ new Set();
      let c = codeById.get(id);
      while (c && c.mergedInto && !seen.has(c)) {
        seen.add(c);
        c = codeById.get(c.mergedInto);
      }
      return c && isLive(c) ? c : null;
    };
    const liveCodes = codesIn.filter(isLive);
    const liveIds = new Set(liveCodes.map((c) => c.id));
    const codeGuid = new Map(liveCodes.map((c) => [c.id, guids.claim(c.id, `code:${c.id}`)]));
    const [notesIn] = dedupeById(input.notes, (n) => !n.deleted);
    const liveNotes = notesIn.filter((n) => !n.deleted);
    const noteGuid = new Map(liveNotes.map((n) => [n.id, guids.claim(n.id, `note:${n.id}`)]));
    const notesByTarget = /* @__PURE__ */ new Map();
    for (const n of liveNotes) {
      const t = n.linkedTo;
      if (!t || t.id == null) continue;
      const key = `${t.type}:${t.id}`;
      if (!notesByTarget.has(key)) notesByTarget.set(key, []);
      notesByTarget.get(key).push(noteGuid.get(n.id));
    }
    const notesFor = (type, id) => notesByTarget.get(`${type}:${id}`) || [];
    const childrenOf = /* @__PURE__ */ new Map();
    for (const c of liveCodes) {
      const parent = c.parentId != null && liveIds.has(c.parentId) && !createsCycle(c, codeById) ? c.parentId : null;
      if (!childrenOf.has(parent)) childrenOf.set(parent, []);
      childrenOf.get(parent).push(c);
    }
    const codeNode = (c) => ({
      guid: codeGuid.get(c.id),
      name: c.name || "Unnamed code",
      isCodable: true,
      color: safeColor(c.color, null) || void 0,
      description: c.description || void 0,
      noteGuids: notesFor("code", c.id),
      children: []
    });
    const codes = [];
    let flattened = 0;
    const stack = [...childrenOf.get(null) || []].reverse().map((c) => ({ c, parent: null, depth: 1 }));
    while (stack.length) {
      const { c, parent, depth } = stack.pop();
      const node = codeNode(c);
      (parent ? parent.children : codes).push(node);
      const kids = [...childrenOf.get(c.id) || []].reverse();
      for (const k of kids) {
        if (depth >= MAX_CODE_DEPTH) {
          flattened++;
          stack.push({ c: k, parent, depth });
        } else stack.push({ c: k, parent: node, depth: depth + 1 });
      }
    }
    if (flattened) warn(`${plural(flattened, "code was", "codes were")} nested more than ${MAX_CODE_DEPTH} levels deep, so ${flattened === 1 ? "it was" : "they were"} placed at level ${MAX_CODE_DEPTH} in the export.`);
    const variables = /* @__PURE__ */ new Map();
    const variableFor = (name) => {
      if (!variables.has(name)) variables.set(name, { guid: guids.claim(uuidv5(`variable:${projectId}:${name}`), `variable:${name}`), name, type: "Text" });
      return variables.get(name).guid;
    };
    const attrValue = (v) => v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    const sources = [];
    const extrasSources = {};
    const sourceGuid = /* @__PURE__ */ new Map();
    const exportedSegmentIds = /* @__PURE__ */ new Set();
    const deletedCodeSegmentIds = /* @__PURE__ */ new Set();
    const unplacedSegmentIds = /* @__PURE__ */ new Set();
    const seenSegmentIds = /* @__PURE__ */ new Set();
    const allSegmentIds = /* @__PURE__ */ new Set();
    let duplicateSegments = 0;
    const [sourcesIn, dupSources] = dedupeById(input.sources, (s) => !s.deleted);
    for (const src of sourcesIn) {
      if (src.deleted) continue;
      const segs = arr(input.codings?.[src.id]?.segments);
      for (const seg of segs) if (seg && seg.id != null) allSegmentIds.add(seg.id);
      if (typeof src.text !== "string") {
        for (const seg of segs) if (seg && !seg.deleted && seg.id != null && !resolveCode(seg.codeId)) deletedCodeSegmentIds.add(seg.id);
        if (!src.textMissingReported) warn(`${quote(src.title)} wasn’t exported because Koali couldn’t read its text.`);
        continue;
      }
      const guid = guids.claim(src.id, `source:${src.id}`);
      sourceGuid.set(src.id, guid);
      const text = src.text.replace(/^\uFEFF/, "⁠");
      const mapper = positionMapper(text);
      const selections = /* @__PURE__ */ new Map();
      let badPositions = 0;
      for (const seg of segs) {
        if (!seg || seg.deleted) continue;
        if (seg.id == null || seenSegmentIds.has(seg.id)) {
          duplicateSegments++;
          continue;
        }
        seenSegmentIds.add(seg.id);
        const code = resolveCode(seg.codeId);
        if (!code) {
          deletedCodeSegmentIds.add(seg.id);
          continue;
        }
        if (seg.unplaced) {
          unplacedSegmentIds.add(seg.id);
          continue;
        }
        const s = seg.start?.offset, e = seg.end?.offset;
        if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e > text.length || s >= e) {
          badPositions++;
          continue;
        }
        const key = String(seg.selectionId ?? `segment:${seg.id}`);
        let sel = selections.get(key);
        if (sel && (sel.uStart !== s || sel.uEnd !== e)) sel = selections.get(`segment:${seg.id}`);
        if (!sel) {
          const selKey = selections.has(key) ? `segment:${seg.id}` : key;
          const r = toRefiRange(mapper, s, e);
          sel = {
            guid: guids.claim(seg.selectionId ?? uuidv5(`selection:${seg.id}`), `selection:${seg.id}`),
            uStart: s,
            uEnd: e,
            start: r.startPosition,
            end: r.endPosition,
            creatingUser: userRef(seg.createdBy),
            creationDateTime: seg.created,
            codings: [],
            noteGuids: []
          };
          selections.set(selKey, sel);
        }
        sel.codings.push({ guid: guids.claim(seg.id, `coding:${seg.id}`), codeGuid: codeGuid.get(code.id), creatingUser: userRef(seg.createdBy), creationDateTime: seg.created });
        for (const ng of notesFor("segment", seg.id)) if (!sel.noteGuids.includes(ng)) sel.noteGuids.push(ng);
        exportedSegmentIds.add(seg.id);
      }
      if (badPositions) warn(`${plural(badPositions, "coded segment", "coded segments")} in ${quote(src.title)} couldn’t be exported because ${badPositions === 1 ? "its position in the document isn’t valid" : "their positions in the document aren’t valid"}.`);
      const selectionList = [...selections.values()].sort((a, b) => a.uStart - b.uStart || a.uEnd - b.uEnd).map(({ uStart, uEnd, ...rest }) => rest);
      const attrs = /* @__PURE__ */ new Map();
      for (const [k, v] of Object.entries(src.attributes && typeof src.attributes === "object" ? src.attributes : {})) {
        const name = String(k).trim();
        if (name) attrs.set(name, attrValue(v));
      }
      const variableValues = [...attrs].map(([k, v]) => ({ variableGuid: variableFor(k), type: "Text", value: v }));
      const common = {
        name: src.title || src.originalName || "Untitled source",
        description: src.description || void 0,
        creatingUser: userRef(src.importedBy),
        creationDateTime: src.imported,
        modifyingUser: userRef(src.modifiedBy),
        modifiedDateTime: src.modified,
        noteGuids: notesFor("source", src.id),
        variableValues
      };
      const txtData = crlf ? text.replace(/\n/g, "\r\n") : text;
      if (src.type === "pdf" && !pdfAsText && src.originalBytes) {
        const repGuid = guids.claim(uuidv5(`representation:${src.id}`), `representation:${src.id}`);
        const pdfGuid = uuidv5(`pdf:${src.id}`);
        files.push({ path: `sources/${pdfGuid}.pdf`, data: src.originalBytes });
        files.push({ path: `sources/${repGuid}.txt`, data: txtData });
        sources.push({
          type: "pdf",
          guid,
          ...common,
          path: `internal://${pdfGuid}.pdf`,
          representation: { type: "text", guid: repGuid, plainTextPath: `internal://${repGuid}.txt`, textLength: mapper.codePointLength, selections: selectionList }
        });
      } else {
        if (src.type === "pdf" && !pdfAsText) info(`${quote(src.title)} was exported as text because its PDF file isn’t available.`);
        const textSource = { type: "text", guid, ...common, plainTextPath: `internal://${guid}.txt`, textLength: mapper.codePointLength, selections: selectionList };
        if (src.type === "docx" && includeDocx && src.originalBytes) {
          const docxGuid = uuidv5(`richtext:${src.id}`);
          files.push({ path: `sources/${docxGuid}.docx`, data: src.originalBytes });
          textSource.richTextPath = `internal://${docxGuid}.docx`;
        }
        files.push({ path: `sources/${guid}.txt`, data: txtData });
        sources.push(textSource);
      }
      if (src.render) files.push({ path: renderPath(guid), data: JSON.stringify(src.render) });
      extrasSources[guid] = { type: src.type, speakers: arr(src.speakers), originalName: src.originalName || null };
    }
    if (deletedCodeSegmentIds.size) {
      const n = deletedCodeSegmentIds.size;
      info(`${plural(n, "coded segment uses a code", "coded segments use codes")} you’ve deleted, so ${n === 1 ? "it wasn’t" : "they weren’t"} exported.`);
    }
    const exportedSourceIds = new Set(sourceGuid.keys());
    const notes = liveNotes.map((n) => ({
      guid: noteGuid.get(n.id),
      name: n.title || "Untitled note",
      plainTextContent: htmlToText(n.content || ""),
      creatingUser: userRef(n.createdBy),
      creationDateTime: n.created,
      modifyingUser: userRef(n.modifiedBy),
      modifiedDateTime: n.modified
    }));
    for (const n of liveNotes) {
      const t = n.linkedTo;
      if (!t || t.id == null) continue;
      if (t.type === "segment" && !exportedSegmentIds.has(t.id)) {
        info(allSegmentIds.has(t.id) ? `The note ${quote(n.title)} is about a coded segment that wasn’t exported, so it’s exported as a general note.` : `The note ${quote(n.title)} was attached to something you’ve since deleted, so it’s exported as a general note.`);
      } else if (t.type === "code" && !liveIds.has(t.id) || t.type === "source" && !exportedSourceIds.has(t.id)) {
        info(`The note ${quote(n.title)} was attached to something that wasn’t exported, so it’s exported as a general note.`);
      }
    }
    const links = [];
    const linked = /* @__PURE__ */ new Set();
    for (const n of liveNotes) {
      for (const target of arr(n.linkedNotes)) {
        if (!noteGuid.has(target) || target === n.id || linked.has(`${n.id}\0${target}`)) continue;
        linked.add(`${n.id}\0${target}`);
        links.push({ guid: guids.claim(uuidv5(`link:${n.id}:${target}`), `link:${n.id}:${target}`), direction: "OneWay", originGUID: noteGuid.get(n.id), targetGUID: noteGuid.get(target) });
      }
    }
    const sets = [];
    const extrasSets = {};
    const [themesIn] = dedupeById(input.themes, (t) => !t.deleted);
    for (const t of themesIn) {
      if (t.deleted) continue;
      const members = [...new Set(arr(t.codeIds).map(resolveCode).filter(Boolean).map((c) => codeGuid.get(c.id)))];
      const guid = guids.claim(t.id, `theme:${t.id}`);
      sets.push({ guid, name: t.name || "Theme", description: t.description || void 0, memberCodes: members });
      extrasSets[guid] = { kind: "theme", color: safeColor(t.color, null) };
    }
    const [groupsIn] = dedupeById(input.groups, (g) => !g.deleted);
    for (const g of groupsIn) {
      if (g.deleted) continue;
      const guid = guids.claim(g.id, `group:${g.id}`);
      const members = [...new Set(arr(g.sourceIds).filter((id) => sourceGuid.has(id)).map((id) => sourceGuid.get(id)))];
      sets.push({ guid, name: g.name || "Group", memberSources: members });
      extrasSets[guid] = { kind: "group" };
    }
    const duplicates = dupCodes + dupSources + duplicateSegments + guids.clashes;
    if (duplicates) warn(`Koali found ${plural(duplicates, "item", "items")} sharing an ID with something else in this project and exported the first of each. This can happen after merging or copying project files.`);
    const p = input.project || {};
    const model = {
      name: p.name || "Untitled Project",
      origin,
      description: p.description || void 0,
      creatingUserGUID: userRef(arr(p.creators)[0]),
      creationDateTime: p.created,
      modifiedDateTime: p.modified,
      users: [...users.values()],
      codes,
      variables: [...variables.values()],
      sources,
      notes,
      links,
      sets
    };
    const extras = {
      format: "koali-extras",
      version: 1,
      project: { projectId, settings: p.settings || {}, members: arr(p.members), independentCoding: !!p.independentCoding },
      users: Object.fromEntries(arr(input.users).filter((u) => u?.id && users.has(normalizeGuid(u.id))).map((u) => [users.get(normalizeGuid(u.id)).guid, { color: safeColor(u.color, null) }])),
      sources: extrasSources,
      sets: extrasSets,
      notes: Object.fromEntries(liveNotes.map((n) => [noteGuid.get(n.id), { type: n.type || null, tags: arr(n.tags), html: n.content || "" }])),
      queries: arr(input.queries)
    };
    files.push({ path: EXTRAS_PATH, data: JSON.stringify(extras, null, 2) });
    return { model, files, extras, report, exportedSegmentIds, deletedCodeSegmentIds, unplacedSegmentIds };
  }
  function createsCycle(code, byId) {
    const seen = /* @__PURE__ */ new Set([code.id]);
    let p = code.parentId;
    while (p != null) {
      if (seen.has(p)) return true;
      seen.add(p);
      p = byId.get(p)?.parentId;
    }
    return false;
  }
  function koaliToQdcModel({ codes, themes }, { origin = "Koali" } = {}) {
    const { model } = koaliToRefi({ codes, themes, sources: [], notes: [] }, { origin });
    const stack = [...model.codes];
    while (stack.length) {
      const c = stack.pop();
      c.noteGuids = [];
      stack.push(...c.children);
    }
    return { origin, codes: model.codes, sets: model.sets.filter((s) => (s.memberCodes || []).length) };
  }

  // app/js/refi/xml-writer.js
  function el(name, attrs = {}, children = []) {
    return { name, attrs, children: children.filter(Boolean) };
  }
  function textEl(name, text, attrs = {}, { allowEmpty = false } = {}) {
    if (text == null || text === "" && !allowEmpty) return null;
    return { name, attrs, children: [], text: String(text) };
  }
  var escapeLineSeparators = (s) => s.replace(/\u0085/g, "&#x85;").replace(/\u2028/g, "&#x2028;").replace(/\u2029/g, "&#x2029;");
  function escapeXmlText(s) {
    return escapeLineSeparators(replaceIllegalChars(String(s)).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#13;"));
  }
  function escapeXmlAttr(s) {
    return replaceIllegalChars(String(s)).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\t/g, "&#9;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;").replace(/[\u0085\u2028\u2029]/g, (c) => `&#x${c.charCodeAt(0).toString(16)};`);
  }
  function attrsToString(attrs) {
    let out = "";
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === void 0 || v === null || v === "") continue;
      out += ` ${k}="${escapeXmlAttr(typeof v === "boolean" ? String(v) : v)}"`;
    }
    return out;
  }
  function serializeElement(root, baseIndent = "") {
    const out = [];
    const stack = [{ node: root, indent: baseIndent, i: -1 }];
    while (stack.length) {
      const f = stack[stack.length - 1];
      const { node, indent } = f;
      if (f.i === -1) {
        const open = `<${node.name}${attrsToString(node.attrs)}`;
        if (node.text != null) {
          out.push(`${indent}${open}>${escapeXmlText(node.text)}</${node.name}>`);
          stack.pop();
          continue;
        }
        if (!node.children.length) {
          out.push(`${indent}${open}/>`);
          stack.pop();
          continue;
        }
        out.push(`${indent}${open}>`);
        f.i = 0;
      }
      if (f.i < node.children.length) {
        stack.push({ node: node.children[f.i++], indent: indent.length < 80 ? `${indent}  ` : indent, i: -1 });
      } else {
        out.push(`${indent}</${node.name}>`);
        stack.pop();
      }
    }
    return out.join("\n");
  }
  function serializeDocument(root) {
    return `<?xml version="1.0" encoding="utf-8"?>
${serializeElement(root)}
`;
  }
  function xmlDateTime(value) {
    if (value == null || value === "") return void 0;
    let d;
    if (value instanceof Date) d = value;
    else if (typeof value === "string") {
      const s = value.trim();
      d = new Date(/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s}Z` : s);
    } else return void 0;
    if (Number.isNaN(d.getTime())) return void 0;
    const year = d.getUTCFullYear();
    if (year < 1 || year > 9999) return void 0;
    return d.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  // app/js/refi/serialize.js
  var PROJECT_NS = "urn:QDA-XML:project:1.0";
  var CODEBOOK_NS = "urn:QDA-XML:codebook:1.0";
  var GUID_RE = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\})$/;
  var RGB_RE = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;
  var DIRECTIONS = /* @__PURE__ */ new Set(["Associative", "OneWay", "Bidirectional"]);
  var VALUE_ELEMENT = {
    Text: "TextValue",
    Boolean: "BooleanValue",
    Integer: "IntegerValue",
    Float: "FloatValue",
    Date: "DateValue",
    DateTime: "DateTimeValue"
  };
  var VALUE_FORMS = {
    Boolean: /^(true|false|1|0)$/,
    Integer: /^[+-]?\d+$/,
    Float: /^[+-]?(\d+(\.\d*)?|\.\d+)$/,
    Date: /^\d{4}-\d{2}-\d{2}(Z|[+-]\d{2}:\d{2})?$/
  };
  var guidKey = (g) => String(g ?? "").replace(/^\{|\}$/g, "").toLowerCase();
  var color = (c) => typeof c === "string" && RGB_RE.test(c.trim()) ? c.trim() : void 0;
  var nameOr = (n, fallback) => n != null && String(n).trim() !== "" ? String(n) : fallback;
  function makeContext(model) {
    const users = new Set((model.users || []).map((u) => guidKey(u.guid)));
    return { user: (g) => g && users.has(guidKey(g)) ? g : void 0 };
  }
  var noteRefs = (guids) => (guids || []).map((g) => el("NoteRef", { targetGUID: g }));
  function codingEl(c, ctx) {
    return el("Coding", { guid: c.guid, creatingUser: ctx.user(c.creatingUser), creationDateTime: xmlDateTime(c.creationDateTime) }, [
      el("CodeRef", { targetGUID: c.codeGuid }),
      ...noteRefs(c.noteGuids)
    ]);
  }
  function selectionEl(s, ctx) {
    return el("PlainTextSelection", {
      guid: s.guid,
      name: s.name,
      startPosition: s.start,
      endPosition: s.end,
      creatingUser: ctx.user(s.creatingUser),
      creationDateTime: xmlDateTime(s.creationDateTime),
      modifyingUser: ctx.user(s.modifyingUser),
      modifiedDateTime: xmlDateTime(s.modifiedDateTime)
    }, [
      textEl("Description", s.description),
      ...(s.codings || []).map((c) => codingEl(c, ctx)),
      ...noteRefs(s.noteGuids)
    ]);
  }
  function variableValueEl(v) {
    const type = VALUE_ELEMENT[v.type] ? v.type : "Text";
    let value = v.value == null ? "" : String(v.value);
    if (type === "DateTime") value = xmlDateTime(value) || "";
    else if (VALUE_FORMS[type]) value = value.trim();
    if (type !== "Text" && !(type === "DateTime" ? value : VALUE_FORMS[type].test(value))) return null;
    return el("VariableValue", {}, [
      el("VariableRef", { targetGUID: v.variableGuid }),
      textEl(VALUE_ELEMENT[type], value, {}, { allowEmpty: true })
    ]);
  }
  var sourceDateAttrs = (s, ctx) => ({
    creatingUser: ctx.user(s.creatingUser),
    creationDateTime: xmlDateTime(s.creationDateTime),
    modifyingUser: ctx.user(s.modifyingUser),
    modifiedDateTime: xmlDateTime(s.modifiedDateTime)
  });
  function textSourceEl(tag, s, ctx) {
    const hasPath = !!s.plainTextPath;
    return el(tag, {
      guid: s.guid,
      name: s.name,
      richTextPath: s.richTextPath,
      plainTextPath: s.plainTextPath,
      ...sourceDateAttrs(s, ctx)
    }, [
      textEl("Description", s.description),
      hasPath ? null : textEl("PlainTextContent", s.plainTextContent ?? "", {}, { allowEmpty: true }),
      ...(s.selections || []).map((sel) => selectionEl(sel, ctx)),
      ...(s.codings || []).map((c) => codingEl(c, ctx)),
      ...noteRefs(s.noteGuids),
      ...(s.variableValues || []).map(variableValueEl)
    ]);
  }
  function sourceEl(s, ctx) {
    if (s.type === "pdf") {
      return el("PDFSource", { guid: s.guid, name: s.name, path: s.path, currentPath: s.currentPath, ...sourceDateAttrs(s, ctx) }, [
        textEl("Description", s.description),
        s.representation ? textSourceEl("Representation", s.representation, ctx) : null,
        ...(s.codings || []).map((c) => codingEl(c, ctx)),
        ...noteRefs(s.noteGuids),
        ...(s.variableValues || []).map(variableValueEl)
      ]);
    }
    return textSourceEl("TextSource", s, ctx);
  }
  function codeEls(codes, { withNotes }) {
    const roots = [];
    const stack = [...codes || []].reverse().map((c) => ({ c, parent: null }));
    while (stack.length) {
      const { c, parent } = stack.pop();
      const e = el("Code", { guid: c.guid, name: nameOr(c.name, "Unnamed code"), isCodable: c.isCodable !== false, color: color(c.color) }, [
        textEl("Description", c.description),
        ...withNotes ? noteRefs(c.noteGuids) : []
      ]);
      (parent ? parent.children : roots).push(e);
      for (const ch of [...c.children || []].reverse()) stack.push({ c: ch, parent: e });
    }
    return roots;
  }
  var nonEmpty = (name, items) => items && items.length ? el(name, {}, items) : null;
  function failIfProblems(problems, what) {
    if (!problems.length) return;
    const err2 = new Error(`${what} failed its integrity check:
- ${problems.slice(0, 20).join("\n- ")}`);
    err2.problems = problems;
    throw err2;
  }
  function toQde(model) {
    failIfProblems(checkIntegrity(model), "REFI-QDA project");
    const ctx = makeContext(model);
    const root = el("Project", {
      xmlns: PROJECT_NS,
      name: nameOr(model.name, "Untitled Project"),
      origin: model.origin,
      creatingUserGUID: ctx.user(model.creatingUserGUID),
      creationDateTime: xmlDateTime(model.creationDateTime),
      modifyingUserGUID: ctx.user(model.modifyingUserGUID),
      modifiedDateTime: xmlDateTime(model.modifiedDateTime)
    }, [
      nonEmpty("Users", (model.users || []).map((u) => el("User", { guid: u.guid, name: u.name }))),
      model.codes && model.codes.length ? el("CodeBook", {}, [el("Codes", {}, codeEls(model.codes, { withNotes: true }))]) : null,
      nonEmpty("Variables", (model.variables || []).map((v) => el("Variable", { guid: v.guid, name: nameOr(v.name, "Variable"), typeOfVariable: VALUE_ELEMENT[v.type] ? v.type : "Text" }, [textEl("Description", v.description)]))),
      nonEmpty("Sources", (model.sources || []).map((s) => sourceEl(s, ctx))),
      nonEmpty("Notes", (model.notes || []).map((n) => textSourceEl("Note", n, ctx))),
      nonEmpty("Links", (model.links || []).map((l) => el("Link", {
        guid: l.guid,
        name: l.name,
        direction: DIRECTIONS.has(l.direction) ? l.direction : void 0,
        color: color(l.color),
        originGUID: l.originGUID,
        targetGUID: l.targetGUID
      }, noteRefs(l.noteGuids)))),
      nonEmpty("Sets", (model.sets || []).map((s) => el("Set", { guid: s.guid, name: nameOr(s.name, "Set") }, [
        textEl("Description", s.description),
        ...(s.memberCodes || []).map((g) => el("MemberCode", { targetGUID: g })),
        ...(s.memberSources || []).map((g) => el("MemberSource", { targetGUID: g })),
        ...(s.memberNotes || []).map((g) => el("MemberNote", { targetGUID: g }))
      ]))),
      textEl("Description", model.description),
      ...noteRefs(model.projectNoteGuids)
    ]);
    return serializeDocument(root);
  }
  function toQdc({ origin, codes, sets }) {
    const problems = [];
    const seen = /* @__PURE__ */ new Set();
    walkCodes(codes, (c) => checkGuid(c.guid, `code "${c.name}"`, problems, seen));
    const codeGuids = /* @__PURE__ */ new Set();
    walkCodes(codes, (c) => codeGuids.add(guidKey(c.guid)));
    for (const s of sets || []) {
      checkGuid(s.guid, `set "${s.name}"`, problems, seen);
      for (const g of s.memberCodes || []) if (!codeGuids.has(guidKey(g))) problems.push(`set "${s.name}" refers to a code that doesn't exist (${g})`);
    }
    if (!codes || !codes.length) problems.push("there are no codes to export");
    failIfProblems(problems, "REFI-QDA codebook");
    const root = el("CodeBook", { xmlns: CODEBOOK_NS, origin }, [
      el("Codes", {}, codeEls(codes, { withNotes: false })),
      nonEmpty("Sets", (sets || []).map((s) => el("Set", { guid: s.guid, name: nameOr(s.name, "Set") }, [
        textEl("Description", s.description),
        ...(s.memberCodes || []).map((g) => el("MemberCode", { guid: g }))
      ])))
    ]);
    return serializeDocument(root);
  }
  function walkCodes(codes, fn) {
    const stack = [...codes || []].reverse();
    while (stack.length) {
      const c = stack.pop();
      fn(c);
      for (const ch of [...c.children || []].reverse()) stack.push(ch);
    }
  }
  function checkGuid(guid, what, problems, seen) {
    if (!guid || !GUID_RE.test(guid)) problems.push(`${what} has an invalid GUID: ${guid}`);
    else if (seen.has(guidKey(guid))) problems.push(`duplicate GUID ${guid} (${what})`);
    else seen.add(guidKey(guid));
  }
  var validPosition = (n) => Number.isSafeInteger(n) && n >= 0;
  function checkIntegrity(model) {
    const problems = [];
    const seen = /* @__PURE__ */ new Set();
    const codes = /* @__PURE__ */ new Set(), notes = /* @__PURE__ */ new Set(), sources = /* @__PURE__ */ new Set(), variables = /* @__PURE__ */ new Set();
    const has = (set, g) => set.has(guidKey(g));
    for (const u of model.users || []) checkGuid(u.guid, `user "${u.name}"`, problems, seen);
    walkCodes(model.codes, (c) => {
      checkGuid(c.guid, `code "${c.name}"`, problems, seen);
      codes.add(guidKey(c.guid));
    });
    for (const v of model.variables || []) {
      checkGuid(v.guid, `variable "${v.name}"`, problems, seen);
      variables.add(guidKey(v.guid));
    }
    for (const n of model.notes || []) {
      checkGuid(n.guid, `note "${n.name}"`, problems, seen);
      notes.add(guidKey(n.guid));
    }
    const checkNotes = (guids, what) => {
      for (const g of guids || []) if (!has(notes, g)) problems.push(`${what} refers to a note that doesn't exist (${g})`);
    };
    walkCodes(model.codes, (c) => checkNotes(c.noteGuids, `code "${c.name}"`));
    const checkCoding = (c, what) => {
      checkGuid(c.guid, `coding in ${what}`, problems, seen);
      if (!has(codes, c.codeGuid)) problems.push(`a coding in ${what} refers to a code that doesn't exist (${c.codeGuid})`);
      checkNotes(c.noteGuids, `coding ${c.guid}`);
    };
    const checkTextSource = (s, what) => {
      for (const sel of s.selections || []) {
        checkGuid(sel.guid, `selection in ${what}`, problems, seen);
        if (!(validPosition(sel.start) && validPosition(sel.end) && sel.start <= sel.end)) {
          problems.push(`a selection in ${what} has invalid positions ${sel.start}–${sel.end}`);
        } else if (Number.isInteger(s.textLength) && sel.end > s.textLength) {
          problems.push(`a selection in ${what} ends at ${sel.end}, beyond the text length ${s.textLength}`);
        }
        for (const c of sel.codings || []) checkCoding(c, what);
        checkNotes(sel.noteGuids, `selection ${sel.guid}`);
      }
      for (const c of s.codings || []) checkCoding(c, what);
      checkNotes(s.noteGuids, what);
      for (const vv of s.variableValues || []) if (!has(variables, vv.variableGuid)) problems.push(`${what} refers to a variable that doesn't exist (${vv.variableGuid})`);
    };
    for (const s of model.sources || []) {
      const what = `source "${s.name}"`;
      checkGuid(s.guid, what, problems, seen);
      sources.add(guidKey(s.guid));
      if (s.type === "pdf") {
        if (!s.path) problems.push(`${what} has no file path`);
        if (s.representation) {
          checkGuid(s.representation.guid, `text of ${what}`, problems, seen);
          checkTextSource(s.representation, `text of ${what}`);
        }
        for (const c of s.codings || []) checkCoding(c, what);
        checkNotes(s.noteGuids, what);
      } else {
        checkTextSource(s, what);
      }
    }
    const all = new Set(seen);
    for (const l of model.links || []) {
      checkGuid(l.guid, `link ${l.guid}`, problems, seen);
      for (const g of [l.originGUID, l.targetGUID]) if (!all.has(guidKey(g))) problems.push(`link ${l.guid} refers to something that doesn't exist (${g})`);
      checkNotes(l.noteGuids, `link ${l.guid}`);
    }
    for (const s of model.sets || []) {
      checkGuid(s.guid, `set "${s.name}"`, problems, seen);
      for (const g of s.memberCodes || []) if (!has(codes, g)) problems.push(`set "${s.name}" refers to a code that doesn't exist (${g})`);
      for (const g of s.memberSources || []) if (!has(sources, g)) problems.push(`set "${s.name}" refers to a document that doesn't exist (${g})`);
      for (const g of s.memberNotes || []) if (!has(notes, g)) problems.push(`set "${s.name}" refers to a note that doesn't exist (${g})`);
    }
    checkNotes(model.projectNoteGuids, "the project");
    return problems;
  }

  // node_modules/fflate/esm/browser.js
  var u8 = Uint8Array;
  var u16 = Uint16Array;
  var i32 = Int32Array;
  var fleb = new u8([
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    1,
    1,
    1,
    1,
    2,
    2,
    2,
    2,
    3,
    3,
    3,
    3,
    4,
    4,
    4,
    4,
    5,
    5,
    5,
    5,
    0,
    /* unused */
    0,
    0,
    /* impossible */
    0
  ]);
  var fdeb = new u8([
    0,
    0,
    0,
    0,
    1,
    1,
    2,
    2,
    3,
    3,
    4,
    4,
    5,
    5,
    6,
    6,
    7,
    7,
    8,
    8,
    9,
    9,
    10,
    10,
    11,
    11,
    12,
    12,
    13,
    13,
    /* unused */
    0,
    0
  ]);
  var clim = new u8([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
  var freb = function(eb, start) {
    var b = new u16(31);
    for (var i2 = 0; i2 < 31; ++i2) {
      b[i2] = start += 1 << eb[i2 - 1];
    }
    var r = new i32(b[30]);
    for (var i2 = 1; i2 < 30; ++i2) {
      for (var j = b[i2]; j < b[i2 + 1]; ++j) {
        r[j] = j - b[i2] << 5 | i2;
      }
    }
    return { b, r };
  };
  var _a = freb(fleb, 2);
  var fl = _a.b;
  var revfl = _a.r;
  fl[28] = 258, revfl[258] = 28;
  var _b = freb(fdeb, 0);
  var fd = _b.b;
  var revfd = _b.r;
  var rev = new u16(32768);
  for (i = 0; i < 32768; ++i) {
    x = (i & 43690) >> 1 | (i & 21845) << 1;
    x = (x & 52428) >> 2 | (x & 13107) << 2;
    x = (x & 61680) >> 4 | (x & 3855) << 4;
    rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
  }
  var x;
  var i;
  var hMap = (function(cd, mb, r) {
    var s = cd.length;
    var i2 = 0;
    var l = new u16(mb);
    for (; i2 < s; ++i2) {
      if (cd[i2])
        ++l[cd[i2] - 1];
    }
    var le = new u16(mb);
    for (i2 = 1; i2 < mb; ++i2) {
      le[i2] = le[i2 - 1] + l[i2 - 1] << 1;
    }
    var co;
    if (r) {
      co = new u16(1 << mb);
      var rvb = 15 - mb;
      for (i2 = 0; i2 < s; ++i2) {
        if (cd[i2]) {
          var sv = i2 << 4 | cd[i2];
          var r_1 = mb - cd[i2];
          var v = le[cd[i2] - 1]++ << r_1;
          for (var m = v | (1 << r_1) - 1; v <= m; ++v) {
            co[rev[v] >> rvb] = sv;
          }
        }
      }
    } else {
      co = new u16(s);
      for (i2 = 0; i2 < s; ++i2) {
        if (cd[i2]) {
          co[i2] = rev[le[cd[i2] - 1]++] >> 15 - cd[i2];
        }
      }
    }
    return co;
  });
  var flt = new u8(288);
  for (i = 0; i < 144; ++i)
    flt[i] = 8;
  var i;
  for (i = 144; i < 256; ++i)
    flt[i] = 9;
  var i;
  for (i = 256; i < 280; ++i)
    flt[i] = 7;
  var i;
  for (i = 280; i < 288; ++i)
    flt[i] = 8;
  var i;
  var fdt = new u8(32);
  for (i = 0; i < 32; ++i)
    fdt[i] = 5;
  var i;
  var flm = /* @__PURE__ */ hMap(flt, 9, 0);
  var fdm = /* @__PURE__ */ hMap(fdt, 5, 0);
  var shft = function(p) {
    return (p + 7) / 8 | 0;
  };
  var slc = function(v, s, e) {
    if (s == null || s < 0)
      s = 0;
    if (e == null || e > v.length)
      e = v.length;
    return new u8(v.subarray(s, e));
  };
  var ec = [
    "unexpected EOF",
    "invalid block type",
    "invalid length/literal",
    "invalid distance",
    "stream finished",
    "no stream handler",
    ,
    // determined by compression function
    "no callback",
    "invalid UTF-8 data",
    "extra field too long",
    "date not in range 1980-2099",
    "filename too long",
    "stream finishing",
    "invalid zip data"
    // determined by unknown compression method
  ];
  var err = function(ind, msg, nt) {
    var e = new Error(msg || ec[ind]);
    e.code = ind;
    if (Error.captureStackTrace)
      Error.captureStackTrace(e, err);
    if (!nt)
      throw e;
    return e;
  };
  var wbits = function(d, p, v) {
    v <<= p & 7;
    var o = p / 8 | 0;
    d[o] |= v;
    d[o + 1] |= v >> 8;
  };
  var wbits16 = function(d, p, v) {
    v <<= p & 7;
    var o = p / 8 | 0;
    d[o] |= v;
    d[o + 1] |= v >> 8;
    d[o + 2] |= v >> 16;
  };
  var hTree = function(d, mb) {
    var t = [];
    for (var i2 = 0; i2 < d.length; ++i2) {
      if (d[i2])
        t.push({ s: i2, f: d[i2] });
    }
    var s = t.length;
    var t2 = t.slice();
    if (!s)
      return { t: et, l: 0 };
    if (s == 1) {
      var v = new u8(t[0].s + 1);
      v[t[0].s] = 1;
      return { t: v, l: 1 };
    }
    t.sort(function(a, b) {
      return a.f - b.f;
    });
    t.push({ s: -1, f: 25001 });
    var l = t[0], r = t[1], i0 = 0, i1 = 1, i22 = 2;
    t[0] = { s: -1, f: l.f + r.f, l, r };
    while (i1 != s - 1) {
      l = t[t[i0].f < t[i22].f ? i0++ : i22++];
      r = t[i0 != i1 && t[i0].f < t[i22].f ? i0++ : i22++];
      t[i1++] = { s: -1, f: l.f + r.f, l, r };
    }
    var maxSym = t2[0].s;
    for (var i2 = 1; i2 < s; ++i2) {
      if (t2[i2].s > maxSym)
        maxSym = t2[i2].s;
    }
    var tr = new u16(maxSym + 1);
    var mbt = ln(t[i1 - 1], tr, 0);
    if (mbt > mb) {
      var i2 = 0, dt = 0;
      var lft = mbt - mb, cst = 1 << lft;
      t2.sort(function(a, b) {
        return tr[b.s] - tr[a.s] || a.f - b.f;
      });
      for (; i2 < s; ++i2) {
        var i2_1 = t2[i2].s;
        if (tr[i2_1] > mb) {
          dt += cst - (1 << mbt - tr[i2_1]);
          tr[i2_1] = mb;
        } else
          break;
      }
      dt >>= lft;
      while (dt > 0) {
        var i2_2 = t2[i2].s;
        if (tr[i2_2] < mb)
          dt -= 1 << mb - tr[i2_2]++ - 1;
        else
          ++i2;
      }
      for (; i2 >= 0 && dt; --i2) {
        var i2_3 = t2[i2].s;
        if (tr[i2_3] == mb) {
          --tr[i2_3];
          ++dt;
        }
      }
      mbt = mb;
    }
    return { t: new u8(tr), l: mbt };
  };
  var ln = function(n, l, d) {
    return n.s == -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : l[n.s] = d;
  };
  var lc = function(c) {
    var s = c.length;
    while (s && !c[--s])
      ;
    var cl = new u16(++s);
    var cli = 0, cln = c[0], cls = 1;
    var w = function(v) {
      cl[cli++] = v;
    };
    for (var i2 = 1; i2 <= s; ++i2) {
      if (c[i2] == cln && i2 != s)
        ++cls;
      else {
        if (!cln && cls > 2) {
          for (; cls > 138; cls -= 138)
            w(32754);
          if (cls > 2) {
            w(cls > 10 ? cls - 11 << 5 | 28690 : cls - 3 << 5 | 12305);
            cls = 0;
          }
        } else if (cls > 3) {
          w(cln), --cls;
          for (; cls > 6; cls -= 6)
            w(8304);
          if (cls > 2)
            w(cls - 3 << 5 | 8208), cls = 0;
        }
        while (cls--)
          w(cln);
        cls = 1;
        cln = c[i2];
      }
    }
    return { c: cl.subarray(0, cli), n: s };
  };
  var clen = function(cf, cl) {
    var l = 0;
    for (var i2 = 0; i2 < cl.length; ++i2)
      l += cf[i2] * cl[i2];
    return l;
  };
  var wfblk = function(out, pos, dat) {
    var s = dat.length;
    var o = shft(pos + 2);
    out[o] = s & 255;
    out[o + 1] = s >> 8;
    out[o + 2] = out[o] ^ 255;
    out[o + 3] = out[o + 1] ^ 255;
    for (var i2 = 0; i2 < s; ++i2)
      out[o + i2 + 4] = dat[i2];
    return (o + 4 + s) * 8;
  };
  var wblk = function(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
    wbits(out, p++, final);
    ++lf[256];
    var _a2 = hTree(lf, 15), dlt = _a2.t, mlb = _a2.l;
    var _b2 = hTree(df, 15), ddt = _b2.t, mdb = _b2.l;
    var _c = lc(dlt), lclt = _c.c, nlc = _c.n;
    var _d = lc(ddt), lcdt = _d.c, ndc = _d.n;
    var lcfreq = new u16(19);
    for (var i2 = 0; i2 < lclt.length; ++i2)
      ++lcfreq[lclt[i2] & 31];
    for (var i2 = 0; i2 < lcdt.length; ++i2)
      ++lcfreq[lcdt[i2] & 31];
    var _e = hTree(lcfreq, 7), lct = _e.t, mlcb = _e.l;
    var nlcc = 19;
    for (; nlcc > 4 && !lct[clim[nlcc - 1]]; --nlcc)
      ;
    var flen = bl + 5 << 3;
    var ftlen = clen(lf, flt) + clen(df, fdt) + eb;
    var dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
    if (bs >= 0 && flen <= ftlen && flen <= dtlen)
      return wfblk(out, p, dat.subarray(bs, bs + bl));
    var lm, ll, dm, dl;
    wbits(out, p, 1 + (dtlen < ftlen)), p += 2;
    if (dtlen < ftlen) {
      lm = hMap(dlt, mlb, 0), ll = dlt, dm = hMap(ddt, mdb, 0), dl = ddt;
      var llm = hMap(lct, mlcb, 0);
      wbits(out, p, nlc - 257);
      wbits(out, p + 5, ndc - 1);
      wbits(out, p + 10, nlcc - 4);
      p += 14;
      for (var i2 = 0; i2 < nlcc; ++i2)
        wbits(out, p + 3 * i2, lct[clim[i2]]);
      p += 3 * nlcc;
      var lcts = [lclt, lcdt];
      for (var it = 0; it < 2; ++it) {
        var clct = lcts[it];
        for (var i2 = 0; i2 < clct.length; ++i2) {
          var len = clct[i2] & 31;
          wbits(out, p, llm[len]), p += lct[len];
          if (len > 15)
            wbits(out, p, clct[i2] >> 5 & 127), p += clct[i2] >> 12;
        }
      }
    } else {
      lm = flm, ll = flt, dm = fdm, dl = fdt;
    }
    for (var i2 = 0; i2 < li; ++i2) {
      var sym = syms[i2];
      if (sym > 255) {
        var len = sym >> 18 & 31;
        wbits16(out, p, lm[len + 257]), p += ll[len + 257];
        if (len > 7)
          wbits(out, p, sym >> 23 & 31), p += fleb[len];
        var dst = sym & 31;
        wbits16(out, p, dm[dst]), p += dl[dst];
        if (dst > 3)
          wbits16(out, p, sym >> 5 & 8191), p += fdeb[dst];
      } else {
        wbits16(out, p, lm[sym]), p += ll[sym];
      }
    }
    wbits16(out, p, lm[256]);
    return p + ll[256];
  };
  var deo = /* @__PURE__ */ new i32([65540, 131080, 131088, 131104, 262176, 1048704, 1048832, 2114560, 2117632]);
  var et = /* @__PURE__ */ new u8(0);
  var dflt = function(dat, lvl, plvl, pre, post, st) {
    var s = st.z || dat.length;
    var o = new u8(pre + s + 5 * (1 + Math.ceil(s / 7e3)) + post);
    var w = o.subarray(pre, o.length - post);
    var lst = st.l;
    var pos = (st.r || 0) & 7;
    if (lvl) {
      if (pos)
        w[0] = st.r >> 3;
      var opt = deo[lvl - 1];
      var n = opt >> 13, c = opt & 8191;
      var msk_1 = (1 << plvl) - 1;
      var prev = st.p || new u16(32768), head = st.h || new u16(msk_1 + 1);
      var bs1_1 = Math.ceil(plvl / 3), bs2_1 = 2 * bs1_1;
      var hsh = function(i3) {
        return (dat[i3] ^ dat[i3 + 1] << bs1_1 ^ dat[i3 + 2] << bs2_1) & msk_1;
      };
      var syms = new i32(25e3);
      var lf = new u16(288), df = new u16(32);
      var lc_1 = 0, eb = 0, i2 = st.i || 0, li = 0, wi = st.w || 0, bs = 0;
      for (; i2 + 2 < s; ++i2) {
        var hv = hsh(i2);
        var imod = i2 & 32767, pimod = head[hv];
        prev[imod] = pimod;
        head[hv] = imod;
        if (wi <= i2) {
          var rem = s - i2;
          if ((lc_1 > 7e3 || li > 24576) && (rem > 423 || !lst)) {
            pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i2 - bs, pos);
            li = lc_1 = eb = 0, bs = i2;
            for (var j = 0; j < 286; ++j)
              lf[j] = 0;
            for (var j = 0; j < 30; ++j)
              df[j] = 0;
          }
          var l = 2, d = 0, ch_1 = c, dif = imod - pimod & 32767;
          if (rem > 2 && hv == hsh(i2 - dif)) {
            var maxn = Math.min(n, rem) - 1;
            var maxd = Math.min(32767, i2);
            var ml = Math.min(258, rem);
            while (dif <= maxd && --ch_1 && imod != pimod) {
              if (dat[i2 + l] == dat[i2 + l - dif]) {
                var nl = 0;
                for (; nl < ml && dat[i2 + nl] == dat[i2 + nl - dif]; ++nl)
                  ;
                if (nl > l) {
                  l = nl, d = dif;
                  if (nl > maxn)
                    break;
                  var mmd = Math.min(dif, nl - 2);
                  var md = 0;
                  for (var j = 0; j < mmd; ++j) {
                    var ti = i2 - dif + j & 32767;
                    var pti = prev[ti];
                    var cd = ti - pti & 32767;
                    if (cd > md)
                      md = cd, pimod = ti;
                  }
                }
              }
              imod = pimod, pimod = prev[imod];
              dif += imod - pimod & 32767;
            }
          }
          if (d) {
            syms[li++] = 268435456 | revfl[l] << 18 | revfd[d];
            var lin = revfl[l] & 31, din = revfd[d] & 31;
            eb += fleb[lin] + fdeb[din];
            ++lf[257 + lin];
            ++df[din];
            wi = i2 + l;
            ++lc_1;
          } else {
            syms[li++] = dat[i2];
            ++lf[dat[i2]];
          }
        }
      }
      for (i2 = Math.max(i2, wi); i2 < s; ++i2) {
        syms[li++] = dat[i2];
        ++lf[dat[i2]];
      }
      pos = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i2 - bs, pos);
      if (!lst) {
        st.r = pos & 7 | w[pos / 8 | 0] << 3;
        pos -= 7;
        st.h = head, st.p = prev, st.i = i2, st.w = wi;
      }
    } else {
      for (var i2 = st.w || 0; i2 < s + lst; i2 += 65535) {
        var e = i2 + 65535;
        if (e >= s) {
          w[pos / 8 | 0] = lst;
          e = s;
        }
        pos = wfblk(w, pos + 1, dat.subarray(i2, e));
      }
      st.i = s;
    }
    return slc(o, 0, pre + shft(pos) + post);
  };
  var crct = /* @__PURE__ */ (function() {
    var t = new Int32Array(256);
    for (var i2 = 0; i2 < 256; ++i2) {
      var c = i2, k = 9;
      while (--k)
        c = (c & 1 && -306674912) ^ c >>> 1;
      t[i2] = c;
    }
    return t;
  })();
  var crc = function() {
    var c = -1;
    return {
      p: function(d) {
        var cr = c;
        for (var i2 = 0; i2 < d.length; ++i2)
          cr = crct[cr & 255 ^ d[i2]] ^ cr >>> 8;
        c = cr;
      },
      d: function() {
        return ~c;
      }
    };
  };
  var dopt = function(dat, opt, pre, post, st) {
    if (!st) {
      st = { l: 1 };
      if (opt.dictionary) {
        var dict = opt.dictionary.subarray(-32768);
        var newDat = new u8(dict.length + dat.length);
        newDat.set(dict);
        newDat.set(dat, dict.length);
        dat = newDat;
        st.w = dict.length;
      }
    }
    return dflt(dat, opt.level == null ? 6 : opt.level, opt.mem == null ? st.l ? Math.ceil(Math.max(8, Math.min(13, Math.log(dat.length))) * 1.5) : 20 : 12 + opt.mem, pre, post, st);
  };
  var mrg = function(a, b) {
    var o = {};
    for (var k in a)
      o[k] = a[k];
    for (var k in b)
      o[k] = b[k];
    return o;
  };
  var wbytes = function(d, b, v) {
    for (; v; ++b)
      d[b] = v, v >>>= 8;
  };
  function deflateSync(data, opts) {
    return dopt(data, opts || {}, 0, 0);
  }
  var fltn = function(d, p, t, o) {
    for (var k in d) {
      var val = d[k], n = p + k, op = o;
      if (Array.isArray(val))
        op = mrg(o, val[1]), val = val[0];
      if (ArrayBuffer.isView(val))
        t[n] = [val, op];
      else {
        t[n += "/"] = [new u8(0), op];
        fltn(val, n, t, o);
      }
    }
  };
  var te = typeof TextEncoder != "undefined" && /* @__PURE__ */ new TextEncoder();
  var td = typeof TextDecoder != "undefined" && /* @__PURE__ */ new TextDecoder();
  var tds = 0;
  try {
    td.decode(et, { stream: true });
    tds = 1;
  } catch (e) {
  }
  function strToU8(str2, latin1) {
    if (latin1) {
      var ar_1 = new u8(str2.length);
      for (var i2 = 0; i2 < str2.length; ++i2)
        ar_1[i2] = str2.charCodeAt(i2);
      return ar_1;
    }
    if (te)
      return te.encode(str2);
    var l = str2.length;
    var ar = new u8(str2.length + (str2.length >> 1));
    var ai = 0;
    var w = function(v) {
      ar[ai++] = v;
    };
    for (var i2 = 0; i2 < l; ++i2) {
      if (ai + 5 > ar.length) {
        var n = new u8(ai + 8 + (l - i2 << 1));
        n.set(ar);
        ar = n;
      }
      var c = str2.charCodeAt(i2);
      if (c < 128 || latin1)
        w(c);
      else if (c < 2048)
        w(192 | c >> 6), w(128 | c & 63);
      else if (c > 55295 && c < 57344)
        c = 65536 + (c & 1023 << 10) | str2.charCodeAt(++i2) & 1023, w(240 | c >> 18), w(128 | c >> 12 & 63), w(128 | c >> 6 & 63), w(128 | c & 63);
      else
        w(224 | c >> 12), w(128 | c >> 6 & 63), w(128 | c & 63);
    }
    return slc(ar, 0, ai);
  }
  var exfl = function(ex) {
    var le = 0;
    if (ex) {
      for (var k in ex) {
        var l = ex[k].length;
        if (l > 65535)
          err(9);
        le += l + 4;
      }
    }
    return le;
  };
  var wzh = function(d, b, f, fn, u, c, ce, co) {
    var fl2 = fn.length, ex = f.extra, col = co && co.length;
    var exl = exfl(ex);
    wbytes(d, b, ce != null ? 33639248 : 67324752), b += 4;
    if (ce != null)
      d[b++] = 20, d[b++] = f.os;
    d[b] = 20, b += 2;
    d[b++] = f.flag << 1 | (c < 0 && 8), d[b++] = u && 8;
    d[b++] = f.compression & 255, d[b++] = f.compression >> 8;
    var dt = new Date(f.mtime == null ? Date.now() : f.mtime), y = dt.getFullYear() - 1980;
    if (y < 0 || y > 119)
      err(10);
    wbytes(d, b, y << 25 | dt.getMonth() + 1 << 21 | dt.getDate() << 16 | dt.getHours() << 11 | dt.getMinutes() << 5 | dt.getSeconds() >> 1), b += 4;
    if (c != -1) {
      wbytes(d, b, f.crc);
      wbytes(d, b + 4, c < 0 ? -c - 2 : c);
      wbytes(d, b + 8, f.size);
    }
    wbytes(d, b + 12, fl2);
    wbytes(d, b + 14, exl), b += 16;
    if (ce != null) {
      wbytes(d, b, col);
      wbytes(d, b + 6, f.attrs);
      wbytes(d, b + 10, ce), b += 14;
    }
    d.set(fn, b);
    b += fl2;
    if (exl) {
      for (var k in ex) {
        var exf = ex[k], l = exf.length;
        wbytes(d, b, +k);
        wbytes(d, b + 2, l);
        d.set(exf, b + 4), b += 4 + l;
      }
    }
    if (col)
      d.set(co, b), b += col;
    return b;
  };
  var wzf = function(o, b, c, d, e) {
    wbytes(o, b, 101010256);
    wbytes(o, b + 8, c);
    wbytes(o, b + 10, c);
    wbytes(o, b + 12, d);
    wbytes(o, b + 16, e);
  };
  function zipSync(data, opts) {
    if (!opts)
      opts = {};
    var r = {};
    var files = [];
    fltn(data, "", r, opts);
    var o = 0;
    var tot = 0;
    for (var fn in r) {
      var _a2 = r[fn], file = _a2[0], p = _a2[1];
      var compression = p.level == 0 ? 0 : 8;
      var f = strToU8(fn), s = f.length;
      var com = p.comment, m = com && strToU8(com), ms = m && m.length;
      var exl = exfl(p.extra);
      if (s > 65535)
        err(11);
      var d = compression ? deflateSync(file, p) : file, l = d.length;
      var c = crc();
      c.p(file);
      files.push(mrg(p, {
        size: file.length,
        crc: c.d(),
        c: d,
        f,
        m,
        u: s != fn.length || m && com.length != ms,
        o,
        compression
      }));
      o += 30 + s + exl + l;
      tot += 76 + 2 * (s + exl) + (ms || 0) + l;
    }
    var out = new u8(tot + 22), oe = o, cdl = tot - o;
    for (var i2 = 0; i2 < files.length; ++i2) {
      var f = files[i2];
      wzh(out, f.o, f, f.f, f.u, f.c.length);
      var badd = 30 + f.f.length + exfl(f.extra);
      out.set(f.c, f.o + badd);
      wzh(out, o, f, f.f, f.u, f.c.length, f.o, f.m), o += 16 + badd + (f.m ? f.m.length : 0);
    }
    wzf(out, o, files.length, cdl, oe);
    return out;
  }

  // app/js/refi/qdpx.js
  var STORE_EXT = /\.(pdf|docx|xlsx|pptx|odt|jpe?g|png|gif|webp|mp3|m4a|aac|ogg|wav|mp4|mov|m4v|webm|zip)$/i;
  var DEFAULT_LIMITS = {
    // Generous for documents (media is skipped by default) but safe for a browser tab's memory.
    maxTotalBytes: 512 * 1024 * 1024,
    // all extracted entries together
    maxEntryBytes: 256 * 1024 * 1024,
    // any single entry
    // Real documents compress roughly 1–10:1. A large entry that claims a far higher
    // ratio is the signature of a zip bomb.
    maxRatio: 200,
    ratioCheckAbove: 16 * 1024 * 1024
  };
  var encoder = new TextEncoder();
  function toBytes(data, path) {
    if (typeof data === "string") return encoder.encode(data);
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new TypeError(`Package file ${path} must be text or bytes, got ${Object.prototype.toString.call(data)}`);
  }
  function packQdpx({ qde, files = [] }) {
    const entries = /* @__PURE__ */ Object.create(null);
    entries["project.qde"] = [encoder.encode(qde), { level: 6 }];
    for (const f of files) {
      const path = f.path.replace(/^\/+/, "");
      if (path.split("/").includes("__proto__")) throw new Error(`Invalid file name in package: ${path}`);
      if (entries[path]) throw new Error(`Duplicate file in package: ${path}`);
      entries[path] = [toBytes(f.data, path), { level: STORE_EXT.test(path) ? 0 : 6 }];
    }
    return zipSync(entries, { mtime: /* @__PURE__ */ new Date() });
  }

  // app/js/version.js
  var KOALI_VERSION = "0.2.0";
  var KOALI_ORIGIN = `Koali ${KOALI_VERSION}`;

  // app/js/components/refi-export.js
  var PARSERS = {
    "text": parseText,
    "transcript-vtt": parseVTT,
    "transcript-srt": parseSRT,
    "transcript-zoom-json": parseZoomJSON,
    "docx": parseDOCX,
    "transcript-teams-docx": parseDOCX,
    "pdf": parsePDF
  };
  var STATUS_LABELS = {
    exact: "Exported",
    shifted: "Exported",
    relocated: "Exported",
    ambiguous: "Exported — check it’s the right passage",
    unplaced: "Not exported — text not found in the document",
    "missing-document": "Not exported — document couldn’t be read",
    "deleted-code": "Not exported — its code was deleted"
  };
  var CACHE_TIMEOUT_MS = 4e3;
  var plural2 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  var quote2 = (s) => `“${s}”`;
  var tick = () => new Promise((r) => setTimeout(r, 0));
  function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), ms))]);
  }
  function plausibleParse(type, parsed) {
    if (!parsed || typeof parsed !== "object") return false;
    if (type.startsWith("transcript-")) return Array.isArray(parsed.cues);
    if (type === "docx") return typeof parsed.html === "string" || Array.isArray(parsed.cues);
    if (type === "pdf") return Array.isArray(parsed.pages) && parsed.pages.every((p) => p && typeof p.text === "string");
    return typeof parsed.text === "string";
  }
  async function loadLegacyDocument(source, storage2, { needBytes = false } = {}) {
    const type = source.type || "";
    let parsed = null;
    try {
      const cached = await withTimeout(storage2.getCached(`parsed-${source.id}`), CACHE_TIMEOUT_MS);
      if (plausibleParse(type, cached)) parsed = cached;
    } catch {
    }
    let file = null, problem = null;
    if (!parsed || needBytes) {
      try {
        file = await storage2.readFile(`sources/${source.filename}`);
      } catch (e) {
        problem = e?.name === "NotFoundError" || e?.name === "TypeMismatchError" ? "missing" : "unreadable";
      }
      if (file && source.size && file.size !== source.size) {
        file = null;
        problem = "replaced";
      }
    }
    if (!parsed) {
      const parser = PARSERS[type];
      if (!parser) problem = problem || "unsupported";
      else if (file) {
        try {
          parsed = await parser(file);
        } catch {
          parsed = null;
        }
        if (!plausibleParse(type, parsed) && !plausibleParse(parsed?.type || "", parsed)) {
          parsed = null;
          problem = "corrupt";
        }
      }
    }
    let bytes = null;
    if (parsed && needBytes && file) {
      try {
        bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
      }
    }
    return { parsed, bytes, problem: parsed ? null : problem || "missing" };
  }
  function documentProblemMessage(title, problem, lostCount) {
    const lost = lostCount ? ` ${lostCount === 1 ? "Its coded segment wasn’t" : `Its ${lostCount} coded segments weren’t`} exported either.` : "";
    const why = {
      missing: "its file is missing from your project folder",
      replaced: "the copy in your project folder has been replaced by a different file with the same name",
      unreadable: "Koali couldn’t open its file (it may still be downloading from your cloud storage)",
      corrupt: "its file couldn’t be read (it may be damaged)",
      unsupported: "Koali can’t read this type of file"
    }[problem] || "its file couldn’t be read";
    return `${quote2(title)} wasn’t exported because ${why}.${lost}`;
  }
  async function convertLegacyProject(state2, storage2, onProgress = () => {
  }, opts = {}) {
    const { pdfAsText = true, includeDocx = true } = opts;
    const manifest = Array.isArray(state2.get("sources.manifest")) ? state2.get("sources.manifest") : [];
    const codings = state2.get("codings") || {};
    const rows = [];
    const totals = { exact: 0, shifted: 0, relocated: 0, ambiguous: 0, unplaced: 0 };
    const missingDocs = [];
    const sources = [];
    const newCodings = {};
    const noteCreated = new Map(Object.values(state2.get("notes.items") || {}).filter((n) => n?.id && n.created).map((n) => [n.id, n.created]));
    const giveUp = (src, segments, problem) => {
      missingDocs.push({ title: src.title, problem, segmentIds: segments.map((s) => s.id) });
      sources.push({ ...src, text: null, textMissingReported: true });
      newCodings[src.id] = { segments };
      for (const seg of segments) rows.push({ source: src.title, seg, status: "missing-document", newText: "" });
    };
    for (let i2 = 0; i2 < manifest.length; i2++) {
      const src = manifest[i2];
      if (!src || !src.id) continue;
      onProgress(`Preparing ${src.title} (${i2 + 1} of ${manifest.length})…`);
      await tick();
      const segments = (Array.isArray(codings[src.id]?.segments) ? codings[src.id].segments : []).filter(Boolean);
      const needBytes = src.type === "docx" && includeDocx || src.type === "pdf" && !pdfAsText;
      const doc = await loadLegacyDocument(src, storage2, { needBytes });
      if (!doc.parsed) {
        giveUp(src, segments, doc.problem);
        continue;
      }
      let mapping, result;
      try {
        mapping = buildLegacyMapping(src.type, doc.parsed);
        result = remapSegments(mapping, segments, { noteCreated });
      } catch {
        giveUp(src, segments, "corrupt");
        continue;
      }
      for (const [k, v] of Object.entries(result.counts)) totals[k] += v;
      for (const seg of result.segments) rows.push({ source: src.title, seg, status: seg.status, newText: seg.text });
      for (const seg of result.unplaced) rows.push({ source: src.title, seg, status: "unplaced", newText: "" });
      newCodings[src.id] = { segments: [...result.segments, ...result.unplaced.map((s) => ({ ...s, unplaced: true }))] };
      sources.push({ ...src, text: mapping.text, render: mapping.render, originalBytes: doc.bytes });
    }
    const me = state2.get("user") || {};
    const users = me.id ? [{ id: me.id, name: me.displayName || "Me", color: me.color }] : [];
    const noteItems = state2.get("notes.items") || {};
    const noteRefs2 = Array.isArray(state2.get("notes.manifest")) ? state2.get("notes.manifest") : [];
    const notes = noteRefs2.map((r) => noteItems[r?.id]).filter(Boolean);
    return {
      input: {
        project: state2.get("project") || {},
        users,
        codes: state2.get("codebook.codes") || [],
        sources,
        codings: newCodings,
        notes,
        themes: state2.get("themes.themes") || [],
        groups: state2.get("sources.groups") || [],
        queries: state2.get("queries.saved") || []
      },
      totals,
      rows,
      missingDocs,
      /** Plain-language problems (for callers that only need "anything wrong?"). */
      get issues() {
        return missingDocs.map((d) => documentProblemMessage(d.title, d.problem, d.segmentIds.length));
      }
    };
  }
  function safeName(s, fallback = "koali-project") {
    let n = String(s ?? "").replace(/[\u0000-\u001F\u007F]/g, "").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().replace(/^[.\s]+|[.\s]+$/g, "");
    if (n.length > 100) n = n.slice(0, 100).trim();
    return n || fallback;
  }
  async function chooseSaveTarget(suggestedName, description, mime, ext) {
    if (typeof window.showSaveFilePicker !== "function") return { download: true, name: suggestedName };
    try {
      const handle = await window.showSaveFilePicker({ suggestedName, types: [{ description, accept: { [mime]: [ext] } }] });
      return { handle, name: handle.name || suggestedName };
    } catch (e) {
      if (e?.name === "AbortError") return null;
      return { download: true, name: suggestedName, fallbackReason: e?.message || "picker unavailable" };
    }
  }
  async function writeTarget(target, bytes, mime) {
    const blob = new Blob([bytes], { type: mime });
    if (target.handle) {
      let writable = null;
      try {
        writable = await target.handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return { savedAs: target.name, downloaded: false };
      } catch (e) {
        try {
          await writable?.abort();
        } catch {
        }
        downloadBlob(blob, target.name);
        return { savedAs: target.name, downloaded: true, writeError: e?.message || String(e) };
      }
    }
    downloadBlob(blob, target.name);
    return { savedAs: target.name, downloaded: true, fallbackReason: target.fallbackReason };
  }
  var exporting = false;
  function whenDialogFree(state2, fn) {
    const modal = state2.get("ui.modal");
    if (modal == null || modal === "settings") {
      fn();
      return;
    }
    const unsubscribe = state2.subscribe("ui.modal", (m) => {
      if (m == null) {
        unsubscribe();
        fn();
      }
    });
  }
  async function saveWhenReady(state2, { bytes, name, description, mime, ext }) {
    const save = async () => {
      const target = await chooseSaveTarget(name, description, mime, ext);
      if (!target) return null;
      return writeTarget(target, bytes, mime);
    };
    const activationAlive = typeof navigator !== "undefined" && navigator.userActivation ? navigator.userActivation.isActive : true;
    if (activationAlive || typeof window.showSaveFilePicker !== "function") return save();
    return new Promise((resolve) => {
      whenDialogFree(state2, () => {
        const modal = document.getElementById("modal-content");
        modal.innerHTML = `
        <div class="modal-header"><h2>Your export is ready</h2><button class="modal-close" id="refi-ready-close">&times;</button></div>
        <div class="modal-body"><p>Choose where to save <strong>${escapeHtml(name)}</strong>.</p></div>
        <div class="modal-footer">
          <button class="btn" id="refi-ready-cancel">Cancel</button>
          <button class="btn btn-primary" id="refi-ready-save">Save…</button>
        </div>`;
        state2.set("ui.modal", "refi-ready", { trackDirty: false });
        let done = false;
        const finish = (result) => {
          if (done) return;
          done = true;
          resolve(result);
        };
        const cancel = () => {
          state2.set("ui.modal", null, { trackDirty: false });
          finish(null);
        };
        modal.querySelector("#refi-ready-close").addEventListener("click", cancel);
        modal.querySelector("#refi-ready-cancel").addEventListener("click", cancel);
        modal.querySelector("#refi-ready-save").addEventListener("click", async () => {
          const result = await save();
          if (!result) return;
          state2.set("ui.modal", null, { trackDirty: false });
          finish(result);
        });
      });
    });
  }
  async function exportProjectQdpx(state2, storage2, { pdfAsText = true, crlf = false } = {}) {
    if (exporting) return;
    exporting = true;
    const setStatus = (s) => state2.set("ui.status", s, { trackDirty: false });
    try {
      const conversion = await convertLegacyProject(state2, storage2, setStatus, { pdfAsText, includeDocx: true });
      setStatus("Building the REFI-QDA project…");
      await tick();
      const result = koaliToRefi(conversion.input, { origin: KOALI_ORIGIN, pdfAsText, crlf, htmlToText: htmlToPlainText });
      const zip = packQdpx({ qde: toQde(result.model), files: result.files });
      setStatus("Export ready");
      const saved = await saveWhenReady(state2, {
        bytes: zip,
        name: `${safeName(state2.get("project.name"))}.qdpx`,
        description: "REFI-QDA Project",
        mime: "application/zip",
        ext: ".qdpx"
      });
      if (!saved) {
        setStatus("Export cancelled");
        return;
      }
      const notices = [];
      if (saved.writeError) notices.push(`Koali couldn’t save to the file you chose (${saved.writeError}), so it was downloaded to your Downloads folder instead.`);
      else if (saved.fallbackReason) notices.push("Your browser didn’t let Koali ask where to save, so the file was downloaded to your Downloads folder.");
      for (const d of conversion.missingDocs) {
        const lost = d.segmentIds.filter((id) => !result.deletedCodeSegmentIds.has(id)).length;
        notices.push(documentProblemMessage(d.title, d.problem, lost));
      }
      notices.push(...result.report.map((r) => r.message));
      const summary = summarize(conversion, result.deletedCodeSegmentIds);
      setStatus(`Exported ${saved.savedAs}: ${summary.headline}`);
      whenDialogFree(state2, () => showExportReport(state2, conversion, notices, saved, result.deletedCodeSegmentIds));
    } finally {
      exporting = false;
    }
  }
  async function exportCodebookQdc(state2) {
    const codes = (state2.get("codebook.codes") || []).filter((c) => c && !c.deleted && !c.mergedInto);
    if (!codes.length) {
      alert("There are no codes to export yet.");
      return;
    }
    const qdc = toQdc(koaliToQdcModel({ codes: state2.get("codebook.codes") || [], themes: state2.get("themes.themes") || [] }, { origin: KOALI_ORIGIN }));
    const saved = await saveWhenReady(state2, {
      bytes: new TextEncoder().encode(qdc),
      name: `${safeName(state2.get("project.name"))}.qdc`,
      description: "REFI-QDA Codebook",
      mime: "application/xml",
      ext: ".qdc"
    });
    if (!saved) {
      state2.set("ui.status", "Export cancelled", { trackDirty: false });
      return;
    }
    state2.set("ui.status", saved.downloaded ? `Codebook downloaded as ${saved.savedAs}` : `Codebook exported to ${saved.savedAs}`, { trackDirty: false });
  }
  function summarize(conversion, deletedCodeSegmentIds) {
    const rows = conversion.rows.filter((r) => !deletedCodeSegmentIds.has(r.seg.id));
    const total = rows.length;
    const check = rows.filter((r) => r.status === "ambiguous");
    const missingPassages = rows.filter((r) => r.status === "unplaced");
    const notExported = rows.filter((r) => r.status === "unplaced" || r.status === "missing-document").length;
    let headline;
    if (total === 0) headline = deletedCodeSegmentIds.size ? "No coded segments were exported." : "This project doesn’t have any coded segments yet.";
    else if (notExported === 0) headline = total === 1 ? "Your coded segment was exported." : `All ${total} coded segments were exported.`;
    else headline = `${total - notExported} of ${plural2(total, "coded segment was", "coded segments were")} exported.`;
    return { total, check, missingPassages, notExported, headline };
  }
  var csvCell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  function reportCsv(conversion, deletedCodeSegmentIds = /* @__PURE__ */ new Set(), codes = []) {
    const codeName = new Map((codes || []).map((c) => [c.id, c.name]));
    const lines = ["Document,Code,Coded text,Result,Text as exported"];
    for (const r of conversion.rows) {
      const status = deletedCodeSegmentIds.has(r.seg.id) ? "deleted-code" : r.status;
      lines.push([r.source, codeName.get(r.seg.codeId) || "", r.seg.legacyText ?? r.seg.text, STATUS_LABELS[status] || status, r.newText].map(csvCell).join(","));
    }
    return "\uFEFF" + lines.join("\r\n");
  }
  function passageList(rows) {
    const text = (r) => r.seg.legacyText ?? r.seg.text ?? "";
    return `<ul class="refi-report-list">${rows.slice(0, 100).map((r) => `
    <li><span class="refi-report-doc">${escapeHtml(r.source)}</span>
    “${escapeHtml(text(r).slice(0, 140))}${text(r).length > 140 ? "…" : ""}”</li>`).join("")}
    ${rows.length > 100 ? `<li>…and ${rows.length - 100} more (see the downloaded list)</li>` : ""}</ul>`;
  }
  function showExportReport(state2, conversion, notices, saved, deletedCodeSegmentIds = /* @__PURE__ */ new Set()) {
    const modal = document.getElementById("modal-content");
    const { total, check, missingPassages, notExported, headline } = summarize(conversion, deletedCodeSegmentIds);
    const tools = "NVivo, ATLAS.ti, MAXQDA, QualCoder or any other tool that supports REFI-QDA";
    const where = saved.downloaded ? `<strong>${escapeHtml(saved.savedAs)}</strong> was saved to your Downloads folder. It’s ready to open in ${tools}.` : `<strong>${escapeHtml(saved.savedAs)}</strong> is ready to open in ${tools}.`;
    modal.innerHTML = `
    <div class="modal-header"><h2>Project exported</h2><button class="modal-close" id="refi-report-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p>${where}</p>
      <p class="refi-report-headline">${total && !notExported ? "✓ " : ""}${escapeHtml(headline)}</p>
      ${check.length ? `
        <h4>Worth a quick check (${check.length})</h4>
        <p>${check.length === 1 ? "This passage appears" : "These passages appear"} more than once in ${check.length === 1 ? "its document" : "their documents"}, so Koali used the closest match. Open the exported project and make sure the right passage is coded.</p>
        ${passageList(check)}` : ""}
      ${missingPassages.length ? `
        <h4>Not exported (${missingPassages.length})</h4>
        <p>Koali couldn’t find ${missingPassages.length === 1 ? "this passage" : "these passages"} in the document${missingPassages.length === 1 ? "" : "s"} any more, so ${missingPassages.length === 1 ? "it was" : "they were"} left out. ${missingPassages.length === 1 ? "It’s" : "They’re"} still in your Koali project.</p>
        ${passageList(missingPassages)}` : ""}
      ${notices.length ? `<h4>Also good to know</h4><ul class="refi-report-notes">${notices.map((m) => `<li>${escapeHtml(m)}</li>`).join("")}</ul>` : ""}
      <p class="refi-report-footnote">Your Koali project hasn’t been changed.</p>
    </div>
    <div class="modal-footer">
      ${conversion.rows.length ? '<button class="btn" id="refi-report-csv">Download list of coded segments</button>' : ""}
      <button class="btn btn-primary" id="refi-report-ok">Done</button>
    </div>`;
    state2.set("ui.modal", "refi-report", { trackDirty: false });
    const close = () => state2.set("ui.modal", null, { trackDirty: false });
    modal.querySelector("#refi-report-close").addEventListener("click", close);
    modal.querySelector("#refi-report-ok").addEventListener("click", close);
    modal.querySelector("#refi-report-csv")?.addEventListener("click", () => {
      const csv = reportCsv(conversion, deletedCodeSegmentIds, state2.get?.("codebook.codes"));
      downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), "exported-coded-segments.csv");
    });
  }

  // app/js/components/settings.js
  function initSettings(state2, storage2) {
    const origSubscribe = state2.subscribe("ui.modal", (modal) => {
      if (modal === "settings") {
        openSettings();
      }
    });
    function openSettings() {
      const modal = document.getElementById("modal-content");
      const user = state2.get("user") || {};
      const project = state2.get("project") || {};
      const colors = ["#2196F3", "#4CAF50", "#FF9800", "#E91E63", "#9C27B0", "#00BCD4", "#795548", "#607D8B"];
      modal.innerHTML = `
      <div class="modal-header">
        <h2>Settings</h2>
        <button class="modal-close" id="settings-close">&times;</button>
      </div>
      <div class="modal-body">
        <h3 style="margin-bottom:12px;">User Profile</h3>
        <div class="form-group">
          <label>Display Name</label>
          <input type="text" id="settings-name" value="${escapeAttr(user.displayName)}" />
        </div>
        <div class="form-group">
          <label>Color</label>
          <div class="color-picker-grid">
            ${colors.map((c) => `
              <div class="color-swatch ${c === user.color ? "selected" : ""}" style="background:${c}" data-color="${c}"></div>
            `).join("")}
          </div>
        </div>
        <div class="form-group">
          <label>User ID</label>
          <input type="text" value="${user.id || ""}" disabled style="background:var(--bg-secondary);color:var(--text-muted);font-size:11px;" />
        </div>

        <hr style="margin:16px 0;border:none;border-top:1px solid var(--border);" />

        <h3 style="margin-bottom:12px;">Project</h3>
        <div class="form-group">
          <label>Project Name</label>
          <input type="text" id="settings-project-name" value="${escapeAttr(project.name)}" />
        </div>
        <div class="form-group">
          <label>Description</label>
          <textarea id="settings-project-desc" rows="3">${escapeHtml(project.description)}</textarea>
        </div>

        <hr style="margin:16px 0;border:none;border-top:1px solid var(--border);" />

        <h3 style="margin-bottom:12px;">Team Members</h3>
        <div id="settings-members">
          ${renderMembers(project)}
        </div>
        <div style="margin-top:8px;display:flex;gap:6px;">
          <input type="text" id="settings-add-member-id" placeholder="User ID" style="flex:1;" />
          <select id="settings-add-member-role"><option value="editor">Editor</option><option value="viewer">Viewer</option></select>
          <button class="btn btn-small" id="settings-add-member">Add</button>
        </div>

        <hr style="margin:16px 0;border:none;border-top:1px solid var(--border);" />

        <h3 style="margin-bottom:12px;">Activity Log</h3>
        <div style="max-height:200px;overflow-y:auto;font-size:12px;border:1px solid var(--border);border-radius:var(--radius);padding:8px;">
          ${(state2.get("activityLog") || []).slice(-50).reverse().map(
        (e) => `<div style="margin-bottom:4px;"><span style="color:var(--text-muted);">${new Date(e.timestamp).toLocaleString()}</span> <strong>${escapeHtml(e.action)}</strong> ${escapeHtml(e.summary || "")}</div>`
      ).join("") || '<div style="color:var(--text-muted);">No activity yet.</div>'}
        </div>

        <hr style="margin:16px 0;border:none;border-top:1px solid var(--border);" />

        <h3 style="margin-bottom:12px;">Actions</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn" id="settings-save-all">Save All Now</button>
          <button class="btn" id="settings-backup">Backup Project (JSON)</button>
        </div>

        <h4 style="margin:12px 0 8px;font-size:13px;color:var(--text-secondary);">REFI-QDA (for NVivo, ATLAS.ti, MAXQDA, QualCoder and other QDA tools)</h4>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-small" id="settings-export-qdpx">Export REFI-QDA Project (.qdpx)</button>
          <button class="btn btn-small" id="settings-export-qdc">Export REFI-QDA Codebook (.qdc)</button>
        </div>
        <div style="margin-top:6px;font-size:12px;color:var(--text-secondary);display:flex;flex-direction:column;gap:2px;">
          <label><input type="checkbox" id="settings-qdpx-pdf-source" /> Export PDFs as PDF documents (default exports their text, which every tool can read)</label>
          <label><input type="checkbox" id="settings-qdpx-crlf" /> Use Windows line endings in text files (for MAXQDA)</label>
        </div>

        <h4 style="margin:12px 0 8px;font-size:13px;color:var(--text-secondary);">Exports (CSV)</h4>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-small" id="settings-export-codebook">Codebook</button>
          <button class="btn btn-small" id="settings-export-segments">All Coded Segments</button>
          <button class="btn btn-small" id="settings-export-notes">Notes / Memos</button>
          <button class="btn btn-small" id="settings-export-themes">Themes</button>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn" id="settings-cancel">Cancel</button>
        <button class="btn btn-primary" id="settings-save">Save Settings</button>
      </div>
    `;
      document.getElementById("modal-overlay").classList.remove("hidden");
      let selectedColor = user.color;
      modal.querySelectorAll(".color-swatch").forEach((swatch) => {
        swatch.addEventListener("click", () => {
          modal.querySelectorAll(".color-swatch").forEach((s) => s.classList.remove("selected"));
          swatch.classList.add("selected");
          selectedColor = swatch.dataset.color;
        });
      });
      const close = () => {
        state2.set("ui.modal", null, { trackDirty: false });
      };
      document.getElementById("settings-close").addEventListener("click", close);
      document.getElementById("settings-cancel").addEventListener("click", close);
      document.getElementById("settings-save").addEventListener("click", () => {
        const name = document.getElementById("settings-name").value.trim();
        const newUser = { ...user, displayName: name, color: selectedColor };
        state2.set("user", newUser, { trackDirty: false });
        localStorage.setItem("koali-user", JSON.stringify(newUser));
        const projName = document.getElementById("settings-project-name").value.trim();
        const projDesc = document.getElementById("settings-project-desc").value.trim();
        if (project) {
          state2.set("project", {
            ...project,
            name: projName || project.name,
            description: projDesc,
            modified: (/* @__PURE__ */ new Date()).toISOString()
          });
        }
        close();
      });
      document.getElementById("settings-save-all").addEventListener("click", () => {
        storage2.saveAll();
      });
      document.getElementById("settings-backup").addEventListener("click", () => {
        storage2.backupProject();
      });
      document.getElementById("settings-add-member").addEventListener("click", () => {
        const memberId = document.getElementById("settings-add-member-id").value.trim();
        const role = document.getElementById("settings-add-member-role").value;
        if (!memberId) return;
        const proj = state2.get("project") || {};
        const members = proj.members || [];
        if (members.find((m) => m.userId === memberId)) {
          alert("Already a member.");
          return;
        }
        members.push({ userId: memberId, role });
        state2.set("project", { ...proj, members });
        document.getElementById("settings-members").innerHTML = renderMembers(state2.get("project"));
        document.getElementById("settings-add-member-id").value = "";
      });
      document.getElementById("settings-export-codebook").addEventListener("click", () => {
        const codes = state2.get("codebook.codes") || [];
        const header = "Code Name,Description,Color,Parent,Created";
        const rows = codes.filter((c) => !c.deleted).map((c) => {
          const parent = c.parentId ? codes.find((p) => p.id === c.parentId)?.name || "" : "";
          return [csvEscape3(c.name), csvEscape3(c.description), c.color, csvEscape3(parent), c.created].join(",");
        });
        downloadCSV([header, ...rows].join("\n"), "codebook.csv");
      });
      const refiButtons = ["settings-export-qdpx", "settings-export-qdc"].map((id) => document.getElementById(id));
      async function runExport(button, busyLabel, task) {
        const label = button.textContent;
        refiButtons.forEach((b) => {
          b.disabled = true;
        });
        button.textContent = busyLabel;
        try {
          await task();
        } catch (e) {
          console.error("REFI-QDA export failed:", e);
          state2.set("ui.status", "Export failed", { trackDirty: false });
          alert(`Koali couldn’t export this project. ${e.message || e}`);
        } finally {
          refiButtons.forEach((b) => {
            if (b.isConnected) b.disabled = false;
          });
          if (button.isConnected) button.textContent = label;
        }
      }
      document.getElementById("settings-export-qdpx").addEventListener("click", (ev) => {
        const pdfAsText = !document.getElementById("settings-qdpx-pdf-source").checked;
        const crlf = document.getElementById("settings-qdpx-crlf").checked;
        runExport(ev.currentTarget, "Exporting…", () => exportProjectQdpx(state2, storage2, { pdfAsText, crlf }));
      });
      document.getElementById("settings-export-qdc").addEventListener("click", (ev) => {
        runExport(ev.currentTarget, "Exporting…", () => exportCodebookQdc(state2));
      });
      document.getElementById("settings-export-segments").addEventListener("click", () => {
        const codings = state2.get("codings") || {};
        const sources = state2.get("sources.manifest") || [];
        const codes = state2.get("codebook.codes") || [];
        downloadCSV(allCodedSegmentsToCSV(codings, sources, codes), "coded-segments.csv");
      });
      document.getElementById("settings-export-notes").addEventListener("click", () => {
        const items = state2.get("notes.items") || {};
        const notes = Object.values(items);
        downloadCSV(notesToCSV(notes), "notes.csv");
      });
      document.getElementById("settings-export-themes").addEventListener("click", () => {
        const themes = state2.get("themes.themes") || [];
        const codes = state2.get("codebook.codes") || [];
        const codings = state2.get("codings") || {};
        downloadCSV(themesToCSV(themes, codes, codings), "themes.csv");
      });
    }
  }
  function renderMembers(project) {
    const members = project && project.members || [];
    if (members.length === 0) return '<div style="color:var(--text-muted);font-size:13px;">No team members added. All users have full access.</div>';
    return members.map(
      (m) => `<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;font-size:13px;">
      <span>${escapeHtml(m.userId)}</span>
      <span style="color:var(--text-secondary);">(${escapeHtml(m.role)})</span>
    </div>`
    ).join("");
  }
  function csvEscape3(str2) {
    if (!str2) return "";
    if (str2.includes(",") || str2.includes('"') || str2.includes("\n")) {
      return '"' + str2.replace(/"/g, '""') + '"';
    }
    return str2;
  }

  // app/js/components/explorer.js
  function initExplorer(state2) {
    const codeListEl = document.getElementById("explorer-code-list");
    const filterEl = document.getElementById("explorer-code-filter");
    const contentEl = document.getElementById("explorer-content");
    const toolbarEl = document.getElementById("explorer-toolbar");
    const selectedCodeIds = /* @__PURE__ */ new Set();
    let sortBy = "source";
    let mode = "browse";
    function renderToolbar() {
      toolbarEl.innerHTML = `
      <button class="mode-btn ${mode === "browse" ? "active" : ""}" data-mode="browse">Browse</button>
      <button class="mode-btn ${mode === "group" ? "active" : ""}" data-mode="group">Group into Themes</button>
      <div class="explorer-sep"></div>
      <label style="font-size:12px;color:var(--text-muted);">Sort:</label>
      <select class="explorer-sort-select">
        <option value="source" ${sortBy === "source" ? "selected" : ""}>Source</option>
        <option value="date" ${sortBy === "date" ? "selected" : ""}>Date</option>
        <option value="code" ${sortBy === "code" ? "selected" : ""}>Code</option>
      </select>
    `;
      toolbarEl.querySelectorAll(".mode-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          mode = btn.dataset.mode;
          renderToolbar();
          renderCodeList();
          renderContent();
        });
      });
      toolbarEl.querySelector(".explorer-sort-select").addEventListener("change", (e) => {
        sortBy = e.target.value;
        renderContent();
      });
    }
    function renderCodeList() {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const counts = countSegmentsByCode(state2.get("codings") || {});
      const filter = (filterEl.value || "").trim().toLowerCase();
      codeListEl.innerHTML = "";
      for (const code of codes) {
        if (filter && !code.name.toLowerCase().includes(filter)) continue;
        const count = counts[code.id] || 0;
        const item = document.createElement("div");
        item.className = "explorer-code-item" + (selectedCodeIds.has(code.id) ? " selected" : "");
        if (mode === "group") {
          item.draggable = true;
          item.dataset.codeId = code.id;
        }
        item.innerHTML = `
        <span class="code-color" style="background:${safeColor(code.color, "#999")}"></span>
        <span class="code-name">${escapeHtml(code.name)}</span>
        <span class="code-count">${count}</span>
      `;
        item.addEventListener("click", () => {
          if (mode === "browse") {
            if (selectedCodeIds.has(code.id)) {
              selectedCodeIds.delete(code.id);
            } else {
              selectedCodeIds.add(code.id);
            }
            renderCodeList();
            renderContent();
          }
        });
        if (mode === "group") {
          item.addEventListener("dragstart", (e) => {
            e.dataTransfer.setData("text/plain", code.id);
          });
        }
        codeListEl.appendChild(item);
      }
      if (codes.length === 0) {
        codeListEl.innerHTML = '<div class="empty-state" style="padding:16px;font-size:13px;">No codes yet.</div>';
      }
    }
    function getSegments() {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const codeMap = {};
      for (const c of codes) codeMap[c.id] = c;
      const allCodings = state2.get("codings") || {};
      const sources = state2.get("sources.manifest") || [];
      const sourceMap = {};
      for (const s of sources) sourceMap[s.id] = s;
      const segments = [];
      for (const [sourceId, coding] of Object.entries(allCodings)) {
        for (const seg of coding.segments || []) {
          if (selectedCodeIds.has(seg.codeId)) {
            const src = sourceMap[sourceId];
            segments.push({ ...seg, sourceId, sourceName: src?.title || src?.originalName || src?.filename || sourceId });
          }
        }
      }
      if (sortBy === "date") {
        segments.sort((a, b) => (b.created || 0) - (a.created || 0));
      } else if (sortBy === "code") {
        segments.sort((a, b) => (codeMap[a.codeId]?.name || "").localeCompare(codeMap[b.codeId]?.name || ""));
      } else {
        segments.sort((a, b) => a.sourceName.localeCompare(b.sourceName) || (a.start?.offset || 0) - (b.start?.offset || 0));
      }
      return { segments, codeMap };
    }
    function renderBrowse() {
      if (selectedCodeIds.size === 0) {
        contentEl.innerHTML = '<div class="empty-state">Select one or more codes from the left to explore segments.</div>';
        return;
      }
      const { segments, codeMap } = getSegments();
      if (segments.length === 0) {
        contentEl.innerHTML = '<div class="empty-state">No segments found for the selected codes.</div>';
        return;
      }
      contentEl.innerHTML = "";
      for (const seg of segments) {
        const code = codeMap[seg.codeId];
        const card = document.createElement("div");
        card.className = "explorer-segment-card";
        card.innerHTML = `
        <div class="explorer-segment-meta">
          <span class="explorer-segment-source">${escapeHtml(seg.sourceName)}</span>
          ${seg.speaker ? `<span class="explorer-segment-speaker">${escapeHtml(seg.speaker)}</span>` : ""}
        </div>
        <div class="explorer-segment-text">${escapeHtml(seg.text || "")}</div>
        <div>
          <span class="explorer-segment-code-chip" style="background:${safeColor(code?.color, "#999")}20;color:${safeColor(code?.color, "#999")};border:1px solid ${safeColor(code?.color, "#999")}40;">
            ${escapeHtml(code?.name || "Unknown")}
          </span>
        </div>
      `;
        contentEl.appendChild(card);
      }
    }
    function renderGroup() {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const codeMap = {};
      for (const c of codes) codeMap[c.id] = c;
      const existingThemes = (state2.get("themes.themes") || []).filter((t) => !t.deleted);
      contentEl.innerHTML = "";
      for (const theme of existingThemes) {
        contentEl.appendChild(renderGroupZone(theme, codeMap));
      }
      const newZone = document.createElement("div");
      newZone.className = "explorer-group-zone";
      newZone.innerHTML = '<span class="explorer-group-zone-label">Drop codes here to create a new theme...</span>';
      newZone.addEventListener("dragover", (e) => {
        e.preventDefault();
        newZone.classList.add("drag-over");
      });
      newZone.addEventListener("dragleave", () => newZone.classList.remove("drag-over"));
      newZone.addEventListener("drop", (e) => {
        e.preventDefault();
        newZone.classList.remove("drag-over");
        const codeId = e.dataTransfer.getData("text/plain");
        if (!codeId || !codeMap[codeId]) return;
        const name = prompt("Theme name:");
        if (!name) return;
        const theme = createTheme(name, "", null, [codeId], state2.get("user.id"));
        const themes = [...state2.get("themes.themes") || [], theme];
        state2.set("themes.themes", themes);
        renderContent();
      });
      contentEl.appendChild(newZone);
      const stats = document.createElement("div");
      stats.className = "explorer-stats";
      const assignedCount = new Set(existingThemes.flatMap((t) => t.codeIds)).size;
      stats.textContent = `${existingThemes.length} themes · ${assignedCount} of ${codes.length} codes assigned`;
      contentEl.appendChild(stats);
    }
    function renderGroupZone(theme, codeMap) {
      const zone = document.createElement("div");
      zone.className = "explorer-group-zone";
      zone.style.borderColor = theme.color || "var(--border)";
      const header = document.createElement("div");
      header.style.cssText = "width:100%;display:flex;align-items:center;gap:6px;margin-bottom:4px;";
      header.innerHTML = `<span style="width:10px;height:10px;border-radius:3px;background:${safeColor(theme.color, "#999")};flex-shrink:0;"></span>
      <strong style="font-size:13px;">${escapeHtml(theme.name)}</strong>`;
      zone.appendChild(header);
      for (const codeId of theme.codeIds || []) {
        const code = codeMap[codeId];
        if (!code) continue;
        const chip = document.createElement("span");
        chip.className = "explorer-group-chip";
        chip.innerHTML = `<span class="code-color" style="background:${safeColor(code.color, "#999")};width:8px;height:8px;border-radius:2px;"></span>
        ${escapeHtml(code.name)}
        <span class="remove" title="Remove from theme">×</span>`;
        chip.querySelector(".remove").addEventListener("click", () => {
          const themes = state2.get("themes.themes") || [];
          const t = themes.find((th) => th.id === theme.id);
          if (t) {
            t.codeIds = t.codeIds.filter((id) => id !== codeId);
            t.modified = (/* @__PURE__ */ new Date()).toISOString();
            state2.set("themes.themes", [...themes]);
            renderContent();
          }
        });
        zone.appendChild(chip);
      }
      zone.addEventListener("dragover", (e) => {
        e.preventDefault();
        zone.classList.add("drag-over");
      });
      zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
      zone.addEventListener("drop", (e) => {
        e.preventDefault();
        zone.classList.remove("drag-over");
        const codeId = e.dataTransfer.getData("text/plain");
        if (!codeId) return;
        const themes = state2.get("themes.themes") || [];
        const t = themes.find((th) => th.id === theme.id);
        if (t && !t.codeIds.includes(codeId)) {
          t.codeIds.push(codeId);
          t.modified = (/* @__PURE__ */ new Date()).toISOString();
          state2.set("themes.themes", [...themes]);
          renderContent();
        }
      });
      return zone;
    }
    function renderContent() {
      if (mode === "group") {
        renderGroup();
      } else {
        renderBrowse();
      }
    }
    filterEl.addEventListener("input", renderCodeList);
    state2.subscribe("codebook.codes", () => {
      renderCodeList();
      renderContent();
    });
    state2.subscribe("codings", () => {
      renderCodeList();
      renderContent();
    });
    state2.subscribe("themes.themes", () => {
      if (mode === "group") renderContent();
    });
    renderToolbar();
    renderCodeList();
  }

  // app/js/components/conflict-resolver.js
  function initConflictResolver(container, state2, storage2) {
    const conflicts = state2.get("conflicts") || [];
    if (conflicts.length === 0) {
      container.innerHTML = "<p>No conflicts to resolve.</p>";
      return;
    }
    let currentIndex = 0;
    function render() {
      if (currentIndex >= conflicts.length) {
        state2.set("conflicts", []);
        state2.set("ui.modal", null, { trackDirty: false });
        return;
      }
      const conflict = conflicts[currentIndex];
      container.innerHTML = `
      <div class="modal-header">
        <h2>Conflicts Detected</h2>
        <button class="modal-close" id="conflict-close">&times;</button>
      </div>
      <div class="modal-body">
        <p style="color:var(--text-secondary);margin-bottom:12px;">
          Conflict ${currentIndex + 1} of ${conflicts.length}
        </p>
        ${renderConflict(conflict)}
      </div>
      <div class="modal-footer">
        <button class="btn" id="conflict-skip">Skip for now</button>
        <button class="btn btn-primary" id="conflict-apply">Apply & Continue</button>
      </div>
    `;
      document.getElementById("conflict-close").addEventListener("click", () => {
        state2.set("ui.modal", null, { trackDirty: false });
      });
      document.getElementById("conflict-skip").addEventListener("click", () => {
        currentIndex++;
        render();
      });
      document.getElementById("conflict-apply").addEventListener("click", () => {
        applyResolution(conflict);
        currentIndex++;
        render();
      });
    }
    function renderConflict(conflict) {
      switch (conflict.type) {
        case "code-rename":
          return `
          <p>Code <strong>${conflict.itemId}</strong> was renamed by multiple users:</p>
          <div style="margin:12px 0;">
            ${conflict.versions.map((v, i2) => `
              <label style="display:block;padding:8px;background:var(--bg-secondary);border-radius:var(--radius-sm);margin-bottom:6px;cursor:pointer;">
                <input type="radio" name="conflict-choice" value="${i2}" ${i2 === 0 ? "checked" : ""} />
                "${escapeHtml(v.value)}" <span style="color:var(--text-muted);">(by ${escapeHtml(v.by)}, ${new Date(v.at).toLocaleString()})</span>
              </label>
            `).join("")}
            <label style="display:block;padding:8px;">
              <input type="radio" name="conflict-choice" value="custom" />
              Custom: <input type="text" id="conflict-custom" style="width:200px;margin-left:8px;" />
            </label>
          </div>
        `;
        case "code-deleted":
          return `
          <p>Code was modified by one user and deleted by another:</p>
          <div style="margin:12px 0;">
            ${conflict.versions.map((v, i2) => `
              <label style="display:block;padding:8px;background:var(--bg-secondary);border-radius:var(--radius-sm);margin-bottom:6px;cursor:pointer;">
                <input type="radio" name="conflict-choice" value="${i2}" ${i2 === 0 ? "checked" : ""} />
                ${v.action === "deleted" ? "Delete" : `Keep "${escapeHtml(v.value)}"`}
                <span style="color:var(--text-muted);">(by ${escapeHtml(v.by)})</span>
              </label>
            `).join("")}
          </div>
        `;
        case "note-content":
          return `
          <p>Note "${escapeHtml(conflict.title)}" was edited by multiple users:</p>
          <div style="margin:12px 0;">
            ${conflict.versions.map((v, i2) => `
              <label style="display:block;padding:8px;background:var(--bg-secondary);border-radius:var(--radius-sm);margin-bottom:6px;cursor:pointer;">
                <input type="radio" name="conflict-choice" value="${i2}" ${i2 === 0 ? "checked" : ""} />
                Version by ${escapeHtml(v.by)} (${new Date(v.at).toLocaleString()})
                <div style="font-size:12px;color:var(--text-muted);margin-top:4px;max-height:100px;overflow:auto;">${escapeHtml(htmlToPlainText(v.content || "").slice(0, 300))}</div>
              </label>
            `).join("")}
          </div>
        `;
        default:
          return `<p>Unknown conflict type: ${conflict.type}</p>`;
      }
    }
    function applyResolution(conflict) {
      const selected = container.querySelector('input[name="conflict-choice"]:checked');
      if (!selected) return;
      const value = selected.value;
      switch (conflict.type) {
        case "code-rename": {
          const codes = state2.get("codebook.codes") || [];
          const code = codes.find((c) => c.id === conflict.itemId);
          if (!code) break;
          let newName;
          if (value === "custom") {
            newName = document.getElementById("conflict-custom").value.trim();
          } else {
            newName = conflict.versions[parseInt(value)].value;
          }
          if (newName) {
            code.name = newName;
            state2.set("codebook.codes", [...codes]);
          }
          break;
        }
        case "code-deleted": {
          const codes = state2.get("codebook.codes") || [];
          const version = conflict.versions[parseInt(value)];
          if (version.action === "deleted") {
            const code = codes.find((c) => c.id === conflict.itemId);
            if (code) {
              code.deleted = true;
              state2.set("codebook.codes", [...codes]);
            }
          }
          break;
        }
        case "note-content": {
          const idx = parseInt(value);
          const version = conflict.versions[idx];
          const note = state2.get(`notes.items.${conflict.itemId}`);
          if (note && version) {
            note.content = version.content;
            note.modified = version.at;
            note.modifiedBy = version.by;
            state2.set(`notes.items.${conflict.itemId}`, { ...note });
          }
          break;
        }
      }
    }
    render();
  }

  // app/js/components/theme-panel.js
  function initThemePanel(state2, storage2) {
    const container = document.getElementById("themes-panel");
    if (!container) return;
    const expandedThemes = /* @__PURE__ */ new Set();
    function render() {
      const themes = (state2.get("themes.themes") || []).filter((t) => !t.deleted);
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const codings = state2.get("codings") || {};
      const sources = state2.get("sources.manifest") || [];
      const sourceMap = {};
      for (const s of sources) sourceMap[s.id] = s;
      container.innerHTML = `
      <div class="themes-toolbar">
        <button id="btn-new-theme" class="btn btn-small btn-primary">+ New Theme</button>
      </div>
      <div class="themes-list">
        ${themes.length === 0 ? '<div class="empty-state" style="height:80px;font-size:13px;">No themes yet. Create a theme to group codes into higher-order patterns.</div>' : ""}
        ${themes.map((theme) => {
        const segments = getThemeSegments(theme, codings);
        const themeCodes = codes.filter((c) => theme.codeIds.includes(c.id));
        const isExpanded = expandedThemes.has(theme.id);
        const codeMap = {};
        for (const c of themeCodes) codeMap[c.id] = c;
        let segmentsHTML = "";
        if (isExpanded && segments.length > 0) {
          const groupedByCode = {};
          for (const seg of segments) {
            if (!groupedByCode[seg.codeId]) groupedByCode[seg.codeId] = [];
            groupedByCode[seg.codeId].push(seg);
          }
          segmentsHTML = Object.entries(groupedByCode).map(([codeId, segs]) => {
            const code = codeMap[codeId];
            if (!code) return "";
            return `
                <div class="theme-segment-group" style="border-left-color:${safeColor(code.color)}">
                  <div class="theme-segment-group-header">
                    <span class="code-color" style="background:${safeColor(code.color)}"></span>
                    ${escapeHtml(code.name)} <span class="theme-segment-count">(${segs.length})</span>
                  </div>
                  ${segs.map((seg) => {
              const src = sourceMap[seg.sourceId];
              const text = (seg.text || "").slice(0, 150) + ((seg.text || "").length > 150 ? "..." : "");
              return `
                      <div class="theme-segment-item" data-source-id="${escapeAttr(seg.sourceId)}" data-code-id="${escapeAttr(seg.codeId)}">
                        <div class="theme-segment-text">&ldquo;${escapeHtml(text)}&rdquo;</div>
                        <div class="theme-segment-meta">
                          ${seg.speaker ? `<span class="theme-segment-speaker">${escapeHtml(seg.speaker)}</span> &middot; ` : ""}
                          <span class="theme-segment-source">${escapeHtml(src?.title || "Unknown source")}</span>
                        </div>
                      </div>
                    `;
            }).join("")}
                </div>
              `;
          }).join("");
        }
        return `
            <div class="theme-card${isExpanded ? " expanded" : ""}" data-theme-id="${escapeAttr(theme.id)}">
              <div class="theme-card-header">
                <span class="theme-color-swatch" style="background:${safeColor(theme.color)}"></span>
                <span class="theme-name">${escapeHtml(theme.name)}</span>
                <span class="theme-stats">${themeCodes.length} codes &middot; ${segments.length} segments</span>
                ${segments.length > 0 ? `<button class="theme-expand-btn" data-theme-id="${escapeAttr(theme.id)}" title="${isExpanded ? "Collapse" : "Explore segments"}">${isExpanded ? "&#9650;" : "&#9660;"}</button>` : ""}
              </div>
              ${theme.description ? `<div class="theme-description">${escapeHtml(theme.description)}</div>` : ""}
              <div class="theme-codes-list">
                ${themeCodes.map((c) => `
                  <span class="theme-code-chip" data-code-id="${escapeAttr(c.id)}">
                    <span class="code-color" style="background:${safeColor(c.color)}"></span>
                    ${escapeHtml(c.name)}
                    <span class="theme-code-remove" data-theme-id="${escapeAttr(theme.id)}" data-code-id="${escapeAttr(c.id)}" title="Remove from theme">&times;</span>
                  </span>
                `).join("")}
                <button class="theme-add-code-btn btn btn-small" data-theme-id="${escapeAttr(theme.id)}">+ Add Code</button>
              </div>
              ${isExpanded ? `<div class="theme-segments">${segmentsHTML}</div>` : ""}
            </div>
          `;
      }).join("")}
      </div>
    `;
      container.querySelector("#btn-new-theme")?.addEventListener("click", () => showThemeDialog());
      container.querySelectorAll(".theme-card").forEach((card) => {
        card.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          showThemeContextMenu(e, card.dataset.themeId);
        });
      });
      container.querySelectorAll(".theme-add-code-btn").forEach((btn) => {
        btn.addEventListener("click", () => showAddCodeDialog(btn.dataset.themeId));
      });
      container.querySelectorAll(".theme-code-remove").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          state2.pushUndo();
          const themes2 = removeCodesFromTheme(
            state2.get("themes.themes"),
            btn.dataset.themeId,
            [btn.dataset.codeId],
            state2.get("user.id")
          );
          state2.set("themes.themes", themes2);
        });
      });
      container.querySelectorAll(".theme-card").forEach((card) => {
        card.addEventListener("dragover", (e) => {
          e.preventDefault();
          card.classList.add("drag-over");
        });
        card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
        card.addEventListener("drop", (e) => {
          e.preventDefault();
          card.classList.remove("drag-over");
          const codeId = e.dataTransfer.getData("text/plain");
          if (codeId) {
            state2.pushUndo();
            const themes2 = addCodesToTheme(
              state2.get("themes.themes"),
              card.dataset.themeId,
              [codeId],
              state2.get("user.id")
            );
            state2.set("themes.themes", themes2);
          }
        });
      });
      container.querySelectorAll(".theme-expand-btn").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const id = btn.dataset.themeId;
          if (expandedThemes.has(id)) {
            expandedThemes.delete(id);
          } else {
            expandedThemes.add(id);
          }
          render();
        });
      });
      container.querySelectorAll(".theme-segment-item").forEach((item) => {
        item.addEventListener("click", () => {
          const sourceId = item.dataset.sourceId;
          const codeId = item.dataset.codeId;
          document.querySelector('[data-tab="coding"]')?.click();
          state2.set("sources.activeSourceId", sourceId, { trackDirty: false });
          state2.set("ui.activeCodeId", codeId, { trackDirty: false });
        });
      });
    }
    function showThemeDialog(existingTheme = null) {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const isEdit = !!existingTheme;
      const selectedCodeIds = new Set(existingTheme?.codeIds || []);
      const modal = document.getElementById("modal-content");
      modal.innerHTML = `
      <div class="modal-header">
        <h2>${isEdit ? "Edit Theme" : "New Theme"}</h2>
        <button class="modal-close" id="theme-modal-close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label>Theme Name</label>
          <input type="text" id="theme-name-input" value="${escapeHtml(existingTheme?.name || "")}" placeholder="e.g., Systemic Barriers" />
        </div>
        <div class="form-group">
          <label>Description</label>
          <textarea id="theme-desc-input" rows="3" placeholder="Describe the pattern this theme represents...">${escapeHtml(existingTheme?.description || "")}</textarea>
        </div>
        <div class="form-group">
          <label>Color</label>
          <div class="color-picker-grid" id="theme-color-picker">
            ${["#8B5CF6", "#EC4899", "#14B8A6", "#F59E0B", "#6366F1", "#EF4444", "#10B981", "#3B82F6", "#F97316", "#84CC16", "#E63946", "#457B9D", "#2A9D8F", "#E9C46A", "#264653", "#6A4C93"].map((c) => `
              <span class="color-swatch${c === (existingTheme?.color || "#8B5CF6") ? " selected" : ""}" data-color="${c}" style="background:${c}"></span>
            `).join("")}
          </div>
        </div>
        <div class="form-group">
          <label>Associated Codes</label>
          <div class="theme-code-selector" id="theme-code-selector">
            ${codes.map((c) => `
              <label class="theme-code-option">
                <input type="checkbox" value="${escapeAttr(c.id)}" ${selectedCodeIds.has(c.id) ? "checked" : ""} />
                <span class="code-color" style="background:${safeColor(c.color)}"></span>
                ${escapeHtml(c.name)}
              </label>
            `).join("")}
            ${codes.length === 0 ? '<div style="color:var(--text-muted);font-size:13px;">No codes created yet.</div>' : ""}
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="theme-cancel-btn">Cancel</button>
        <button class="btn btn-primary" id="theme-save-btn">${isEdit ? "Save Changes" : "Create Theme"}</button>
      </div>
    `;
      state2.set("ui.modal", "theme-editor", { trackDirty: false });
      let selectedColor = existingTheme?.color || "#8B5CF6";
      modal.querySelectorAll(".color-swatch").forEach((sw) => {
        sw.addEventListener("click", () => {
          modal.querySelectorAll(".color-swatch").forEach((s) => s.classList.remove("selected"));
          sw.classList.add("selected");
          selectedColor = sw.dataset.color;
        });
      });
      modal.querySelector("#theme-modal-close").addEventListener("click", () => {
        state2.set("ui.modal", null, { trackDirty: false });
      });
      modal.querySelector("#theme-cancel-btn").addEventListener("click", () => {
        state2.set("ui.modal", null, { trackDirty: false });
      });
      modal.querySelector("#theme-save-btn").addEventListener("click", () => {
        const name = modal.querySelector("#theme-name-input").value.trim();
        if (!name) {
          alert("Please enter a theme name.");
          return;
        }
        const description = modal.querySelector("#theme-desc-input").value.trim();
        const checkedCodes = [...modal.querySelectorAll("#theme-code-selector input:checked")].map((cb) => cb.value);
        state2.pushUndo();
        if (isEdit) {
          const themes = updateTheme(state2.get("themes.themes"), existingTheme.id, {
            name,
            description,
            color: selectedColor,
            codeIds: checkedCodes
          }, state2.get("user.id"));
          state2.set("themes.themes", themes);
        } else {
          const theme = createTheme(name, description, selectedColor, checkedCodes, state2.get("user.id"));
          const themes = [...state2.get("themes.themes") || [], theme];
          state2.set("themes.themes", themes);
        }
        state2.set("ui.modal", null, { trackDirty: false });
      });
    }
    function showAddCodeDialog(themeId) {
      const themes = state2.get("themes.themes") || [];
      const theme = themes.find((t) => t.id === themeId);
      if (!theme) return;
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted && !theme.codeIds.includes(c.id));
      if (codes.length === 0) {
        alert("All codes are already in this theme.");
        return;
      }
      const name = prompt("Add code to theme. Enter code name:\n" + codes.map((c) => `  - ${c.name}`).join("\n"));
      if (!name) return;
      const code = codes.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (!code) {
        alert("Code not found.");
        return;
      }
      state2.pushUndo();
      const updated = addCodesToTheme(themes, themeId, [code.id], state2.get("user.id"));
      state2.set("themes.themes", updated);
    }
    function showThemeContextMenu(e, themeId) {
      const menu = document.getElementById("context-menu");
      menu.innerHTML = `
      <div class="context-menu-item" data-action="edit">Edit Theme</div>
      <div class="context-menu-sep"></div>
      <div class="context-menu-item danger" data-action="delete">Delete Theme</div>
    `;
      menu.style.left = e.clientX + "px";
      menu.style.top = e.clientY + "px";
      menu.classList.remove("hidden");
      menu.querySelectorAll(".context-menu-item").forEach((item) => {
        item.addEventListener("click", () => {
          menu.classList.add("hidden");
          const themes = state2.get("themes.themes") || [];
          const theme = themes.find((t) => t.id === themeId);
          if (!theme) return;
          if (item.dataset.action === "edit") {
            showThemeDialog(theme);
          } else if (item.dataset.action === "delete") {
            if (!confirm(`Delete theme "${theme.name}"? This will not delete the associated codes.`)) return;
            state2.pushUndo();
            state2.set("themes.themes", deleteTheme(themes, themeId));
          }
        }, { once: true });
      });
    }
    state2.subscribe("themes", render);
    state2.subscribe("codebook.codes", render);
    state2.subscribe("codings", render);
    render();
  }

  // app/js/app.js
  var state = new KoaliState();
  var storage = new KoaliStorage(state);
  state.subscribe("ui.view", (view) => {
    document.getElementById("home-view").classList.toggle("hidden", view !== "home");
    document.getElementById("workspace-view").classList.toggle("hidden", view !== "workspace");
    if (view === "workspace") {
      initWorkspace();
    }
  });
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
      btn.classList.add("active");
      const tabId = `tab-${btn.dataset.tab}`;
      document.getElementById(tabId).classList.add("active");
      state.set("ui.activeTab", btn.dataset.tab, { trackDirty: false });
    });
  });
  state.subscribe("sources.manifest", (sources) => {
    document.getElementById("status-sources").textContent = `Sources: ${(sources || []).length}`;
  });
  state.subscribe("codebook.codes", (codes) => {
    document.getElementById("status-codes").textContent = `Codes: ${(codes || []).length}`;
  });
  state.subscribe("codings", (codings) => {
    let total = 0;
    for (const src of Object.values(codings || {})) {
      total += (src.segments || []).length;
    }
    document.getElementById("status-segments").textContent = `Segments: ${total}`;
  });
  state.subscribe("themes.themes", (themes) => {
    const count = (themes || []).filter((t) => !t.deleted).length;
    document.getElementById("status-themes").textContent = `Themes: ${count}`;
  });
  state.subscribe("ui.status", (status) => {
    document.getElementById("status-save").textContent = status || "Ready";
  });
  state.subscribe("project", (project) => {
    if (project) {
      document.getElementById("project-name").textContent = project.name;
      document.title = `${project.name} — Koali`;
    }
  });
  state.subscribe("user", (user) => {
    document.getElementById("user-display").textContent = user?.displayName || "";
  });
  state.subscribe("ui.modal", (modal) => {
    const overlay = document.getElementById("modal-overlay");
    if (modal) {
      overlay.classList.remove("hidden");
      if (modal === "conflicts") {
        initConflictResolver(document.getElementById("modal-content"), state, storage);
      }
    } else {
      overlay.classList.add("hidden");
      document.getElementById("modal-content").innerHTML = "";
    }
  });
  document.getElementById("modal-overlay").addEventListener("click", (e) => {
    if (e.target === e.currentTarget) {
      state.set("ui.modal", null, { trackDirty: false });
    }
  });
  document.addEventListener("click", () => {
    document.getElementById("context-menu").classList.add("hidden");
  });
  initProjectHome(state, storage);
  var workspaceInitialized = false;
  function initWorkspace() {
    if (workspaceInitialized) return;
    workspaceInitialized = true;
    initSourcePanel(state, storage);
    initDocumentViewer(state, storage);
    initCodePanel(state, storage);
    initNoteEditor(state, storage);
    initQueryBuilder(state, storage);
    initVisualizations(state);
    initIRRDashboard(state);
    initThemePanel(state, storage);
    initSettings(state, storage);
    initExplorer(state);
    initResizers();
    initKeyboardShortcuts();
    storage.startAutosave();
  }
  function initResizers() {
    document.querySelectorAll(".resizer").forEach((resizer) => {
      let startX, startWidth, panel;
      resizer.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const side = resizer.dataset.resize;
        panel = side === "left" ? document.getElementById("panel-left") : document.getElementById("panel-right");
        startX = e.clientX;
        startWidth = panel.offsetWidth;
        resizer.classList.add("active");
        const onMouseMove = (e2) => {
          const dx = e2.clientX - startX;
          const newWidth = side === "left" ? startWidth + dx : startWidth - dx;
          panel.style.width = Math.max(120, Math.min(600, newWidth)) + "px";
        };
        const onMouseUp = () => {
          resizer.classList.remove("active");
          document.removeEventListener("mousemove", onMouseMove);
          document.removeEventListener("mouseup", onMouseUp);
        };
        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("mouseup", onMouseUp);
      });
    });
  }
  function initKeyboardShortcuts() {
    document.addEventListener("keydown", (e) => {
      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key === "s") {
        e.preventDefault();
        storage.saveAll();
      }
      if (e.key >= "1" && e.key <= "9" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const sel = state.get("ui.selectedText");
        if (sel) {
          const codes = state.get("codebook.codes") || [];
          const rootCodes = codes.filter((c) => !c.parentId && !c.deleted);
          const idx = parseInt(e.key) - 1;
          if (rootCodes[idx]) {
            e.preventDefault();
            window.dispatchEvent(new CustomEvent("koali-apply-code", { detail: { codeId: rootCodes[idx].id } }));
          }
        }
      }
      if (e.key === "/" && state.get("ui.selectedText") && !isMod) {
        e.preventDefault();
        const input = document.getElementById("quick-code-search");
        if (input) input.focus();
      }
      if (isMod && e.shiftKey && e.key === "C") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("koali-new-code"));
      }
      if (isMod && e.shiftKey && e.key === "M") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("koali-new-note"));
      }
      if (isMod && e.key === "z" && !e.shiftKey) {
        e.preventDefault();
        state.undo();
      }
      if (isMod && e.shiftKey && e.key === "z") {
        e.preventDefault();
        state.redo();
      }
    });
  }
  document.getElementById("btn-settings").addEventListener("click", () => {
    state.set("ui.modal", "settings", { trackDirty: false });
  });
  window.__koali = { state, storage };
})();
