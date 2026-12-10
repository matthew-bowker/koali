(() => {
  // app/js/state.js
  var PROJECT_ROOTS = /* @__PURE__ */ new Set(["project", "codebook", "sources", "codings", "notes", "themes", "themeMap", "queries"]);
  var UI_PATHS = /* @__PURE__ */ new Set(["sources.activeSourceId"]);
  var KoaliState = class {
    constructor() {
      this._data = {
        user: { id: null, displayName: "", color: "#2196F3" },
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
          view: "home",
          panels: { left: true, right: true },
          selectedText: null,
          activeCodeId: null,
          modal: null,
          status: "",
          activeTab: "sources",
          sync: null,
          coderFilter: "all"
        }
      };
      this._subscribers = /* @__PURE__ */ new Map();
      this._projecting = 0;
      this.strict = false;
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
    /** Run `fn` as the sync session applying the merged view (the only writer of project data). */
    batch(fn) {
      this._projecting++;
      try {
        return fn();
      } finally {
        this._projecting--;
      }
    }
    set(path, value, { silent = false } = {}) {
      if (!this._projecting && PROJECT_ROOTS.has(path.split(".")[0]) && !UI_PATHS.has(path)) {
        const msg = `[koali] "${path}" was changed directly instead of through an operation; the change won't be saved.`;
        if (this.strict) throw new Error(msg);
        console.error(msg);
      }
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
        if (changedPath === subPath || changedPath.startsWith(subPath + ".") || subPath.startsWith(changedPath + ".")) {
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
        this.set("project", null);
        this.set("codebook", { version: 1, codes: [] });
        this.set("sources", { manifest: [], activeSourceId: null, groups: [] });
        this.set("codings", {});
        this.set("notes", { manifest: [], items: {} });
        this.set("themes", { version: 1, themes: [] });
        this.set("themeMap", { themes: {}, codes: {} });
        this.set("queries", { saved: [] });
      });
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
    /** Write text or bytes to a file in the project folder, creating folders on the way. */
    async writeFile(relativePath, data) {
      const parts = relativePath.split("/");
      let dir = this.dirHandle;
      for (let i2 = 0; i2 < parts.length - 1; i2++) {
        dir = await this.ensureDir(dir, parts[i2]);
      }
      const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
      const writable = await fileHandle.createWritable();
      try {
        await writable.write(data);
        await writable.close();
      } catch (e) {
        try {
          await writable.abort();
        } catch {
        }
        throw e;
      }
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
    // ── Old-format projects (read only, for updating them to the current format) ──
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
        const tx2 = db.transaction("parsed-documents", "readonly");
        const req = tx2.objectStore("parsed-documents").get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    async setCached(key, value) {
      const db = await this._openDB();
      return new Promise((resolve, reject) => {
        const tx2 = db.transaction("parsed-documents", "readwrite");
        tx2.objectStore("parsed-documents").put(value, key);
        tx2.oncomplete = () => resolve();
        tx2.onerror = () => reject(tx2.error);
      });
    }
    async clearCache() {
      const db = await this._openDB();
      return new Promise((resolve, reject) => {
        const tx2 = db.transaction("parsed-documents", "readwrite");
        tx2.objectStore("parsed-documents").clear();
        tx2.oncomplete = () => resolve();
        tx2.onerror = () => reject(tx2.error);
      });
    }
  };

  // app/js/project/active.js
  var active = { session: null };
  var ops = () => {
    if (!active.session) throw new Error("No project is open.");
    return active.session.ops;
  };
  function readOnlyStop() {
    const reason = active.session?.readOnly;
    if (!reason) return false;
    alert(reason === "other-tab" ? "This tab is read-only: the project is open in another tab or window on this computer. Copy anything you typed here, then make the change in the other tab." : "This project is read-only here: someone saved it with a newer version of Koali. Copy anything you typed, then reload the page to update Koali.");
    return true;
  }

  // app/js/utils/uuid.js
  function uuid() {
    return crypto.randomUUID();
  }
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  function isUuid(s) {
    return typeof s === "string" && UUID_RE.test(s);
  }
  var KOALI_NAMESPACE = "a0e5662d-caed-52f3-8aae-5cd0fb695f22";
  function uuidv5(name, namespace2 = KOALI_NAMESPACE) {
    const ns = String(namespace2).replace(/[{}-]/g, "");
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
        const x3 = w[i2 - 3] ^ w[i2 - 8] ^ w[i2 - 14] ^ w[i2 - 16];
        w[i2] = x3 << 1 | x3 >>> 31;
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
  function plainTextToHtml(text) {
    return String(text ?? "").split(/\n/).map((line) => `<p>${line ? escapeHtml(line) : "<br>"}</p>`).join("");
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
  var flrm = /* @__PURE__ */ hMap(flt, 9, 1);
  var fdm = /* @__PURE__ */ hMap(fdt, 5, 0);
  var fdrm = /* @__PURE__ */ hMap(fdt, 5, 1);
  var max = function(a) {
    var m = a[0];
    for (var i2 = 1; i2 < a.length; ++i2) {
      if (a[i2] > m)
        m = a[i2];
    }
    return m;
  };
  var bits = function(d, p, m) {
    var o = p / 8 | 0;
    return (d[o] | d[o + 1] << 8) >> (p & 7) & m;
  };
  var bits16 = function(d, p) {
    var o = p / 8 | 0;
    return (d[o] | d[o + 1] << 8 | d[o + 2] << 16) >> (p & 7);
  };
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
  var inflt = function(dat, st, buf, dict) {
    var sl = dat.length, dl = dict ? dict.length : 0;
    if (!sl || st.f && !st.l)
      return buf || new u8(0);
    var noBuf = !buf;
    var resize = noBuf || st.i != 2;
    var noSt = st.i;
    if (noBuf)
      buf = new u8(sl * 3);
    var cbuf = function(l2) {
      var bl = buf.length;
      if (l2 > bl) {
        var nbuf = new u8(Math.max(bl * 2, l2));
        nbuf.set(buf);
        buf = nbuf;
      }
    };
    var final = st.f || 0, pos2 = st.p || 0, bt = st.b || 0, lm = st.l, dm = st.d, lbt = st.m, dbt = st.n;
    var tbts = sl * 8;
    do {
      if (!lm) {
        final = bits(dat, pos2, 1);
        var type = bits(dat, pos2 + 1, 3);
        pos2 += 3;
        if (!type) {
          var s = shft(pos2) + 4, l = dat[s - 4] | dat[s - 3] << 8, t = s + l;
          if (t > sl) {
            if (noSt)
              err(0);
            break;
          }
          if (resize)
            cbuf(bt + l);
          buf.set(dat.subarray(s, t), bt);
          st.b = bt += l, st.p = pos2 = t * 8, st.f = final;
          continue;
        } else if (type == 1)
          lm = flrm, dm = fdrm, lbt = 9, dbt = 5;
        else if (type == 2) {
          var hLit = bits(dat, pos2, 31) + 257, hcLen = bits(dat, pos2 + 10, 15) + 4;
          var tl = hLit + bits(dat, pos2 + 5, 31) + 1;
          pos2 += 14;
          var ldt = new u8(tl);
          var clt = new u8(19);
          for (var i2 = 0; i2 < hcLen; ++i2) {
            clt[clim[i2]] = bits(dat, pos2 + i2 * 3, 7);
          }
          pos2 += hcLen * 3;
          var clb = max(clt), clbmsk = (1 << clb) - 1;
          var clm = hMap(clt, clb, 1);
          for (var i2 = 0; i2 < tl; ) {
            var r = clm[bits(dat, pos2, clbmsk)];
            pos2 += r & 15;
            var s = r >> 4;
            if (s < 16) {
              ldt[i2++] = s;
            } else {
              var c = 0, n = 0;
              if (s == 16)
                n = 3 + bits(dat, pos2, 3), pos2 += 2, c = ldt[i2 - 1];
              else if (s == 17)
                n = 3 + bits(dat, pos2, 7), pos2 += 3;
              else if (s == 18)
                n = 11 + bits(dat, pos2, 127), pos2 += 7;
              while (n--)
                ldt[i2++] = c;
            }
          }
          var lt = ldt.subarray(0, hLit), dt = ldt.subarray(hLit);
          lbt = max(lt);
          dbt = max(dt);
          lm = hMap(lt, lbt, 1);
          dm = hMap(dt, dbt, 1);
        } else
          err(1);
        if (pos2 > tbts) {
          if (noSt)
            err(0);
          break;
        }
      }
      if (resize)
        cbuf(bt + 131072);
      var lms = (1 << lbt) - 1, dms = (1 << dbt) - 1;
      var lpos = pos2;
      for (; ; lpos = pos2) {
        var c = lm[bits16(dat, pos2) & lms], sym = c >> 4;
        pos2 += c & 15;
        if (pos2 > tbts) {
          if (noSt)
            err(0);
          break;
        }
        if (!c)
          err(2);
        if (sym < 256)
          buf[bt++] = sym;
        else if (sym == 256) {
          lpos = pos2, lm = null;
          break;
        } else {
          var add = sym - 254;
          if (sym > 264) {
            var i2 = sym - 257, b = fleb[i2];
            add = bits(dat, pos2, (1 << b) - 1) + fl[i2];
            pos2 += b;
          }
          var d = dm[bits16(dat, pos2) & dms], dsym = d >> 4;
          if (!d)
            err(3);
          pos2 += d & 15;
          var dt = fd[dsym];
          if (dsym > 3) {
            var b = fdeb[dsym];
            dt += bits16(dat, pos2) & (1 << b) - 1, pos2 += b;
          }
          if (pos2 > tbts) {
            if (noSt)
              err(0);
            break;
          }
          if (resize)
            cbuf(bt + 131072);
          var end = bt + add;
          if (bt < dt) {
            var shift = dl - dt, dend = Math.min(dt, end);
            if (shift + bt < 0)
              err(3);
            for (; bt < dend; ++bt)
              buf[bt] = dict[shift + bt];
          }
          for (; bt < end; ++bt)
            buf[bt] = buf[bt - dt];
        }
      }
      st.l = lm, st.p = lpos, st.b = bt, st.f = final;
      if (lm)
        final = 1, st.m = lbt, st.d = dm, st.n = dbt;
    } while (!final);
    return bt != buf.length && noBuf ? slc(buf, 0, bt) : buf.subarray(0, bt);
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
  var wfblk = function(out, pos2, dat) {
    var s = dat.length;
    var o = shft(pos2 + 2);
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
    var pos2 = (st.r || 0) & 7;
    if (lvl) {
      if (pos2)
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
            pos2 = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i2 - bs, pos2);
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
      pos2 = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i2 - bs, pos2);
      if (!lst) {
        st.r = pos2 & 7 | w[pos2 / 8 | 0] << 3;
        pos2 -= 7;
        st.h = head, st.p = prev, st.i = i2, st.w = wi;
      }
    } else {
      for (var i2 = st.w || 0; i2 < s + lst; i2 += 65535) {
        var e = i2 + 65535;
        if (e >= s) {
          w[pos2 / 8 | 0] = lst;
          e = s;
        }
        pos2 = wfblk(w, pos2 + 1, dat.subarray(i2, e));
      }
      st.i = s;
    }
    return slc(o, 0, pre + shft(pos2) + post);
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
  var b2 = function(d, b) {
    return d[b] | d[b + 1] << 8;
  };
  var b4 = function(d, b) {
    return (d[b] | d[b + 1] << 8 | d[b + 2] << 16 | d[b + 3] << 24) >>> 0;
  };
  var b8 = function(d, b) {
    return b4(d, b) + b4(d, b + 4) * 4294967296;
  };
  var wbytes = function(d, b, v) {
    for (; v; ++b)
      d[b] = v, v >>>= 8;
  };
  function deflateSync(data, opts) {
    return dopt(data, opts || {}, 0, 0);
  }
  function inflateSync(data, opts) {
    return inflt(data, { i: 2 }, opts && opts.out, opts && opts.dictionary);
  }
  var fltn = function(d, p, t, o) {
    for (var k in d) {
      var val2 = d[k], n = p + k, op = o;
      if (Array.isArray(val2))
        op = mrg(o, val2[1]), val2 = val2[0];
      if (ArrayBuffer.isView(val2))
        t[n] = [val2, op];
      else {
        t[n += "/"] = [new u8(0), op];
        fltn(val2, n, t, o);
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
  var dutf8 = function(d) {
    for (var r = "", i2 = 0; ; ) {
      var c = d[i2++];
      var eb = (c > 127) + (c > 223) + (c > 239);
      if (i2 + eb > d.length)
        return { s: r, r: slc(d, i2 - 1) };
      if (!eb)
        r += String.fromCharCode(c);
      else if (eb == 3) {
        c = ((c & 15) << 18 | (d[i2++] & 63) << 12 | (d[i2++] & 63) << 6 | d[i2++] & 63) - 65536, r += String.fromCharCode(55296 | c >> 10, 56320 | c & 1023);
      } else if (eb & 1)
        r += String.fromCharCode((c & 31) << 6 | d[i2++] & 63);
      else
        r += String.fromCharCode((c & 15) << 12 | (d[i2++] & 63) << 6 | d[i2++] & 63);
    }
  };
  function strToU8(str3, latin1) {
    if (latin1) {
      var ar_1 = new u8(str3.length);
      for (var i2 = 0; i2 < str3.length; ++i2)
        ar_1[i2] = str3.charCodeAt(i2);
      return ar_1;
    }
    if (te)
      return te.encode(str3);
    var l = str3.length;
    var ar = new u8(str3.length + (str3.length >> 1));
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
      var c = str3.charCodeAt(i2);
      if (c < 128 || latin1)
        w(c);
      else if (c < 2048)
        w(192 | c >> 6), w(128 | c & 63);
      else if (c > 55295 && c < 57344)
        c = 65536 + (c & 1023 << 10) | str3.charCodeAt(++i2) & 1023, w(240 | c >> 18), w(128 | c >> 12 & 63), w(128 | c >> 6 & 63), w(128 | c & 63);
      else
        w(224 | c >> 12), w(128 | c >> 6 & 63), w(128 | c & 63);
    }
    return slc(ar, 0, ai);
  }
  function strFromU8(dat, latin1) {
    if (latin1) {
      var r = "";
      for (var i2 = 0; i2 < dat.length; i2 += 16384)
        r += String.fromCharCode.apply(null, dat.subarray(i2, i2 + 16384));
      return r;
    } else if (td) {
      return td.decode(dat);
    } else {
      var _a2 = dutf8(dat), s = _a2.s, r = _a2.r;
      if (r.length)
        err(8);
      return s;
    }
  }
  var slzh = function(d, b) {
    return b + 30 + b2(d, b + 26) + b2(d, b + 28);
  };
  var zh = function(d, b, z) {
    var fnl = b2(d, b + 28), efl = b2(d, b + 30), fn = strFromU8(d.subarray(b + 46, b + 46 + fnl), !(b2(d, b + 8) & 2048)), es = b + 46 + fnl;
    var _a2 = z64hs(d, es, efl, z, b4(d, b + 20), b4(d, b + 24), b4(d, b + 42)), sc = _a2[0], su = _a2[1], off = _a2[2];
    return [b2(d, b + 10), sc, su, fn, es + efl + b2(d, b + 32), off];
  };
  var z64hs = function(d, b, l, z, sc, su, off) {
    var nsc = sc == 4294967295, nsu = su == 4294967295, noff = off == 4294967295, e = b + l;
    var nf = nsc + nsu + noff;
    if (z && nf) {
      for (; b + 4 < e; b += 4 + b2(d, b + 2)) {
        if (b2(d, b) == 1) {
          return [
            nsc ? b8(d, b + 4 + 8 * nsu) : sc,
            nsu ? b8(d, b + 4) : su,
            noff ? b8(d, b + 4 + 8 * (nsu + nsc)) : off,
            1
          ];
        }
      }
      if (z < 2)
        err(13);
    }
    return [sc, su, off, 0];
  };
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
  function unzipSync(data, opts) {
    var files = {};
    var e = data.length - 22;
    for (; b4(data, e) != 101010256; --e) {
      if (!e || data.length - e > 65558)
        err(13);
    }
    ;
    var c = b2(data, e + 8);
    if (!c)
      return {};
    var o = b4(data, e + 16);
    var z = b4(data, e - 20) == 117853008;
    if (z) {
      var ze = b4(data, e - 12);
      z = b4(data, ze) == 101075792;
      if (z) {
        c = b4(data, ze + 32);
        o = b4(data, ze + 48);
      }
    }
    var fltr = opts && opts.filter;
    for (var i2 = 0; i2 < c; ++i2) {
      var _a2 = zh(data, o, z), c_2 = _a2[0], sc = _a2[1], su = _a2[2], fn = _a2[3], no = _a2[4], off = _a2[5], b = slzh(data, off);
      o = no;
      if (!fltr || fltr({
        name: fn,
        size: sc,
        originalSize: su,
        compression: c_2
      })) {
        if (!c_2)
          files[fn] = slc(data, b, b + sc);
        else if (c_2 == 8)
          files[fn] = inflateSync(data.subarray(b, b + sc), { out: new u8(su) });
        else
          err(14, "unknown compression type " + c_2);
      }
    }
    return files;
  }

  // app/js/refi/qdpx.js
  var STORE_EXT = /\.(pdf|docx|xlsx|pptx|odt|jpe?g|png|gif|webp|mp3|m4a|aac|ogg|wav|mp4|mov|m4v|webm|zip)$/i;
  var MEDIA_EXT = /\.(mp3|m4a|aac|ogg|oga|wav|flac|wma|mp4|mov|m4v|webm|avi|mkv|wmv|mpg|mpeg)$/i;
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
  function repairName(name) {
    let n = name.replace(/\\/g, "/");
    if (/[\u0080-\u00FF]/.test(n) && !/[^\u0000-\u00FF]/.test(n)) {
      try {
        const bytes = Uint8Array.from(n, (ch) => ch.charCodeAt(0));
        n = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
      }
    }
    return n;
  }
  var crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let crc2 = 4294967295;
    for (let i2 = 0; i2 < bytes.length; i2++) crc2 = crcTable[(crc2 ^ bytes[i2]) & 255] ^ crc2 >>> 8;
    return (crc2 ^ 4294967295) >>> 0;
  }
  function findEndOfCentralDirectory(data) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let fallback = -1;
    for (let i2 = data.length - 22; i2 >= Math.max(0, data.length - 22 - 65535); i2--) {
      if (dv.getUint32(i2, true) !== 101010256) continue;
      const commentLen = dv.getUint16(i2 + 20, true);
      const count = dv.getUint16(i2 + 10, true), cdSize = dv.getUint32(i2 + 12, true), cdOffset = dv.getUint32(i2 + 16, true);
      const cdStart = i2 - cdSize;
      const hasDirectory = count > 0 && cdStart >= 0 && cdStart + 4 <= data.length && dv.getUint32(cdStart, true) === 33639248;
      const zip64 = cdOffset === 4294967295 || cdSize === 4294967295 || count === 65535;
      if (i2 + 22 + commentLen === data.length && (hasDirectory || zip64)) return i2;
      if (fallback < 0 && (i2 + 22 + commentLen === data.length || hasDirectory)) fallback = i2;
    }
    return fallback;
  }
  function normalizeArchive(data) {
    const eocd = findEndOfCentralDirectory(data);
    if (eocd < 0) return data;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const cdSize = dv.getUint32(eocd + 12, true), cdOffset = dv.getUint32(eocd + 16, true);
    const commentLen = dv.getUint16(eocd + 20, true);
    const isZip64 = cdOffset === 4294967295 || cdSize === 4294967295;
    const prefix = isZip64 ? 0 : eocd - cdSize - cdOffset;
    if (commentLen === 0 && prefix <= 0) return data;
    const start = prefix > 0 && dv.getUint32(prefix, true) === 67324752 ? prefix : 0;
    const copy = data.slice(start, eocd + 22);
    new DataView(copy.buffer).setUint16(copy.length - 2, 0, true);
    return copy;
  }
  function readCentralDirectory(data) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const u162 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true);
    const eocd = findEndOfCentralDirectory(data);
    if (eocd < 0) return null;
    let count = u162(eocd + 10), offset = u32(eocd + 16);
    if ((offset === 4294967295 || count === 65535) && eocd >= 20 && u32(eocd - 20) === 117853008) {
      const z64 = Number(dv.getBigUint64(eocd - 12, true));
      if (z64 + 56 <= data.length && u32(z64) === 101075792) {
        count = Number(dv.getBigUint64(z64 + 32, true));
        offset = Number(dv.getBigUint64(z64 + 48, true));
      }
    }
    const entries = /* @__PURE__ */ new Map();
    let p = offset;
    for (let n = 0; n < count && p + 46 <= data.length && u32(p) === 33639248; n++) {
      const flags = u162(p + 8), method = u162(p + 10), crc2 = u32(p + 16);
      const nameLen = u162(p + 28), extraLen = u162(p + 30), commentLen = u162(p + 32);
      const nameBytes = data.subarray(p + 46, p + 46 + nameLen);
      const name = flags & 2048 ? new TextDecoder().decode(nameBytes) : String.fromCharCode(...nameBytes);
      entries.set(repairName(name), { crc: crc2, method, encrypted: !!(flags & 1) });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }
  var basename = (p) => p.slice(p.lastIndexOf("/") + 1);
  var isJunk = (p) => p.startsWith("__MACOSX/") || basename(p).startsWith("._") || basename(p) === ".DS_Store" || p.split("/").includes("__proto__");
  function unpackQdpx(bytes, { includeMedia = false, limits = DEFAULT_LIMITS } = {}) {
    const data = normalizeArchive(toBytes(bytes, "archive"));
    const directory = readCentralDirectory(data);
    const skipped = [];
    let total = 0;
    let entries;
    try {
      entries = unzipSync(data, {
        filter: (f) => {
          const name = repairName(f.name);
          if (name.endsWith("/") || isJunk(name)) return false;
          if (!includeMedia && MEDIA_EXT.test(name)) {
            skipped.push(name);
            return false;
          }
          const info = directory?.get(name);
          if (info?.encrypted) throw new RangeError("This .qdpx is password-protected, so Koali can’t open it. Export it again without a password.");
          if (info && info.method !== 0 && info.method !== 8) {
            throw new RangeError(`This .qdpx uses a compression method Koali can’t read (method ${info.method}). Export it again with standard zip compression.`);
          }
          const ratioLimit = limits.maxRatio ?? DEFAULT_LIMITS.maxRatio;
          if (f.originalSize > (limits.ratioCheckAbove ?? DEFAULT_LIMITS.ratioCheckAbove) && f.originalSize > ratioLimit * Math.max(1, f.size)) {
            throw new RangeError(`"${name}" expands to an implausible size (${Math.round(f.originalSize / 1048576)} MB from ${Math.round(f.size / 1024)} KB), so this file wasn’t opened.`);
          }
          if (f.originalSize > limits.maxEntryBytes) {
            throw new RangeError(`"${name}" is too large to open (${Math.round(f.originalSize / 1048576)} MB).`);
          }
          total += f.originalSize;
          if (total > limits.maxTotalBytes) {
            throw new RangeError(`This project is too large to open in the browser (over ${Math.round(limits.maxTotalBytes / 1048576)} MB once unpacked).`);
          }
          return true;
        }
      });
    } catch (e) {
      if (e instanceof RangeError) throw e;
      throw new Error(`This file is not a readable .qdpx (zip) archive: ${e.message}`);
    }
    const byName = /* @__PURE__ */ new Map();
    for (const raw of Object.keys(entries)) {
      const name = repairName(raw);
      const info = directory?.get(name);
      if (info && crc32(entries[raw]) !== info.crc) {
        throw new RangeError(`This .qdpx is damaged: “${name}” doesn’t match its checksum. Try downloading or exporting it again.`);
      }
      if (!byName.has(name)) byName.set(name, raw);
    }
    const candidates = [...byName.keys()].filter((n) => /\.qde$/i.test(n) && !isJunk(n));
    if (!candidates.length) throw new Error("This .qdpx has no project.qde file.");
    const depth = (n) => n.split("/").length;
    candidates.sort((a, b) => depth(a) - depth(b) || (basename(b).toLowerCase() === "project.qde") - (basename(a).toLowerCase() === "project.qde") || a.localeCompare(b));
    const qdeName = candidates[0];
    const prefix = qdeName.slice(0, qdeName.lastIndexOf("/") + 1);
    const byLower = /* @__PURE__ */ new Map();
    const duplicates = [];
    for (const [name, raw] of byName) {
      if (!name.startsWith(prefix)) continue;
      const key = name.slice(prefix.length).toLowerCase();
      if (byLower.has(key)) duplicates.push(name);
      else byLower.set(key, raw);
    }
    const findEntry = (ref) => {
      if (!ref) return null;
      let name = String(ref).replace(/^internal:\/\//i, "").replace(/\\/g, "/");
      if (name.startsWith("/") || /^[a-z]:/i.test(name) || name.split("/").includes("..")) return null;
      const tries = [name];
      try {
        const decoded = decodeURIComponent(name);
        if (decoded !== name) tries.push(decoded);
      } catch {
      }
      for (const t of tries) {
        const hit = byLower.get(`sources/${t.toLowerCase()}`) || byLower.get(t.toLowerCase());
        if (hit) return { name: hit, data: entries[hit] };
      }
      return null;
    };
    const qde = decodeText(entries[byName.get(qdeName)]);
    return {
      qde: qde.text,
      qdeLossy: qde.lossy,
      skipped,
      // media entries not extracted
      duplicates,
      // entries shadowed by another with the same name (ignoring case)
      has: (ref) => !!findEntry(ref),
      readBytes: (ref) => findEntry(ref)?.data || null,
      /** Returns { text, lossy } or null. UTF-8 expected; UTF-16 with a BOM is accepted. */
      readText: (ref) => {
        const e = findEntry(ref);
        return e ? decodeText(e.data) : null;
      },
      /** Koali's own extras (paths relative to the package root). */
      readKoali: (path) => {
        const raw = byLower.get(path.toLowerCase());
        return raw ? decodeText(entries[raw]).text : null;
      },
      list: () => [...byLower.keys()]
    };
  }
  function decodeText(bytes) {
    if (!bytes || !bytes.length) return { text: "", lossy: false };
    let encoding = "utf-8", start = 0;
    if (bytes[0] === 255 && bytes[1] === 254) {
      encoding = "utf-16le";
      start = 2;
    } else if (bytes[0] === 254 && bytes[1] === 255) {
      encoding = "utf-16be";
      start = 2;
    }
    const body = bytes.subarray(start);
    let text, lossy = false;
    try {
      text = new TextDecoder(encoding, { fatal: true }).decode(body);
    } catch {
      text = new TextDecoder(encoding).decode(body);
      lossy = true;
    }
    return { text: text.replace(/^\uFEFF/, ""), lossy };
  }

  // app/js/refi/parse.js
  function parseXml(xml, DP) {
    const Parser = DP || globalThis.DOMParser;
    if (!Parser) throw new Error("No DOMParser available");
    const text = String(xml).replace(/^\uFEFF/, "");
    if (/<!DOCTYPE/i.test(text.slice(0, 4096)) || /<!ENTITY/i.test(text)) {
      throw new Error("This file contains a DOCTYPE or entity declaration, which REFI-QDA files don’t use, so it wasn’t opened.");
    }
    let doc;
    try {
      doc = new Parser().parseFromString(text, "application/xml");
    } catch (e) {
      throw new Error(`The file is not valid XML: ${e.message}`);
    }
    const root = doc && doc.documentElement;
    if (!root || root.localName === "parsererror" || doc.getElementsByTagName("parsererror").length) {
      const pe = doc?.getElementsByTagName("parsererror")[0];
      const msg = (pe?.getElementsByTagName("div")[0] || pe)?.textContent || "parse error";
      throw new Error(`The file is not valid XML: ${msg.trim().slice(0, 300)}`);
    }
    return root;
  }
  var kids = (node, name) => {
    const out = [];
    for (const c of node.childNodes || []) if (c.nodeType === 1 && (!name || c.localName === name)) out.push(c);
    return out;
  };
  var kid = (node, name) => kids(node, name)[0] || null;
  var attr = (node, name) => node.hasAttribute && node.hasAttribute(name) ? node.getAttribute(name) : null;
  var missingGuidCounter = 0;
  var guidAttr = (node, name = "guid") => {
    const raw = attr(node, name);
    if (raw == null || raw.trim() === "") {
      return name === "guid" ? uuidv5(`refi-missing-guid:${node.localName}:${++missingGuidCounter}`) : null;
    }
    return normalizeGuid(raw);
  };
  var textOf = (node) => node ? node.textContent : null;
  var intAttr = (node, name) => {
    const v = attr(node, name);
    if (v == null || !/^\s*[+-]?\d+\s*$/.test(v)) return null;
    const n = parseInt(v, 10);
    return Number.isSafeInteger(n) ? n : null;
  };
  var boolAttr = (node, name, fallback) => {
    const v = (attr(node, name) ?? "").trim();
    return v === "false" || v === "0" ? false : v === "true" || v === "1" ? true : fallback;
  };
  function userDates(node) {
    return {
      creatingUser: guidAttr(node, "creatingUser"),
      creationDateTime: attr(node, "creationDateTime"),
      modifyingUser: guidAttr(node, "modifyingUser"),
      modifiedDateTime: attr(node, "modifiedDateTime")
    };
  }
  var noteRefs = (node) => kids(node, "NoteRef").map((n) => guidAttr(n, "targetGUID")).filter(Boolean);
  function parseCoding(node) {
    return {
      guid: guidAttr(node),
      codeGuid: guidAttr(kid(node, "CodeRef") || node, "targetGUID"),
      creatingUser: guidAttr(node, "creatingUser"),
      creationDateTime: attr(node, "creationDateTime"),
      noteGuids: noteRefs(node)
    };
  }
  function parseVariableValue(node) {
    const ref = kid(node, "VariableRef");
    const valueNode = kids(node).find((k) => k.localName !== "VariableRef");
    const type = valueNode ? valueNode.localName.replace(/Value$/, "") : "Text";
    return { variableGuid: guidAttr(ref || node, "targetGUID"), type, value: textOf(valueNode) ?? "" };
  }
  function parseTextSource(node, report, where) {
    const selections = [];
    for (const s of kids(node, "PlainTextSelection")) {
      const start = intAttr(s, "startPosition"), end = intAttr(s, "endPosition");
      if (start == null || end == null) {
        report.warn(`Skipped a selection in ${where} with unreadable positions.`);
        continue;
      }
      selections.push({
        guid: guidAttr(s),
        name: attr(s, "name"),
        description: textOf(kid(s, "Description")),
        start,
        end,
        ...userDates(s),
        codings: kids(s, "Coding").map(parseCoding),
        noteGuids: noteRefs(s)
      });
    }
    return {
      type: "text",
      guid: guidAttr(node),
      name: attr(node, "name"),
      description: textOf(kid(node, "Description")),
      plainTextContent: kid(node, "PlainTextContent") ? textOf(kid(node, "PlainTextContent")) : null,
      plainTextPath: attr(node, "plainTextPath"),
      richTextPath: attr(node, "richTextPath"),
      ...userDates(node),
      selections,
      codings: kids(node, "Coding").map(parseCoding),
      noteGuids: noteRefs(node),
      variableValues: kids(node, "VariableValue").map(parseVariableValue)
    };
  }
  function parseMediaSource(node, type, report) {
    const where = `${type} source "${attr(node, "name") || ""}"`;
    const base = {
      type,
      guid: guidAttr(node),
      name: attr(node, "name"),
      path: attr(node, "path"),
      currentPath: attr(node, "currentPath"),
      description: textOf(kid(node, "Description")),
      ...userDates(node),
      codings: kids(node, "Coding").map(parseCoding),
      noteGuids: noteRefs(node),
      variableValues: kids(node, "VariableValue").map(parseVariableValue)
    };
    if (type === "pdf") {
      const rep = kid(node, "Representation");
      return {
        ...base,
        representation: rep ? parseTextSource(rep, report, `the text of ${where}`) : null,
        pdfSelections: kids(node, "PDFSelection").map((s) => ({
          guid: guidAttr(s),
          page: intAttr(s, "page"),
          firstX: intAttr(s, "firstX"),
          firstY: intAttr(s, "firstY"),
          secondX: intAttr(s, "secondX"),
          secondY: intAttr(s, "secondY"),
          codings: kids(s, "Coding").map(parseCoding),
          noteGuids: noteRefs(s),
          representation: kid(s, "Representation") ? parseTextSource(kid(s, "Representation"), report, where) : null
        }))
      };
    }
    if (type === "audio" || type === "video") {
      return {
        ...base,
        mediaSelections: kids(node, type === "audio" ? "AudioSelection" : "VideoSelection").length,
        mediaSelectionCodings: kids(node, type === "audio" ? "AudioSelection" : "VideoSelection").reduce((n, sel) => n + kids(sel, "Coding").length, 0),
        transcripts: kids(node, "Transcript").map((t) => ({
          guid: guidAttr(t),
          name: attr(t, "name"),
          plainTextPath: attr(t, "plainTextPath"),
          richTextPath: attr(t, "richTextPath"),
          plainTextContent: kid(t, "PlainTextContent") ? textOf(kid(t, "PlainTextContent")) : null,
          ...userDates(t),
          syncPoints: kids(t, "SyncPoint").map((p) => ({ guid: guidAttr(p), timeStamp: intAttr(p, "timeStamp"), position: intAttr(p, "position") })),
          transcriptSelections: kids(t, "TranscriptSelection").map((s) => ({
            guid: guidAttr(s),
            name: attr(s, "name"),
            description: textOf(kid(s, "Description")),
            fromSyncPoint: guidAttr(s, "fromSyncPoint"),
            toSyncPoint: guidAttr(s, "toSyncPoint"),
            ...userDates(s),
            codings: kids(s, "Coding").map(parseCoding),
            noteGuids: noteRefs(s)
          })),
          noteGuids: noteRefs(t)
        }))
      };
    }
    return { ...base, pictureSelections: kids(node, "PictureSelection").length };
  }
  function codeFields(node) {
    return {
      guid: guidAttr(node),
      name: attr(node, "name") || "Unnamed code",
      isCodable: boolAttr(node, "isCodable", true),
      color: attr(node, "color"),
      description: textOf(kid(node, "Description")),
      noteGuids: noteRefs(node),
      children: []
    };
  }
  function parseCodes(nodes) {
    const roots = [];
    const stack = [...nodes].reverse().map((node) => ({ node, parent: null }));
    while (stack.length) {
      const { node, parent } = stack.pop();
      const code = codeFields(node);
      (parent ? parent.children : roots).push(code);
      for (const ch of kids(node, "Code").reverse()) stack.push({ node: ch, parent: code });
    }
    return roots;
  }
  function makeReport() {
    const items = [];
    return {
      items,
      info: (message) => items.push({ level: "info", message }),
      warn: (message) => items.push({ level: "warn", message })
    };
  }
  var SOURCE_TYPES = { TextSource: "text", PDFSource: "pdf", PictureSource: "picture", AudioSource: "audio", VideoSource: "video" };
  function fromQde(xml, { DOMParser: DOMParser2 } = {}) {
    missingGuidCounter = 0;
    const root = parseXml(xml, DOMParser2);
    if (root.localName !== "Project" || !/^urn:QDA-XML:project:/.test(root.namespaceURI || "")) {
      throw new Error("This is not a REFI-QDA project file (expected a <Project> element in the urn:QDA-XML:project namespace).");
    }
    const report = makeReport();
    const model = {
      name: attr(root, "name") || "Imported project",
      origin: attr(root, "origin"),
      basePath: attr(root, "basePath"),
      creatingUserGUID: guidAttr(root, "creatingUserGUID"),
      creationDateTime: attr(root, "creationDateTime"),
      modifyingUserGUID: guidAttr(root, "modifyingUserGUID"),
      modifiedDateTime: attr(root, "modifiedDateTime"),
      description: textOf(kid(root, "Description")),
      users: [],
      codes: [],
      variables: [],
      cases: [],
      sources: [],
      notes: [],
      links: [],
      sets: [],
      projectNoteGuids: noteRefs(root),
      graphCount: 0
    };
    const users = kid(root, "Users");
    if (users) model.users = kids(users, "User").map((u) => ({ guid: guidAttr(u), name: attr(u, "name") || attr(u, "id") || "Unknown user" }));
    const codes = kid(kid(root, "CodeBook") || root, "Codes");
    if (codes && kid(root, "CodeBook")) model.codes = parseCodes(kids(codes, "Code"));
    const vars = kid(root, "Variables");
    if (vars) model.variables = kids(vars, "Variable").map((v) => ({
      guid: guidAttr(v),
      name: attr(v, "name") || "Variable",
      type: attr(v, "typeOfVariable") || "Text",
      description: textOf(kid(v, "Description"))
    }));
    const cases = kid(root, "Cases");
    if (cases) model.cases = kids(cases, "Case").map((c) => ({
      guid: guidAttr(c),
      name: attr(c, "name") || "Case",
      description: textOf(kid(c, "Description")),
      codeGuids: kids(c, "CodeRef").map((r) => guidAttr(r, "targetGUID")),
      variableValues: kids(c, "VariableValue").map(parseVariableValue),
      sourceGuids: kids(c, "SourceRef").map((r) => guidAttr(r, "targetGUID")),
      selectionGuids: kids(c, "SelectionRef").map((r) => guidAttr(r, "targetGUID"))
    }));
    const sources = kid(root, "Sources");
    if (sources) {
      for (const s of kids(sources)) {
        const type = SOURCE_TYPES[s.localName];
        if (!type) {
          report.warn(`Skipped an unknown source element <${s.localName}>.`);
          continue;
        }
        model.sources.push(type === "text" ? parseTextSource(s, report, `"${attr(s, "name") || ""}"`) : parseMediaSource(s, type, report));
      }
    }
    const notes = kid(root, "Notes");
    if (notes) model.notes = kids(notes, "Note").map((n) => parseTextSource(n, report, "a note"));
    const links = kid(root, "Links");
    if (links) model.links = kids(links, "Link").map((l) => ({
      guid: guidAttr(l),
      name: attr(l, "name"),
      direction: attr(l, "direction"),
      color: attr(l, "color"),
      originGUID: guidAttr(l, "originGUID"),
      targetGUID: guidAttr(l, "targetGUID"),
      noteGuids: noteRefs(l)
    }));
    const sets = kid(root, "Sets");
    if (sets) model.sets = kids(sets, "Set").map(parseSet);
    const graphs = kid(root, "Graphs");
    if (graphs) model.graphCount = kids(graphs, "Graph").length;
    return { model, report: report.items };
  }
  function parseSet(s) {
    const member = (m) => {
      const raw = [attr(m, "targetGUID"), attr(m, "guid")].find((v) => v != null && v.trim() !== "");
      return raw ? normalizeGuid(raw) : null;
    };
    return {
      guid: guidAttr(s),
      name: attr(s, "name") || "Set",
      description: textOf(kid(s, "Description")),
      memberCodes: kids(s, "MemberCode").map(member).filter(Boolean),
      memberSources: kids(s, "MemberSource").map(member).filter(Boolean),
      memberNotes: kids(s, "MemberNote").map(member).filter(Boolean)
    };
  }
  function fromQdc(xml, { DOMParser: DOMParser2 } = {}) {
    missingGuidCounter = 0;
    const root = parseXml(xml, DOMParser2);
    if (root.localName !== "CodeBook" || !/^urn:QDA-XML:(codebook|project):/.test(root.namespaceURI || "")) {
      throw new Error("This is not a REFI-QDA codebook file (expected a <CodeBook> element in the urn:QDA-XML:codebook namespace).");
    }
    const report = makeReport();
    const codes = kid(root, "Codes");
    const sets = kid(root, "Sets");
    return {
      model: {
        origin: attr(root, "origin"),
        codes: codes ? parseCodes(kids(codes, "Code")) : [],
        sets: sets ? kids(sets, "Set").map(parseSet) : []
      },
      report: report.items
    };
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

  // app/js/themagic/geometry.js
  var CHIP_H = 30;
  var CHIP_MIN_W = 74;
  var CHIP_MAX_W = 248;
  var chars = (s) => [...String(s ?? "")].length;
  function chipWidth(name) {
    return Math.round(Math.max(CHIP_MIN_W, Math.min(CHIP_MAX_W, 54 + 7.2 * Math.min(chars(name), 26))));
  }
  var DEPTH_SCALE = [1, 0.8, 0.68];
  function bubbleRadius(name, codeCount, depth = 0) {
    const base = 50 + 0.9 * Math.min(chars(name), 48) + 6 * Math.sqrt(Math.max(0, codeCount));
    const r = Math.max(58, Math.min(124, base));
    return Math.round(r * DEPTH_SCALE[Math.min(depth, DEPTH_SCALE.length - 1)]);
  }
  var TAU = 6.283185307179586;
  var HALF_PI = 1.5707963267948966;
  var PI = 3.141592653589793;
  function dsin(x3) {
    x3 -= TAU * Math.floor(x3 / TAU);
    if (x3 > PI) x3 -= TAU;
    if (x3 > HALF_PI) x3 = PI - x3;
    else if (x3 < -HALF_PI) x3 = -PI - x3;
    const x22 = x3 * x3;
    return x3 * (1 - x22 / 6 * (1 - x22 / 20 * (1 - x22 / 42 * (1 - x22 / 72 * (1 - x22 / 110 * (1 - x22 / 156 * (1 - x22 / 210 * (1 - x22 / 272))))))));
  }
  var dcos = (x3) => dsin(x3 + HALF_PI);
  function hashIds(ids2) {
    let h = 2166136261;
    const s = ids2.join(",");
    for (let i2 = 0; i2 < s.length; i2++) {
      h ^= s.charCodeAt(i2);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  }
  var codeFrame = (themeIds) => themeIds.length ? `c:${hashIds([...themeIds].sort())}` : "";
  var themeFrame = (parentId) => parentId ? `t:${parentId}` : "";
  function rectPush(a, aw, ah, b, bw, bh, gap = 0) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const ox = (aw + bw) / 2 + gap - Math.abs(dx);
    const oy = (ah + bh) / 2 + gap - Math.abs(dy);
    if (ox <= 0 || oy <= 0) return null;
    if (ox < oy) return { x: (dx === 0 ? 1 : Math.sign(dx)) * ox, y: 0 };
    return { x: 0, y: (dy === 0 ? 1 : Math.sign(dy)) * oy };
  }
  function circleRectPush(c, r, b, bw, bh, gap = 0) {
    const hx = bw / 2, hy = bh / 2;
    const qx = Math.max(b.x - hx, Math.min(c.x, b.x + hx));
    const qy = Math.max(b.y - hy, Math.min(c.y, b.y + hy));
    let dx = qx - c.x, dy = qy - c.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    const need = r + gap;
    if (d >= need) return null;
    if (d < 1e-9) {
      const ex = b.x - c.x, ey = b.y - c.y;
      if (Math.abs(ex) >= Math.abs(ey)) return { x: (ex === 0 ? 1 : Math.sign(ex)) * (need + hx - Math.abs(ex)), y: 0 };
      return { x: 0, y: (ey === 0 ? 1 : Math.sign(ey)) * (need + hy - Math.abs(ey)) };
    }
    const k = (need - d) / d;
    return { x: dx * k, y: dy * k };
  }
  function circlePush(a, ra, b, rb, gap = 0) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    const need = ra + rb + gap;
    if (d >= need) return null;
    if (d < 1e-9) return { x: need, y: 0 };
    const k = (need - d) / d;
    return { x: dx * k, y: dy * k };
  }
  var dist = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
  function rectEdgeToward(b, w, h, toward) {
    const dx = toward.x - b.x, dy = toward.y - b.y;
    if (dx === 0 && dy === 0) return { x: b.x, y: b.y };
    const sx = dx === 0 ? Infinity : w / 2 / Math.abs(dx);
    const sy = dy === 0 ? Infinity : h / 2 / Math.abs(dy);
    const s = Math.min(sx, sy, 1);
    return { x: b.x + dx * s, y: b.y + dy * s };
  }
  function createGrid(cell = 96) {
    const cells = /* @__PURE__ */ new Map();
    const items = /* @__PURE__ */ new Map();
    const keyOf2 = (i2, j) => `${i2},${j}`;
    const range = (p, w, h) => [Math.floor((p.x - w / 2) / cell), Math.floor((p.x + w / 2) / cell), Math.floor((p.y - h / 2) / cell), Math.floor((p.y + h / 2) / cell)];
    return {
      add(id, p, w, h) {
        items.set(id, { p, w, h });
        const [i0, i1, j0, j1] = range(p, w, h);
        for (let i2 = i0; i2 <= i1; i2++) for (let j = j0; j <= j1; j++) {
          const k = keyOf2(i2, j);
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k).push(id);
        }
      },
      /** Ids of boxes overlapping a box (with a gap), in insertion order, no repeats. */
      hits(p, w, h, gap = 0) {
        const out = [];
        const seen = /* @__PURE__ */ new Set();
        const [i0, i1, j0, j1] = range(p, w + 2 * gap, h + 2 * gap);
        for (let i2 = i0; i2 <= i1; i2++) for (let j = j0; j <= j1; j++) {
          for (const id of cells.get(keyOf2(i2, j)) || []) {
            if (seen.has(id)) continue;
            seen.add(id);
            const o = items.get(id);
            if (rectPush(o.p, o.w, o.h, p, w, h, gap)) out.push(id);
          }
        }
        return out;
      }
    };
  }
  function pointInPolygon(p, pts) {
    if (pts.length < 3) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q3 of pts) {
      if (q3.x < x0) x0 = q3.x;
      if (q3.x > x1) x1 = q3.x;
      if (q3.y < y0) y0 = q3.y;
      if (q3.y > y1) y1 = q3.y;
    }
    if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) return false;
    let inside = false;
    for (let i2 = 0, j = pts.length - 1; i2 < pts.length; j = i2++) {
      const a = pts[i2], b = pts[j];
      if (a.y > p.y !== b.y > p.y && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  // app/js/models/coding.js
  function countSegmentsByCode(allCodings) {
    const counts = {};
    for (const coding of Object.values(allCodings)) {
      for (const seg of coding.segments || []) {
        counts[seg.codeId] = (counts[seg.codeId] || 0) + 1;
      }
    }
    return counts;
  }

  // app/js/themagic/model.js
  var isPos = (p) => p != null && typeof p === "object" && Number.isFinite(p.x) && Number.isFinite(p.y);
  function buildModel({ codes = [], themes = [], themeMap = null, codings = {} } = {}) {
    const stored = { themes: themeMap?.themes || {}, codes: themeMap?.codes || {}, autoThemes: themeMap?.autoThemes || {}, autoCodes: themeMap?.autoCodes || {} };
    const codeById = new Map(codes.map((c) => [c.id, c]));
    const codeOrder = new Map(codes.map((c, k) => [c.id, k]));
    const liveThemeIds = new Set(themes.map((t) => t.id));
    const parentOf = /* @__PURE__ */ new Map();
    for (const t of themes) if (t.parentId && t.parentId !== t.id && liveThemeIds.has(t.parentId)) parentOf.set(t.id, t.parentId);
    for (const t of themes) {
      const seen2 = /* @__PURE__ */ new Set([t.id]);
      for (let p = parentOf.get(t.id); p; p = parentOf.get(p)) {
        if (seen2.has(p)) {
          parentOf.delete(t.id);
          break;
        }
        seen2.add(p);
      }
    }
    const depthOf = (id) => {
      let d = 0;
      for (let p = parentOf.get(id); p && d < 50; p = parentOf.get(p)) d++;
      return d;
    };
    const childIds = new Map(themes.map((t) => [t.id, []]));
    for (const t of themes) if (parentOf.has(t.id)) childIds.get(parentOf.get(t.id)).push(t.id);
    const direct = new Map(themes.map((t) => [t.id, (t.codeIds || []).filter((c) => codeById.has(c))]));
    const allCodes = /* @__PURE__ */ new Map();
    const collect = (id, seen2 = /* @__PURE__ */ new Set()) => {
      if (allCodes.has(id)) return allCodes.get(id);
      if (seen2.has(id)) return /* @__PURE__ */ new Set();
      seen2.add(id);
      const s = new Set(direct.get(id));
      for (const ch of childIds.get(id) || []) for (const c of collect(ch, seen2)) s.add(c);
      allCodes.set(id, s);
      return s;
    };
    const themeList = themes.map((t, created) => {
      const parentId = parentOf.get(t.id) || null;
      const depth = depthOf(t.id);
      const frame = themeFrame(parentId);
      const fits = (p) => isPos(p) && (p.f || "") === frame;
      const s = fits(stored.themes[t.id]) ? stored.themes[t.id] : fits(stored.autoThemes[t.id]) ? stored.autoThemes[t.id] : null;
      const valid = !!s;
      return {
        id: t.id,
        name: t.name || "Theme",
        description: t.description || "",
        color: t.color || "#8B5CF6",
        parentId,
        depth,
        childIds: childIds.get(t.id),
        codeIds: direct.get(t.id),
        allCodeIds: [...collect(t.id)],
        created,
        // position in creation order (themes.themes is sorted by creation)
        r: bubbleRadius(t.name, direct.get(t.id).length, depth),
        stored: valid ? { x: s.x, y: s.y } : null,
        frame
      };
    });
    const themeById = new Map(themeList.map((t) => [t.id, t]));
    const themesOfCode = /* @__PURE__ */ new Map();
    for (const t of themeList) for (const c of t.codeIds) {
      if (!themesOfCode.has(c)) themesOfCode.set(c, []);
      themesOfCode.get(c).push(t.id);
    }
    const counts = countSegmentsByCode(codings || {});
    const codeList = [];
    for (const c of codes) {
      const themeIds = (themesOfCode.get(c.id) || []).slice().sort();
      const frame = codeFrame(themeIds);
      let s = stored.codes[c.id];
      let onMap = themeIds.length > 0, valid = false, loose = false;
      if (themeIds.length) {
        if (!(isPos(s) && s.f === frame)) s = stored.autoCodes[c.id];
        valid = isPos(s) && s.f === frame;
      } else if (isPos(s) && !s.f) {
        onMap = true;
        valid = true;
        loose = true;
      }
      codeList.push({
        id: c.id,
        name: c.name || "Unnamed code",
        color: c.color || "#999999",
        description: c.description || "",
        parentId: c.parentId || null,
        order: codeOrder.get(c.id),
        w: chipWidth(c.name),
        h: CHIP_H,
        themeIds,
        frame,
        loose,
        onMap,
        stored: valid ? { x: s.x, y: s.y } : null,
        count: counts[c.id] || 0
      });
    }
    const codeMap = new Map(codeList.map((c) => [c.id, c]));
    const strings = [];
    for (const c of codeList) for (const t of c.themeIds) strings.push({ id: `${t}|${c.id}`, codeId: c.id, themeId: t });
    const branches = themeList.filter((t) => t.parentId).map((t) => ({ id: `${t.parentId}>${t.id}`, parentId: t.parentId, childId: t.id }));
    const themesByCode = /* @__PURE__ */ new Map();
    for (const t of themeList) for (const c of t.allCodeIds) {
      if (!themesByCode.has(c)) themesByCode.set(c, []);
      themesByCode.get(c).push(t.id);
    }
    const passages = new Map(themeList.map((t) => [t.id, 0]));
    for (const coding of Object.values(codings || {})) {
      for (const seg of coding?.segments || []) for (const t of themesByCode.get(seg.codeId) || []) passages.set(t, passages.get(t) + 1);
    }
    for (const t of themeList) t.passages = passages.get(t.id) || 0;
    const kids2 = /* @__PURE__ */ new Map();
    const roots = [];
    for (const c of codes) {
      if (c.parentId && codeById.has(c.parentId)) {
        if (!kids2.has(c.parentId)) kids2.set(c.parentId, []);
        kids2.get(c.parentId).push(c.id);
      } else roots.push(c.id);
    }
    const dock = [];
    const walk = (id, depth, seen2) => {
      if (seen2.has(id)) return;
      seen2.add(id);
      dock.push({ id, depth });
      for (const k of kids2.get(id) || []) walk(k, depth + 1, seen2);
    };
    const seen = /* @__PURE__ */ new Set();
    for (const r of roots) walk(r, 0, seen);
    for (const c of codes) if (!seen.has(c.id)) walk(c.id, 0, seen);
    return {
      themes: themeList,
      themeById,
      codes: codeList,
      codeById: codeMap,
      strings,
      branches,
      dock,
      /** Themes in the order placement handles them: parents before children. */
      themesByDepth: themeList.slice().sort((a, b) => a.depth - b.depth || a.created - b.created || (a.id < b.id ? -1 : 1))
    };
  }
  function familyOf(model, themeId) {
    const out = [];
    const stack = [themeId];
    const seen = /* @__PURE__ */ new Set();
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id) || !model.themeById.has(id)) continue;
      seen.add(id);
      out.push(id);
      stack.push(...model.themeById.get(id).childIds);
    }
    return out;
  }
  function pathName(model, themeId) {
    const parts = [];
    const seen = /* @__PURE__ */ new Set();
    for (let t = model.themeById.get(themeId); t && !seen.has(t.id); t = model.themeById.get(t.parentId)) {
      seen.add(t.id);
      parts.unshift(t.name);
    }
    return parts.join(" › ");
  }
  function hiddenBy(model, collapsed) {
    const live = new Set([...collapsed || []].filter((id) => model.themeById.has(id)));
    const hidden = /* @__PURE__ */ new Set(), holder = /* @__PURE__ */ new Map(), inside = /* @__PURE__ */ new Map(), insideStrings = /* @__PURE__ */ new Map();
    const bump = (id, what) => {
      if (!inside.has(id)) inside.set(id, { codes: 0, subthemes: 0 });
      inside.get(id)[what]++;
    };
    for (const id of live) if (!inside.has(id)) inside.set(id, { codes: 0, subthemes: 0 });
    if (!live.size) return { collapsed: live, hidden, holder, inside, insideStrings };
    for (const t of model.themes) {
      let h = null;
      for (let p = t.parentId, n = 0; p && n < 100; p = model.themeById.get(p)?.parentId, n++) if (live.has(p)) h = p;
      if (h) {
        hidden.add(`t:${t.id}`);
        holder.set(`t:${t.id}`, h);
        bump(h, "subthemes");
      }
    }
    const face = (id) => holder.get(`t:${id}`) || id;
    for (const c of model.codes) {
      if (!c.onMap || !c.themeIds.length) continue;
      if (!c.themeIds.every((t) => live.has(t) || hidden.has(`t:${t}`))) continue;
      const h = face(c.themeIds[0]);
      hidden.add(`c:${c.id}`);
      holder.set(`c:${c.id}`, h);
      bump(h, "codes");
    }
    for (const s of model.strings) {
      if (hidden.has(`c:${s.codeId}`) || !hidden.has(`t:${s.themeId}`)) continue;
      insideStrings.set(s.id, holder.get(`t:${s.themeId}`));
    }
    return { collapsed: live, hidden, holder, inside, insideStrings };
  }

  // app/js/themagic/placement.js
  var GOLDEN = 2.399963229728653;
  var RING_GAP = 42;
  var RING_STEP = 42;
  var CHIP_GAP = 8;
  var BUBBLE_GAP = 12;
  var DROP_GAP = 30;
  var ids = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  var r0 = (n) => Math.round(n) + 0;
  var round = (p) => ({ x: r0(p.x), y: r0(p.y) });
  var FAMILY_GAP = 36;
  var ringCapacity = (r, j, w, h) => Math.max(3, Math.floor(2 * Math.PI * (r + RING_GAP + (w + h) / 4 + j * RING_STEP) / ((w + h) / 2 + 22)));
  function reach(model, t, memo = /* @__PURE__ */ new Map()) {
    if (memo.has(t.id)) return memo.get(t.id);
    memo.set(t.id, t.r);
    const own = t.codeIds.map((id) => model.codeById.get(id)).filter((c) => c && c.onMap && c.themeIds.length === 1);
    let out = t.r + 24;
    if (own.length) {
      let w = 0, h = 0;
      for (const c of own) {
        w = Math.max(w, c.w);
        h = Math.max(h, c.h);
      }
      let left = own.length, j = 0;
      while (left > 0) {
        left -= ringCapacity(t.r, j, w, h);
        j++;
      }
      out = t.r + RING_GAP + (j - 1) * RING_STEP + 0.6 * w + 0.4 * h + 6;
    }
    for (const ch of t.childIds) {
      const c = model.themeById.get(ch);
      if (c) {
        const rc = reach(model, c, memo);
        out = Math.max(out, t.r + c.r + 100 + 0.3 * rc + rc);
      }
    }
    memo.set(t.id, out);
    return out;
  }
  function childOffset(model, p, t, memo) {
    const sibs = p.childIds.map((id) => model.themeById.get(id)).filter(Boolean).sort((a2, b) => a2.created - b.created || ids(a2.id, b.id));
    const n = sibs.length, i2 = sibs.findIndex((s) => s.id === t.id);
    const spread = Math.min(0.95, 2 * Math.PI / Math.max(n, 1));
    const a = Math.PI / 2 + (i2 - (n - 1) / 2) * spread;
    const d = p.r + t.r + 100 + 0.3 * reach(model, t, memo);
    return { x: d * dcos(a), y: d * dsin(a) };
  }
  function footprint(model, t, memo, fmemo = /* @__PURE__ */ new Map(), depth = 0) {
    if (fmemo.has(t.id)) return fmemo.get(t.id);
    let own = t.r + 24;
    const mine = t.codeIds.map((id) => model.codeById.get(id)).filter((c) => c && c.onMap && c.themeIds.length === 1);
    if (mine.length) {
      let w = 0, h = 0;
      for (const c of mine) {
        w = Math.max(w, c.w);
        h = Math.max(h, c.h);
      }
      let left = mine.length, j = 0;
      while (left > 0) {
        left -= ringCapacity(t.r, j, w, h);
        j++;
      }
      own = t.r + RING_GAP + (j - 1) * RING_STEP + 0.6 * w + 0.4 * h + 6;
    }
    const discs = [{ x: 0, y: 0, r: own }];
    if (depth < 50) {
      for (const ch of t.childIds) {
        const c = model.themeById.get(ch);
        if (!c) continue;
        const o = childOffset(model, t, c, memo), f = footprint(model, c, memo, fmemo, depth + 1);
        discs.push({ x: o.x + f.x, y: o.y + f.y, r: f.r });
      }
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const d of discs) {
      x0 = Math.min(x0, d.x - d.r);
      y0 = Math.min(y0, d.y - d.r);
      x1 = Math.max(x1, d.x + d.r);
      y1 = Math.max(y1, d.y + d.r);
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    let r = 0;
    for (const d of discs) r = Math.max(r, Math.sqrt((d.x - cx) ** 2 + (d.y - cy) ** 2) + d.r);
    const out = { x: cx, y: cy, r };
    fmemo.set(t.id, out);
    return out;
  }
  var centroid = (pts) => {
    let x3 = 0, y = 0;
    for (const p of pts) {
      x3 += p.x;
      y += p.y;
    }
    return { x: x3 / pts.length, y: y / pts.length };
  };
  function relaxFamilies(tops, pos2, R, shared, core) {
    const n = tops.length;
    const S2 = [];
    for (let i2 = 0; i2 < n; i2++) {
      S2.push([]);
      for (let j = 0; j < n; j++) S2[i2].push(i2 < j ? shared(tops[i2], tops[j]) : 0);
    }
    for (let i2 = 0; i2 < n; i2++) for (let j = 0; j < i2; j++) S2[i2][j] = S2[j][i2];
    const P = tops.map((t) => ({ ...pos2.get(t.id) }));
    const rad = tops.map((t) => R.get(t.id));
    const ITER = 260, GRAVITY = 0.05, WIDE = 4, PULL = 0.12;
    for (let it = 0; it < ITER; it++) {
      const heat = 1 - it / ITER;
      let cx = 0, cy = 0;
      for (const p of P) {
        cx += p.x;
        cy += p.y;
      }
      cx /= n;
      cy /= n;
      const F = P.map((p) => ({ x: (cx - p.x) * GRAVITY, y: (cy - p.y) * GRAVITY * WIDE }));
      for (let i2 = 0; i2 < n; i2++) {
        for (let j = i2 + 1; j < n; j++) {
          let dx = P[j].x - P[i2].x, dy = P[j].y - P[i2].y;
          let d = Math.sqrt(dx * dx + dy * dy);
          if (d < 1e-6) {
            dx = j - i2;
            dy = 0.5;
            d = Math.sqrt(dx * dx + dy * dy);
          }
          const ux = dx / d, uy = dy / d;
          const want = S2[i2][j] ? Math.min(rad[i2] + rad[j] + FAMILY_GAP, core[i2] + core[j]) : rad[i2] + rad[j] + FAMILY_GAP;
          let push = 0;
          if (d < want) push = (want - d) * 0.5;
          else if (S2[i2][j]) push = -(d - want) * PULL * Math.min(1, S2[i2][j] / 2);
          F[i2].x -= ux * push;
          F[i2].y -= uy * push;
          F[j].x += ux * push;
          F[j].y += uy * push;
        }
      }
      const cap = 80 * heat + 4;
      for (let i2 = 0; i2 < n; i2++) {
        let fx = F[i2].x, fy = F[i2].y;
        const m = Math.sqrt(fx * fx + fy * fy);
        if (m > cap) {
          fx *= cap / m;
          fy *= cap / m;
        }
        P[i2].x += fx;
        P[i2].y += fy;
      }
    }
    for (let pass = 0; pass < 60; pass++) {
      let moved = false;
      for (let i2 = 0; i2 < n; i2++) for (let j = i2 + 1; j < n; j++) {
        let dx = P[j].x - P[i2].x, dy = P[j].y - P[i2].y;
        let d = Math.sqrt(dx * dx + dy * dy);
        if (d < 1e-6) {
          dx = j - i2;
          dy = 0.5;
          d = Math.sqrt(dx * dx + dy * dy);
        }
        const want = S2[i2][j] ? Math.min(rad[i2] + rad[j], core[i2] + core[j]) : rad[i2] + rad[j] + FAMILY_GAP * 0.5;
        if (d >= want) continue;
        const k = (want - d) / 2 / d;
        P[i2].x -= dx * k;
        P[i2].y -= dy * k;
        P[j].x += dx * k;
        P[j].y += dy * k;
        moved = true;
      }
      if (!moved) break;
    }
    tops.forEach((t, i2) => pos2.set(t.id, P[i2]));
  }
  function layout(model, { held = true } = {}) {
    const themes = /* @__PURE__ */ new Map();
    const codes = /* @__PURE__ */ new Map();
    const auto = { themes: /* @__PURE__ */ new Set(), codes: /* @__PURE__ */ new Set() };
    const memo = /* @__PURE__ */ new Map();
    const tops = model.themesByDepth.filter((t) => !t.parentId);
    const fmemo = /* @__PURE__ */ new Map();
    const FP = new Map(tops.map((t) => [t.id, footprint(model, t, memo, fmemo)]));
    const R = new Map(tops.map((t) => [t.id, FP.get(t.id).r]));
    const disc = (t) => {
      const p = themes.get(t.id), f = FP.get(t.id);
      return { x: p.x + f.x, y: p.y + f.y };
    };
    const sets = new Map(tops.map((t) => [t.id, new Set(t.allCodeIds)]));
    const shared = (a, b) => {
      const s = sets.get(a.id);
      let n = 0;
      for (const c of b.allCodeIds) if (s.has(c)) n++;
      return n;
    };
    const fixedTops = held ? tops.filter((t) => t.stored) : [];
    for (const t of fixedTops) themes.set(t.id, { x: t.stored.x, y: t.stored.y });
    const placedTops = [...fixedTops];
    const remaining = tops.filter((t) => !themes.has(t.id));
    const anchorAll = placedTops.length ? centroid(placedTops.map(disc)) : { x: 0, y: 0 };
    while (remaining.length) {
      let best = 0, bestScore = -1, bestNear = null;
      for (let i2 = 0; i2 < remaining.length; i2++) {
        const t2 = remaining[i2];
        let score = 0, near = null, nearScore = 0;
        for (const p of placedTops) {
          const s2 = shared(t2, p);
          score += s2;
          if (s2 > nearScore) {
            nearScore = s2;
            near = p;
          }
        }
        const key = score * 1e4 + t2.allCodeIds.length;
        if (key > bestScore) {
          bestScore = key;
          best = i2;
          bestNear = near;
        }
      }
      const t = remaining.splice(best, 1)[0];
      const anchor = bestNear ? disc(bestNear) : anchorAll;
      const rt = R.get(t.id);
      let pos2 = null, posScore = Infinity, found = 0;
      for (let k = placedTops.length ? 1 : 0; k < 8e3 && found < 24; k++) {
        const a = k * GOLDEN, rad = 34 * Math.sqrt(k);
        const c = { x: anchor.x + rad * dcos(a), y: anchor.y + rad * dsin(a) };
        let ok = true;
        for (const p of placedTops) {
          const q3 = disc(p);
          const need = rt + R.get(p.id) + FAMILY_GAP;
          if ((q3.x - c.x) ** 2 + (q3.y - c.y) ** 2 < need * need) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        found++;
        const score = (c.x - anchor.x) ** 2 + 4 * (c.y - anchor.y) ** 2;
        if (score < posScore) {
          posScore = score;
          pos2 = c;
        }
        if (!placedTops.length) break;
      }
      if (!pos2) pos2 = { x: anchor.x + 400 * placedTops.length, y: anchor.y };
      const f = FP.get(t.id);
      themes.set(t.id, { x: pos2.x - f.x, y: pos2.y - f.y });
      auto.themes.add(t.id);
      placedTops.push(t);
    }
    if (!fixedTops.length && tops.length > 1) {
      const discs = new Map(tops.map((t) => [t.id, disc(t)]));
      relaxFamilies(tops, discs, R, shared, tops.map((t) => t.r + RING_GAP + 95 + Math.sqrt(FP.get(t.id).x ** 2 + FP.get(t.id).y ** 2)));
      for (const t of tops) {
        const d = discs.get(t.id), f = FP.get(t.id);
        themes.set(t.id, { x: d.x - f.x, y: d.y - f.y });
      }
    }
    for (const t of tops) themes.set(t.id, round(themes.get(t.id)));
    for (const t of model.themesByDepth) {
      if (!t.parentId) continue;
      const parent = themes.get(t.parentId);
      if (!parent) continue;
      if (held && t.stored) {
        themes.set(t.id, { x: parent.x + t.stored.x, y: parent.y + t.stored.y });
        continue;
      }
      const o = childOffset(model, model.themeById.get(t.parentId), t, memo);
      let pos2 = { x: parent.x + o.x, y: parent.y + o.y };
      const clear = (q3) => {
        for (const [oid, op] of themes) {
          if (oid === t.id) continue;
          const ot = model.themeById.get(oid);
          if (!ot) continue;
          const need = ot.r + t.r + 24, dx = op.x - q3.x, dy = op.y - q3.y;
          if (dx * dx + dy * dy < need * need) return false;
        }
        return true;
      };
      if (!clear(pos2)) {
        const len = Math.sqrt(o.x * o.x + o.y * o.y) || 1, ux = o.x / len, uy = o.y / len;
        let found = null;
        for (let ring = 0; ring < 8 && !found; ring++) {
          const d = len + ring * (t.r + 40);
          for (let k = 0; k < 24 && !found; k++) {
            const a = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
            const ca = dcos(a), sa = dsin(a);
            const q3 = { x: parent.x + d * (ux * ca - uy * sa), y: parent.y + d * (ux * sa + uy * ca) };
            if (clear(q3)) found = q3;
          }
        }
        if (found) pos2 = found;
      }
      themes.set(t.id, round(pos2));
      auto.themes.add(t.id);
    }
    const grid = createGrid(96);
    const bubbles = model.themes.map((t) => ({ id: t.id, r: t.r, p: themes.get(t.id) })).filter((b) => b.p);
    const hitsBubble = (p, w, h) => {
      for (const b of bubbles) {
        const lim = b.r + BUBBLE_GAP + (w + h) / 2;
        if (Math.abs(b.p.x - p.x) > lim || Math.abs(b.p.y - p.y) > lim) continue;
        if (circleRectPush(b.p, b.r, p, w, h, BUBBLE_GAP)) return true;
      }
      return false;
    };
    const free = (p, c) => !hitsBubble(p, c.w, c.h) && grid.hits(p, c.w, c.h, CHIP_GAP).length === 0;
    const frameCentre = (c) => centroid(c.themeIds.map((id) => themes.get(id)).filter(Boolean));
    const onMap = model.codes.filter((c) => c.onMap);
    for (const c of onMap) {
      if (c.loose) {
        codes.set(c.id, { x: c.stored.x, y: c.stored.y });
        grid.add(c.id, codes.get(c.id), c.w, c.h);
        continue;
      }
      if (held && c.stored && c.themeIds.length) {
        const o = frameCentre(c);
        codes.set(c.id, { x: o.x + c.stored.x, y: o.y + c.stored.y });
        grid.add(c.id, codes.get(c.id), c.w, c.h);
      }
    }
    const rest = onMap.filter((c) => !codes.has(c.id));
    const place = (c, pos2) => {
      pos2 = round(pos2);
      codes.set(c.id, pos2);
      grid.add(c.id, pos2, c.w, c.h);
      auto.codes.add(c.id);
    };
    for (const t of model.themesByDepth) {
      const mine = rest.filter((c) => c.themeIds.length === 1 && c.themeIds[0] === t.id).sort((a, b) => a.order - b.order || ids(a.id, b.id));
      if (!mine.length) continue;
      const o = themes.get(t.id);
      let bx = 0, by = 0;
      const toward = (q3) => {
        if (!q3) return;
        const dx = q3.x - o.x, dy = q3.y - o.y, d = Math.sqrt(dx * dx + dy * dy);
        if (d > 1e-6) {
          bx += dx / d;
          by += dy / d;
        }
      };
      if (t.parentId) toward(themes.get(t.parentId));
      for (const ch of t.childIds) toward(themes.get(ch));
      for (const other of model.themes) if (other.id !== t.id && other.codeIds.some((c) => t.codeIds.includes(c))) toward(themes.get(other.id));
      const bm = Math.sqrt(bx * bx + by * by);
      const away = bm > 1e-6 ? { x: -bx / bm, y: -by / bm } : { x: 0.8, y: -0.6 };
      const busy = bm > 1e-6;
      let w = 0, h = 0;
      for (const c of mine) {
        w = Math.max(w, c.w);
        h = Math.max(h, c.h);
      }
      let k = 0, j = 0;
      while (k < mine.length) {
        const cap = ringCapacity(t.r, j, w, h);
        const m = Math.min(cap, mine.length - k);
        const arc = busy ? 2 * Math.PI - 1.4 : 2 * Math.PI;
        const step = busy ? Math.min(arc / m, 2 * Math.PI / Math.max(m, 5)) : 2 * Math.PI / m;
        for (let i2 = 0; i2 < m; i2++, k++) {
          const c = mine[k];
          const base = busy ? (i2 - (m - 1) / 2) * step : i2 * step + (j % 2 ? step / 2 : 0);
          let pos2 = null;
          for (let tries = 0; tries < 25 && !pos2; tries++) {
            const a = base + (tries % 2 ? 1 : -1) * Math.ceil(tries / 2) * 0.13;
            const ca = dcos(a), sa = dsin(a);
            const ux = away.x * ca - away.y * sa, uy = away.x * sa + away.y * ca;
            const Rr = t.r + RING_GAP + Math.abs(ux) * c.w / 2 + Math.abs(uy) * c.h / 2 + j * RING_STEP;
            const p = { x: o.x + Rr * ux, y: o.y + Rr * uy };
            if (free(p, c)) pos2 = p;
          }
          for (let jj = j + 1; jj < j + 40 && !pos2; jj++) {
            const tries = Math.ceil(2 * Math.PI * (t.r + RING_GAP + jj * RING_STEP) / 30) + 8;
            for (let q3 = 0; q3 < tries && !pos2; q3++) {
              const a = base + q3 * GOLDEN;
              const ca = dcos(a), sa = dsin(a);
              const ux = away.x * ca - away.y * sa, uy = away.x * sa + away.y * ca;
              const Rr = t.r + RING_GAP + Math.abs(ux) * c.w / 2 + Math.abs(uy) * c.h / 2 + jj * RING_STEP;
              const p = { x: o.x + Rr * ux, y: o.y + Rr * uy };
              if (free(p, c)) pos2 = p;
            }
          }
          place(c, pos2 || { x: o.x + t.r + 60, y: o.y });
        }
        j++;
      }
    }
    for (const c of rest.filter((x3) => x3.themeIds.length > 1).sort((a, b) => a.themeIds.length - b.themeIds.length || ids(a.frame, b.frame) || a.order - b.order || ids(a.id, b.id))) {
      const o = frameCentre(c);
      let pos2 = free(o, c) ? o : null;
      for (let jj = 1; jj < 40 && !pos2; jj++) {
        const Rr = jj * 38;
        for (let a = -Math.PI / 2; a < 1.5 * Math.PI - 1e-9 && !pos2; a += Math.max(0.08, c.w * 0.6 / Rr)) {
          const p = { x: o.x + Rr * dcos(a), y: o.y + Rr * dsin(a) };
          if (free(p, c)) pos2 = p;
        }
      }
      place(c, pos2 || o);
    }
    return { themes, codes, auto };
  }
  function bounds(model, lay) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const t of model.themes) {
      const p = lay.themes.get(t.id);
      if (!p) continue;
      x0 = Math.min(x0, p.x - t.r);
      y0 = Math.min(y0, p.y - t.r);
      x1 = Math.max(x1, p.x + t.r);
      y1 = Math.max(y1, p.y + t.r);
    }
    for (const c of model.codes) {
      const p = lay.codes.get(c.id);
      if (!p) continue;
      x0 = Math.min(x0, p.x - c.w / 2);
      y0 = Math.min(y0, p.y - c.h / 2);
      x1 = Math.max(x1, p.x + c.w / 2);
      y1 = Math.max(y1, p.y + c.h / 2);
    }
    return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
  }
  function restOutside(o, r, p, w, h) {
    let dx = p.x - o.x, dy = p.y - o.y;
    let d = Math.sqrt(dx * dx + dy * dy);
    if (d < 1e-6) {
      dx = 0;
      dy = 1;
      d = 1;
    }
    const ca = dx / d, sa = dy / d;
    const R = r + DROP_GAP + Math.abs(ca) * w / 2 + Math.abs(sa) * h / 2;
    return d >= R ? { x: p.x, y: p.y } : { x: o.x + R * ca, y: o.y + R * sa };
  }
  function settle(model, lay, { fixedCodes = /* @__PURE__ */ new Set(), movedThemes = /* @__PURE__ */ new Set(), near = 520, iterations = 48 } = {}) {
    const codes = new Map(lay.codes);
    const themes = new Map(lay.themes);
    const outThemes = /* @__PURE__ */ new Map();
    if (movedThemes.size) {
      const fam = movedThemes;
      for (let it = 0; it < 24; it++) {
        let push = null;
        for (const t of model.themes) {
          if (!fam.has(t.id)) continue;
          const p = themes.get(t.id);
          for (const o of model.themes) {
            if (fam.has(o.id)) continue;
            const q3 = themes.get(o.id);
            const v = q3 && p && circlePush(q3, o.r, p, t.r, 24);
            if (v) {
              push = v;
              break;
            }
          }
          if (push) break;
        }
        if (!push) break;
        const m = Math.sqrt(push.x * push.x + push.y * push.y);
        const k = m > 60 ? 60 / m : 1;
        for (const id of fam) {
          const p = themes.get(id);
          if (p) themes.set(id, { x: p.x + push.x * k, y: p.y + push.y * k });
        }
        for (const c of model.codes) {
          if (!c.themeIds.length || !c.themeIds.every((t) => fam.has(t))) continue;
          const p = codes.get(c.id);
          if (p) codes.set(c.id, { x: p.x + push.x * k, y: p.y + push.y * k });
        }
      }
      for (const id of fam) if (themes.get(id) !== lay.themes.get(id)) outThemes.set(id, round(themes.get(id)));
    }
    const anchors = [];
    for (const id of fixedCodes) {
      const p = codes.get(id);
      if (p) anchors.push(p);
    }
    for (const id of movedThemes) {
      const p = themes.get(id);
      if (p) anchors.push(p);
    }
    const isNear = (p) => anchors.some((a) => Math.abs(a.x - p.x) < near && Math.abs(a.y - p.y) < near);
    const famCodes = new Set(model.codes.filter((c) => c.themeIds.length && c.themeIds.every((t) => movedThemes.has(t))).map((c) => c.id));
    const movable = model.codes.filter((c) => codes.has(c.id) && !fixedCodes.has(c.id) && !famCodes.has(c.id) && isNear(codes.get(c.id))).sort((a, b) => ids(a.id, b.id));
    const movableIds = new Set(movable.map((c) => c.id));
    const chips = model.codes.filter((c) => codes.has(c.id) && isNear(codes.get(c.id)));
    const bubbles = model.themes.map((t) => ({ t, p: themes.get(t.id) })).filter((b) => b.p && isNear(b.p));
    const start = new Map(movable.map((c) => [c.id, codes.get(c.id)]));
    for (let it = 0; it < iterations; it++) {
      let any = false;
      for (const c of movable) {
        const p = codes.get(c.id);
        let px = 0, py = 0;
        for (const b of bubbles) {
          const v = circleRectPush(b.p, b.t.r, p, c.w, c.h, BUBBLE_GAP);
          if (v) {
            px += v.x;
            py += v.y;
          }
        }
        for (const o of chips) {
          if (o.id === c.id) continue;
          const v = rectPush(codes.get(o.id), o.w, o.h, p, c.w, c.h, CHIP_GAP);
          if (!v) continue;
          const share = movableIds.has(o.id) ? 0.5 : 1;
          px += v.x * share;
          py += v.y * share;
        }
        if (px || py) {
          const m = Math.sqrt(px * px + py * py);
          const k = m > 28 ? 28 / m : 1;
          codes.set(c.id, { x: p.x + px * k, y: p.y + py * k });
          any = true;
        }
      }
      if (!any) break;
    }
    const outCodes = /* @__PURE__ */ new Map();
    for (const c of movable) {
      const a = start.get(c.id), b = codes.get(c.id);
      if (Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5) outCodes.set(c.id, round(b));
    }
    return { codes: outCodes, themes: outThemes };
  }
  function storedPos(kind, id, p, ctx) {
    const q3 = round(p);
    if (kind === "theme") {
      const parent = ctx.parentOf.get(id) || null;
      if (!parent) return q3;
      const o2 = ctx.themePos.get(parent);
      return { x: r0(p.x - o2.x), y: r0(p.y - o2.y), f: themeFrame(parent) };
    }
    const themeIds = (ctx.themesOf.get(id) || []).slice().sort();
    if (!themeIds.length) return q3;
    const o = centroid(themeIds.map((t) => ctx.themePos.get(t)));
    return { x: r0(p.x - o.x), y: r0(p.y - o.y), f: codeFrame(themeIds) };
  }
  function clearSpot(want, r, others, { gap = 28, around = null } = {}) {
    const fits = (q3) => others.every((o) => Math.hypot(o.p.x - q3.x, o.p.y - q3.y) >= o.r + r + gap);
    if (!around && fits(want)) return round(want);
    if (around) {
      const base = Math.atan2(want.y - around.p.y, want.x - around.p.x);
      for (let ring = 0; ring < 6; ring++) {
        const d = around.dist + ring * (r + gap);
        for (let k = 0; k < 24; k++) {
          const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
          const q3 = { x: around.p.x + d * dcos(a), y: around.p.y + d * dsin(a) };
          if (fits(q3)) return round(q3);
        }
      }
    }
    for (let k = 1; k < 600; k++) {
      const a = k * GOLDEN, d = Math.sqrt(k) * (r + gap) * 0.6;
      const q3 = { x: want.x + d * dcos(a), y: want.y + d * dsin(a) };
      if (fits(q3)) return round(q3);
    }
    return round(want);
  }
  function groupPlaces(model, lay, members, delta) {
    const selThemes = new Set(members.filter((m) => m.key.startsWith("t:")).map((m) => m.key.slice(2)));
    const fromOf = new Map(members.map((m) => [m.key, m.from]));
    const hasSelectedAncestor = (id) => {
      for (let p = model.themeById.get(id)?.parentId, n = 0; p && n < 100; p = model.themeById.get(p)?.parentId, n++) if (selThemes.has(p)) return true;
      return false;
    };
    const tops = [...selThemes].filter((id) => model.themeById.has(id) && !hasSelectedAncestor(id));
    const themes = new Map(lay.themes);
    const shift = /* @__PURE__ */ new Map();
    for (const id of tops) {
      const f = fromOf.get(`t:${id}`), here = lay.themes.get(id);
      if (!f || !here) continue;
      const d = { x: f.x + delta.x - here.x, y: f.y + delta.y - here.y };
      for (const fid of familyOf(model, id)) {
        const p = lay.themes.get(fid);
        if (p && !shift.has(fid)) {
          themes.set(fid, { x: p.x + d.x, y: p.y + d.y });
          shift.set(fid, d);
        }
      }
    }
    const codes = new Map(lay.codes);
    const selectedCodes = /* @__PURE__ */ new Set();
    for (const c of model.codes) {
      const p = lay.codes.get(c.id);
      if (!c.onMap || !p) continue;
      const f = fromOf.get(`c:${c.id}`);
      if (f) {
        codes.set(c.id, { x: f.x + delta.x, y: f.y + delta.y });
        selectedCodes.add(c.id);
        continue;
      }
      const q3 = frameImplied(c, lay, themes);
      if (q3 !== p) codes.set(c.id, q3);
    }
    return { themes, codes, tops, moved: new Set(shift.keys()), selectedCodes };
  }
  function frameImplied(c, lay, themes) {
    const p = lay.codes.get(c.id);
    if (!p || !c.themeIds.length) return p;
    let dx = 0, dy = 0;
    for (const t of c.themeIds) {
      const a = lay.themes.get(t), b = themes.get(t);
      if (a && b) {
        dx += b.x - a.x;
        dy += b.y - a.y;
      }
    }
    if (!dx && !dy) return p;
    return { x: p.x + dx / c.themeIds.length, y: p.y + dy / c.themeIds.length };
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
  var TRANSCRIPT_LINE = /^\[\d{2,}:\d{2}:\d{2}\] /;
  var SPEAKER_LABEL = /^([^:\n]{1,200}): /;
  var NO_SPEAKER_MARK = "– ";
  function buildTranscript(cues) {
    const lines = [];
    const renderCues = [];
    let pos2 = 0;
    for (const cue of cues || []) {
      const time = `[${formatCueTime(cue.startTime)}] `;
      const speakerName = cue.speaker ? replaceIllegalChars(String(cue.speaker).replace(/[\r\n]/g, " ").replace(/:/g, "∶")) : "";
      const body = replaceIllegalChars(String(cue.text ?? "").replace(/[\r\n]/g, " "));
      const speaker = speakerName ? `${speakerName}: ` : SPEAKER_LABEL.test(body) ? NO_SPEAKER_MARK : "";
      const line = time + speaker + body;
      if (lines.length) pos2 += 1;
      renderCues.push({
        start: pos2,
        // line start
        speakerStart: pos2 + time.length,
        // == textStart when no speaker
        textStart: pos2 + time.length + speaker.length,
        end: pos2 + line.length,
        // line end (exclusive, before "\n")
        startMs: parseTimestampMs(cue.startTime),
        endMs: parseTimestampMs(cue.endTime),
        speaker: speakerName || null
      });
      lines.push(line);
      pos2 += line.length;
    }
    return {
      text: lines.join("\n"),
      render: { v: 1, kind: "transcript", textVersion: TEXT_VERSION, cues: renderCues }
    };
  }
  function detectTranscript(text) {
    const lines = text.split("\n");
    if (lines.filter(Boolean).length < 2) return null;
    const cues = [];
    let pos2 = 0;
    for (const line of lines) {
      if (line && !TRANSCRIPT_LINE.test(line)) return null;
      if (line) {
        const timeLen = line.indexOf("] ") + 2;
        const rest = line.slice(timeLen);
        const unattributed = rest.startsWith(NO_SPEAKER_MARK);
        const sp = unattributed ? null : rest.match(SPEAKER_LABEL);
        const labelLen = unattributed ? NO_SPEAKER_MARK.length : sp ? sp[0].length : 0;
        cues.push({
          start: pos2,
          speakerStart: pos2 + timeLen,
          textStart: pos2 + timeLen + labelLen,
          end: pos2 + line.length,
          startMs: parseTimestampMs(line.slice(1, timeLen - 2)),
          endMs: null,
          speaker: sp ? sp[1] : null
        });
      }
      pos2 += line.length + 1;
    }
    return { v: 1, kind: "transcript", textVersion: TEXT_VERSION, cues };
  }
  function buildPdf(pages) {
    const parts = [];
    const renderPages2 = [];
    let pos2 = 0;
    for (const page of pages || []) {
      const body = replaceIllegalChars(String(page.text ?? "").replace(/\r\n?/g, "\n"));
      if (parts.length) pos2 += 2;
      renderPages2.push({ pageNum: page.pageNum, start: pos2, end: pos2 + body.length });
      parts.push(body);
      pos2 += body.length;
    }
    return {
      text: parts.join("\n\n"),
      render: { v: 1, kind: "pdf", textVersion: TEXT_VERSION, pages: renderPages2 }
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
      if (t.type === "text") out += t.raw.replace(/</g, "&lt;");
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

  // app/js/utils/csv.js
  function csvEscape(value) {
    if (value == null || value === "") return "";
    let s = String(value);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    if (/[",\n\r]/.test(s) || s.startsWith("'")) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  // app/js/models/codebook.js
  var CODE_COLORS = [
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
  function leastUsedColor(palette, used = []) {
    const counts = new Map(palette.map((c) => [c, 0]));
    for (const c of used) {
      const k = typeof c === "string" ? c.trim().toUpperCase() : null;
      if (k && counts.has(k)) counts.set(k, counts.get(k) + 1);
    }
    let best = palette[0];
    for (const c of palette) if (counts.get(c) < counts.get(best)) best = c;
    return best;
  }
  function nextColor(existingCodes = []) {
    return leastUsedColor(CODE_COLORS, existingCodes.map((c) => c?.color));
  }
  function isSelfOrDescendant(codes, ancestorId, id) {
    const byId2 = new Map(codes.map((c) => [c.id, c]));
    const seen = /* @__PURE__ */ new Set();
    for (let cur = id; cur != null && !seen.has(cur); cur = byId2.get(cur)?.parentId) {
      if (cur === ancestorId) return true;
      seen.add(cur);
    }
    return false;
  }
  function codesToTree(codes) {
    const active2 = codes.filter((c) => !c.deleted);
    const byId2 = new Map(active2.map((c) => [c.id, c]));
    const inLoop = (c) => {
      const seen = /* @__PURE__ */ new Set();
      for (let cur = byId2.get(c.parentId); cur; cur = byId2.get(cur.parentId)) {
        if (cur.id === c.id) return true;
        if (seen.has(cur.id)) return false;
        seen.add(cur.id);
      }
      return false;
    };
    const effectiveParent = (c) => c.parentId != null && byId2.has(c.parentId) && !inLoop(c) ? c.parentId : null;
    const childrenOf = /* @__PURE__ */ new Map();
    for (const c of active2) {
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
    "#84CC16",
    "#E63946",
    "#457B9D",
    "#2A9D8F",
    "#E9C46A",
    "#264653",
    "#6A4C93"
  ];
  function nextThemeColor(existingThemes = []) {
    return leastUsedColor(THEME_COLORS, existingThemes.map((t) => t?.color));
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
  function themePath(theme, themes) {
    const byId2 = new Map((themes || []).map((t) => [t.id, t]));
    const parts = [];
    const seen = /* @__PURE__ */ new Set();
    for (let t = theme; t && !seen.has(t.id); t = byId2.get(t.parentId)) {
      seen.add(t.id);
      parts.unshift(t.name);
    }
    return parts.join(" › ");
  }
  function themesInTreeOrder(themes) {
    const byParent = /* @__PURE__ */ new Map();
    const ids2 = new Set(themes.map((t) => t.id));
    for (const t of themes) {
      const p = t.parentId && ids2.has(t.parentId) ? t.parentId : null;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(t);
    }
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const walk = (p, depth) => {
      for (const t of byParent.get(p) || []) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        out.push({ theme: t, depth });
        walk(t.id, depth + 1);
      }
    };
    walk(null, 0);
    for (const t of themes) if (!seen.has(t.id)) out.push({ theme: t, depth: 0 });
    return out;
  }
  function bubblePaint(color2) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(color2 || "").trim());
    const n = parseInt(m ? m[1] : "8B5CF6", 16);
    const base = [n >> 16 & 255, n >> 8 & 255, n & 255];
    const mix = (a, b, t) => a.map((v, i2) => Math.round(v * (1 - t) + b[i2] * t));
    const lin = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const L = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const WHITE = [255, 255, 255], BLACK = [0, 0, 0], DARK = [30, 43, 31];
    const NEED = 4.6;
    let white = null, dark = null;
    for (let k = 0; k <= 0.8 && !white; k += 0.02) {
      const face = mix(base, BLACK, k);
      if (ratio(1, L(mix(face, WHITE, 0.1))) >= NEED) white = { k, face };
    }
    for (let k = 0; k <= 0.9 && !dark; k += 0.02) {
      const face = mix(base, WHITE, k);
      if (ratio(L(face), L(DARK)) >= NEED) dark = { k, face };
    }
    const pick = !dark || white && white.k <= dark.k ? { ink: "#FFFFFF", ...white } : { ink: "#1E2B1F", ...dark };
    const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
    return { ink: pick.ink, fill: hex(pick.face) };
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
    const byId2 = /* @__PURE__ */ new Map();
    let dropped = 0;
    for (const item of arr(items)) {
      if (!item || item.id == null) {
        dropped++;
        continue;
      }
      const existing = byId2.get(item.id);
      if (!existing) byId2.set(item.id, item);
      else {
        dropped++;
        if (!prefer(existing) && prefer(item)) byId2.set(item.id, item);
      }
    }
    return [[...byId2.values()], dropped];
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
      for (const x3 of chain) liveCache.set(x3, live);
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
      const kids2 = [...childrenOf.get(c.id) || []].reverse();
      for (const k of kids2) {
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
    const liveThemes = themesIn.filter((t) => !t.deleted);
    const themeGuid = new Map(liveThemes.map((t) => [t.id, guids.claim(t.id, `theme:${t.id}`)]));
    const mapIn = input.map && typeof input.map === "object" ? input.map : null;
    const posOf = (kind, id) => {
      const p2 = mapIn?.[kind]?.[id];
      return p2 && Number.isFinite(p2.x) && Number.isFinite(p2.y) ? { x: Math.round(p2.x), y: Math.round(p2.y) } : null;
    };
    for (const t of liveThemes) {
      const members = [...new Set(arr(t.codeIds).map(resolveCode).filter(Boolean).map((c) => codeGuid.get(c.id)))];
      const guid = themeGuid.get(t.id);
      sets.push({ guid, name: t.name || "Theme", description: t.description || void 0, memberCodes: members });
      const parent = t.parentId && t.parentId !== t.id ? themeGuid.get(t.parentId) : null;
      const pos2 = posOf("themes", t.id);
      extrasSets[guid] = { kind: "theme", color: safeColor(t.color, null), ...parent ? { parent } : {}, ...pos2 ? { pos: pos2 } : {} };
    }
    const mapCodes = {};
    for (const c of liveCodes) {
      const pos2 = posOf("codes", c.id);
      if (pos2) mapCodes[codeGuid.get(c.id)] = pos2;
    }
    const graphs = mapIn ? mapGraph({ liveThemes, themeGuid, liveCodes, codeGuid, resolveCode, posOf, projectId }) : [];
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
      sets,
      graphs
    };
    const extras = {
      format: "koali-extras",
      version: 1,
      project: { projectId, settings: p.settings || {}, members: arr(p.members), independentCoding: !!p.independentCoding },
      users: Object.fromEntries(arr(input.users).filter((u) => u?.id && users.has(normalizeGuid(u.id))).map((u) => [users.get(normalizeGuid(u.id)).guid, { color: safeColor(u.color, null) }])),
      sources: extrasSources,
      sets: extrasSets,
      notes: Object.fromEntries(liveNotes.map((n) => [noteGuid.get(n.id), { type: n.type || null, tags: arr(n.tags), html: n.content || "" }])),
      queries: arr(input.queries),
      ...Object.keys(mapCodes).length || graphs.length ? { map: { version: 1, codes: mapCodes, graph: graphs[0]?.guid || null } } : {}
    };
    files.push({ path: EXTRAS_PATH, data: JSON.stringify(extras, null, 2) });
    return { model, files, extras, report, exportedSegmentIds, deletedCodeSegmentIds, unplacedSegmentIds };
  }
  function mapGraph({ liveThemes, themeGuid, liveCodes, codeGuid, resolveCode, posOf, projectId }) {
    const vertices = [], edges = [];
    const vOfTheme = /* @__PURE__ */ new Map(), vOfCode = /* @__PURE__ */ new Map();
    const byId2 = new Map(liveThemes.map((t) => [t.id, t]));
    const depth = (t) => {
      let d = 0;
      const seen = /* @__PURE__ */ new Set();
      for (let p = t.parentId; p && byId2.has(p) && !seen.has(p) && d < 10; p = byId2.get(p).parentId) {
        seen.add(p);
        d++;
      }
      return d;
    };
    for (const t of liveThemes) {
      const p = posOf("themes", t.id);
      if (!p) continue;
      const r = bubbleRadius(t.name, arr(t.codeIds).length, depth(t));
      const guid = uuidv5(`graph-vertex:theme:${t.id}`);
      vOfTheme.set(t.id, guid);
      vertices.push({ guid, representedGUID: themeGuid.get(t.id), name: t.name || "Theme", firstX: p.x - r, firstY: p.y - r, secondX: p.x + r, secondY: p.y + r, shape: "Oval", color: safeColor(t.color, null) });
    }
    for (const c of liveCodes) {
      const p = posOf("codes", c.id);
      if (!p) continue;
      const w = chipWidth(c.name), h = CHIP_H;
      const guid = uuidv5(`graph-vertex:code:${c.id}`);
      vOfCode.set(c.id, guid);
      vertices.push({ guid, representedGUID: codeGuid.get(c.id), name: c.name || "Code", firstX: p.x - Math.round(w / 2), firstY: p.y - h / 2, secondX: p.x + Math.round(w / 2), secondY: p.y + h / 2, shape: "RoundedRectangle", color: safeColor(c.color, null) });
    }
    if (!vertices.length) return [];
    for (const t of liveThemes) {
      const tv = vOfTheme.get(t.id);
      if (!tv) continue;
      for (const cid of new Set(arr(t.codeIds).map(resolveCode).filter(Boolean).map((c) => c.id))) {
        const cv = vOfCode.get(cid);
        if (cv) edges.push({ guid: uuidv5(`graph-edge:${t.id}:${cid}`), sourceVertex: tv, targetVertex: cv, direction: "Associative", lineStyle: "solid", color: safeColor(t.color, null) });
      }
      const pv = t.parentId ? vOfTheme.get(t.parentId) : null;
      if (pv) edges.push({ guid: uuidv5(`graph-branch:${t.parentId}:${t.id}`), sourceVertex: pv, targetVertex: tv, direction: "OneWay", lineStyle: "solid", color: safeColor(byId2.get(t.parentId)?.color, null) });
    }
    const minX = Math.min(...vertices.map((v) => v.firstX)), minY = Math.min(...vertices.map((v) => v.firstY));
    const dx = 20 - minX, dy = 20 - minY;
    for (const v of vertices) {
      v.firstX = Math.round(v.firstX + dx);
      v.secondX = Math.round(v.secondX + dx);
      v.firstY = Math.round(v.firstY + dy);
      v.secondY = Math.round(v.secondY + dy);
    }
    return [{ guid: uuidv5(`graph:${projectId}`), name: "Thematic map", vertices, edges }];
  }
  function createsCycle(code, byId2) {
    const seen = /* @__PURE__ */ new Set([code.id]);
    let p = code.parentId;
    while (p != null) {
      if (seen.has(p)) return true;
      seen.add(p);
      p = byId2.get(p)?.parentId;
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

  // app/js/refi/refi-to-koali.js
  var IMPORTED_TRANSCRIPT_TYPE = "transcript-refi";
  var KNOWN_TYPES = /* @__PURE__ */ new Set(["text", "docx", "pdf", "transcript-vtt", "transcript-srt", "transcript-zoom-json", "transcript-teams-docx", IMPORTED_TRANSCRIPT_TYPE]);
  var NOTE_TYPES = /* @__PURE__ */ new Set(["analytic", "reflexive", "procedural", "theoretical", "other"]);
  var ORIGINAL_EXT = /\.([a-z0-9]{1,8})$/i;
  var arr2 = (v) => Array.isArray(v) ? v : [];
  var isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);
  var plural2 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  var quote2 = (s) => `“${s}”`;
  var cleanName = (s, fallback) => String(s ?? "").replace(/[\r\n\t]+/g, " ").trim() || fallback;
  var squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  function nameList(names, max2 = 3) {
    const q3 = names.slice(0, max2).map(quote2);
    const rest = names.length - q3.length;
    if (rest > 0) return `${q3.join(", ")} and ${plural2(rest, "other", "others")}`;
    return q3.length > 1 ? `${q3.slice(0, -1).join(", ")} and ${q3[q3.length - 1]}` : q3[0] || "";
  }
  function importDate(s) {
    if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(s.trim())) return null;
    let v = s.trim();
    if (/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) v += "Z";
    const t = Date.parse(v);
    if (Number.isNaN(t)) return null;
    const d = new Date(t);
    return d.getUTCFullYear() >= 1 && d.getUTCFullYear() <= 9999 ? d.toISOString() : null;
  }
  function idRegistry(kind) {
    const taken = /* @__PURE__ */ new Set();
    const nextDup = /* @__PURE__ */ new Map();
    let clashes = 0, generated = 0;
    return {
      claim(guid) {
        let id = guid || uuidv5(`refi-import:${kind}:${++generated}`);
        if (taken.has(id)) {
          clashes++;
          let n = nextDup.get(guid) || 1;
          do {
            id = uuidv5(`refi-import-dup:${kind}:${guid}:${n++}`);
          } while (taken.has(id));
          nextDup.set(guid, n);
        }
        taken.add(id);
        return id;
      },
      get clashes() {
        return clashes;
      }
    };
  }
  function prepareImportedText(raw) {
    const s = String(raw ?? "").replace(/^\uFEFF/, "");
    const text = replaceIllegalChars(s.includes("\r") ? s.replace(/\r\n/g, "\n").replace(/\r/g, "\n") : s);
    const m = positionMapper(text);
    const viaLf = (cp) => Number.isInteger(cp) && cp >= 0 && cp <= m.codePointLength ? m.toUtf16(cp) : null;
    const mappers = [viaLf];
    if (s.includes("\r\n")) {
      const rawMap = positionMapper(s);
      let n = 0;
      for (let i2 = s.indexOf("\r\n"); i2 !== -1; i2 = s.indexOf("\r\n", i2 + 2)) n++;
      const dropped = new Uint32Array(n);
      n = 0;
      for (let i2 = s.indexOf("\r\n"); i2 !== -1; i2 = s.indexOf("\r\n", i2 + 2)) dropped[n++] = i2;
      const droppedBefore = (u) => {
        let lo = 0, hi = dropped.length;
        while (lo < hi) {
          const mid = lo + hi >> 1;
          if (dropped[mid] < u) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      mappers.push((cp) => {
        if (!Number.isInteger(cp) || cp < 0 || cp > rawMap.codePointLength) return null;
        const u = rawMap.toUtf16(cp);
        return u - droppedBefore(u);
      });
    }
    return { text, mappers };
  }
  function mapRange(map, start, end, length) {
    const endCp = END_EXCLUSIVE ? end : end + 1;
    const lo = Math.min(start, endCp), hi = Math.max(start, endCp);
    const s = map(lo);
    if (s == null) return null;
    const e = map(hi);
    return e == null ? { s, e: length, clamped: true } : { s, e, clamped: false };
  }
  var WORD = /[\p{L}\p{N}]/u;
  var splitsWord = (text, i2) => i2 > 0 && i2 < text.length && WORD.test(text[i2 - 1]) && WORD.test(text[i2]);
  function boundaryScore(text, ranges) {
    let score = 0;
    for (const r of ranges) {
      if (!r) {
        score -= 2;
        continue;
      }
      if (r.clamped) score -= 1;
      if (!splitsWord(text, r.s)) score++;
      if (!splitsWord(text, r.e)) score++;
    }
    return score;
  }
  function validateRender(text, r) {
    if (!isObj(r)) return null;
    const int = Number.isInteger;
    const len = text.length;
    const ms = (v) => int(v) && v >= 0 ? v : null;
    if (r.kind === "plain") return { v: 1, kind: "plain" };
    if (r.kind === "transcript") {
      const cues = [];
      let prev = 0;
      for (const c of arr2(r.cues)) {
        if (!isObj(c) || ![c.start, c.speakerStart, c.textStart, c.end].every(int)) return null;
        if (!(prev <= c.start && c.start <= c.speakerStart && c.speakerStart <= c.textStart && c.textStart <= c.end && c.end <= len)) return null;
        prev = c.end;
        cues.push({ start: c.start, speakerStart: c.speakerStart, textStart: c.textStart, end: c.end, startMs: ms(c.startMs), endMs: ms(c.endMs), speaker: typeof c.speaker === "string" ? c.speaker : null });
      }
      return cues.length ? { v: 1, kind: "transcript", cues } : null;
    }
    if (r.kind === "pdf") {
      const pages = [];
      let prev = 0;
      for (const p of arr2(r.pages)) {
        if (!isObj(p) || ![p.start, p.end].every(int) || !(prev <= p.start && p.start <= p.end && p.end <= len)) return null;
        prev = p.end;
        pages.push({ pageNum: int(p.pageNum) ? p.pageNum : pages.length + 1, start: p.start, end: p.end });
      }
      return pages.length ? { v: 1, kind: "pdf", pages } : null;
    }
    if (r.kind === "html") {
      if (typeof r.html !== "string" || htmlTextContent(r.html) !== text) return null;
      return { v: 1, kind: "html", html: r.html };
    }
    return null;
  }
  function rangeAt(ranges, offset) {
    let lo = 0, hi = ranges.length - 1, found = -1;
    while (lo <= hi) {
      const mid = lo + hi >> 1;
      if (ranges[mid].start <= offset) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found >= 0 && offset <= ranges[found].end ? found : -1;
  }
  function locatePassage(render, s, e) {
    if (render?.kind === "transcript") {
      const i2 = rangeAt(render.cues, s), j = rangeAt(render.cues, Math.max(s, e - 1));
      return {
        start: i2 >= 0 ? { cueIndex: i2 } : {},
        end: j >= 0 ? { cueIndex: j } : {},
        speaker: i2 >= 0 ? render.cues[i2].speaker || null : null
      };
    }
    if (render?.kind === "pdf") {
      const p = rangeAt(render.pages, s);
      return { start: p >= 0 ? { page: render.pages[p].pageNum } : {}, end: {}, speaker: null };
    }
    return { start: {}, end: {}, speaker: null };
  }
  function setOwn(obj, key, value) {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  }
  function readJson(text) {
    if (typeof text !== "string") return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  function refiToKoali(pkg, opts = {}) {
    const model = pkg?.model || {};
    const now = opts.now || (/* @__PURE__ */ new Date()).toISOString();
    const userId = opts.userId || null;
    const htmlToText = opts.htmlToText || ((h) => String(h ?? "").replace(/<[^>]*>/g, ""));
    const sanitizeHtml = opts.sanitizeHtml || ((h) => String(h ?? ""));
    const plainToHtml = opts.plainToHtml || ((t2) => String(t2 ?? "").split("\n").map((l) => `<p>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") || "<br>"}</p>`).join(""));
    const readText2 = (ref) => {
      if (!ref) return null;
      let r = pkg.readText?.(ref) || null;
      if (!r && !/^internal:\/\//i.test(ref)) {
        const base = String(ref).split(/[\\/]/).pop();
        if (base) r = pkg.readText?.(`internal://${base}`) || null;
      }
      return r;
    };
    const extras = (() => {
      const e = readJson(pkg.readKoali?.(EXTRAS_PATH));
      return isObj(e) && e.format === "koali-extras" ? e : null;
    })();
    const extraFor = (section, guid) => extras && isObj(extras[section]) && isObj(extras[section][guid]) ? extras[section][guid] : null;
    const notices = [];
    const missing = (message) => notices.push({ level: "missing", message });
    const check = (message) => notices.push({ level: "check", message });
    const note = (message) => notices.push({ level: "info", message });
    const tally = {
      pictures: [],
      mediaNoTranscript: [],
      transcriptsOf: [],
      mediaCodings: 0,
      pdfNoText: [],
      noText: [],
      lossy: [],
      pdfAreas: 0,
      outside: 0,
      empty: 0,
      clamped: 0,
      unknownCode: 0,
      duplicateCodings: 0,
      crowdedNotes: 0,
      uncodedNotes: 0,
      memos: 0,
      codedNotes: 0,
      otherLinks: 0,
      noteMembers: 0,
      caseNoDocs: 0,
      caseGroupAttrs: 0,
      caseByName: [],
      caseRefs: 0,
      notCodable: 0,
      missingSync: 0,
      unknownVariables: 0,
      crlfReread: [],
      crlfGuessed: [],
      splitWords: []
    };
    const users = [];
    const userSeen = /* @__PURE__ */ new Set();
    for (const u of arr2(model.users)) {
      if (!u?.guid || userSeen.has(u.guid)) continue;
      userSeen.add(u.guid);
      const color2 = safeColor(extraFor("users", u.guid)?.color, null);
      users.push({ id: u.guid, name: cleanName(u.name, "Coder"), ...color2 ? { color: color2 } : {} });
    }
    const noteIds = idRegistry("note");
    const noteModels = arr2(model.notes).filter(isObj);
    const noteIdByGuid = /* @__PURE__ */ new Map();
    const noteIdOf = /* @__PURE__ */ new Map();
    for (const n of noteModels) {
      const id = noteIds.claim(n.guid);
      noteIdOf.set(n, id);
      if (n.guid && !noteIdByGuid.has(n.guid)) noteIdByGuid.set(n.guid, id);
    }
    const noteTargets = /* @__PURE__ */ new Map();
    let danglingNoteRefs = 0;
    const targetNote = (guid, linkedTo) => {
      const id = noteIdByGuid.get(guid);
      if (!id) {
        danglingNoteRefs++;
        return null;
      }
      if (!noteTargets.has(id)) noteTargets.set(id, linkedTo);
      return id;
    };
    const codeIds = idRegistry("code");
    const codes = [];
    const codeIdByGuid = /* @__PURE__ */ new Map();
    const codeNoteRefs = [];
    const stack = arr2(model.codes).slice().reverse().map((c) => ({ c, parentId: null }));
    while (stack.length) {
      const { c, parentId } = stack.pop();
      if (!isObj(c)) continue;
      const id = codeIds.claim(c.guid);
      if (c.guid && !codeIdByGuid.has(c.guid)) codeIdByGuid.set(c.guid, id);
      if (c.isCodable === false) tally.notCodable++;
      codes.push({
        id,
        name: cleanName(c.name, "Unnamed code"),
        description: typeof c.description === "string" ? c.description : "",
        color: safeColor(c.color, null) || nextColor(codes),
        parentId,
        created: now,
        createdBy: userId,
        modified: now,
        modifiedBy: userId,
        children: [],
        deleted: false
      });
      codeNoteRefs.push([id, arr2(c.noteGuids)]);
      for (const ch of arr2(c.children).slice().reverse()) stack.push({ c: ch, parentId: id });
    }
    const codeById = new Map(codes.map((c) => [c.id, c]));
    for (const c of codes) if (c.parentId) codeById.get(c.parentId)?.children.push(c.id);
    const variableName = new Map(arr2(model.variables).filter((v) => v?.guid).map((v) => [v.guid, cleanName(v.name, "Variable")]));
    const sourceIds = idRegistry("source");
    const segmentIds = idRegistry("segment");
    const sources = [];
    const codings = {};
    const sourceIdsByGuid = /* @__PURE__ */ new Map();
    const addSourceGuid = (guid, id) => {
      if (!guid) return;
      if (!sourceIdsByGuid.has(guid)) sourceIdsByGuid.set(guid, []);
      sourceIdsByGuid.get(guid).push(id);
    };
    function addDocument2({ args, prepared, readings, diff }) {
      const { guid, renderGuid, name, lossy, selections, wholeCodings, noteGuids, variableValues, description, type, original, created, createdBy } = args;
      const id = sourceIds.claim(guid);
      const text = prepared.text;
      if (lossy) tally.lossy.push(name);
      let ranges;
      if (!readings) {
        ranges = selections.map((sel) => mapRange(prepared.mappers[0], sel.start, sel.end, text.length));
      } else {
        const clear = Math.abs(diff) >= 4;
        const choice = clear ? diff > 0 ? 1 : 0 : projectReading;
        ranges = readings[choice];
        const differs = readings[0].some((r, i2) => r?.s !== readings[1][i2]?.s || r?.e !== readings[1][i2]?.e);
        if (differs && choice === 1) tally.crlfReread.push(name);
        if (differs && !clear) tally.crlfGuessed.push(name);
      }
      let render = validateRender(text, readJson(pkg.readKoali?.(renderPath(renderGuid || guid))));
      if (!render || render.kind === "plain") render = detectTranscript(text) || render;
      const docType = KNOWN_TYPES.has(type) ? type : render?.kind === "transcript" ? IMPORTED_TRANSCRIPT_TYPE : type || "text";
      const segments = [];
      const attachNoteToPassage = (noteGuid, candidates) => {
        if (!noteIdByGuid.has(noteGuid)) {
          danglingNoteRefs++;
          return;
        }
        const free = candidates.find((s) => !s.noteId);
        if (!free) {
          if (candidates.length) tally.crowdedNotes++;
          else tally.uncodedNotes++;
          targetNote(noteGuid, { type: "source", id });
          return;
        }
        const noteId = targetNote(noteGuid, { type: "segment", id: free.id, sourceId: id });
        if (noteId && noteTargets.get(noteId)?.id === free.id) free.noteId = noteId;
      };
      const memoFor = (sel, index, candidates) => {
        if (typeof sel.description !== "string" || !sel.description.trim()) return;
        tally.memos++;
        const memoGuid = uuidv5(`refi-import-memo:${id}:${index}:${sel.guid || ""}`);
        const memo = { guid: memoGuid, name: "Coding memo", plainTextContent: sel.description, creatingUser: sel.creatingUser, creationDateTime: sel.creationDateTime };
        const memoId = noteIds.claim(memoGuid);
        noteIdOf.set(memo, memoId);
        noteIdByGuid.set(memoGuid, memoId);
        memoNotes.push(memo);
        attachNoteToPassage(memoGuid, candidates);
      };
      const makeSegments = (sel, s, e, list3, unused = []) => {
        const loc = locatePassage(render, s, e);
        const out = [];
        const codesHere = /* @__PURE__ */ new Set();
        for (const c of arr2(list3)) {
          const codeId = codeIdByGuid.get(c?.codeGuid);
          if (!codeId) {
            tally.unknownCode++;
            unused.push(c);
            continue;
          }
          if (codesHere.has(codeId)) {
            tally.duplicateCodings++;
            unused.push(c);
            continue;
          }
          codesHere.add(codeId);
          const seg = {
            id: segmentIds.claim(c.guid),
            codeId,
            start: { offset: s, ...loc.start },
            end: { offset: e, ...loc.end },
            text: text.slice(s, e),
            speaker: loc.speaker,
            created: importDate(c.creationDateTime) || importDate(sel?.creationDateTime) || now,
            createdBy: c.creatingUser || sel?.creatingUser || null,
            noteId: null,
            selectionId: sel?.guid || null
          };
          out.push({ seg, coding: c });
        }
        return out;
      };
      selections.forEach((sel, i2) => {
        const r = ranges[i2];
        if (!r || r.s >= r.e) {
          if (!r) tally.outside++;
          else tally.empty++;
          for (const c of arr2(sel.codings)) for (const g of arr2(c?.noteGuids)) attachNoteToPassage(g, []);
          for (const g of arr2(sel.noteGuids)) attachNoteToPassage(g, []);
          memoFor(sel, i2, []);
          return;
        }
        if (r.clamped) tally.clamped++;
        const unused = [];
        const made = makeSegments(sel, r.s, r.e, sel.codings, unused);
        segments.push(...made.map((m) => m.seg));
        const segs = made.map((m) => m.seg);
        for (const { seg, coding } of made) for (const g of arr2(coding.noteGuids)) attachNoteToPassage(g, [seg, ...segs.filter((x3) => x3 !== seg)]);
        for (const c of unused) for (const g of arr2(c?.noteGuids)) attachNoteToPassage(g, segs);
        for (const g of arr2(sel.noteGuids)) attachNoteToPassage(g, segs);
        memoFor(sel, i2, segs);
      });
      if (arr2(wholeCodings).length && text.length) {
        const unused = [];
        const made = makeSegments(null, 0, text.length, wholeCodings, unused);
        segments.push(...made.map((m) => m.seg));
        for (const { seg, coding } of made) for (const g of arr2(coding.noteGuids)) attachNoteToPassage(g, [seg]);
        for (const c of unused) for (const g of arr2(c?.noteGuids)) attachNoteToPassage(g, []);
      }
      for (const g of arr2(noteGuids)) targetNote(g, { type: "source", id });
      if (segments.length >= 5) {
        const split = segments.reduce((n, sg) => n + splitsWord(text, sg.start.offset) + splitsWord(text, sg.end.offset), 0);
        if (split / (2 * segments.length) > 0.2) tally.splitWords.push(name);
      }
      const attributes = {};
      for (const vv of arr2(variableValues)) {
        const n = variableName.get(vv?.variableGuid);
        if (!n) {
          tally.unknownVariables++;
          continue;
        }
        setOwn(attributes, n, String(vv.value ?? ""));
      }
      const files = { textFile: `${id}.txt` };
      if (render) files.renderFile = `${id}.render.json`;
      let originalOut = null;
      if (original?.bytes?.length) {
        const ext = (String(original.ref || "").match(ORIGINAL_EXT)?.[1] || "bin").toLowerCase();
        files.originalFile = `${id}.original.${ext}`;
        originalOut = { file: files.originalFile, bytes: original.bytes };
      }
      const speakers = arr2(extraFor("sources", guid)?.speakers).filter((s) => typeof s === "string");
      const entry = {
        id,
        filename: files.textFile,
        originalName: cleanName(extraFor("sources", guid)?.originalName, name),
        title: name,
        type: docType,
        imported: now,
        importedBy: userId,
        created: importDate(created) || null,
        createdBy: createdBy || null,
        size: new TextEncoder().encode(text).length,
        pageCount: render?.kind === "pdf" ? render.pages.length : null,
        duration: null,
        speakers: speakers.length ? speakers : render?.kind === "transcript" ? [...new Set(render.cues.map((c) => c.speaker).filter(Boolean))] : [],
        attributes,
        description: typeof description === "string" ? description : "",
        textModel: "canonical",
        ...files
      };
      sources.push({ entry, text, render, original: originalOut });
      codings[id] = { sourceId: id, version: 1, modified: now, segments };
      return id;
    }
    const memoNotes = [];
    const jobs = [];
    for (const src of arr2(model.sources)) {
      if (!isObj(src)) continue;
      const name = cleanName(src.name, "Untitled document");
      if (src.type === "picture") {
        tally.pictures.push(name);
        continue;
      }
      if (src.type === "audio" || src.type === "video") {
        tally.mediaCodings += arr2(src.codings).length + (Number(src.mediaSelectionCodings) || 0);
        const transcripts = arr2(src.transcripts);
        if (!transcripts.length) {
          tally.mediaNoTranscript.push(name);
          continue;
        }
        let added = 0;
        transcripts.forEach((t2, ti) => {
          const read2 = t2.plainTextContent != null ? { text: t2.plainTextContent, lossy: false } : readText2(t2.plainTextPath);
          if (!read2) {
            tally.noText.push(cleanName(t2.name, `${name} (transcript)`));
            return;
          }
          const sync = new Map(arr2(t2.syncPoints).filter((p) => p?.guid && Number.isInteger(p.position)).map((p) => [p.guid, p.position]));
          const selections = [];
          for (const ts of arr2(t2.transcriptSelections)) {
            const a = sync.get(ts.fromSyncPoint), b = sync.get(ts.toSyncPoint);
            if (a == null || b == null) {
              tally.missingSync++;
              continue;
            }
            selections.push({ ...ts, start: a, end: END_EXCLUSIVE ? b : b - 1 });
          }
          jobs.push({ srcGuid: src.guid, args: {
            guid: t2.guid || uuidv5(`refi-import-transcript:${src.guid}:${ti}`),
            renderGuid: src.guid,
            name: cleanName(t2.name, transcripts.length > 1 ? `${name} (transcript ${ti + 1})` : `${name} (transcript)`),
            raw: read2.text,
            lossy: read2.lossy,
            selections,
            wholeCodings: [],
            noteGuids: [...arr2(src.noteGuids), ...arr2(t2.noteGuids)],
            variableValues: src.variableValues,
            description: src.description,
            type: IMPORTED_TRANSCRIPT_TYPE,
            created: t2.creationDateTime || src.creationDateTime,
            createdBy: t2.creatingUser || src.creatingUser
          } });
          added++;
        });
        if (added) tally.transcriptsOf.push(name);
        continue;
      }
      const isPdf = src.type === "pdf";
      const textNode = isPdf ? src.representation : src;
      if (isPdf) tally.pdfAreas += arr2(src.pdfSelections).length;
      if (!textNode) {
        tally.pdfNoText.push(name);
        continue;
      }
      const read = textNode.plainTextContent != null ? { text: textNode.plainTextContent, lossy: false } : readText2(textNode.plainTextPath);
      if (!read) {
        tally.noText.push(name);
        continue;
      }
      const originalRef = isPdf ? src.path : src.richTextPath;
      const originalBytes = originalRef ? pkg.readBytes?.(originalRef) : null;
      const hinted = extraFor("sources", src.guid)?.type;
      const type = KNOWN_TYPES.has(hinted) ? hinted : isPdf ? "pdf" : /\.docx$/i.test(originalRef || "") ? "docx" : "text";
      jobs.push({ srcGuid: src.guid, args: {
        guid: src.guid,
        name,
        raw: read.text,
        lossy: read.lossy,
        selections: arr2(textNode.selections),
        wholeCodings: [...arr2(src.codings), ...isPdf ? arr2(textNode.codings) : []],
        noteGuids: [...arr2(src.noteGuids), ...isPdf ? arr2(textNode.noteGuids) : []],
        variableValues: src.variableValues,
        description: src.description,
        type,
        original: originalBytes ? { ref: originalRef, bytes: originalBytes } : null,
        created: src.creationDateTime,
        createdBy: src.creatingUser
      } });
    }
    let pooled = 0;
    for (const job of jobs) {
      job.prepared = prepareImportedText(job.args.raw);
      job.args.raw = null;
      if (job.prepared.mappers.length < 2) continue;
      const len = job.prepared.text.length;
      job.readings = job.prepared.mappers.map((m) => job.args.selections.map((sel) => mapRange(m, sel.start, sel.end, len)));
      job.diff = boundaryScore(job.prepared.text, job.readings[1]) - boundaryScore(job.prepared.text, job.readings[0]);
      pooled += job.diff;
    }
    const projectReading = pooled > 0 ? 1 : pooled < 0 ? 0 : /nvivo.*windows/i.test(String(model.origin || "")) ? 1 : 0;
    for (const job of jobs) {
      const id = addDocument2(job);
      addSourceGuid(job.srcGuid, id);
    }
    for (const [codeId, guids] of codeNoteRefs) for (const g of guids) targetNote(g, { type: "code", id: codeId });
    const sourceGuidsByName = /* @__PURE__ */ new Map();
    for (const src of arr2(model.sources)) {
      if (!src?.guid) continue;
      const k = cleanName(src.name, "").toLowerCase();
      if (!sourceGuidsByName.has(k)) sourceGuidsByName.set(k, []);
      sourceGuidsByName.get(k).push(src.guid);
    }
    const groups = [];
    const groupIds = idRegistry("group");
    for (const c of arr2(model.cases)) {
      if (!isObj(c)) continue;
      let docs = [...new Set(arr2(c.sourceGuids).flatMap((g) => sourceIdsByGuid.get(g) || []))];
      if (arr2(c.codeGuids).length || arr2(c.selectionGuids).length) tally.caseRefs++;
      if (!docs.length && arr2(c.variableValues).length) {
        const same3 = sourceGuidsByName.get(cleanName(c.name, "").toLowerCase()) || [];
        const byName = same3.length === 1 ? sourceIdsByGuid.get(same3[0]) || [] : [];
        if (byName.length === 1) {
          docs = byName;
          tally.caseByName.push(cleanName(c.name, "Case"));
        }
      }
      if (docs.length === 1) {
        const entry = sources.find((s) => s.entry.id === docs[0]).entry;
        for (const vv of arr2(c.variableValues)) {
          const n = variableName.get(vv?.variableGuid);
          if (!n) {
            tally.unknownVariables++;
            continue;
          }
          if (!Object.hasOwn(entry.attributes, n)) setOwn(entry.attributes, n, String(vv.value ?? ""));
        }
      } else if (docs.length > 1) {
        groups.push({ id: groupIds.claim(c.guid), name: cleanName(c.name, "Case"), sourceIds: docs });
        if (arr2(c.variableValues).length) tally.caseGroupAttrs++;
      } else {
        tally.caseNoDocs++;
      }
    }
    const notesOut = [];
    const noteById = /* @__PURE__ */ new Map();
    for (const n of [...noteModels, ...memoNotes]) {
      const id = noteIdOf.get(n);
      const plain = n.plainTextContent != null ? n.plainTextContent : readText2(n.plainTextPath)?.text ?? "";
      const ex = n.guid ? extraFor("notes", n.guid) : null;
      let content = plainToHtml(plain);
      if (ex && typeof ex.html === "string" && ex.html.trim()) {
        const clean = sanitizeHtml(ex.html);
        if (squash(htmlToText(clean)) === squash(plain)) content = clean;
      }
      if (arr2(n.selections).length || arr2(n.codings).length) tally.codedNotes++;
      const created = importDate(n.creationDateTime) || now;
      const note2 = {
        id,
        type: NOTE_TYPES.has(ex?.type) ? ex.type : "analytic",
        title: cleanName(n.name, "Untitled note"),
        content,
        linkedTo: noteTargets.get(id) || null,
        created,
        createdBy: n.creatingUser || userId,
        modified: importDate(n.modifiedDateTime) || created,
        modifiedBy: n.modifyingUser || n.creatingUser || userId,
        tags: arr2(ex?.tags).filter((t2) => typeof t2 === "string"),
        linkedNotes: []
      };
      notesOut.push(note2);
      noteById.set(id, note2);
    }
    for (const l of arr2(model.links)) {
      const a = noteIdByGuid.get(l?.originGUID), b = noteIdByGuid.get(l?.targetGUID);
      if (!a || !b || a === b) {
        tally.otherLinks++;
        continue;
      }
      const link2 = (from, to) => {
        const n = noteById.get(from);
        if (n && !n.linkedNotes.includes(to)) n.linkedNotes.push(to);
      };
      link2(a, b);
      if (l.direction !== "OneWay") link2(b, a);
    }
    const themes = [];
    const themeIds = idRegistry("theme");
    const themeIdBySet = /* @__PURE__ */ new Map();
    for (const s of arr2(model.sets)) {
      if (!isObj(s)) continue;
      const memberCodes = [...new Set(arr2(s.memberCodes).map((g) => codeIdByGuid.get(g)).filter(Boolean))];
      const memberSources = [...new Set(arr2(s.memberSources).flatMap((g) => sourceIdsByGuid.get(g) || []))];
      tally.noteMembers += arr2(s.memberNotes).length;
      const ex = extraFor("sets", s.guid);
      const name = cleanName(s.name, "Set");
      const wantsTheme = memberCodes.length || !memberSources.length && ex?.kind !== "group";
      const wantsGroup = memberSources.length || !memberCodes.length && ex?.kind === "group";
      if (wantsTheme) {
        const id = themeIds.claim(s.guid);
        if (s.guid) themeIdBySet.set(s.guid, id);
        themes.push({
          id,
          name,
          description: typeof s.description === "string" ? s.description : "",
          color: safeColor(ex?.color, null) || nextThemeColor(themes),
          codeIds: memberCodes,
          created: now,
          createdBy: userId,
          modified: now,
          modifiedBy: userId,
          noteId: null,
          deleted: false
        });
      }
      if (wantsGroup) groups.push({ id: groupIds.claim(wantsTheme ? uuidv5(`refi-import-group:${s.guid}`) : s.guid), name, sourceIds: memberSources });
    }
    for (const t2 of themes) {
      const guid = [...themeIdBySet].find(([, id]) => id === t2.id)?.[0];
      const parentGuid = guid ? extraFor("sets", guid)?.parent : null;
      const parentId = typeof parentGuid === "string" ? themeIdBySet.get(parentGuid) : null;
      if (parentId && parentId !== t2.id) t2.parentId = parentId;
    }
    const themeById = new Map(themes.map((t2) => [t2.id, t2]));
    const done2 = /* @__PURE__ */ new Set();
    for (const t2 of themes) {
      const path = [];
      const onPath = /* @__PURE__ */ new Set();
      let cur = t2;
      while (cur && !done2.has(cur.id)) {
        if (onPath.has(cur.id)) {
          delete path[path.length - 1].parentId;
          break;
        }
        onPath.add(cur.id);
        path.push(cur);
        cur = cur.parentId ? themeById.get(cur.parentId) : null;
      }
      for (const x3 of path) done2.add(x3.id);
    }
    attachMapPositions({ themes, codes, themeIdBySet, codeIdByGuid, extraFor, mapCodes: isObj(extras?.map) && isObj(extras.map.codes) ? extras.map.codes : {} });
    const queries = arr2(extras?.queries).filter((q3) => isObj(q3) && typeof q3.id === "string" && typeof q3.name === "string");
    const exProject = isObj(extras?.project) ? extras.project : {};
    const members = arr2(exProject.members).filter((m) => isObj(m) && typeof m.userId === "string" && typeof m.role === "string");
    const project = {
      koaliVersion: "1.0",
      projectId: opts.projectId || uuidv5(`refi-import-project:${now}:${model.name}`),
      name: cleanName(model.name, "Imported project"),
      description: typeof model.description === "string" ? model.description : "",
      created: importDate(model.creationDateTime) || now,
      modified: now,
      creators: userId ? [userId] : [],
      settings: { defaultLanguage: "en", timestampFormat: "ISO8601", ...isObj(exProject.settings) ? exProject.settings : {} },
      ...members.length ? { members } : {},
      users,
      importedFrom: { origin: typeof model.origin === "string" ? model.origin : null, date: now }
    };
    const segmentCount = Object.values(codings).reduce((n, c) => n + c.segments.length, 0);
    const t = tally;
    const isAre = (n) => n === 1 ? "is" : "are";
    const wasWere = (n) => n === 1 ? "was" : "were";
    const itsDoc = (n) => n === 1 ? "its document" : "their documents";
    const names = (list3) => `: ${nameList(list3)}`;
    if (t.noText.length) missing(`${plural2(t.noText.length, "document", "documents")} whose text isn’t in the file${names(t.noText)}`);
    if (t.pdfNoText.length) missing(`${plural2(t.pdfNoText.length, "PDF", "PDFs")} with no text version${names(t.pdfNoText)}`);
    if (t.pictures.length) missing(`${plural2(t.pictures.length, "picture", "pictures")}${names(t.pictures)}`);
    if (t.transcriptsOf.length) missing(`${plural2(t.transcriptsOf.length, "audio or video recording", "audio or video recordings")}${names(t.transcriptsOf)} (${t.transcriptsOf.length === 1 ? "its transcript is" : "their transcripts are"} imported as ${t.transcriptsOf.length === 1 ? "a document" : "documents"})`);
    if (t.mediaNoTranscript.length) missing(`${plural2(t.mediaNoTranscript.length, "recording", "recordings")} with no transcript${names(t.mediaNoTranscript)}`);
    if (t.mediaCodings) missing(`${plural2(t.mediaCodings, "code", "codes")} applied to recordings rather than transcripts`);
    if (t.pdfAreas) missing(`${plural2(t.pdfAreas, "coded area", "coded areas")} drawn on PDF pages`);
    if (t.outside) missing(`${plural2(t.outside, "coded passage", "coded passages")} pointing outside ${itsDoc(t.outside)}`);
    if (t.missingSync) missing(`${plural2(t.missingSync, "coded passage", "coded passages")} in transcripts with missing timestamps`);
    if (t.empty) missing(`${plural2(t.empty, "empty coded passage", "empty coded passages")}`);
    if (t.unknownCode) missing(`${plural2(t.unknownCode, "coding", "codings")} using a code that isn’t in the codebook`);
    if (t.codedNotes) missing(`Codes inside ${plural2(t.codedNotes, "note", "notes")} (the ${t.codedNotes === 1 ? "note is" : "notes are"} imported)`);
    if (t.otherLinks) missing(`${plural2(t.otherLinks, "link", "links")} between codes, documents or passages`);
    if (t.noteMembers) missing(`${plural2(t.noteMembers, "note", "notes")} in sets`);
    if (t.caseNoDocs) missing(`${plural2(t.caseNoDocs, "case", "cases")} not linked to any document`);
    if (t.caseGroupAttrs) missing(`Attributes of ${plural2(t.caseGroupAttrs, "case", "cases")} made of several documents (now document ${t.caseGroupAttrs === 1 ? "group" : "groups"})`);
    if (t.caseRefs) missing(`Links from ${plural2(t.caseRefs, "case", "cases")} to codes or passages`);
    if (t.unknownVariables) missing(`${plural2(t.unknownVariables, "attribute value", "attribute values")} for variables the file doesn’t define`);
    const otherGraphs = Number(model.graphCount || 0) - (isObj(extras?.map) && typeof extras.map.graph === "string" ? 1 : 0);
    if (otherGraphs > 0) missing(`${plural2(otherGraphs, "diagram", "diagrams")}`);
    if (t.caseByName.length) check(`${plural2(t.caseByName.length, "case", "cases")} with no linked document ${wasWere(t.caseByName.length)} matched to the document of the same name${names(t.caseByName)}`);
    if (t.splitWords.length) check(`Many coded passages start or end mid-word in${names(t.splitWords)}. The other tool may have counted positions differently there.`);
    if (t.crlfGuessed.length) check(`Too few coded passages for Koali to be sure how line breaks were counted in${names(t.crlfGuessed)}`);
    if (t.lossy.length) check(`Some characters couldn’t be read (shown as �) in${names(t.lossy)}, so nearby passages may be slightly out of place`);
    if (t.memos) note(`${plural2(t.memos, "coding memo", "coding memos")} became ${t.memos === 1 ? "a note" : "notes"}`);
    if (t.uncodedNotes) note(`${plural2(t.uncodedNotes, "note", "notes")} about uncoded text ${isAre(t.uncodedNotes)} attached to ${itsDoc(t.uncodedNotes)}`);
    if (t.crowdedNotes) note(`${plural2(t.crowdedNotes, "note", "notes")} on passages that already had one ${isAre(t.crowdedNotes)} attached to ${itsDoc(t.crowdedNotes)} (Koali shows one note per passage)`);
    if (t.clamped) note(`${plural2(t.clamped, "coded passage", "coded passages")} ran past the end of ${itsDoc(t.clamped)} and ${wasWere(t.clamped)} shortened`);
    if (t.duplicateCodings) note(`${plural2(t.duplicateCodings, "passage", "passages")} coded twice with the same code ${isAre(t.duplicateCodings)} kept once`);
    if (t.notCodable) note(`${plural2(t.notCodable, "heading code", "heading codes")} (not for coding) ${t.notCodable === 1 ? "is an ordinary code" : "are ordinary codes"} in Koali`);
    if (danglingNoteRefs) note(`${plural2(danglingNoteRefs, "reference", "references")} to notes missing from the file ${wasWere(danglingNoteRefs)} ignored`);
    const clashes = codeIds.clashes + sourceIds.clashes + segmentIds.clashes + noteIds.clashes + themeIds.clashes + groupIds.clashes;
    if (clashes) note(`${plural2(clashes, "item", "items")} that shared an ID ${wasWere(clashes)} given ${clashes === 1 ? "a new one" : "new ones"}`);
    return {
      project,
      codebook: { version: 1, modified: now, modifiedBy: userId, codes },
      sources,
      codings,
      notes: { manifest: notesOut.map((n) => ({ id: n.id })), items: Object.fromEntries(notesOut.map((n) => [n.id, n])) },
      themes: { version: 1, themes },
      groups,
      queries: { saved: queries },
      report: {
        counts: { documents: sources.length, codes: codes.length, segments: segmentCount, notes: notesOut.length, themes: themes.length, groups: groups.length },
        notices
      }
    };
  }
  function attachMapPositions({ themes, codes, themeIdBySet, codeIdByGuid, extraFor, mapCodes }) {
    const abs = (p) => isObj(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e6 && Math.abs(p.y) <= 1e6 ? { x: Math.round(p.x), y: Math.round(p.y) } : null;
    const themePos = /* @__PURE__ */ new Map();
    for (const [guid, id] of themeIdBySet) {
      const p = abs(extraFor("sets", guid)?.pos);
      if (p) themePos.set(id, p);
    }
    const parentOf = new Map(themes.map((t) => [t.id, t.parentId || null]));
    const themesOf = /* @__PURE__ */ new Map();
    for (const t of themes) for (const c of t.codeIds) {
      if (!themesOf.has(c)) themesOf.set(c, []);
      themesOf.get(c).push(t.id);
    }
    const ctx = { themePos, parentOf, themesOf };
    for (const t of themes) {
      const p = themePos.get(t.id);
      if (!p || t.parentId && !themePos.has(t.parentId)) continue;
      t.pos = storedPos("theme", t.id, p, ctx);
    }
    const codeById = new Map(codes.map((c) => [c.id, c]));
    for (const [guid, raw] of Object.entries(mapCodes)) {
      const c = codeById.get(codeIdByGuid.get(guid));
      const p = abs(raw);
      if (!c || !p) continue;
      const ts = themesOf.get(c.id) || [];
      if (ts.some((id) => !themePos.has(id))) continue;
      c.pos = storedPos("code", c.id, p, ctx);
    }
  }
  function mergeImportedCodebook({ codes = [], themes = [] }, book, { userId = null, now = (/* @__PURE__ */ new Date()).toISOString() } = {}) {
    const notices = [];
    const out = codes.map((c) => ({ ...c, children: arr2(c.children).slice() }));
    const live = out.filter((c) => !c.deleted && !c.mergedInto);
    const liveById = new Map(live.map((c) => [c.id, c]));
    const allIds = new Set(out.map((c) => c.id));
    const key = (name) => cleanName(name, "").toLowerCase();
    const pathOf = /* @__PURE__ */ new Map();
    for (const c of live) {
      const parts = [];
      const seen = /* @__PURE__ */ new Set();
      for (let cur = c; cur && !seen.has(cur.id); cur = liveById.get(cur.parentId)) {
        seen.add(cur.id);
        parts.unshift(key(cur.name));
      }
      const p = parts.join("\0");
      if (!pathOf.has(p)) pathOf.set(p, c.id);
    }
    let added = 0, matched = 0, notCodable = 0;
    const addedNow = /* @__PURE__ */ new Set();
    const resolved = /* @__PURE__ */ new Map();
    const stack = arr2(book?.codes).slice().reverse().map((c) => ({ c, parentId: null, parentPath: null }));
    while (stack.length) {
      const { c, parentId, parentPath } = stack.pop();
      if (!isObj(c)) continue;
      const name = cleanName(c.name, "Unnamed code");
      const path = parentPath == null ? key(name) : `${parentPath}\0${key(name)}`;
      let id = (c.guid && liveById.has(c.guid) ? c.guid : null) || pathOf.get(path) || null;
      if (id) {
        if (!addedNow.has(id)) matched++;
      } else {
        id = c.guid && !allIds.has(c.guid) ? c.guid : uuidv5(`refi-import-code:${c.guid || path}`);
        while (allIds.has(id)) id = uuidv5(`refi-import-code:${id}`);
        allIds.add(id);
        const code = {
          id,
          name,
          description: typeof c.description === "string" ? c.description : "",
          color: safeColor(c.color, null) || nextColor([...liveById.values()]),
          parentId,
          created: now,
          createdBy: userId,
          modified: now,
          modifiedBy: userId,
          children: [],
          deleted: false
        };
        out.push(code);
        addedNow.add(id);
        liveById.set(id, code);
        pathOf.set(path, id);
        if (parentId) liveById.get(parentId)?.children.push(id);
        added++;
        if (c.isCodable === false) notCodable++;
      }
      if (c.guid && !resolved.has(c.guid)) resolved.set(c.guid, id);
      const childPath = pathOf.get(path) === id ? path : (() => {
        const parts = [];
        const seen = /* @__PURE__ */ new Set();
        for (let cur = liveById.get(id); cur && !seen.has(cur.id); cur = liveById.get(cur.parentId)) {
          seen.add(cur.id);
          parts.unshift(key(cur.name));
        }
        return parts.join("\0");
      })();
      for (const ch of arr2(c.children).slice().reverse()) stack.push({ c: ch, parentId: id, parentPath: childPath });
    }
    const themesOut = themes.map((t) => ({ ...t, codeIds: arr2(t.codeIds).slice() }));
    const liveThemes = themesOut.filter((t) => !t.deleted);
    let themesAdded = 0, themesUpdated = 0;
    const themeIdsTaken = new Set(themesOut.map((t) => t.id));
    for (const s of arr2(book?.sets)) {
      if (!isObj(s)) continue;
      const members = [...new Set(arr2(s.memberCodes).map((g) => resolved.get(g)).filter(Boolean))];
      if (!members.length) continue;
      const existing = liveThemes.find((t) => t.id === s.guid) || liveThemes.find((t) => key(t.name) === key(s.name));
      if (existing) {
        const missing = members.filter((m) => !existing.codeIds.includes(m));
        if (missing.length) {
          existing.codeIds.push(...missing);
          existing.modified = now;
          existing.modifiedBy = userId;
          themesUpdated++;
        }
        continue;
      }
      let id = s.guid && !themeIdsTaken.has(s.guid) ? s.guid : uuidv5(`refi-import-theme:${s.guid || s.name}`);
      while (themeIdsTaken.has(id)) id = uuidv5(`refi-import-theme:${id}`);
      themeIdsTaken.add(id);
      const theme = {
        id,
        name: cleanName(s.name, "Theme"),
        description: typeof s.description === "string" ? s.description : "",
        color: nextThemeColor(themesOut),
        codeIds: members,
        created: now,
        createdBy: userId,
        modified: now,
        modifiedBy: userId,
        noteId: null,
        deleted: false
      };
      themesOut.push(theme);
      liveThemes.push(theme);
      themesAdded++;
    }
    if (notCodable) notices.push(`${plural2(notCodable, "code was", "codes were")} marked as a heading (not for coding) in the other tool. In Koali ${notCodable === 1 ? "it’s an ordinary code" : "they’re ordinary codes"}.`);
    return { codes: out, themes: themesOut, added, matched, themesAdded, themesUpdated, notices };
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
      let pos2 = 0, oldText = "";
      cues.forEach((cue, i2) => {
        const time = str(cue.startTime), speaker = str(cue.speaker), text = str(cue.text);
        const nc = built2.render.cues[i2];
        const newTimeLen = nc.speakerStart - nc.start - 3;
        const newSpeakerLen = nc.textStart - nc.speakerStart - (cue.speaker ? 2 : 0);
        pieces.push({
          oldStart: pos2,
          oldSpeakerStart: pos2 + time.length,
          oldTextStart: pos2 + time.length + speaker.length,
          oldEnd: pos2 + time.length + speaker.length + text.length,
          newLine: nc.start,
          newTimeLen,
          newSpeakerStart: nc.speakerStart,
          newSpeakerLen,
          newTextStart: nc.textStart,
          newEnd: nc.end
        });
        oldText += time + speaker + text;
        pos2 += time.length + speaker.length + text.length;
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
      let pos2 = 0, oldText = "";
      pages.forEach((page, i2) => {
        const label = `Page ${str(page.pageNum)}`, text = str(page.text);
        const np = built2.render.pages[i2];
        const prev = i2 > 0 ? built2.render.pages[i2 - 1].end : np.start;
        pieces.push({
          oldStart: pos2,
          oldTextStart: pos2 + label.length,
          oldEnd: pos2 + label.length + text.length,
          newStart: np.start,
          newPrevEnd: prev,
          newEnd: np.end,
          nl: normalizeNewlines(text).mapOffset
        });
        oldText += label + text;
        pos2 += label.length + text.length;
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
  var squash2 = (s) => str(s).split(BADGE).join("").replace(LONE_SURROGATE, "").replace(/\s+/g, "");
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
    const list3 = (Array.isArray(segments) ? segments : []).filter((s) => s && typeof s === "object");
    const noted = list3.filter((s) => s.noteId);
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
    for (const seg of list3) {
      const target = squash2(seg.text);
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
        const matchesExact = (s, e) => s >= 0 && e <= oldText.length && s < e && keep[e] - keep[s] === target.length && squash2(oldText.slice(s, e)) === target;
        const matchesUpper = (s, e) => {
          if (!(s >= 0 && e <= oldText.length && s < e)) return false;
          keepUpper ||= keptPrefix(oldText, true);
          return keepUpper[e] - keepUpper[s] === targetUpper.length && upper(squash2(oldText.slice(s, e))) === targetUpper;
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
            const pick = cands.reduce((x3, y) => Math.abs(y.a - want) < Math.abs(x3.a - want) ? y : x3);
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
      if (status !== "exact" || squash2(newText) !== target) out.legacyText = seg.text;
      placed.push(out);
    }
    return { segments: placed, unplaced, counts };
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
        const open2 = `<${node.name}${attrsToString(node.attrs)}`;
        if (node.text != null) {
          out.push(`${indent}${open2}>${escapeXmlText(node.text)}</${node.name}>`);
          stack.pop();
          continue;
        }
        if (!node.children.length) {
          out.push(`${indent}${open2}/>`);
          stack.pop();
          continue;
        }
        out.push(`${indent}${open2}>`);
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
  var SHAPES = /* @__PURE__ */ new Set(["Person", "Oval", "Rectangle", "RoundedRectangle", "Star", "LeftTriangle", "RightTriangle", "UpTriangle", "DownTriangle", "Note"]);
  var LINE_STYLES = /* @__PURE__ */ new Set(["dotted", "dashed", "solid"]);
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
  var noteRefs2 = (guids) => (guids || []).map((g) => el("NoteRef", { targetGUID: g }));
  function codingEl(c, ctx) {
    return el("Coding", { guid: c.guid, creatingUser: ctx.user(c.creatingUser), creationDateTime: xmlDateTime(c.creationDateTime) }, [
      el("CodeRef", { targetGUID: c.codeGuid }),
      ...noteRefs2(c.noteGuids)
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
      ...noteRefs2(s.noteGuids)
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
      ...noteRefs2(s.noteGuids),
      ...(s.variableValues || []).map(variableValueEl)
    ]);
  }
  function sourceEl(s, ctx) {
    if (s.type === "pdf") {
      return el("PDFSource", { guid: s.guid, name: s.name, path: s.path, currentPath: s.currentPath, ...sourceDateAttrs(s, ctx) }, [
        textEl("Description", s.description),
        s.representation ? textSourceEl("Representation", s.representation, ctx) : null,
        ...(s.codings || []).map((c) => codingEl(c, ctx)),
        ...noteRefs2(s.noteGuids),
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
        ...withNotes ? noteRefs2(c.noteGuids) : []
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
      }, noteRefs2(l.noteGuids)))),
      nonEmpty("Sets", (model.sets || []).map((s) => el("Set", { guid: s.guid, name: nameOr(s.name, "Set") }, [
        textEl("Description", s.description),
        ...(s.memberCodes || []).map((g) => el("MemberCode", { targetGUID: g })),
        ...(s.memberSources || []).map((g) => el("MemberSource", { targetGUID: g })),
        ...(s.memberNotes || []).map((g) => el("MemberNote", { targetGUID: g }))
      ]))),
      nonEmpty("Graphs", (model.graphs || []).map((g) => el("Graph", { guid: g.guid, name: g.name }, [
        ...(g.vertices || []).map((v) => el("Vertex", {
          guid: v.guid,
          representedGUID: v.representedGUID || void 0,
          name: v.name,
          firstX: String(Math.round(v.firstX)),
          firstY: String(Math.round(v.firstY)),
          secondX: v.secondX == null ? void 0 : String(Math.round(v.secondX)),
          secondY: v.secondY == null ? void 0 : String(Math.round(v.secondY)),
          shape: SHAPES.has(v.shape) ? v.shape : void 0,
          color: color(v.color)
        })),
        ...(g.edges || []).map((e) => el("Edge", {
          guid: e.guid,
          representedGUID: e.representedGUID || void 0,
          name: e.name,
          sourceVertex: e.sourceVertex,
          targetVertex: e.targetVertex,
          color: color(e.color),
          direction: DIRECTIONS.has(e.direction) ? e.direction : void 0,
          lineStyle: LINE_STYLES.has(e.lineStyle) ? e.lineStyle : void 0
        }))
      ]))),
      textEl("Description", model.description),
      ...noteRefs2(model.projectNoteGuids)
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
    const everything = new Set(seen);
    for (const g of model.graphs || []) {
      checkGuid(g.guid, `graph "${g.name}"`, problems, seen);
      const vs = /* @__PURE__ */ new Set();
      for (const v of g.vertices || []) {
        checkGuid(v.guid, `a shape in graph "${g.name}"`, problems, seen);
        vs.add(guidKey(v.guid));
        if (v.representedGUID && !everything.has(guidKey(v.representedGUID))) problems.push(`a shape in graph "${g.name}" stands for something that doesn't exist (${v.representedGUID})`);
        if (![v.firstX, v.firstY].every(Number.isFinite)) problems.push(`a shape in graph "${g.name}" has no position`);
      }
      for (const e of g.edges || []) {
        checkGuid(e.guid, `a line in graph "${g.name}"`, problems, seen);
        for (const end of [e.sourceVertex, e.targetVertex]) if (!vs.has(guidKey(end))) problems.push(`a line in graph "${g.name}" joins a shape that doesn't exist (${end})`);
      }
    }
    checkNotes(model.projectNoteGuids, "the project");
    return problems;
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

  // app/js/utils/export.js
  function notesToCSV(notes, nameOf = (id) => id) {
    const header = "Note ID,Title,Type,Tags,Linked Type,Linked ID,Content,Created By,Created,Modified By,Modified";
    const active2 = (notes || []).filter((n) => !n.deleted);
    const rows = active2.map((n) => [
      n.id,
      csvEscape(n.title || ""),
      csvEscape(n.type || ""),
      csvEscape((n.tags || []).join("; ")),
      csvEscape(n.linkedTo?.type || ""),
      csvEscape(n.linkedTo?.id || ""),
      csvEscape(n.content || ""),
      csvEscape(nameOf(n.createdBy) || ""),
      n.created || "",
      csvEscape(nameOf(n.modifiedBy) || ""),
      n.modified || ""
    ].join(","));
    return [header, ...rows].join("\n");
  }
  function themesToCSV(themes, codes, codings, nameOf = (id) => id) {
    const codeMap = {};
    for (const c of codes || []) codeMap[c.id] = c;
    const segCounts = {};
    for (const coding of Object.values(codings || {})) {
      for (const seg of coding.segments || []) {
        const cid = seg.codeId;
        segCounts[cid] = (segCounts[cid] || 0) + 1;
      }
    }
    const header = "Theme ID,Name,Description,Color,Code Count,Segment Count,Codes,Created By,Created,Modified By,Modified,Parent Theme,Parent Theme ID,Codes incl. Subthemes,Segment Count incl. Subthemes";
    const active2 = (themes || []).filter((t) => !t.deleted);
    const byId2 = new Map(active2.map((t) => [t.id, t]));
    const rows = active2.map((t) => {
      const codeNames = (t.codeIds || []).map((id) => codeMap[id]?.name || "").filter(Boolean);
      const all = t.allCodeIds || t.codeIds || [];
      const allNames = all.map((id) => codeMap[id]?.name || "").filter(Boolean);
      const segCount = (t.codeIds || []).reduce((sum, id) => sum + (segCounts[id] || 0), 0);
      const segAll = all.reduce((sum, id) => sum + (segCounts[id] || 0), 0);
      const parent = byId2.get(t.parentId);
      return [
        t.id,
        csvEscape(t.name || ""),
        csvEscape(t.description || ""),
        t.color || "",
        (t.codeIds || []).length,
        segCount,
        csvEscape(codeNames.join("; ")),
        csvEscape(nameOf(t.createdBy) || ""),
        t.created || "",
        csvEscape(nameOf(t.modifiedBy) || ""),
        t.modified || "",
        csvEscape(parent?.name || ""),
        parent?.id || "",
        csvEscape(allNames.join("; ")),
        segAll
      ].join(",");
    });
    return [header, ...rows].join("\n");
  }
  function allCodedSegmentsToCSV(codings, sources, codes, nameOf = (id) => id) {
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
          csvEscape(docName),
          csvEscape(location),
          csvEscape(seg.speaker || ""),
          csvEscape(seg.text || ""),
          csvEscape(code?.name || ""),
          code?.color || "",
          csvEscape(nameOf(seg.createdBy) || ""),
          seg.created || ""
        ].join(","));
      }
    }
    return [header, ...rows].join("\n");
  }
  function queryResultsToCSV(results, query, sources, nameOf = (id) => id) {
    const sourceMap = {};
    for (const s of sources || []) sourceMap[s.id] = s;
    const header = "Segment ID,Document,Location,Speaker,Text,Code,Coded By,Coded At";
    const rows = results.map((r) => {
      const src = sourceMap[r.sourceId];
      const docName = src ? src.title : r.sourceId;
      const location = r.segment.start?.page ? `Page ${r.segment.start.page}` : r.segment.start?.cueIndex != null ? `Cue ${r.segment.start.cueIndex}` : `Offset ${r.segment.start?.offset || 0}`;
      return [
        r.segment.id,
        csvEscape(docName),
        csvEscape(location),
        csvEscape(r.segment.speaker || ""),
        csvEscape(r.segment.text),
        csvEscape(r.code?.name || ""),
        csvEscape(nameOf(r.segment.createdBy) || ""),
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
    const active2 = codes.filter((c) => !c.deleted);
    const codeMap = {};
    for (const c of active2) codeMap[c.id] = c;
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
    <p style="color:#666;margin-bottom:16px;">Generated ${(/* @__PURE__ */ new Date()).toLocaleDateString()} &mdash; ${active2.length} codes</p>
    <table>
      <thead><tr><th>Code</th><th>Parent</th><th>Description</th><th>Segments</th></tr></thead>
      <tbody>${buildTree(active2)}</tbody>
    </table>
  </body></html>`;
    const win = window.open("", "_blank");
    win.document.write(html);
    win.document.close();
    win.print();
  }
  function esc(str3) {
    if (!str3) return "";
    return str3.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // app/js/version.js
  var KOALI_VERSION = "0.3.2";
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
    changed: "Exported — the document’s text has changed, check the passage",
    unplaced: "Not exported — text not found in the document",
    "missing-document": "Not exported — document couldn’t be read",
    "deleted-code": "Not exported — its code was deleted"
  };
  var CACHE_TIMEOUT_MS = 4e3;
  var plural3 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  var quote3 = (s) => `“${s}”`;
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
  async function loadCanonicalDocument(source, storage2, { needBytes = false } = {}) {
    let text;
    try {
      text = await (await storage2.readFile(`sources/${source.textFile}`)).text();
    } catch (e) {
      return { text: null, problem: e?.name === "NotFoundError" || e?.name === "TypeMismatchError" ? "missing" : "unreadable" };
    }
    let render = null;
    if (source.renderFile) {
      try {
        render = JSON.parse(await (await storage2.readFile(`sources/${source.renderFile}`)).text());
      } catch {
      }
    }
    let bytes = null;
    if (needBytes && source.originalFile) {
      try {
        bytes = new Uint8Array(await (await storage2.readFile(`sources/${source.originalFile}`)).arrayBuffer());
      } catch {
      }
    }
    return { text, render, bytes, problem: null };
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
    return `${quote3(title)} wasn’t exported because ${why}.${lost}`;
  }
  async function convertLegacyProject(state2, storage2, onProgress = () => {
  }, opts = {}) {
    const { pdfAsText = true, includeDocx = true } = opts;
    const manifest = Array.isArray(state2.get("sources.manifest")) ? state2.get("sources.manifest") : [];
    const codings = opts.codings || state2.get("codings") || {};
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
      if (src.textModel === "canonical") {
        const doc2 = await loadCanonicalDocument(src, storage2, { needBytes });
        if (doc2.text == null) {
          giveUp(src, segments, doc2.problem);
          continue;
        }
        const checked = segments.map((seg) => {
          const s = seg.start?.offset, e = seg.end?.offset;
          if (seg.deleted || seg.unplaced) return seg;
          if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e > doc2.text.length || s >= e) {
            totals.unplaced++;
            rows.push({ source: src.title, seg, status: "unplaced", newText: "" });
            return { ...seg, unplaced: true };
          }
          const now = doc2.text.slice(s, e);
          const status = typeof seg.text === "string" && seg.text !== now ? "changed" : "exact";
          totals[status] = (totals[status] || 0) + 1;
          rows.push({ source: src.title, seg, status, newText: now });
          return seg;
        });
        newCodings[src.id] = { segments: checked };
        sources.push({ ...src, text: doc2.text, render: doc2.render, originalBytes: doc2.bytes });
        continue;
      }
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
    const known = Array.isArray(state2.get("project.users")) ? state2.get("project.users") : [];
    for (const u of known) if (u?.id && u.id !== me.id) users.push({ id: u.id, name: u.name || "Coder", color: u.color });
    const noteItems = state2.get("notes.items") || {};
    const noteRefs3 = Array.isArray(state2.get("notes.manifest")) ? state2.get("notes.manifest") : [];
    const notes = noteRefs3.map((r) => noteItems[r?.id]).filter(Boolean);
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
        queries: state2.get("queries.saved") || [],
        map: themagicPositions(state2)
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
  function themagicPositions(state2) {
    try {
      const model = buildModel({ codes: state2.get("codebook.codes") || [], themes: state2.get("themes.themes") || [], themeMap: state2.get("themeMap"), codings: {} });
      if (!model.themes.length && !model.codes.some((c) => c.onMap)) return null;
      const lay = layout(model);
      return { themes: Object.fromEntries(lay.themes), codes: Object.fromEntries(lay.codes) };
    } catch (e) {
      console.warn("The map couldn’t be included in the export:", e);
      return null;
    }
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
        let done2 = false;
        const finish = (result) => {
          if (done2) return;
          done2 = true;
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
      const conversion = await convertLegacyProject(state2, storage2, setStatus, { pdfAsText, includeDocx: true, codings: active.session?.exportCodings() });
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
    const changed = rows.filter((r) => r.status === "changed");
    const missingPassages = rows.filter((r) => r.status === "unplaced");
    const notExported = rows.filter((r) => r.status === "unplaced" || r.status === "missing-document").length;
    let headline;
    if (total === 0) headline = deletedCodeSegmentIds.size ? "No coded segments were exported." : "This project doesn’t have any coded segments yet.";
    else if (notExported === 0) headline = total === 1 ? "Your coded segment was exported." : `All ${total} coded segments were exported.`;
    else headline = `${total - notExported} of ${plural3(total, "coded segment was", "coded segments were")} exported.`;
    return { total, check, changed, missingPassages, notExported, headline };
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
    const { total, check, changed, missingPassages, notExported, headline } = summarize(conversion, deletedCodeSegmentIds);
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
      ${changed.length ? `
        <h4>Text has changed (${changed.length})</h4>
        <p>The text of ${changed.length === 1 ? "this passage’s document" : "these passages’ documents"} has changed since ${changed.length === 1 ? "it was" : "they were"} coded, so the exported passage may cover different words. Check ${changed.length === 1 ? "it" : "them"} in the exported project.</p>
        ${passageList(changed)}` : ""}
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
    const close2 = () => state2.set("ui.modal", null, { trackDirty: false });
    modal.querySelector("#refi-report-close").addEventListener("click", close2);
    modal.querySelector("#refi-report-ok").addEventListener("click", close2);
    modal.querySelector("#refi-report-csv")?.addEventListener("click", () => {
      const csv = reportCsv(conversion, deletedCodeSegmentIds, state2.get?.("codebook.codes"));
      downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), "exported-coded-segments.csv");
    });
  }

  // app/js/sync/fs.js
  async function getDir(root, path, { create = false } = {}) {
    let dir = root;
    for (const part of String(path).split("/").filter(Boolean)) {
      try {
        dir = await dir.getDirectoryHandle(part, { create });
      } catch (e) {
        if (!create && (e?.name === "NotFoundError" || e?.name === "TypeMismatchError")) return null;
        throw e;
      }
    }
    return dir;
  }
  async function list(dir) {
    const out = [];
    if (!dir) return out;
    try {
      for await (const entry of dir.entries()) out.push(entry);
    } catch {
    }
    return out;
  }
  async function readText(dir, name) {
    let handle;
    try {
      handle = await dir.getFileHandle(name);
    } catch (e) {
      if (e?.name === "NotFoundError" || e?.name === "TypeMismatchError") return null;
      throw e;
    }
    const file = await handle.getFile();
    return { file, text: await file.text() };
  }
  async function stat(handle) {
    try {
      const f = await handle.getFile();
      return { lastModified: f.lastModified, size: f.size, file: f };
    } catch {
      return null;
    }
  }
  async function writeFile(dir, name, data) {
    const handle = await dir.getFileHandle(name, { create: true });
    const w = await handle.createWritable();
    try {
      await w.write(data);
      await w.close();
    } catch (e) {
      try {
        await w.abort();
      } catch {
      }
      throw e;
    }
  }
  async function writePath(root, path, data) {
    const parts = path.split("/");
    const dir = await getDir(root, parts.slice(0, -1).join("/"), { create: true });
    await writeFile(dir, parts[parts.length - 1], data);
  }
  async function readPath(root, path) {
    const parts = path.split("/");
    const dir = await getDir(root, parts.slice(0, -1).join("/"));
    return dir ? readText(dir, parts[parts.length - 1]) : null;
  }
  async function removePath(root, path) {
    const parts = path.split("/");
    const dir = await getDir(root, parts.slice(0, -1).join("/"));
    if (!dir) return false;
    try {
      await dir.removeEntry(parts[parts.length - 1]);
      return true;
    } catch {
      return false;
    }
  }
  async function sha256(data) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // app/js/sync/schema.js
  var SCHEMA = 1;
  var JOURNAL_FORMAT = "koali-journal";
  var BASELINE_FORMAT = "koali-baseline";
  var FOLDER_FORMAT = "koali-folder";
  var FOLDER_VERSION = 2;
  var KINDS = ["project", "user", "code", "source", "seg", "note", "theme", "group", "query"];
  var keyOf = (kind, id) => kind === "project" ? "project" : `${kind}:${id}`;
  function splitKey(key) {
    if (key === "project") return { kind: "project", id: "project" };
    const i2 = key.indexOf(":");
    return i2 > 0 ? { kind: key.slice(0, i2), id: key.slice(i2 + 1) } : { kind: null, id: null };
  }
  var isObj2 = (v) => v != null && typeof v === "object" && !Array.isArray(v);
  var HLC_RE = /^\d{13}:\d{4}:./;
  var isHlc = (h) => typeof h === "string" && HLC_RE.test(h);
  var isFieldTuple = (t) => Array.isArray(t) && t.length >= 2 && isHlc(t[1]) && (t[2] == null || typeof t[2] === "string");
  var str2 = (v) => typeof v === "string";
  var bool = (v) => typeof v === "boolean";
  var num = (v) => typeof v === "number" && Number.isFinite(v);
  var isMapPos = (v) => isObj2(v) && num(v.x) && num(v.y) && Math.abs(v.x) <= 1e6 && Math.abs(v.y) <= 1e6 && (v.f == null || str2(v.f) && v.f.length <= 64) && (v.over == null || str2(v.over) && v.over.length <= 128);
  var FIELD_TYPES = {
    name: str2,
    title: str2,
    description: str2,
    color: str2,
    type: str2,
    content: str2,
    deleted: bool,
    checked: bool,
    independentCoding: bool,
    parentId: str2,
    mergedInto: str2,
    lead: str2,
    noteId: str2,
    sameAs: str2,
    parentOff: str2,
    // a theme's parent link switched off: the clock of the parentId it hides
    order: num,
    settings: isObj2,
    def: isObj2,
    linkedTo: (v) => isObj2(v) && str2(v.type) && (v.id == null || str2(v.id)),
    // A place on the Themagic map: whole numbers, relative to the frame `f` names
    // (a subtheme's parent, or a code's themes); absolute when there's no `f`.
    pos: isMapPos,
    // Where Koali placed it automatically, kept so it doesn't jump; any `pos` (placed by someone) wins,
    // except over a nudge: an `apos` whose `over` names the clock of the very `pos` it moved.
    apos: isMapPos
  };
  var PREFIX_TYPES = { "m.": bool, "t.": bool, "l.": bool, "a.": (v) => str2(v) || num(v) || bool(v) };
  var pos = (p) => p == null || isObj2(p) && num(p.offset);
  var CREATION_TYPES = {
    seg: (i2) => str2(i2.sourceId) && str2(i2.codeId) && (i2.unplaced === true || pos(i2.start) && pos(i2.end)) && (i2.legacyText == null || str2(i2.legacyText)),
    source: (i2) => str2(i2.textFile) && (i2.originalName == null || str2(i2.originalName))
  };
  function validCreation(key, i2) {
    if (!isObj2(i2)) return false;
    const check = CREATION_TYPES[splitKey(key).kind];
    return !check || check(i2);
  }
  function validField(name, value) {
    if (value == null) return true;
    if (typeof name !== "string") return false;
    const prefix = name.slice(0, 2);
    const check = Object.hasOwn(FIELD_TYPES, name) ? FIELD_TYPES[name] : Object.hasOwn(PREFIX_TYPES, prefix) ? PREFIX_TYPES[prefix] : null;
    return !check || check(value);
  }
  function cleanEntities(entities) {
    const out = {};
    let dropped = 0;
    if (!isObj2(entities)) return { entities: out, dropped: 0 };
    for (const [key, fields] of Object.entries(entities)) {
      const { kind } = splitKey(key);
      if (!KINDS.includes(kind) || !isObj2(fields)) {
        dropped++;
        continue;
      }
      const clean = {};
      for (const [name, t] of Object.entries(fields)) {
        if (name === "_i") {
          if (isObj2(t) && (CREATION_TYPES[kind] || isObj2)(t)) clean._i = t;
          else dropped++;
          continue;
        }
        if (name === "_ic") {
          if (isHlc(t)) clean._ic = t;
          else dropped++;
          continue;
        }
        if (isFieldTuple(t) && validField(name, t[0])) clean[name] = t;
        else dropped++;
      }
      if (clean._i && !clean._ic) {
        delete clean._i;
        dropped++;
      }
      out[key] = clean;
    }
    return { entities: out, dropped };
  }
  function parseJournal(text) {
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      return { ok: false, reason: "torn" };
    }
    if (!isObj2(j) || j.format !== JOURNAL_FORMAT) return { ok: false, reason: "not-journal" };
    if (typeof j.schema !== "number" || j.schema > SCHEMA) return { ok: false, reason: "newer" };
    const count = isObj2(j.entities) ? Object.keys(j.entities).length : -1;
    if (!isObj2(j.end) || j.end.seq !== j.seq || j.end.count !== count) return { ok: false, reason: "torn" };
    const { entities, dropped } = cleanEntities(j.entities);
    return {
      ok: true,
      dropped,
      journal: {
        projectId: typeof j.projectId === "string" ? j.projectId : null,
        device: typeof j.device === "string" ? j.device : null,
        writer: typeof j.writer === "string" ? j.writer : null,
        user: typeof j.user === "string" ? j.user : null,
        seq: Number.isInteger(j.seq) ? j.seq : 0,
        sealed: Number.isInteger(j.sealed) ? j.sealed : 0,
        written: typeof j.written === "string" ? j.written : null,
        entities
      }
    };
  }
  function serializeJournal({ projectId, device, writer, user, seq, sealed = 0, written, entities }) {
    return JSON.stringify({
      format: JOURNAL_FORMAT,
      schema: SCHEMA,
      projectId,
      device,
      writer,
      user,
      seq,
      sealed,
      written: written || (/* @__PURE__ */ new Date()).toISOString(),
      entities,
      end: { seq, count: Object.keys(entities).length }
    });
  }
  function parseBaseline(text) {
    let b;
    try {
      b = JSON.parse(text);
    } catch {
      return { ok: false, reason: "torn" };
    }
    if (!isObj2(b) || b.format !== BASELINE_FORMAT) return { ok: false, reason: "not-baseline" };
    if (typeof b.schema !== "number" || b.schema > SCHEMA) return { ok: false, reason: "newer" };
    const count = isObj2(b.entities) ? Object.keys(b.entities).length : -1;
    if (!isObj2(b.end) || b.end.count !== count) return { ok: false, reason: "torn" };
    const { entities, dropped } = cleanEntities(b.entities);
    return { ok: true, dropped, baseline: { projectId: b.projectId || null, entities } };
  }
  function serializeBaseline({ projectId, entities }) {
    return JSON.stringify({ format: BASELINE_FORMAT, schema: SCHEMA, projectId, entities, end: { count: Object.keys(entities).length } });
  }
  function parseFormat(text) {
    let f;
    try {
      f = JSON.parse(text);
    } catch {
      return null;
    }
    if (!isObj2(f) || f.format !== FOLDER_FORMAT || typeof f.projectId !== "string") return null;
    return {
      version: f.version,
      projectId: f.projectId,
      created: f.created || null,
      baseline: isObj2(f.baseline) ? f.baseline : null,
      files: Array.isArray(f.files) ? f.files.filter((x3) => isObj2(x3) && typeof x3.path === "string") : [],
      newer: typeof f.version === "number" && f.version > FOLDER_VERSION
    };
  }

  // app/js/sync/hlc.js
  var BASELINE_HLC = "0000000000000:0000:baseline";
  var MAX_COUNTER = 9999;
  function formatHlc(ms, counter, device) {
    return `${String(ms).padStart(13, "0")}:${String(counter).padStart(4, "0")}:${device}`;
  }
  function parseHlc(h) {
    if (typeof h !== "string") return null;
    const m = /^(\d{13}):(\d{4}):(.+)$/.exec(h);
    return m ? { ms: Number(m[1]), counter: Number(m[2]), device: m[3] } : null;
  }
  function aheadBy(h, now = Date.now()) {
    const p = parseHlc(h);
    return p ? p.ms - now : 0;
  }
  function createClock(device, now = () => Date.now()) {
    let lastMs = 0, lastCounter = -1;
    return {
      device,
      next(...floors) {
        let ms = Math.max(now(), lastMs);
        let counter = ms === lastMs ? lastCounter + 1 : 0;
        for (const f of floors) {
          const p = parseHlc(f);
          if (!p) continue;
          if (p.ms > ms) {
            ms = p.ms;
            counter = p.counter + 1;
          } else if (p.ms === ms && p.counter >= counter) counter = p.counter + 1;
        }
        if (counter > MAX_COUNTER) {
          ms += 1;
          counter = 0;
        }
        lastMs = ms;
        lastCounter = counter;
        return formatHlc(ms, counter, device);
      },
      /** Let the clock know about a clock seen elsewhere (keeps later local writes ahead of it). */
      observe(h) {
        const p = parseHlc(h);
        if (!p) return;
        if (p.ms > lastMs || p.ms === lastMs && p.counter > lastCounter) {
          lastMs = p.ms;
          lastCounter = p.counter;
        }
      }
    };
  }

  // app/js/sync/baseline.js
  var arr3 = (v) => Array.isArray(v) ? v : [];
  var B = (value) => [value === void 0 ? null : value, BASELINE_HLC, null];
  var mapPos = (p) => p && typeof p === "object" && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 1e6 && Math.abs(p.y) <= 1e6 ? { x: Math.round(p.x), y: Math.round(p.y), ...typeof p.f === "string" && p.f ? { f: p.f.slice(0, 64) } : {} } : null;
  var S = (v, dflt2) => v == null || v === "" ? dflt2 : typeof v === "string" ? v : String(v);
  var Sn = (v) => v == null || v === "" ? null : String(v);
  var O = (v, dflt2) => v && typeof v === "object" && !Array.isArray(v) ? v : dflt2;
  var link = (v) => O(v, null) && typeof v.type === "string" ? { ...v, ...v.id != null ? { id: String(v.id) } : {} } : null;
  function dedupe(items, report) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const x3 of arr3(items)) {
      if (!x3 || x3.id == null || x3.id === "" || seen.has(String(x3.id))) {
        report.duplicates++;
        continue;
      }
      seen.add(String(x3.id));
      out.push(typeof x3.id === "string" ? x3 : { ...x3, id: String(x3.id) });
    }
    return out;
  }
  function shapeToBaseline(shape) {
    const report = { duplicates: 0, orphanCodes: 0, noteLinksMoved: 0, noteLinkConflicts: 0, invalidPassages: 0 };
    const entities = {};
    const put = (kind, id, fields) => {
      entities[keyOf(kind, id)] = fields;
    };
    const p = shape.project || {};
    entities.project = {
      _i: { created: p.created || null },
      _ic: BASELINE_HLC,
      name: B(S(p.name, "Untitled Project")),
      description: B(S(p.description, "")),
      settings: B(O(p.settings, {})),
      lead: B(Sn(p.lead)),
      independentCoding: B(!!p.independentCoding)
    };
    for (const u of dedupe(shape.users, report)) {
      put("user", u.id, { name: B(Sn(u.name)), ...u.color ? { color: B(S(u.color)) } : {} });
    }
    const codes = dedupe(shape.codes, report);
    const live = new Map(codes.filter((c) => !c.deleted).map((c) => [c.id, c]));
    codes.forEach((c, index) => {
      let parentId = Sn(c.parentId);
      if (parentId != null && (!live.has(parentId) || parentId === c.id)) {
        if (!c.deleted) report.orphanCodes++;
        parentId = null;
      }
      put("code", c.id, {
        _i: { created: c.created || null, createdBy: c.createdBy || null, modified: c.modified || null, modifiedBy: c.modifiedBy || null },
        _ic: BASELINE_HLC,
        name: B(S(c.name, "Unnamed code")),
        description: B(S(c.description, "")),
        color: B(S(c.color, "#999999")),
        parentId: B(parentId),
        order: B(typeof c.order === "number" && Number.isFinite(c.order) ? c.order : index + 1),
        deleted: B(!!c.deleted),
        ...c.mergedInto ? { mergedInto: B(String(c.mergedInto)) } : {},
        ...mapPos(c.pos) ? { pos: B(mapPos(c.pos)) } : {}
      });
    });
    for (const s of dedupe(shape.sources, report)) {
      const attrs = s.attributes && typeof s.attributes === "object" ? s.attributes : {};
      const fields = {
        _i: {
          type: S(s.type, "text"),
          textFile: s.textFile,
          textSha: s.textSha || null,
          renderFile: s.renderFile || null,
          originalFile: s.originalFile || null,
          originalName: Sn(s.originalName) || Sn(s.title),
          imported: s.imported || null,
          importedBy: s.importedBy || null,
          size: s.size || 0,
          pageCount: s.pageCount ?? null,
          speakers: arr3(s.speakers),
          ...s.textMissing ? { textMissing: true } : {},
          ...s.created ? { created: s.created } : {},
          ...s.createdBy ? { createdBy: s.createdBy } : {}
        },
        _ic: BASELINE_HLC,
        title: B(S(s.title, "Untitled document")),
        description: B(S(s.description, "")),
        deleted: B(!!s.deleted)
      };
      for (const [k, v] of Object.entries(attrs)) fields[`a.${k}`] = B(v == null ? null : String(v));
      put("source", s.id, fields);
    }
    const notes = dedupe(shape.notes, report);
    const noteById = new Map(notes.map((n) => [n.id, n]));
    const segments = dedupe(shape.segments, report);
    const linkOverride = /* @__PURE__ */ new Map();
    for (const seg of segments) {
      if (!seg.noteId || !noteById.has(seg.noteId)) continue;
      const n = noteById.get(seg.noteId);
      const lt = linkOverride.get(n.id) || n.linkedTo;
      if (lt?.type === "segment" && lt.id === seg.id) continue;
      if (lt?.type === "segment" && lt.id && lt.id !== seg.id) {
        report.noteLinkConflicts++;
        continue;
      }
      linkOverride.set(n.id, { type: "segment", id: seg.id, sourceId: seg.sourceId });
      report.noteLinksMoved++;
    }
    for (let seg of segments) {
      if (seg.sourceId == null || seg.codeId == null) {
        report.invalidPassages++;
        continue;
      }
      const at = (p2) => p2 && typeof p2 === "object" && typeof p2.offset === "number" && Number.isFinite(p2.offset);
      if (!seg.unplaced && !(at(seg.start) && at(seg.end))) seg = { ...seg, unplaced: true, legacyText: seg.legacyText ?? seg.text ?? "" };
      put("seg", seg.id, {
        _i: {
          sourceId: Sn(seg.sourceId),
          codeId: Sn(seg.codeId),
          start: seg.start ?? null,
          end: seg.end ?? null,
          speaker: seg.speaker ?? null,
          selectionId: seg.selectionId || null,
          created: seg.created || null,
          createdBy: seg.createdBy || null,
          ...seg.unplaced ? { unplaced: true } : {},
          ...seg.legacyText != null ? { legacyText: String(seg.legacyText) } : {},
          ...seg.status && seg.status !== "exact" ? { status: seg.status } : {}
        },
        _ic: BASELINE_HLC,
        deleted: B(!!seg.deleted)
      });
    }
    for (const n of notes) {
      const fields = {
        _i: { created: n.created || null, createdBy: n.createdBy || null, modified: n.modified || null, modifiedBy: n.modifiedBy || null },
        _ic: BASELINE_HLC,
        title: B(S(n.title, "Untitled Note")),
        type: B(S(n.type, "analytic")),
        content: B(S(n.content, "")),
        linkedTo: B(link(linkOverride.get(n.id) || n.linkedTo)),
        deleted: B(!!n.deleted)
      };
      for (const t of new Set(arr3(n.tags))) if (typeof t === "string") fields[`t.${t}`] = B(true);
      for (const l of new Set(arr3(n.linkedNotes))) if (typeof l === "string" && l !== n.id) fields[`l.${l}`] = B(true);
      put("note", n.id, fields);
    }
    const themeList = dedupe(shape.themes, report);
    const themeIds = new Set(themeList.filter((t) => !t.deleted).map((t) => String(t.id)));
    for (const t of themeList) {
      const parent = Sn(t.parentId);
      const fields = {
        _i: { created: t.created || null, createdBy: t.createdBy || null, modified: t.modified || null, modifiedBy: t.modifiedBy || null },
        _ic: BASELINE_HLC,
        name: B(S(t.name, "Theme")),
        description: B(S(t.description, "")),
        color: B(S(t.color, "#8B5CF6")),
        noteId: B(Sn(t.noteId)),
        deleted: B(!!t.deleted),
        ...parent && parent !== String(t.id) && themeIds.has(parent) ? { parentId: B(parent) } : {},
        ...mapPos(t.pos) ? { pos: B(mapPos(t.pos)) } : {}
      };
      for (const c of new Set(arr3(t.codeIds).filter((x3) => x3 != null).map(String))) fields[`m.${c}`] = B(true);
      put("theme", t.id, fields);
    }
    for (const g of dedupe(shape.groups, report)) {
      const fields = { _i: { created: g.created || null }, _ic: BASELINE_HLC, name: B(S(g.name, "Group")), deleted: B(!!g.deleted) };
      for (const s of new Set(arr3(g.sourceIds).filter((x3) => x3 != null).map(String))) fields[`m.${s}`] = B(true);
      put("group", g.id, fields);
    }
    for (const q3 of dedupe(shape.queries, report)) {
      put("query", q3.id, { _i: { created: q3.created || null }, _ic: BASELINE_HLC, name: B(S(q3.name, "Query")), def: B(O(q3.query, null) || O(q3.def, {})), deleted: B(!!q3.deleted) });
    }
    return { entities, report };
  }

  // app/js/project/folder.js
  var SYSTEM_FILES = /^(\.DS_Store|\.localized|Thumbs\.db|desktop\.ini|\._.*)$/i;
  var CONVERT_ARRIVAL_MS = 10 * 60 * 1e3;
  async function detectFolder(root, { now = Date.now() } = {}) {
    let f;
    try {
      f = await readPath(root, "koali/format.json");
    } catch {
      return { kind: "syncing" };
    }
    if (f) {
      const format = parseFormat(f.text);
      if (format) return { kind: format.newer ? "newer" : "v2", format };
      return { kind: "syncing" };
    }
    const legacy = await readPath(root, "koali.json").catch(() => null);
    if (legacy) {
      const migrated = await readPath(root, "koali/migrated.json").catch(() => null);
      if (migrated) {
        let at = NaN;
        try {
          at = Date.parse(JSON.parse(migrated.text).at);
        } catch {
        }
        if (!(Math.abs(now - at) > CONVERT_ARRIVAL_MS)) return { kind: "syncing", converting: true };
      }
      return { kind: "legacy" };
    }
    const names = (await list(root)).map(([n]) => n).filter((n) => !SYSTEM_FILES.test(n));
    return { kind: names.length ? "other" : "empty" };
  }
  function formatText({ projectId, created, baseline = null, files = [] }) {
    return JSON.stringify({ format: FOLDER_FORMAT, version: FOLDER_VERSION, projectId, created, baseline, files }, null, 2);
  }
  async function createProjectFolder(root) {
    const format = { projectId: uuid(), created: (/* @__PURE__ */ new Date()).toISOString(), baseline: null, files: [] };
    await getDir(root, "sources", { create: true });
    await getDir(root, "koali/coders", { create: true });
    await writePath(root, "koali/format.json", formatText(format));
    return parseFormat(formatText(format));
  }
  async function missingFiles(root, format) {
    const needed = [...format.baseline ? [{ path: `koali/baseline/${format.baseline.name}`, size: format.baseline.size, baseline: true }] : [], ...format.files];
    const missing = [];
    for (const f of needed) {
      const parts = f.path.split("/");
      const dir2 = await getDir(root, parts.slice(0, -1).join("/"));
      let ok = false;
      if (dir2) {
        try {
          const file = await (await dir2.getFileHandle(parts[parts.length - 1])).getFile();
          ok = f.size == null || file.size === f.size;
          if (ok && f.baseline) {
            const p = parseBaseline(await file.text());
            ok = p.ok || p.reason === "newer";
          }
        } catch {
          ok = false;
        }
      }
      if (!ok) missing.push(f.path);
    }
    const dir = await getDir(root, "koali/baseline");
    for (const [name, h] of await list(dir)) {
      const path = `koali/baseline/${name}`;
      if (h.kind !== "file" || !name.endsWith(".json") || needed.some((f) => f.path === path)) continue;
      let ok = false;
      try {
        const p = parseBaseline(await (await h.getFile()).text());
        ok = p.ok || p.reason === "newer";
      } catch {
        ok = false;
      }
      if (!ok) missing.push(path);
    }
    return missing;
  }
  async function writeProjectFolder(root, { projectId, created, docs, shape, baselineName = "import.json", onProgress = () => {
  }, skipOriginals = false, writeFormat = true }) {
    const files = [];
    const entries = [];
    let n = 0;
    const total = docs.length + 2;
    for (const d of docs) {
      onProgress(n++, total);
      const textSha = d.entry.textMissing ? null : await sha256(d.text);
      await writePath(root, `sources/${d.entry.textFile}`, d.text);
      if (!d.entry.textMissing) files.push({ path: `sources/${d.entry.textFile}`, size: new TextEncoder().encode(d.text).length, sha256: textSha });
      if (d.render) await writePath(root, `sources/${d.entry.renderFile}`, JSON.stringify(d.render));
      if (d.original && !skipOriginals) await writePath(root, `sources/${d.original.file}`, d.original.bytes);
      entries.push({ ...d.entry, textSha });
    }
    onProgress(n++, total);
    const { entities, report } = shapeToBaseline({ ...shape, sources: entries });
    const baselineText = serializeBaseline({ projectId, entities });
    await writePath(root, `koali/baseline/${baselineName}`, baselineText);
    await getDir(root, "koali/coders", { create: true });
    const baseline = { name: baselineName, size: new TextEncoder().encode(baselineText).length, sha256: await sha256(baselineText) };
    onProgress(n++, total);
    const text = formatText({ projectId, created: created || (/* @__PURE__ */ new Date()).toISOString(), baseline, files });
    if (writeFormat) await writePath(root, "koali/format.json", text);
    onProgress(total, total);
    return { format: parseFormat(text), formatText: text, report, entries, baselineText };
  }
  function importResultToShape(result, { lead }) {
    const p = result.project || {};
    return {
      project: { name: p.name, description: p.description, settings: p.settings, lead: lead || null, independentCoding: false, created: p.created },
      users: Array.isArray(p.users) ? p.users : [],
      codes: result.codebook.codes,
      segments: Object.entries(result.codings).flatMap(([sourceId, c]) => c.segments.map((s) => ({ ...s, sourceId }))),
      notes: Object.values(result.notes.items),
      themes: result.themes.themes,
      groups: result.groups,
      queries: result.queries.saved
    };
  }

  // app/js/components/refi-import.js
  var plural4 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  var isZip = (bytes) => bytes.length > 3 && bytes[0] === 80 && bytes[1] === 75;
  var SYSTEM_FILES2 = /^(\.DS_Store|\.localized|Thumbs\.db|desktop\.ini|\._.*)$/i;
  async function pickFile({ description, accept }) {
    if (typeof window.showOpenFilePicker === "function") {
      try {
        const [handle] = await window.showOpenFilePicker({ types: [{ description, accept }], multiple: false });
        return handle ? await handle.getFile() : null;
      } catch (e) {
        if (e?.name === "AbortError") return null;
        if (e?.name !== "SecurityError" && e?.name !== "TypeError") throw e;
      }
    }
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = Object.values(accept).flat().join(",");
      input.style.display = "none";
      const done2 = (file) => {
        input.remove();
        resolve(file);
      };
      input.addEventListener("change", () => done2(input.files?.[0] || null));
      input.addEventListener("cancel", () => done2(null));
      document.body.appendChild(input);
      input.click();
    });
  }
  function showModal(state2, id, html) {
    const modal = document.getElementById("modal-content");
    modal.innerHTML = html;
    state2.set("ui.modal", id, { trackDirty: false });
    return modal;
  }
  var closeModal = (state2) => state2.set("ui.modal", null, { trackDirty: false });
  function noticeList(notices, heading = "Good to know") {
    if (!notices.length) return "";
    return `<h4>${escapeHtml(heading)}</h4><ul class="refi-report-notes">${notices.map((n) => `<li>${escapeHtml(n.message ?? n)}</li>`).join("")}</ul>`;
  }
  function reportSections(notices) {
    const of = (level) => notices.filter((n) => n.level === level);
    return noticeList(of("check"), "Check these") + noticeList(of("missing"), "Not imported") + noticeList(of("info"), "Good to know");
  }
  var andList = (parts) => parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0] || "";
  function countLine(c) {
    const parts = [
      plural4(c.documents, "document", "documents"),
      plural4(c.codes, "code", "codes"),
      plural4(c.segments, "coded passage", "coded passages"),
      plural4(c.notes, "note", "notes")
    ];
    if (c.themes) parts.push(plural4(c.themes, "theme", "themes"));
    if (c.groups) parts.push(plural4(c.groups, "document group", "document groups"));
    return andList(parts);
  }
  async function readQdpx(file, user) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!isZip(bytes)) throw new Error("This isn’t a .qdpx file (a REFI-QDA project exported from NVivo, ATLAS.ti, MAXQDA, QualCoder or Koali).");
    const pkg = unpackQdpx(bytes);
    const { model, report: parseReport } = fromQde(pkg.qde);
    const result = refiToKoali(
      { model, readText: pkg.readText, readBytes: pkg.readBytes, readKoali: pkg.readKoali },
      { userId: user?.id || null, projectId: uuid(), htmlToText: htmlToPlainText, sanitizeHtml: sanitizeNoteHtml, plainToHtml: plainTextToHtml }
    );
    const extra = parseReport.map((n) => ({ level: n.level === "warn" ? "check" : "info", message: n.message }));
    if (pkg.qdeLossy) extra.push({ level: "check", message: "Some characters in the project file couldn’t be read (shown as �)" });
    if (pkg.duplicates.length) extra.push({ level: "info", message: `${plural4(pkg.duplicates.length, "file", "files")} in the package with the same name as another (apart from capitals) ${pkg.duplicates.length === 1 ? "was" : "were"} skipped` });
    result.report.notices.unshift(...extra);
    return { result, origin: model.origin || null };
  }
  async function isEmptyFolder(dir) {
    for await (const [name] of dir) if (!SYSTEM_FILES2.test(name)) return false;
    return true;
  }
  async function projectFolderIn(parent, projectName) {
    if (await isEmptyFolder(parent)) return { dir: parent, name: parent.name, created: false };
    const key = (n) => n.normalize("NFC").toLowerCase();
    const taken = /* @__PURE__ */ new Set();
    for await (const [name] of parent) taken.add(key(name));
    const base = safeName(projectName, "Imported project").normalize("NFC");
    for (let i2 = 1; i2 < 1e3; i2++) {
      const name = i2 === 1 ? base : `${base} (${i2})`;
      if (taken.has(key(name))) continue;
      const dir = await parent.getDirectoryHandle(name, { create: true });
      if (await isEmptyFolder(dir)) return { dir, name, created: true, parentName: parent.name };
      taken.add(key(name));
    }
    throw new Error("Koali couldn’t make a new folder for the project there. Choose an empty folder instead.");
  }
  function lockWhileSaving(state2, locked) {
    state2.set("ui.modalLocked", locked, { trackDirty: false });
    for (const id of ["btn-create-project", "btn-open-project", "btn-import-project"]) {
      const b = document.getElementById(id);
      if (b) b.disabled = locked;
    }
  }
  async function importProjectFlow(state2, { openFolder, ensureUser }) {
    const file = await pickFile({ description: "REFI-QDA project", accept: { "application/zip": [".qdpx"] } });
    if (!file) return;
    let read;
    try {
      read = await readQdpx(file, state2.get("user"));
    } catch (e) {
      console.error("REFI-QDA import failed:", e);
      alert(`Koali couldn’t import “${file.name}”. ${e.message || e}`);
      return;
    }
    const { result, origin } = read;
    const from = origin ? ` from ${escapeHtml(origin.replace(/\s+[\d.]+$/, ""))}` : "";
    const notComing = result.report.notices.filter((n) => n.level === "missing");
    const modal = showModal(state2, "refi-import", `
    <div class="modal-header"><h2>Import “${escapeHtml(result.project.name)}”</h2><button class="modal-close" id="refi-import-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p>This project${from} has ${escapeHtml(countLine(result.report.counts))}.</p>
      ${noticeList(notComing, "Won’t be imported")}
      <p>Choose a folder to save it in. Nothing already in that folder will be changed.</p>
      <p class="refi-report-footnote" id="refi-import-progress"></p>
    </div>
    <div class="modal-footer">
      <button class="btn" id="refi-import-cancel">Cancel</button>
      <button class="btn btn-primary" id="refi-import-go">Choose folder…</button>
    </div>`);
    const progress = modal.querySelector("#refi-import-progress");
    const goBtn = modal.querySelector("#refi-import-go");
    let busy = false;
    const cancel = () => {
      if (!busy) closeModal(state2);
    };
    modal.querySelector("#refi-import-close").addEventListener("click", cancel);
    modal.querySelector("#refi-import-cancel").addEventListener("click", cancel);
    goBtn.addEventListener("click", async () => {
      if (busy) return;
      let parent;
      try {
        ensureUser();
        parent = await window.showDirectoryPicker({ mode: "readwrite" });
      } catch (e) {
        if (e?.name !== "AbortError") alert(e.message || String(e));
        return;
      }
      busy = true;
      goBtn.disabled = true;
      modal.querySelector("#refi-import-cancel").disabled = true;
      lockWhileSaving(state2, true);
      let target;
      try {
        target = await projectFolderIn(parent, result.project.name);
        const me = state2.get("user");
        await writeProjectFolder(target.dir, {
          projectId: result.project.projectId,
          created: result.project.created,
          docs: result.sources,
          shape: importResultToShape(result, { lead: me?.id }),
          baselineName: "import.json",
          onProgress: (i2, n) => {
            progress.textContent = `Saving… ${Math.round(100 * i2 / n)}%`;
          }
        });
        progress.textContent = "Opening the project…";
        busy = false;
        lockWhileSaving(state2, false);
        await openFolder(target.dir);
      } catch (e) {
        busy = false;
        lockWhileSaving(state2, false);
        console.error("Writing the imported project failed:", e);
        const where = target ? `the folder “${target.name}”` : "the folder you chose";
        progress.textContent = "";
        goBtn.disabled = false;
        modal.querySelector("#refi-import-cancel").disabled = false;
        alert(`Koali couldn’t finish saving the project (${e.message || e}). ${target ? `${where} may be incomplete; it won’t open as a project, so you can delete it and try again.` : ""}`);
        return;
      }
      const written = Object.values(state2.get("codings") || {}).reduce((n, c) => n + (c.segments || []).length, 0);
      const notices = [...result.report.notices];
      if (written !== result.report.counts.segments || (state2.get("sources.manifest") || []).length !== result.report.counts.documents) {
        notices.unshift({ level: "check", message: "What Koali read back from the folder doesn’t match what it imported. Check the project, and keep the .qdpx file." });
      }
      showImportReport(state2, result, target, notices);
    });
  }
  function showImportReport(state2, result, target, notices) {
    const where = target.created ? `It’s saved in a new folder, “${escapeHtml(target.name)}”, inside “${escapeHtml(target.parentName)}”.` : `It’s saved in the folder “${escapeHtml(target.name)}”.`;
    const modal = showModal(state2, "refi-import-report", `
    <div class="modal-header"><h2>Project imported</h2><button class="modal-close" id="refi-done-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p class="refi-report-headline">✓ Imported ${escapeHtml(countLine(result.report.counts))}.</p>
      <p>${where} Your .qdpx file hasn’t been changed.</p>
      ${reportSections(notices)}
    </div>
    <div class="modal-footer"><button class="btn btn-primary" id="refi-done-ok">Done</button></div>`);
    const close2 = () => closeModal(state2);
    modal.querySelector("#refi-done-close").addEventListener("click", close2);
    modal.querySelector("#refi-done-ok").addEventListener("click", close2);
  }
  async function readCodebook(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isZip(bytes)) {
      const { model } = fromQde(unpackQdpx(bytes).qde);
      return { codes: model.codes, sets: model.sets };
    }
    const text = new TextDecoder().decode(bytes);
    try {
      return fromQdc(text).model;
    } catch (e) {
      if (!/not a REFI-QDA codebook/.test(e.message)) throw e;
      try {
        const { model } = fromQde(text);
        return { codes: model.codes, sets: model.sets };
      } catch {
        throw e;
      }
    }
  }
  async function importCodebookFlow(state2) {
    const file = await pickFile({ description: "REFI-QDA codebook", accept: { "application/xml": [".qdc", ".xml"], "application/zip": [".qdpx"] } });
    if (!file) return;
    let book;
    try {
      book = await readCodebook(file);
    } catch (e) {
      console.error("Codebook import failed:", e);
      alert(`Koali couldn’t import “${file.name}”. ${e.message || e}`);
      return;
    }
    const merged = mergeImportedCodebook(
      { codes: state2.get("codebook.codes") || [], themes: state2.get("themes.themes") || [] },
      book,
      { userId: state2.get("user.id") || null }
    );
    const changed = merged.added || merged.themesAdded || merged.themesUpdated;
    if (changed) ops().importCodebook(merged);
    const lines = [];
    if (merged.added) lines.push(`${plural4(merged.added, "code was", "codes were")} added.`);
    if (merged.matched) lines.push(`${plural4(merged.matched, "code was", "codes were")} already in your codebook, so ${merged.matched === 1 ? "it was" : "they were"} left as ${merged.matched === 1 ? "it is" : "they are"}.`);
    if (merged.themesAdded) lines.push(`${plural4(merged.themesAdded, "theme was", "themes were")} added.`);
    if (merged.themesUpdated) lines.push(`${plural4(merged.themesUpdated, "existing theme gained", "existing themes gained")} codes from the file.`);
    if (!lines.length) lines.push("The file has no codes.");
    const modal = showModal(state2, "refi-codebook-report", `
    <div class="modal-header"><h2>${changed ? "Codebook imported" : "Nothing new to import"}</h2><button class="modal-close" id="refi-cb-close">&times;</button></div>
    <div class="modal-body refi-report">
      <p class="refi-report-headline">${changed ? "✓ " : ""}From “${escapeHtml(file.name)}”:</p>
      <ul class="refi-report-notes">${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>
      ${noticeList(merged.notices)}
      ${changed ? '<p class="refi-report-footnote">Changed your mind? Press Ctrl+Z (⌘Z on a Mac) to undo the import.</p>' : ""}
    </div>
    <div class="modal-footer"><button class="btn btn-primary" id="refi-cb-ok">Done</button></div>`);
    const close2 = () => closeModal(state2);
    modal.querySelector("#refi-cb-close").addEventListener("click", close2);
    modal.querySelector("#refi-cb-ok").addEventListener("click", close2);
  }

  // app/js/sync/store.js
  var MAX_ALTS = 5;
  function createStore() {
    const entities = /* @__PURE__ */ new Map();
    const byKind = /* @__PURE__ */ new Map();
    const devices = /* @__PURE__ */ new Map();
    let stamp = 0;
    const changed = /* @__PURE__ */ new Set();
    function entity(key, create) {
      let e = entities.get(key);
      if (!e && create) {
        e = { fields: /* @__PURE__ */ new Map(), i: null, ic: null, stamp: 0 };
        entities.set(key, e);
        const { kind } = splitKey(key);
        if (!byKind.has(kind)) byKind.set(kind, /* @__PURE__ */ new Set());
        byKind.get(kind).add(key);
      }
      return e;
    }
    const concurrent = (winner, loser) => loser.d !== winner.d && loser.d !== "baseline" && (winner.b == null || winner.b < loser.h);
    function mergeField(key, name, [v, h, b], d, u) {
      const e = entity(key, true);
      const cur = e.fields.get(name);
      const rec = { v, h, b: b ?? null, d, u };
      if (!cur) {
        e.fields.set(name, rec);
        bump(key, e);
        return true;
      }
      if (h === cur.h) {
        const a = JSON.stringify(v), b3 = JSON.stringify(cur.v);
        if (a <= b3) return false;
        e.fields.set(name, cur.alts ? { ...rec, alts: cur.alts } : rec);
        bump(key, e);
        return true;
      }
      if (h > cur.h) {
        const alts = [cur, ...cur.alts || []].filter((a) => concurrent(rec, a));
        if (alts.length) rec.alts = dedupe2(alts);
        e.fields.set(name, rec);
        bump(key, e);
        return true;
      }
      if (concurrent(cur, rec) && !(cur.alts || []).some((a) => a.h === h)) {
        cur.alts = dedupe2([...cur.alts || [], rec]);
        bump(key, e);
      }
      return false;
    }
    function dedupe2(alts) {
      const seen = /* @__PURE__ */ new Set();
      return alts.filter((a) => !seen.has(a.h) && seen.add(a.h)).sort((x3, y) => x3.h < y.h ? 1 : -1).slice(0, MAX_ALTS).map(({ alts: _drop, ...a }) => a);
    }
    function mergeCreation(key, i2, ic) {
      const e = entity(key, true);
      if (e.ic == null || ic < e.ic || ic === e.ic && JSON.stringify(i2) > JSON.stringify(e.i)) {
        e.i = i2;
        e.ic = ic;
        bump(key, e);
        return true;
      }
      return false;
    }
    function bump(key, e) {
      e.stamp = ++stamp;
      changed.add(key);
    }
    function mergeEntities(ents, { device, user = null } = {}) {
      let n = 0;
      for (const [key, fields] of Object.entries(ents || {})) {
        let touched = false;
        if (fields._i && fields._ic) touched = mergeCreation(key, fields._i, fields._ic) || touched;
        for (const [name, t] of Object.entries(fields)) {
          if (name === "_i" || name === "_ic") continue;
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
      noteDevice(device, info) {
        devices.set(device, { ...devices.get(device) || {}, ...info });
      },
      devices: () => devices,
      has: (key) => entities.has(key),
      get: (key) => entities.get(key) || null,
      field: (key, name) => entities.get(key)?.fields.get(name) || null,
      value: (key, name) => entities.get(key)?.fields.get(name)?.v,
      keys: (kind) => byKind.get(kind) || /* @__PURE__ */ new Set(),
      /** All field records of an entity whose name starts with `prefix` (set members, attributes). */
      prefixed(key, prefix) {
        const out = [];
        const e = entities.get(key);
        if (e) {
          for (const [name, rec] of e.fields) if (name.startsWith(prefix)) out.push([name.slice(prefix.length), rec]);
        }
        return out;
      },
      get stamp() {
        return stamp;
      },
      takeChanged() {
        const c = [...changed];
        changed.clear();
        return c;
      },
      size: () => entities.size
    };
  }

  // app/js/sync/journal.js
  function createJournal({ projectId, device, user, writer }) {
    let entities = {};
    let seq = 0, sealed = 0, dirty = false;
    return {
      get device() {
        return device;
      },
      get writer() {
        return writer;
      },
      get dirty() {
        return dirty;
      },
      get seq() {
        return seq;
      },
      get sealed() {
        return sealed;
      },
      get entities() {
        return entities;
      },
      setUser(u) {
        user = u;
      },
      setField(key, name, tuple) {
        (entities[key] ||= {})[name] = tuple;
        dirty = true;
      },
      setCreation(key, i2, ic) {
        const e = entities[key] ||= {};
        if (!e._ic || ic < e._ic) {
          e._i = i2;
          e._ic = ic;
          dirty = true;
        }
      },
      /**
       * Take over the fields already in this device's head file (from an earlier
       * session), so rewriting the head never drops them. Higher clocks win.
       */
      adopt(other, { seq: otherSeq = 0, sealed: otherSealed = 0 } = {}) {
        for (const [key, fields] of Object.entries(other || {})) {
          const mine = entities[key] ||= {};
          for (const [name, t] of Object.entries(fields)) {
            if (name === "_i" || name === "_ic") continue;
            if (!mine[name] || t[1] > mine[name][1]) mine[name] = t;
          }
          if (fields._ic && (!mine._ic || fields._ic < mine._ic)) {
            mine._i = fields._i;
            mine._ic = fields._ic;
          }
        }
        seq = Math.max(seq, otherSeq);
        sealed = Math.max(sealed, otherSealed);
      },
      /** The head file's text; bumps the sequence number. */
      serialize() {
        seq++;
        return serializeJournal({ projectId, device, writer, user, seq, sealed, entities });
      },
      markClean() {
        dirty = false;
      },
      markDirty() {
        dirty = true;
      },
      /** A copy of the current fields, to seal (anything written after this stays in the head). */
      snapshot() {
        return JSON.parse(JSON.stringify(entities));
      },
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
            if (name === "_i" || name === "_ic") continue;
            if (!old[name] || old[name][1] !== t[1]) keep[name] = t;
          }
          if (fields._ic && old._ic !== fields._ic) {
            keep._i = fields._i;
            keep._ic = fields._ic;
          }
          if (Object.keys(keep).length) next[key] = keep;
        }
        entities = next;
        dirty = true;
      },
      /** Move to a new device id (another session was found writing this device's head). */
      fork(newDevice, newWriter) {
        device = newDevice;
        writer = newWriter;
        seq = 0;
        sealed = 0;
        dirty = true;
      }
    };
  }

  // app/js/sync/engine.js
  var clone = (v) => v === void 0 ? null : JSON.parse(JSON.stringify(v));
  function createEngine({ projectId, device, user, writer, now = () => Date.now() }) {
    const store = createStore();
    let clock = createClock(device, now);
    const journal = createJournal({ projectId, device, user, writer });
    const listeners = /* @__PURE__ */ new Set();
    let readOnly = null;
    let me = user;
    const emit = (ev) => {
      for (const l of listeners) l(ev);
    };
    return {
      store,
      journal,
      get projectId() {
        return projectId;
      },
      get device() {
        return journal.device;
      },
      get user() {
        return me;
      },
      get readOnly() {
        return readOnly;
      },
      setReadOnly(reason) {
        readOnly = reason || null;
        emit({ readOnly });
      },
      setUser(u) {
        me = u;
        journal.setUser(u);
      },
      onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      /**
       * Apply local changes: [{ key, field, value }] and/or [{ key, create: {...} }].
       * Returns an undo record, or null if read-only.
       */
      write(changes, meta = {}) {
        if (readOnly) return null;
        for (const c of changes) {
          const ok = c.create ? validCreation(c.key, c.create) : validField(c.field, c.value);
          if (!ok) throw new TypeError(`Koali tried to save an invalid value for ${c.key} ${c.create ? "(new)" : c.field}`);
        }
        const record = { label: meta.label || "", changes: [], created: [] };
        for (const c of changes) {
          if (c.create) {
            if (store.get(c.key)?.ic) continue;
            const ic = clock.next();
            const i2 = clone(c.create);
            journal.setCreation(c.key, i2, ic);
            store.mergeCreation(c.key, i2, ic);
            record.created.push(c.key);
            continue;
          }
          const cur = store.field(c.key, c.field);
          const value = clone(c.value);
          if (cur && JSON.stringify(cur.v) === JSON.stringify(value)) continue;
          const h = clock.next(cur?.h);
          const t = [value, h, cur?.h ?? null];
          journal.setField(c.key, c.field, t);
          store.mergeField(c.key, c.field, t, journal.device, me);
          record.changes.push({ key: c.key, field: c.field, before: cur ? clone(cur.v) : void 0, after: value, h });
        }
        if (record.changes.length || record.created.length) emit({ local: record, meta });
        return record;
      },
      /** Merge a baseline or another device's journal. */
      mergeFile(entities, { device: d, user: u = null, seq, written } = {}) {
        if (d && d !== "baseline") store.noteDevice(d, { user: u, seq, written });
        const n = store.mergeEntities(entities, { device: d, user: u });
        if (n) emit({ remote: n });
        return n;
      },
      /** Continue this device's own journal from its head file (fields kept, clock moved past them). */
      adoptOwn(head) {
        journal.adopt(head.entities, head);
        for (const fields of Object.values(head.entities)) {
          for (const [name, t] of Object.entries(fields)) if (name !== "_i" && name !== "_ic") clock.observe(t[1]);
          if (fields._ic) clock.observe(fields._ic);
        }
        store.mergeEntities(head.entities, { device: journal.device, user: head.user ?? me });
      },
      /** Another session writes this device's head: continue as a new device. */
      fork(newDevice, newWriter) {
        const old = clock;
        journal.fork(newDevice, newWriter);
        clock = createClock(newDevice, now);
        clock.observe(old.next());
      }
    };
  }

  // app/js/sync/journal-io.js
  var SEAL_BYTES = 256 * 1024;
  var FULL_RESCAN_MS = 6e4;
  var SKEW_NOTICE_MS = 60 * 60 * 1e3;
  function createJournalIO({ root, engine, now = () => Date.now(), onEvent = () => {
  }, sealBytes = SEAL_BYTES }) {
    const seen = /* @__PURE__ */ new Map();
    const sealedRead = /* @__PURE__ */ new Set();
    const presence = /* @__PURE__ */ new Map();
    const status = { unreadable: /* @__PURE__ */ new Set(), torn: /* @__PURE__ */ new Set(), lastPoll: 0, lastFlush: 0, newer: false };
    let known = null;
    let ownHeadProblem = false;
    let lastFullScan = 0;
    let writes = 0;
    engine.onChange((ev) => {
      if (ev.local) writes++;
    });
    const ownDir = () => `koali/coders/${engine.device}`;
    async function readBaselines() {
      const dir = await getDir(root, "koali/baseline");
      for (const [name, handle] of await list(dir)) {
        if (handle.kind !== "file" || !name.endsWith(".json")) continue;
        const path = `koali/baseline/${name}`;
        if (sealedRead.has(path)) continue;
        try {
          const r = await readText(dir, name);
          const p = r && parseBaseline(r.text);
          if (p?.ok) {
            engine.mergeFile(p.baseline.entities, { device: "baseline" });
            sealedRead.add(path);
            status.unreadable.delete(path);
          } else if (p?.reason === "newer") markNewer();
          else status.torn.add(path);
        } catch {
          status.unreadable.add(path);
        }
      }
    }
    function markNewer() {
      if (!status.newer) {
        status.newer = true;
        engine.setReadOnly("newer-version");
        onEvent({ type: "newer-version" });
      }
    }
    async function openOwn() {
      ownHeadProblem = false;
      const dir = await getDir(root, ownDir());
      if (!dir) return;
      let r;
      try {
        r = await readText(dir, "head.json");
      } catch {
        ownHeadProblem = true;
        return;
      }
      if (!r) return;
      const p = parseJournal(r.text);
      if (!p.ok) {
        if (p.reason === "newer") markNewer();
        else ownHeadProblem = true;
        return;
      }
      if (p.journal.projectId && p.journal.projectId !== engine.projectId) {
        ownHeadProblem = true;
        return;
      }
      engine.adoptOwn(p.journal);
      known = { writer: p.journal.writer, seq: p.journal.seq };
    }
    function mergeJournal(path, j, deviceFromPath) {
      const device = j.device || deviceFromPath;
      engine.mergeFile(j.entities, { device, user: j.user, seq: j.seq, written: j.written });
      let maxAhead = 0;
      for (const fields of Object.values(j.entities)) for (const [n, t] of Object.entries(fields)) if (n !== "_i" && n !== "_ic") maxAhead = Math.max(maxAhead, aheadBy(t[1], now()));
      if (maxAhead > SKEW_NOTICE_MS) onEvent({ type: "clock-skew", device, user: j.user, aheadMs: maxAhead });
    }
    async function poll({ full = false } = {}) {
      const t = now();
      const fullScan = full || t - lastFullScan > FULL_RESCAN_MS;
      if (fullScan) lastFullScan = t;
      let merged = 0;
      await readBaselines();
      const codersDir = await getDir(root, "koali/coders");
      for (const [devName, devHandle] of await list(codersDir)) {
        if (devHandle.kind !== "directory") continue;
        for (const [name, fh] of await list(devHandle)) {
          if (fh.kind !== "file" || !/\.json$/i.test(name)) continue;
          const path = `koali/coders/${devName}/${name}`;
          const own = devName === engine.device && name === "head.json";
          if (own) continue;
          if (sealedRead.has(path)) continue;
          const st = await stat(fh);
          if (!st) {
            status.unreadable.add(path);
            continue;
          }
          const prev = seen.get(path);
          if (!fullScan && prev && prev.lastModified === st.lastModified && prev.size === st.size) continue;
          let text;
          try {
            text = await st.file.text();
          } catch {
            status.unreadable.add(path);
            continue;
          }
          status.unreadable.delete(path);
          const p = parseJournal(text);
          if (!p.ok) {
            if (p.reason === "newer") markNewer();
            else if (p.reason === "torn") status.torn.add(path);
            continue;
          }
          status.torn.delete(path);
          seen.set(path, { lastModified: st.lastModified, size: st.size });
          mergeJournal(path, p.journal, devName);
          if (/^sealed-\d+\.json$/.test(name)) sealedRead.add(path);
          merged++;
        }
      }
      await readPresence();
      status.lastPoll = now();
      return merged;
    }
    async function readPresence() {
      const dir = await getDir(root, "koali/presence");
      for (const [name, fh] of await list(dir)) {
        if (fh.kind !== "file" || !name.endsWith(".json")) continue;
        const device = name.slice(0, -5);
        if (device === engine.device) continue;
        try {
          const st = await stat(fh);
          if (!st) continue;
          const info = JSON.parse(await st.file.text());
          if (info && typeof info.at === "string") presence.set(device, { userId: info.userId || null, name: info.name || null, at: info.at });
        } catch {
        }
      }
    }
    async function flush() {
      if (engine.readOnly || !engine.journal.dirty) return false;
      const startWrites = writes;
      let dir = await getDir(root, ownDir(), { create: true });
      let foreign = ownHeadProblem;
      if (!foreign) {
        let r = null;
        try {
          r = await readText(dir, "head.json");
        } catch {
          foreign = true;
        }
        if (r) {
          const p = parseJournal(r.text);
          if (!p.ok) foreign = true;
          else {
            const ours = p.journal.writer === engine.journal.writer;
            const asAdopted = known && p.journal.writer === known.writer && p.journal.seq === known.seq;
            if (!ours && !asAdopted) {
              foreign = true;
              engine.mergeFile(p.journal.entities, { device: p.journal.device, user: p.journal.user, seq: p.journal.seq });
            }
          }
        }
      }
      if (foreign) {
        engine.fork(uuid(), uuid());
        ownHeadProblem = false;
        known = null;
        onEvent({ type: "forked", device: engine.device });
        dir = await getDir(root, ownDir(), { create: true });
      }
      let text = engine.journal.serialize();
      if (text.length > sealBytes) {
        const taken = (await list(dir)).map(([n2]) => /^sealed-(\d+)\.json$/.exec(n2)).filter(Boolean).map((m) => Number(m[1]));
        const n = Math.max(engine.journal.sealed, ...taken, 0) + 1;
        const snapshot = engine.journal.snapshot();
        const sealedText = serializeJournal({
          projectId: engine.projectId,
          device: engine.device,
          writer: engine.journal.writer,
          user: engine.user,
          seq: engine.journal.seq,
          sealed: n,
          entities: snapshot
        });
        await writeFile(dir, `sealed-${n}.json`, sealedText);
        const back = await readText(dir, `sealed-${n}.json`);
        if (!back || !parseJournal(back.text).ok) throw new Error("Koali couldn’t verify a saved part of your work. It will try again.");
        sealedRead.add(`${ownDir()}/sealed-${n}.json`);
        engine.journal.sealed_(n, snapshot);
        text = engine.journal.serialize();
      }
      await writeFile(dir, "head.json", text);
      known = { writer: engine.journal.writer, seq: engine.journal.seq };
      if (writes === startWrites) engine.journal.markClean();
      status.lastFlush = now();
      return true;
    }
    async function heartbeat(name) {
      await writePath(root, `koali/presence/${engine.device}.json`, JSON.stringify({ device: engine.device, userId: engine.user, name: name || null, at: new Date(now()).toISOString() }));
    }
    return {
      readBaselines,
      openOwn,
      poll,
      flush,
      heartbeat,
      /** Baselines listed but not (yet) readable: the project isn't complete here. */
      baselinesPending: () => [...status.unreadable, ...status.torn].filter((p) => p.startsWith("koali/baseline/")),
      presence: () => presence,
      status,
      /** Devices seen in the last `ms`, other than this one. */
      here(ms = 12e4) {
        const out = [];
        for (const [device, info] of presence) if (now() - Date.parse(info.at) < ms) out.push({ device, ...info });
        return out;
      }
    };
  }

  // app/js/sync/projection.js
  var hlcIso = (h) => {
    const p = parseHlc(h);
    return p && p.ms > 0 ? new Date(p.ms).toISOString() : null;
  };
  var HOUSEKEEPING = /* @__PURE__ */ new Set(["pos", "apos", "parentOff"]);
  var latest = (e) => {
    let best = null;
    for (const [name, r] of e.fields) if (!HOUSEKEEPING.has(name) && (!best || r.h > best.h)) best = r;
    return best;
  };
  var isPos2 = (p) => p != null && typeof p === "object" && Number.isFinite(p.x) && Number.isFinite(p.y);
  var val = (e, name, dflt2 = void 0) => {
    const r = e.fields.get(name);
    return r === void 0 || r.v === null || r.v === void 0 ? dflt2 : r.v;
  };
  var fieldH = (e, name) => e.fields.get(name)?.h || "";
  var byId = (k) => splitKey(k).id;
  var same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function createProjector() {
    let prev = { segs: /* @__PURE__ */ new Map(), notes: /* @__PURE__ */ new Map(), codings: /* @__PURE__ */ new Map(), parts: {} };
    function project(store, { texts = /* @__PURE__ */ new Map(), me = null, coderFilter = "all" } = {}) {
      let skipped = 0;
      const users = /* @__PURE__ */ new Map();
      for (const key of [...store.keys("user")].sort()) {
        const e = store.get(key);
        users.set(byId(key), { id: byId(key), name: val(e, "name", null), color: val(e, "color", null), sameAs: val(e, "sameAs", null) });
      }
      const canonCache = /* @__PURE__ */ new Map();
      const canon = (id) => {
        if (!id) return id;
        if (canonCache.has(id)) return canonCache.get(id);
        const seen = /* @__PURE__ */ new Set();
        let cur = id;
        while (users.get(cur)?.sameAs && !seen.has(cur)) {
          seen.add(cur);
          cur = users.get(cur).sameAs;
        }
        const out = seen.has(cur) ? id : cur;
        canonCache.set(id, out);
        return out;
      };
      const pe = store.get("project");
      const project2 = {
        name: pe ? val(pe, "name", "Untitled Project") : "Untitled Project",
        description: pe ? val(pe, "description", "") : "",
        settings: pe ? val(pe, "settings", {}) : {},
        lead: pe ? val(pe, "lead", null) : null,
        independentCoding: pe ? !!val(pe, "independentCoding", false) : false,
        created: pe?.i?.created || null
      };
      const meC = canon(me);
      const leadC = canon(project2.lead);
      const independentForMe = project2.independentCoding && meC !== leadC;
      const rawCodes = /* @__PURE__ */ new Map();
      for (const key of store.keys("code")) {
        const e = store.get(key);
        if (!e.fields.has("name") && !e.i) continue;
        rawCodes.set(byId(key), e);
      }
      const mergeEdge = /* @__PURE__ */ new Map();
      for (const [id, e] of rawCodes) {
        const t = val(e, "mergedInto", null);
        if (t && t !== id && rawCodes.has(t)) mergeEdge.set(id, { to: t, h: fieldH(e, "mergedInto") });
      }
      breakCycles(mergeEdge);
      const resolveMerge = (id) => {
        const seen = /* @__PURE__ */ new Set();
        let cur = id;
        while (mergeEdge.has(cur) && !seen.has(cur)) {
          seen.add(cur);
          cur = mergeEdge.get(cur).to;
        }
        return cur;
      };
      const parentEdge = /* @__PURE__ */ new Map();
      for (const [id, e] of rawCodes) {
        const raw = val(e, "parentId", null);
        if (!raw || !rawCodes.has(raw)) continue;
        const p = resolveMerge(raw);
        if (p !== id) parentEdge.set(id, { to: p, h: fieldH(e, "parentId") });
      }
      breakCycles(parentEdge);
      const deleted = (id) => !!val(rawCodes.get(id), "deleted", false);
      const retired = (id) => mergeEdge.has(id);
      const parentOf = (id) => parentEdge.get(id)?.to || null;
      const hiddenCache = /* @__PURE__ */ new Map();
      const hidden = (id) => {
        if (hiddenCache.has(id)) return hiddenCache.get(id);
        const seen = /* @__PURE__ */ new Set();
        let cur = id, out = false;
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          if (!rawCodes.has(cur) || deleted(cur)) {
            out = true;
            break;
          }
          cur = parentOf(cur);
        }
        hiddenCache.set(id, out);
        return out;
      };
      const liveCode = (id) => rawCodes.has(id) && !retired(id) && !hidden(id);
      const resolveCode = (id) => {
        const r = resolveMerge(id);
        return liveCode(r) ? r : null;
      };
      const codes = [];
      for (const [id, e] of rawCodes) {
        if (!liveCode(id)) continue;
        const last = latest(e);
        const p = parentOf(id);
        codes.push({
          id,
          name: val(e, "name", "Unnamed code"),
          description: val(e, "description", ""),
          color: val(e, "color", "#999999"),
          parentId: p && liveCode(p) ? p : null,
          order: val(e, "order", null),
          created: e.i?.created || hlcIso(e.ic) || null,
          createdBy: canon(e.i?.createdBy) || null,
          modified: hlcIso(last?.h) || e.i?.modified || null,
          modifiedBy: canon(last?.u) || canon(e.i?.modifiedBy) || null,
          children: [],
          deleted: false
        });
      }
      codes.sort((a, b) => ord(a.order) - ord(b.order) || String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
      const codeIndex = new Map(codes.map((c) => [c.id, c]));
      const codeOrder = new Map(codes.map((c, k) => [c.id, k]));
      for (const c of codes) if (c.parentId) codeIndex.get(c.parentId)?.children.push(c.id);
      const manifest = [];
      const liveSources = /* @__PURE__ */ new Set();
      for (const key of store.keys("source")) {
        const e = store.get(key);
        if (!e.i || val(e, "deleted", false)) continue;
        try {
          const id = byId(key);
          const attributes = {};
          for (const [name, rec] of store.prefixed(key, "a.").sort(([x3], [y]) => x3 < y ? -1 : x3 > y ? 1 : 0)) if (rec.v != null) Object.defineProperty(attributes, name, { value: String(rec.v), enumerable: true, writable: true, configurable: true });
          manifest.push({
            id,
            ...e.i,
            filename: e.i.textFile,
            textModel: "canonical",
            title: val(e, "title", e.i.originalName || "Untitled document"),
            description: val(e, "description", ""),
            attributes,
            importedBy: canon(e.i.importedBy) || null,
            duration: null,
            textAvailable: texts.has(id)
          });
          liveSources.add(id);
        } catch {
          skipped++;
        }
      }
      manifest.sort((a, b) => String(a.imported).localeCompare(String(b.imported)) || a.id.localeCompare(b.id));
      const sourceOrder = new Map(manifest.map((m, k) => [m.id, k]));
      const groups = [];
      for (const key of store.keys("group")) {
        const e = store.get(key);
        if (val(e, "deleted", false) || !e.fields.has("name")) continue;
        const sourceIds = store.prefixed(key, "m.").filter(([sid, r]) => r.v === true && liveSources.has(sid)).map(([sid]) => sid).sort((x3, y) => sourceOrder.get(x3) - sourceOrder.get(y));
        groups.push({ id: byId(key), name: val(e, "name", "Group"), sourceIds, created: e.i?.created || hlcIso(e.fields.get("name")?.h) });
      }
      groups.sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
      const filter = independentForMe ? "me" : coderFilter || "all";
      const visible = (seg) => filter === "all" ? true : filter === "me" ? seg.createdBy === meC : seg.createdBy === canon(filter);
      const noteRaw = [];
      const noteForSeg = /* @__PURE__ */ new Map();
      for (const key of store.keys("note")) {
        const e = store.get(key);
        if (val(e, "deleted", false) || !e.i && !e.fields.has("title")) continue;
        const id = byId(key);
        noteRaw.push([key, e]);
        const linkedTo = val(e, "linkedTo", null);
        if (linkedTo?.type === "segment" && typeof linkedTo.id === "string") {
          const cur = noteForSeg.get(linkedTo.id);
          const mine = { id, ic: e.ic || "" };
          if (!cur || mine.ic < cur.ic || mine.ic === cur.ic && id < cur.id) noteForSeg.set(linkedTo.id, mine);
        }
      }
      const liveNotes = new Set(noteRaw.map(([k]) => byId(k)));
      const noteList = [];
      const nextNotes = /* @__PURE__ */ new Map();
      for (const [key, e] of noteRaw) {
        try {
          const id = byId(key);
          const last = latest(e);
          const createdBy = canon(e.i?.createdBy) || null;
          const modifiedBy = canon(last?.u) || canon(e.i?.modifiedBy) || null;
          const linkedNotes = store.prefixed(key, "l.").filter(([n, r]) => r.v === true && liveNotes.has(n)).map(([n]) => n).sort();
          const fp = `${e.stamp}|${createdBy}|${modifiedBy}|${linkedNotes.join(",")}`;
          let note = prev.notes.get(id);
          if (!note || note._fp !== fp) {
            note = {
              id,
              type: val(e, "type", "analytic"),
              title: val(e, "title", "Untitled Note"),
              content: val(e, "content", ""),
              linkedTo: val(e, "linkedTo", null),
              created: e.i?.created || hlcIso(e.ic),
              createdBy,
              modified: hlcIso(last?.h) || e.i?.modified || null,
              modifiedBy,
              tags: store.prefixed(key, "t.").filter(([, r]) => r.v === true).map(([t]) => t).sort(),
              linkedNotes
            };
            Object.defineProperty(note, "_fp", { value: fp, enumerable: false });
          }
          nextNotes.set(id, note);
          noteList.push({ note, ic: e.ic || "" });
        } catch {
          skipped++;
        }
      }
      const allBySource = /* @__PURE__ */ new Map();
      const review = { unplaced: [], toCheck: [] };
      const missingTexts = /* @__PURE__ */ new Set();
      const visibleSegIds = /* @__PURE__ */ new Set();
      let pendingSegments = 0;
      const nextSegs = /* @__PURE__ */ new Map();
      for (const key of store.keys("seg")) {
        try {
          const e = store.get(key);
          if (!e.i || val(e, "deleted", false)) continue;
          const i2 = e.i;
          if (!liveSources.has(i2.sourceId)) continue;
          const codeId = resolveCode(i2.codeId);
          if (!codeId) {
            if (!rawCodes.has(resolveMerge(i2.codeId))) pendingSegments++;
            continue;
          }
          const id = byId(key);
          const text = texts.get(i2.sourceId);
          if (text === void 0) missingTexts.add(i2.sourceId);
          const checked = !!val(e, "checked", false);
          const noteId = noteForSeg.get(id)?.id || null;
          const createdBy = canon(i2.createdBy) || null;
          const segText = i2.unplaced ? i2.legacyText || "" : text === void 0 ? i2.legacyText || "" : text.slice(i2.start?.offset ?? 0, i2.end?.offset ?? 0);
          const fp = `${e.stamp}|${codeId}|${noteId}|${createdBy}|${segText.length}|${segText.slice(0, 32)}`;
          let seg = prev.segs.get(id);
          if (!seg || seg._fp !== fp) {
            seg = {
              id,
              codeId,
              start: i2.start,
              end: i2.end,
              text: segText,
              speaker: i2.speaker ?? null,
              created: i2.created || hlcIso(e.ic),
              createdBy,
              noteId,
              selectionId: i2.selectionId || null,
              ...i2.unplaced ? { unplaced: true } : {},
              ...i2.legacyText != null ? { legacyText: i2.legacyText } : {},
              ...i2.status ? { status: i2.status } : {},
              checked
            };
            Object.defineProperty(seg, "_fp", { value: fp, enumerable: false });
          }
          nextSegs.set(id, seg);
          const shown = visible(seg);
          if (shown) visibleSegIds.add(id);
          if (i2.unplaced) {
            if (shown && !checked) review.unplaced.push({ sourceId: i2.sourceId, segment: seg });
            continue;
          }
          if (shown && i2.status === "ambiguous" && !checked) review.toCheck.push({ sourceId: i2.sourceId, segment: seg });
          if (!allBySource.has(i2.sourceId)) allBySource.set(i2.sourceId, []);
          allBySource.get(i2.sourceId).push(seg);
        } catch {
          skipped++;
        }
      }
      review.unplaced.sort((a, b) => a.segment.id.localeCompare(b.segment.id));
      review.toCheck.sort((a, b) => a.segment.id.localeCompare(b.segment.id));
      const codings = {};
      const nextCodings = /* @__PURE__ */ new Map();
      for (const src of manifest) {
        const all = (allBySource.get(src.id) || []).sort((a, b) => (a.start?.offset ?? 0) - (b.start?.offset ?? 0) || a.id.localeCompare(b.id));
        const segs = filter === "all" ? all : all.filter(visible);
        const old = prev.codings.get(src.id);
        const reuse = old && old.segments.length === segs.length && old.segments.every((s, k) => s === segs[k]);
        const obj = reuse ? old : { sourceId: src.id, version: segs.length, segments: segs };
        codings[src.id] = obj;
        nextCodings.set(src.id, obj);
      }
      const notesShown = noteList.filter(({ note: n }) => !(independentForMe && n.linkedTo?.type === "segment" && !visibleSegIds.has(n.linkedTo.id)));
      notesShown.sort((a, b) => String(a.ic).localeCompare(String(b.ic)) || a.note.id.localeCompare(b.note.id));
      const items = {};
      for (const { note } of notesShown) items[note.id] = note;
      const themes = [];
      const liveThemes = /* @__PURE__ */ new Map();
      for (const key of store.keys("theme")) {
        const e = store.get(key);
        if (val(e, "deleted", false) || !e.fields.has("name")) continue;
        liveThemes.set(byId(key), e);
      }
      const themeParent = /* @__PURE__ */ new Map();
      for (const [id, e] of liveThemes) {
        const p = val(e, "parentId", null);
        if (p && val(e, "parentOff", null) === fieldH(e, "parentId")) continue;
        if (p && p !== id && liveThemes.has(p)) themeParent.set(id, { to: p, h: fieldH(e, "parentId") });
      }
      breakCycles(themeParent);
      for (const [id, e] of liveThemes) {
        const codeIds = [...new Set(store.prefixed(`theme:${id}`, "m.").filter(([, r]) => r.v === true).map(([cid]) => resolveCode(cid)).filter(Boolean))].sort((x3, y) => codeOrder.get(x3) - codeOrder.get(y));
        const last = latest(e);
        themes.push({
          id,
          name: val(e, "name", "Theme"),
          description: val(e, "description", ""),
          color: val(e, "color", "#8B5CF6"),
          codeIds,
          noteId: val(e, "noteId", null),
          parentId: themeParent.get(id)?.to || null,
          childIds: [],
          depth: 0,
          allCodeIds: codeIds,
          created: e.i?.created || hlcIso(e.fields.get("name")?.h),
          createdBy: canon(e.i?.createdBy) || canon(e.fields.get("name")?.u) || null,
          modified: hlcIso(last?.h) || e.i?.modified || null,
          modifiedBy: canon(last?.u) || canon(e.i?.modifiedBy) || null,
          deleted: false
        });
      }
      themes.sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
      const themeIndex = new Map(themes.map((t) => [t.id, t]));
      for (const t of themes) if (t.parentId) themeIndex.get(t.parentId).childIds.push(t.id);
      for (const t of themes) {
        let d = 0;
        for (let p = t.parentId; p && d < 100; p = themeIndex.get(p)?.parentId) d++;
        t.depth = d;
      }
      const rollup = (t, seen = /* @__PURE__ */ new Set()) => {
        if (seen.has(t.id)) return [];
        seen.add(t.id);
        const out = new Set(t.codeIds);
        for (const ch of t.childIds) for (const c of rollup(themeIndex.get(ch), seen)) out.add(c);
        return [...out];
      };
      for (const t of themes) if (t.childIds.length) t.allCodeIds = rollup(t).sort((x3, y) => codeOrder.get(x3) - codeOrder.get(y));
      const placed = (e) => {
        const p = val(e, "pos", null), a = val(e, "apos", null);
        if (isPos2(p) && isPos2(a) && typeof a.over === "string" && a.over === fieldH(e, "pos") && (a.f || "") === (p.f || "")) return a.f ? { x: a.x, y: a.y, f: a.f } : { x: a.x, y: a.y };
        return p;
      };
      const mapThemes = {}, mapCodes = {}, autoThemes = {}, autoCodes = {};
      for (const t of themes) {
        const e = liveThemes.get(t.id);
        const p = placed(e), a = val(e, "apos", null);
        if (isPos2(p)) mapThemes[t.id] = p;
        if (isPos2(a)) autoThemes[t.id] = a;
      }
      for (const c of codes) {
        const e = rawCodes.get(c.id);
        const p = placed(e), a = val(e, "apos", null);
        if (isPos2(p)) mapCodes[c.id] = p;
        if (isPos2(a)) autoCodes[c.id] = a;
      }
      const saved = [];
      for (const key of store.keys("query")) {
        const e = store.get(key);
        if (val(e, "deleted", false) || !e.fields.has("name")) continue;
        saved.push({ id: byId(key), name: val(e, "name", "Query"), query: val(e, "def", {}), created: e.i?.created || hlcIso(e.fields.get("name")?.h) });
      }
      saved.sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
      const coderMap = /* @__PURE__ */ new Map();
      const addCoder = (id) => {
        const c = canon(id);
        if (c && !coderMap.has(c)) coderMap.set(c, { id: c, name: users.get(c)?.name || null, color: users.get(c)?.color || null, segments: 0, aliases: [] });
        return c;
      };
      for (const u of users.keys()) {
        const c = addCoder(u);
        if (c !== u) coderMap.get(c).aliases.push(u);
      }
      for (const info of store.devices().values()) if (info.user) addCoder(info.user);
      for (const segs of allBySource.values()) for (const s of segs) {
        const c = addCoder(s.createdBy);
        if (c && (!independentForMe || c === meC)) coderMap.get(c).segments++;
      }
      if (me) addCoder(me);
      for (const c of coderMap.values()) c.aliases.sort();
      const coders = [...coderMap.values()].sort((a, b) => (a.name || "￿").localeCompare(b.name || "￿") || a.id.localeCompare(b.id));
      const parts = {
        project: { ...project2, users: [...users.values()], independentForMe, coderFilter: filter },
        codes,
        manifest,
        groups,
        notesManifest: notesShown.map(({ note }) => ({ id: note.id })),
        items,
        themes,
        saved,
        review,
        coders,
        themeMap: { themes: mapThemes, codes: mapCodes, autoThemes, autoCodes }
      };
      for (const k of Object.keys(parts)) {
        const old = prev.parts[k];
        if (!old) continue;
        const unchanged = k === "items" ? sameMembers(old, parts[k]) : same(old, parts[k]);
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
        resolveCode
      };
    }
    return { project };
  }
  var sameMembers = (a, b) => {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k, n) => k === kb[n] && a[k] === b[k]);
  };
  var ord = (o) => typeof o === "number" && Number.isFinite(o) ? o : Number.MAX_SAFE_INTEGER;
  function breakCycles(edges) {
    const state2 = /* @__PURE__ */ new Map();
    for (const start of [...edges.keys()]) {
      if (state2.get(start) === 2) continue;
      const path = [];
      let cur = start;
      while (cur && edges.has(cur) && state2.get(cur) !== 2) {
        if (state2.get(cur) === 1) {
          const at = path.indexOf(cur);
          const cycle = path.slice(at);
          let newest = cycle[0];
          for (const id of cycle) if (edges.get(id).h > edges.get(newest).h) newest = id;
          edges.delete(newest);
          break;
        }
        state2.set(cur, 1);
        path.push(cur);
        cur = edges.get(cur).to;
      }
      for (const id of path) state2.set(id, 2);
    }
  }

  // app/js/sync/ops.js
  var nowIso = () => (/* @__PURE__ */ new Date()).toISOString();
  function createOps(engine, { view, onRecord = () => {
  }, onSettle = () => {
  } }) {
    const me = () => engine.user;
    const write = (changes, label, meta = {}) => {
      guardLoops(changes);
      const rec = engine.write(changes, { label, ...meta });
      if (rec && (rec.changes.length || rec.created.length)) onRecord(rec, meta);
      return rec;
    };
    const f = (kind, id, field, value) => ({ key: keyOf(kind, id), field, value });
    const liveCodes = () => view().codebook.codes;
    const codeById = (id) => liveCodes().find((c) => c.id === id) || null;
    const isLead = () => {
      const v = view();
      return v.canon(me()) === v.canon(v.project.lead);
    };
    const independentBlocks = () => {
      const v = view();
      return v.project.independentCoding && !isLead();
    };
    function isSelfOrDescendant2(ancestorId, id) {
      const byId2 = new Map(liveCodes().map((c) => [c.id, c]));
      const seen = /* @__PURE__ */ new Set();
      for (let cur = id; cur != null && !seen.has(cur); cur = byId2.get(cur)?.parentId) {
        if (cur === ancestorId) return true;
        seen.add(cur);
      }
      return false;
    }
    function guardLoops(changes) {
      const wanted = /* @__PURE__ */ new Map(), deleting = /* @__PURE__ */ new Set(), restoring = /* @__PURE__ */ new Set(), created = /* @__PURE__ */ new Set();
      for (const c of changes) {
        if (typeof c.key !== "string" || !c.key.startsWith("theme:")) continue;
        const id = c.key.slice(6);
        if (c.create) created.add(id);
        else if (c.field === "parentId") wanted.set(id, typeof c.value === "string" ? c.value : null);
        else if (c.field === "deleted") (c.value ? deleting : restoring).add(id);
      }
      if (!wanted.size && !deleting.size && !restoring.size) return;
      const store = engine.store;
      const liveNow = /* @__PURE__ */ new Set();
      for (const key of store.keys("theme")) {
        const e = store.get(key);
        if (e && !store.value(key, "deleted") && e.fields.has("name")) liveNow.add(splitKey(key).id);
      }
      const graph = (live) => {
        const m = /* @__PURE__ */ new Map();
        for (const id of live) {
          const e = parentEdge(id);
          if (e && live.has(e.to)) m.set(id, e);
        }
        return m;
      };
      const now = graph(liveNow);
      const shown = new Map(now);
      breakCycles(shown);
      const hidden = [...now.keys()].filter((id) => !shown.has(id) && !wanted.has(id));
      if (!hidden.length) return;
      const liveAfter = /* @__PURE__ */ new Set([...liveNow, ...restoring, ...created]);
      for (const id of deleting) liveAfter.delete(id);
      const after = graph(liveAfter);
      for (const [id, p] of wanted) {
        if (p && p !== id && liveAfter.has(id) && liveAfter.has(p)) after.set(id, { to: p, h: "￿" });
        else after.delete(id);
      }
      breakCycles(after);
      const off = hidden.filter((id) => after.has(id) || deleting.has(id));
      if (off.length) engine.write(off.map((id) => f("theme", id, "parentOff", store.field(keyOf("theme", id), "parentId").h)), { label: "Keep subthemes as they are shown", noUndo: true });
    }
    function parentEdge(id) {
      const key = keyOf("theme", id);
      const r = engine.store.field(key, "parentId");
      if (!r || typeof r.v !== "string" || r.v === id) return null;
      if (engine.store.value(key, "parentOff") === r.h) return null;
      return { to: r.v, h: r.h || "" };
    }
    function setParentChanges(id, parentId, pre) {
      const key = keyOf("theme", id);
      const off = engine.store.value(key, "parentOff");
      if (off != null) {
        if (off === engine.store.field(key, "parentId")?.h) pre.push(f("theme", id, "parentId", null));
        pre.push(f("theme", id, "parentOff", null));
      }
      return [f("theme", id, "parentId", parentId)];
    }
    const writePre = (pre) => {
      if (pre.length) engine.write(pre, { label: "Keep subthemes as they are shown", noUndo: true });
    };
    function storedPlace(kind, id) {
      const key = keyOf(kind, id);
      const pr = engine.store.field(key, "pos"), a = engine.store.value(key, "apos");
      const ok = (p) => p && typeof p === "object" && Number.isFinite(p.x) && Number.isFinite(p.y);
      let chosen = ok(pr?.v) ? pr.v : null, nudged = false;
      if (chosen && ok(a) && a.over === pr.h && (a.f || "") === (chosen.f || "")) {
        chosen = a;
        nudged = true;
      }
      return { chosen, auto: ok(a) ? a : null, nudged, over: nudged ? pr.h : null };
    }
    const nextOrder = () => liveCodes().reduce((m, c) => typeof c.order === "number" && c.order > m ? c.order : m, 0) + 1;
    const ops2 = {
      // ── Codes ──
      createCode({ id = uuid(), name, description = "", color: color2, parentId = null, order } = {}) {
        if (parentId && !codeById(parentId)) parentId = null;
        const changes = [
          { key: keyOf("code", id), create: { created: nowIso(), createdBy: me() } },
          f("code", id, "name", String(name || "New Code")),
          f("code", id, "description", description || ""),
          f("code", id, "color", color2 || nextColor(liveCodes())),
          f("code", id, "parentId", parentId),
          f("code", id, "order", typeof order === "number" ? order : nextOrder())
        ];
        return write(changes, `Create code “${name}”`) ? id : null;
      },
      updateCode(id, changes) {
        if (!codeById(id)) return null;
        const out = [];
        for (const k of ["name", "description", "color"]) if (k in changes) out.push(f("code", id, k, changes[k]));
        return write(out, "Edit code");
      },
      moveCode(id, newParentId) {
        if (!codeById(id)) return null;
        if (newParentId != null && (!codeById(newParentId) || isSelfOrDescendant2(id, newParentId))) return null;
        return write([f("code", id, "parentId", newParentId || null)], "Move code");
      },
      deleteCode(id) {
        if (!codeById(id) || independentBlocks()) return null;
        return write([f("code", id, "deleted", true)], "Delete code");
      },
      restoreCode(id) {
        return independentBlocks() ? null : write([f("code", id, "deleted", false)], "Restore code");
      },
      /** Merge `sourceId` into `targetId`: its passages show under the target; its sub-codes move. */
      mergeCodes(sourceId, targetId) {
        const src = codeById(sourceId), tgt = codeById(targetId);
        if (!src || !tgt || sourceId === targetId || independentBlocks()) return null;
        const changes = [f("code", sourceId, "mergedInto", targetId)];
        for (const child of liveCodes().filter((c) => c.parentId === sourceId)) {
          const onPath = isSelfOrDescendant2(child.id, targetId);
          changes.push(f("code", child.id, "parentId", onPath ? src.parentId || null : targetId));
        }
        return write(changes, `Merge “${src.name}” into “${tgt.name}”`);
      },
      // ── Coded passages ──
      addSegment({ sourceId, codeId, start, end, speaker = null, selectionId = null }) {
        if (!codeById(codeId) || !view().sources.manifest.some((s) => s.id === sourceId)) return null;
        const id = uuid();
        return write([{ key: keyOf("seg", id), create: { sourceId, codeId, start, end, speaker, selectionId, created: nowIso(), createdBy: me() } }], "Code passage") ? id : null;
      },
      removeSegment(id) {
        return write([f("seg", id, "deleted", true)], "Remove code from passage");
      },
      restoreSegment(id) {
        return write([f("seg", id, "deleted", false)], "Restore passage");
      },
      markChecked(id, checked = true) {
        return write([f("seg", id, "checked", !!checked)], "Mark passage as checked");
      },
      // ── Notes ──
      createNote({ title, type = "analytic", content = "", linkedTo = null, tags = [], linkedNotes = [] } = {}) {
        const id = uuid();
        const changes = [
          { key: keyOf("note", id), create: { created: nowIso(), createdBy: me() } },
          f("note", id, "title", title || "Untitled Note"),
          f("note", id, "type", type),
          f("note", id, "content", content),
          f("note", id, "linkedTo", linkedTo),
          ...[...new Set(tags)].map((t) => f("note", id, `t.${t}`, true)),
          ...[...new Set(linkedNotes)].filter((n) => n !== id).map((n) => f("note", id, `l.${n}`, true))
        ];
        return write(changes, `Create note “${title}”`) ? id : null;
      },
      /** Only the fields given are written, so a teammate's edit to another field survives. */
      updateNote(id, changes) {
        const cur = view().notes.items[id];
        if (!cur) return null;
        const out = [];
        for (const k of ["title", "type", "content", "linkedTo"]) if (k in changes) out.push(f("note", id, k, changes[k]));
        if ("tags" in changes) {
          const next = new Set(changes.tags);
          for (const t of next) if (!cur.tags.includes(t)) out.push(f("note", id, `t.${t}`, true));
          for (const t of cur.tags) if (!next.has(t)) out.push(f("note", id, `t.${t}`, false));
        }
        if ("linkedNotes" in changes) {
          const next = new Set(changes.linkedNotes.filter((n) => n !== id));
          for (const n of next) if (!cur.linkedNotes.includes(n)) out.push(f("note", id, `l.${n}`, true));
          for (const n of cur.linkedNotes) if (!next.has(n)) out.push(f("note", id, `l.${n}`, false));
        }
        return write(out, "Edit note");
      },
      deleteNote(id) {
        return write([f("note", id, "deleted", true)], "Delete note");
      },
      restoreNote(id) {
        return write([f("note", id, "deleted", false)], "Restore note");
      },
      // ── Themes ──
      createTheme({ name, description = "", color: color2, codeIds = [], parentId = null } = {}) {
        const id = uuid();
        color2 = color2 || nextThemeColor(view().themes.themes);
        const valid = codeIds.filter((c) => codeById(c));
        const parent = parentId && view().themes.themes.some((t) => t.id === parentId) ? parentId : null;
        const rec = write([
          { key: keyOf("theme", id), create: { created: nowIso(), createdBy: me() } },
          f("theme", id, "name", name || "New Theme"),
          f("theme", id, "description", description),
          f("theme", id, "color", color2),
          ...parent ? [f("theme", id, "parentId", parent)] : [],
          ...[...new Set(valid)].map((c) => f("theme", id, `m.${c}`, true))
        ], `Create theme “${name}”`);
        return rec ? id : null;
      },
      updateTheme(id, changes) {
        const cur = view().themes.themes.find((t) => t.id === id);
        if (!cur) return null;
        const out = [], pre = [];
        for (const k of ["name", "description", "color"]) if (k in changes) out.push(f("theme", id, k, changes[k]));
        if ("parentId" in changes && (changes.parentId || null) !== (cur.parentId || null)) {
          const themes = view().themes.themes;
          const p = changes.parentId || null;
          let ok = !p || themes.some((t) => t.id === p);
          for (let x3 = p, n = 0; ok && x3 && n < 1e3; x3 = themes.find((t) => t.id === x3)?.parentId, n++) if (x3 === id) ok = false;
          if (ok) out.push(...setParentChanges(id, p, pre));
        }
        if ("codeIds" in changes) {
          const next = new Set(changes.codeIds.filter((c) => codeById(c)));
          for (const c of next) if (!cur.codeIds.includes(c)) out.push(f("theme", id, `m.${c}`, true));
          const v = view();
          const members = engine.store.prefixed(keyOf("theme", id), "m.").filter(([, r]) => r.v === true).map(([c]) => c);
          for (const c of members) {
            const r = v.resolveCode ? v.resolveCode(c) : c;
            if (!r || !next.has(r)) out.push(f("theme", id, `m.${c}`, false));
          }
        }
        if (out.length) writePre(pre);
        return write(out, "Edit theme");
      },
      addCodesToTheme(id, codeIds) {
        const valid = codeIds.filter((c) => codeById(c));
        if (!valid.length) return null;
        return write(valid.map((c) => f("theme", id, `m.${c}`, true)), "Add code to theme");
      },
      removeCodesFromTheme(id, codeIds) {
        const v = view();
        const gone = new Set(codeIds);
        const members = engine.store.prefixed(keyOf("theme", id), "m.").filter(([, r]) => r.v === true).map(([c]) => c);
        const out = new Set(codeIds);
        for (const c of members) if (gone.has(v.resolveCode ? v.resolveCode(c) : c)) out.add(c);
        return write([...out].map((c) => f("theme", id, `m.${c}`, false)), "Remove code from theme");
      },
      /**
       * Delete a theme. Its subthemes are deleted too (withSubthemes) or move up
       * a level, into its parent (or to the top level); either way it's written
       * out, so every version of Koali agrees and undo brings it all back. Kept
       * subthemes stay where they are on the map: `moves` (from the map, which
       * knows where everything is shown) or worked out from the stored places.
       */
      deleteTheme(id, { withSubthemes = false, moves = null } = {}) {
        const v = view();
        const themes = v.themes.themes;
        const t = themes.find((x3) => x3.id === id);
        if (!t) return write([f("theme", id, "deleted", true)], "Delete theme");
        const family = [];
        const stack = [id];
        while (stack.length) {
          const cur = stack.pop();
          if (family.includes(cur)) continue;
          family.push(cur);
          stack.push(...themes.find((x3) => x3.id === cur)?.childIds || []);
        }
        if (!moves) {
          moves = [];
          const placed = (tid, frame2) => {
            const { chosen, auto } = storedPlace("theme", tid);
            for (const p of [chosen, auto]) if (p && (p.f || "") === frame2) return p;
            return null;
          };
          const frame = t.parentId ? `t:${t.parentId}` : "";
          const here = placed(id, frame);
          for (const c of withSubthemes ? [] : t.childIds || []) {
            const there = placed(c, `t:${id}`);
            if (!here || !there) continue;
            const pos2 = { x: here.x + there.x, y: here.y + there.y };
            if (frame) pos2.f = frame;
            moves.push({ kind: "theme", id: c, pos: pos2 });
          }
        }
        const r = ops2.editMap({
          deletes: withSubthemes ? family : [id],
          // Kept subthemes move up a level (to its parent, or the top level).
          parents: withSubthemes ? [] : (t.childIds || []).map((c) => ({ themeId: c, parentId: t.parentId || null })),
          moves,
          label: `Delete theme “${t.name}”${withSubthemes && family.length > 1 ? ` and its subthemes` : ""}`
        });
        return r?.rec || null;
      },
      restoreTheme(id) {
        return write([f("theme", id, "deleted", false)], "Restore theme");
      },
      /** Before undo/redo writes: keep subtheme loops broken the way they're shown (see guardLoops). */
      guardLoops,
      /** Make a theme a subtheme of another (null: top level). Refused if it would go inside itself. */
      setThemeParent(id, parentId) {
        const r = ops2.editMap({ parents: [{ themeId: id, parentId: parentId || null }], label: parentId ? "Make subtheme" : "Move theme to top level" });
        return r && !r.dropped.length ? r.rec : null;
      },
      /**
       * Every change made on the Themagic map, as one undo step: positions
       * (moves), codes tied to or untied from themes, subtheme parents, new
       * themes, deleted themes. Checked against what's here now (a teammate may
       * have deleted something a moment ago): parts that can't apply are left out
       * and reported in `dropped`, never written.
       * @returns { rec, dropped: [{ kind, id, reason }] } or null when read-only
       */
      editMap({ moves = [], ties = [], unties = [], parents = [], creates = [], deletes = [], label = "Arrange the map", noUndo = false } = {}) {
        const v = view();
        const dropped = [];
        const changes = [], pre = [];
        const themeList = v.themes.themes;
        const deleting = new Set(deletes.filter((id) => themeList.some((t) => t.id === id)));
        const created = /* @__PURE__ */ new Set();
        for (const c of creates) {
          if (!c?.id || themeList.some((t) => t.id === c.id)) {
            dropped.push({ kind: "theme", id: c?.id, reason: "exists" });
            continue;
          }
          created.add(c.id);
          changes.push(
            { key: keyOf("theme", c.id), create: { created: nowIso(), createdBy: me() } },
            f("theme", c.id, "name", String(c.name || "New Theme")),
            f("theme", c.id, "description", c.description || ""),
            f("theme", c.id, "color", c.color || nextThemeColor(themeList))
          );
        }
        const liveTheme = (id) => created.has(id) || themeList.some((t) => t.id === id) && !deleting.has(id);
        const parentOf = new Map(themeList.map((t) => [t.id, t.parentId || null]));
        for (const c of creates) if (created.has(c.id)) parentOf.set(c.id, null);
        const wantParents = [...parents, ...creates.filter((c) => created.has(c.id) && c.parentId).map((c) => ({ themeId: c.id, parentId: c.parentId }))];
        for (const pc of wantParents) {
          const p = pc.parentId || null;
          if (!liveTheme(pc.themeId) || p && !liveTheme(p)) {
            dropped.push({ kind: "parent", id: pc.themeId, reason: "gone" });
            continue;
          }
          let loop = false;
          for (let cur = p, n = 0; cur && n < 1e3; cur = parentOf.get(cur), n++) if (cur === pc.themeId) {
            loop = true;
            break;
          }
          if (loop) {
            dropped.push({ kind: "parent", id: pc.themeId, reason: "loop" });
            continue;
          }
          parentOf.set(pc.themeId, p);
          changes.push(...created.has(pc.themeId) ? [f("theme", pc.themeId, "parentId", p)] : setParentChanges(pc.themeId, p, pre));
        }
        for (const t of ties) {
          if (!liveTheme(t.themeId) || !codeById(t.codeId)) {
            dropped.push({ kind: "tie", id: t.codeId, themeId: t.themeId, reason: "gone" });
            continue;
          }
          changes.push(f("theme", t.themeId, `m.${t.codeId}`, true));
        }
        for (const u of unties) {
          if (!themeList.some((t) => t.id === u.themeId)) continue;
          const key = keyOf("theme", u.themeId);
          const raw = engine.store.prefixed(key, "m.").filter(([, r]) => r.v === true).map(([c]) => c);
          const out = /* @__PURE__ */ new Set([u.codeId]);
          for (const c of raw) if ((v.resolveCode ? v.resolveCode(c) : c) === u.codeId) out.add(c);
          for (const c of out) changes.push(f("theme", u.themeId, `m.${c}`, false));
        }
        for (const m of moves) {
          const live = m.kind === "theme" ? liveTheme(m.id) : m.kind === "code" ? !!codeById(m.id) : false;
          if (!live) {
            dropped.push({ kind: m.kind, id: m.id, reason: "gone" });
            continue;
          }
          let pos2 = null;
          if (m.pos) {
            const x3 = Number(m.pos.x), y = Number(m.pos.y);
            if (!Number.isFinite(x3) || !Number.isFinite(y)) {
              dropped.push({ kind: m.kind, id: m.id, reason: "bad" });
              continue;
            }
            const clamp2 = (n) => Math.max(-1e6, Math.min(1e6, Math.round(n)));
            pos2 = { x: clamp2(x3), y: clamp2(y) };
            if (typeof m.pos.f === "string" && m.pos.f) pos2.f = m.pos.f.slice(0, 64);
            if (m.auto && typeof m.pos.over === "string" && m.pos.over && m.pos.over.length <= 128) pos2.over = m.pos.over;
          }
          changes.push(f(m.kind, m.id, m.auto ? "apos" : "pos", pos2));
        }
        for (const id of deleting) changes.push(f("theme", id, "deleted", true));
        if (!changes.length) return { rec: null, dropped };
        const settled = [], overOf = /* @__PURE__ */ new Map();
        for (const c of changes) {
          if (c.field !== "pos" || !(c.key.startsWith("code:") || c.key.startsWith("theme:"))) continue;
          const { chosen, nudged, over } = storedPlace(c.key.startsWith("code:") ? "code" : "theme", c.key.slice(c.key.indexOf(":") + 1));
          if (!nudged) continue;
          settled.push({ key: c.key, field: "pos", value: chosen.f ? { x: chosen.x, y: chosen.y, f: chosen.f } : { x: chosen.x, y: chosen.y } });
          overOf.set(c.key, over);
        }
        writePre(pre);
        if (settled.length) {
          const srec = engine.write(settled, { label: "Keep nudged places", noUndo: true });
          if (srec) onSettle(srec, overOf);
        }
        const rec = write(changes, label, { noUndo });
        return rec ? { rec, dropped } : null;
      },
      // ── Documents and groups ──
      /** `info`: what's fixed at import (type, files, sha, sizes…); the text file must already be written. */
      createSource({ id = uuid(), title, description = "", attributes = {}, info }) {
        const rec = write([
          { key: keyOf("source", id), create: { imported: nowIso(), importedBy: me(), ...info } },
          f("source", id, "title", title),
          f("source", id, "description", description),
          ...Object.entries(attributes).map(([k, v]) => f("source", id, `a.${k}`, v == null ? null : String(v)))
        ], `Add document “${title}”`);
        return rec ? id : null;
      },
      updateSource(id, { title, description, attributes } = {}) {
        const cur = view().sources.manifest.find((s) => s.id === id);
        if (!cur) return null;
        const out = [];
        if (title !== void 0) out.push(f("source", id, "title", title));
        if (description !== void 0) out.push(f("source", id, "description", description));
        if (attributes) {
          for (const [k, v] of Object.entries(attributes)) out.push(f("source", id, `a.${k}`, v == null ? null : String(v)));
          for (const k of Object.keys(cur.attributes || {})) if (!Object.hasOwn(attributes, k)) out.push(f("source", id, `a.${k}`, null));
        }
        return write(out, "Edit document");
      },
      deleteSource(id) {
        return write([f("source", id, "deleted", true)], "Remove document");
      },
      restoreSource(id) {
        return write([f("source", id, "deleted", false)], "Restore document");
      },
      createGroup({ name, sourceIds = [] }) {
        const id = uuid();
        return write([{ key: keyOf("group", id), create: { created: nowIso(), createdBy: me() } }, f("group", id, "name", name || "Group"), ...sourceIds.map((s) => f("group", id, `m.${s}`, true))], `Create group “${name}”`) ? id : null;
      },
      renameGroup(id, name) {
        return write([f("group", id, "name", name)], "Rename group");
      },
      addToGroup(id, sourceId) {
        return write([f("group", id, `m.${sourceId}`, true)], "Add to group");
      },
      removeFromGroup(id, sourceId) {
        return write([f("group", id, `m.${sourceId}`, false)], "Remove from group");
      },
      deleteGroup(id) {
        return write([f("group", id, "deleted", true)], "Delete group");
      },
      // ── Saved queries ──
      saveQuery({ name, query }) {
        const id = uuid();
        return write([{ key: keyOf("query", id), create: { created: nowIso(), createdBy: me() } }, f("query", id, "name", name || "Query"), f("query", id, "def", query || {})], `Save query “${name}”`) ? id : null;
      },
      renameQuery(id, name) {
        return write([f("query", id, "name", name)], "Rename query");
      },
      deleteQuery(id) {
        return write([f("query", id, "deleted", true)], "Delete query");
      },
      // ── Project, coders, lead ──
      setProjectInfo({ name, description, settings } = {}) {
        const out = [];
        if (name !== void 0) out.push(f("project", "project", "name", name));
        if (description !== void 0) out.push(f("project", "project", "description", description));
        if (settings !== void 0) out.push(f("project", "project", "settings", settings));
        return write(out, "Edit project details");
      },
      setUserName(userId, name) {
        return write([f("user", userId, "name", String(name || "").trim() || null)], "Name a coder");
      },
      setUserColor(userId, color2) {
        return write([f("user", userId, "color", color2)], "Coder colour");
      },
      /** Record that `userId` is the same person as `otherId` (null to undo). */
      setSameAs(userId, otherId) {
        if (otherId === userId) return null;
        return write([f("user", userId, "sameAs", otherId || null)], "Join coders");
      },
      takeLead() {
        return write([f("project", "project", "lead", me())], "Become the lead");
      },
      setIndependentCoding(on) {
        if (!isLead()) return null;
        return write([f("project", "project", "independentCoding", !!on)], on ? "Turn on independent coding" : "Turn off independent coding");
      },
      /** "Use this version" / "Restore" in Recent changes: set one of a short list of fields back. */
      useVersion(key, field, value) {
        const ALLOWED = /* @__PURE__ */ new Set(["title", "content", "name", "description", "color", "deleted"]);
        if (!ALLOWED.has(field)) return null;
        if (key.startsWith("code:") && field === "deleted" && independentBlocks()) return null;
        return write([{ key, field, value }], field === "deleted" ? "Restore" : "Use another version");
      },
      /** Codebook import: the merge result's new codes and themes, and new theme members, as one change. */
      importCodebook(merged) {
        const curCodes = new Set(liveCodes().map((c) => c.id));
        const curThemes = new Map(view().themes.themes.map((t) => [t.id, t]));
        const changes = [];
        let order = nextOrder();
        for (const c of merged.codes) {
          if (curCodes.has(c.id) || c.deleted) continue;
          changes.push(
            { key: keyOf("code", c.id), create: { created: c.created || nowIso(), createdBy: me() } },
            f("code", c.id, "name", c.name),
            f("code", c.id, "description", c.description || ""),
            f("code", c.id, "color", c.color),
            f("code", c.id, "parentId", c.parentId || null),
            f("code", c.id, "order", order++)
          );
        }
        for (const t of merged.themes) {
          if (t.deleted) continue;
          const cur = curThemes.get(t.id);
          if (!cur) {
            changes.push({ key: keyOf("theme", t.id), create: { created: nowIso(), createdBy: me() } }, f("theme", t.id, "name", t.name), f("theme", t.id, "description", t.description || ""), f("theme", t.id, "color", t.color));
            const parentKnown = t.parentId && t.parentId !== t.id && (curThemes.has(t.parentId) || merged.themes.some((x3) => x3.id === t.parentId && !x3.deleted));
            if (parentKnown) changes.push(f("theme", t.id, "parentId", t.parentId));
            for (const c of t.codeIds) changes.push(f("theme", t.id, `m.${c}`, true));
          } else {
            for (const c of t.codeIds) if (!cur.codeIds.includes(c)) changes.push(f("theme", t.id, `m.${c}`, true));
          }
        }
        return changes.length ? write(changes, "Import codebook") : null;
      }
    };
    return ops2;
  }

  // app/js/sync/undo.js
  var SET_FIELD = /^(m|t|l)\./;
  var defaultFor = (field) => field === "deleted" || field === "checked" || SET_FIELD.test(field) ? false : null;
  function createHistory(engine, { usedByOthers = () => false, beforeWrite = () => {
  }, limit = 100 } = {}) {
    const undoStack = [];
    const redoStack = [];
    function revert(record, direction) {
      const store = engine.store;
      const createdKeys = new Set(record.created);
      const changes = [];
      const skipped = [], refused = [];
      if (direction === "undo") {
        for (const key of record.created) {
          if (usedByOthers(key)) refused.push(key);
          else changes.push({ key, field: "deleted", value: true });
        }
        for (const c of [...record.changes].reverse()) {
          if (createdKeys.has(c.key)) continue;
          const cur = store.field(c.key, c.field);
          if (cur && cur.h !== c.h) {
            skipped.push(c);
            continue;
          }
          changes.push({ key: c.key, field: c.field, value: c.before === void 0 ? defaultFor(c.field) : c.before });
        }
      } else {
        const undone = record.undoneAt || {};
        for (const key of record.created) if (`${key}\0deleted` in undone) changes.push({ key, field: "deleted", value: false });
        for (const c of record.changes) {
          if (createdKeys.has(c.key)) continue;
          const k = `${c.key}\0${c.field}`;
          if (!(k in undone)) continue;
          const cur = store.field(c.key, c.field);
          if (cur && cur.h !== undone[k]) {
            skipped.push(c);
            continue;
          }
          changes.push({ key: c.key, field: c.field, value: c.after });
        }
      }
      if (changes.length) beforeWrite(changes);
      const applied = changes.length ? engine.write(changes, { label: `${direction === "undo" ? "Undo" : "Redo"}: ${record.label}`, history: true }) : null;
      return { applied, skipped, refused };
    }
    function retarget(stack, applied, which) {
      for (const w of applied?.changes || []) {
        const v = JSON.stringify(w.after);
        for (let i2 = stack.length - 1; i2 >= 0; i2--) {
          const rec = stack[i2];
          const c = rec.changes.find((x3) => x3.key === w.key && x3.field === w.field);
          if (!c) continue;
          if (which === "undo" && JSON.stringify(c.after) === v) c.h = w.h;
          const k = `${w.key}\0${w.field}`;
          if (which === "redo" && rec.undoneAt && k in rec.undoneAt && JSON.stringify(c.before === void 0 ? defaultFor(c.field) : c.before) === v) rec.undoneAt[k] = w.h;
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
      get canUndo() {
        return undoStack.length > 0;
      },
      /** The step Ctrl+Z would undo now (so an Undo button can check it's still the latest). */
      get last() {
        return undoStack[undoStack.length - 1] || null;
      },
      get canRedo() {
        return redoStack.length > 0;
      },
      undo() {
        const record = undoStack.pop();
        if (!record) return null;
        const out = revert(record, "undo");
        record.undoneAt = {};
        for (const c of out.applied?.changes || []) record.undoneAt[`${c.key}\0${c.field}`] = c.h;
        retarget(undoStack, out.applied, "undo");
        redoStack.push(record);
        return { label: record.label, ...out };
      },
      redo() {
        const record = redoStack.pop();
        if (!record) return null;
        const out = revert(record, "redo");
        const written = new Map((out.applied?.changes || []).map((c) => [`${c.key}\0${c.field}`, c.h]));
        for (const c of record.changes) {
          const h = written.get(`${c.key}\0${c.field}`);
          if (h) c.h = h;
        }
        retarget(redoStack, out.applied, "redo");
        undoStack.push(record);
        return { label: record.label, ...out };
      },
      clear() {
        undoStack.length = 0;
        redoStack.length = 0;
      },
      /**
       * Housekeeping that belongs to an earlier step (e.g. a nudged chip's place,
       * saved when it's later moved on purpose): each change joins the latest
       * undoable step with a change `belongs` to, so undoing that step undoes it too.
       */
      adopt(changes, belongs) {
        for (const c of changes) {
          for (let i2 = undoStack.length - 1; i2 >= 0; i2--) {
            if (!undoStack[i2].changes.some((x3) => belongs(x3, c))) continue;
            undoStack[i2].changes.push({ ...c });
            break;
          }
        }
      }
    };
  }

  // app/js/sync/identity.js
  function overrides() {
    try {
      if (typeof window !== "undefined" && typeof window.name === "string" && window.name.startsWith("koali-test:")) return JSON.parse(window.name.slice(11));
    } catch {
    }
    return {};
  }
  var namespace = () => overrides().ns || "";
  var storeGet = (key) => ls(key);
  var storeSet = (key, value) => {
    ls(key, value);
  };
  function ls(key, value) {
    try {
      if (value === void 0) return localStorage.getItem(namespace() + key);
      if (value === null) localStorage.removeItem(namespace() + key);
      else localStorage.setItem(namespace() + key, value);
    } catch {
      return null;
    }
    return value;
  }
  function deviceId() {
    const o = overrides();
    if (o.device) return o.device;
    let d = ls("koali-device");
    if (!d) {
      d = uuid();
      ls("koali-device", d);
    }
    return d;
  }
  function saveDeviceId(id) {
    if (overrides().device || !id) return;
    ls("koali-device", id);
  }
  function userFor(projectId, globalUser) {
    const o = overrides();
    if (o.user) return o.user;
    return ls(`koali-identity:${projectId}`) || globalUser?.id || null;
  }
  function rememberIdentity(projectId, userId) {
    ls(`koali-identity:${projectId}`, userId);
  }
  function hasChosenIdentity(projectId) {
    return !!overrides().user || !!ls(`koali-identity:${projectId}`);
  }

  // app/js/sync/mirror.js
  var DB = "koali-sync";
  var STORE = "mirrors";
  function open() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("no IndexedDB"));
        return;
      }
      const req = indexedDB.open(namespace() + DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function tx(mode, fn) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const r = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(r?.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  }
  async function saveMirror(projectId, device, root, text, seq) {
    try {
      await tx("readwrite", (s) => s.put({ handle: root, text, seq, savedAt: (/* @__PURE__ */ new Date()).toISOString() }, `${projectId}:${device}`));
    } catch {
    }
  }
  async function loadMirror(projectId, device) {
    try {
      return await tx("readonly", (s) => s.get(`${projectId}:${device}`));
    } catch {
      return null;
    }
  }
  async function sameFolder(mirror, root) {
    try {
      return !!mirror?.handle && typeof mirror.handle.isSameEntry === "function" && await mirror.handle.isSameEntry(root);
    } catch {
      return false;
    }
  }

  // app/js/sync/session.js
  var FLUSH_MS = 5e3;
  var POLL_VISIBLE_MS = 3e3;
  var POLL_HIDDEN_MS = 15e3;
  var HEARTBEAT_MS = 3e4;
  async function openSession({ root, state: state2, format, user, confirmRestore = async () => false, onEvent = () => {
  } }) {
    const projectId = format.projectId;
    const device = deviceId();
    const engine = createEngine({ projectId, device, user: userFor(projectId, user), writer: uuid() });
    const events = [];
    const io = createJournalIO({ root, engine, onEvent: (e) => {
      if (e.type === "forked") saveDeviceId(e.device);
      events.push(e);
      onEvent(e);
    } });
    await io.readBaselines();
    await io.openOwn();
    await io.poll({ full: true });
    const mirror = await loadMirror(projectId, engine.device);
    if (mirror && await sameFolder(mirror, root)) {
      const folderHead = await readPath(root, `koali/coders/${engine.device}/head.json`).catch(() => null);
      const folderSeq = folderHead ? parseJournal(folderHead.text).journal?.seq ?? 0 : -1;
      const m = parseJournal(mirror.text);
      if (m.ok && m.journal.seq > folderSeq && await confirmRestore({ savedAt: mirror.savedAt })) {
        engine.adoptOwn(m.journal);
        engine.journal.markDirty();
      }
    }
    const projector = createProjector();
    const texts = /* @__PURE__ */ new Map();
    const textProblems = /* @__PURE__ */ new Map();
    let view = null;
    const project = () => view = projector.project(engine.store, { texts, me: engine.user, coderFilter: state2.get("ui.coderFilter") || "all" });
    const usedByOthers = (key) => {
      const v = view || project();
      const me = v.canon(engine.user);
      const [kind, id] = key.split(":");
      const segs = Object.values(v.codingsAll).flatMap((c) => c.segments);
      if (kind === "code") return segs.some((s) => s.codeId === id && s.createdBy !== me) || v.codebook.codes.some((c) => c.parentId === id && c.createdBy !== me);
      if (kind === "source") return (v.codingsAll[id]?.segments || []).some((s) => s.createdBy !== me);
      if (kind === "theme") {
        const byOther = (r) => r && r.v != null && r.v !== false && v.canon(r.u) !== me;
        if (engine.store.prefixed(key, "m.").some(([, r]) => r.v === true && byOther(r))) return true;
        for (const k of engine.store.keys("theme")) {
          const fs = engine.store.get(k)?.fields, r = fs?.get("parentId");
          if (r?.v === id && byOther(r) && fs.get("parentOff")?.v !== r.h) return true;
        }
      }
      return false;
    };
    const history = createHistory(engine, { usedByOthers, beforeWrite: (changes) => ops2.guardLoops(changes) });
    const ops2 = createOps(engine, {
      view: () => view || project(),
      onRecord: (rec, meta) => {
        if (!meta.history && !meta.noUndo) history.push(rec);
      },
      // A nudged chip's place, saved when it's moved on purpose, belongs to the step that nudged it.
      onSettle: (rec, overOf) => history.adopt(rec.changes, (x3, c) => x3.key === c.key && x3.field === "apos" && x3.after?.over === overOf.get(c.key))
    });
    let last = {};
    function applyToState() {
      const v = view || project();
      state2.batch(() => {
        const projectState = { ...v.project, projectId, koaliVersion: "2.0", created: v.project.created || format.created };
        if (v.project !== last.project) state2.set("project", projectState);
        if (v.codebook.codes !== last.codes) state2.set("codebook", v.codebook);
        if (v.sources.manifest !== last.manifest || v.sources.groups !== last.groups) {
          state2.set("sources", { ...v.sources, activeSourceId: state2.get("sources.activeSourceId") ?? null });
        }
        if (v.notes.manifest !== last.notesManifest || v.notes.items !== last.notesItems) state2.set("notes", v.notes);
        const ids2 = Object.keys(v.codings);
        const prevIds = last.codings ? Object.keys(last.codings) : null;
        const changed = prevIds ? ids2.filter((id) => v.codings[id] !== last.codings[id]) : ids2;
        const documentsChanged = !prevIds || ids2.length !== prevIds.length || ids2.some((id) => !last.codings[id]);
        if (documentsChanged || changed.length > 1) state2.set("codings", v.codings);
        else if (changed.length === 1) state2.set(`codings.${changed[0]}`, v.codings[changed[0]]);
        if (v.themes.themes !== last.themes) state2.set("themes", v.themes);
        if (v.themeMap !== last.themeMap) state2.set("themeMap", v.themeMap);
        if (v.queries.saved !== last.queries) state2.set("queries", v.queries);
        if (v.review !== last.review) state2.set("review", v.review);
        if (v.coders !== last.coders) state2.set("coders", v.coders);
      });
      last = {
        project: v.project,
        codes: v.codebook.codes,
        manifest: v.sources.manifest,
        groups: v.sources.groups,
        codings: v.codings,
        notesManifest: v.notes.manifest,
        notesItems: v.notes.items,
        themes: v.themes.themes,
        queries: v.queries.saved,
        review: v.review,
        coders: v.coders,
        themeMap: v.themeMap
      };
    }
    const canSee = (v) => (kind, e) => {
      if (!v.project.independentForMe || kind !== "note") return true;
      const lt = e.fields.get("linkedTo")?.v;
      if (lt?.type !== "segment") return true;
      const seg = engine.store.get(`seg:${lt.id}`);
      return !!seg?.i && v.canon(seg.i.createdBy) === v.canon(engine.user);
    };
    let pendingRemote = false;
    let dragging = false;
    let holds = 0;
    const holdTimers = /* @__PURE__ */ new Set();
    const busy = () => {
      if (holds > 0) return true;
      if (typeof document === "undefined") return false;
      if (dragging) return true;
      if (!document.getElementById("modal-overlay")?.classList.contains("hidden")) return true;
      if (!document.getElementById("context-menu")?.classList.contains("hidden")) return true;
      if (document.querySelector(".segment-popover")) return true;
      const sel = window.getSelection?.();
      if (sel && !sel.isCollapsed && document.getElementById("document-viewer")?.contains(sel.anchorNode)) return true;
      return false;
    };
    function applyRemoteWhenFree() {
      if (closed || !pendingRemote || busy()) return;
      pendingRemote = false;
      project();
      applyToState();
      loadMissingTexts();
    }
    engine.onChange((ev) => {
      if (ev.local) {
        project();
        applyToState();
        loadMissingTexts();
        setStatus();
      } else if (ev.remote) {
        pendingRemote = true;
        applyRemoteWhenFree();
      } else if ("readOnly" in ev) setStatus();
    });
    const loading = /* @__PURE__ */ new Set();
    async function loadText(source) {
      if (texts.has(source.id) || loading.has(source.id)) return;
      loading.add(source.id);
      try {
        const dir = await getDir(root, "sources");
        const r = dir ? await readText(dir, source.textFile) : null;
        if (!r) {
          textProblems.set(source.id, "missing");
          return;
        }
        if (source.textSha && await sha256(r.text) !== source.textSha) textProblems.set(source.id, "mismatch");
        else textProblems.delete(source.id);
        texts.set(source.id, r.text);
      } catch {
        textProblems.set(source.id, "missing");
      } finally {
        loading.delete(source.id);
      }
    }
    let textsTimer = null;
    function loadMissingTexts() {
      const v = view || project();
      const todo = v.sources.manifest.filter((s) => !texts.has(s.id) && !loading.has(s.id));
      if (!todo.length) return Promise.resolve();
      return Promise.all(todo.map(loadText)).then(() => {
        clearTimeout(textsTimer);
        textsTimer = setTimeout(() => {
          if (closed) return;
          if (busy()) {
            pendingRemote = true;
            return;
          }
          project();
          applyToState();
        }, 0);
      });
    }
    let saveError = null, saveFailures = 0, pollFailures = 0;
    function setStatus(extra = {}) {
      const here = io.here();
      state2.set("ui.sync", {
        readOnly: engine.readOnly,
        dirty: engine.journal.dirty,
        lastPoll: io.status.lastPoll,
        lastFlush: io.status.lastFlush,
        unreadable: io.status.unreadable.size,
        torn: io.status.torn.size,
        here,
        missingTexts: [...textProblems].filter(([, p]) => p === "missing").map(([id]) => id),
        mismatch: [...textProblems].filter(([, p]) => p === "mismatch").map(([id]) => id),
        error: saveError,
        saveFailures,
        pollFailures,
        ...extra
      }, { trackDirty: false });
    }
    let flushing = null;
    async function flush() {
      while (flushing) {
        await flushing;
        if (!engine.journal.dirty || engine.readOnly) return false;
      }
      flushing = (async () => {
        try {
          const wrote = await io.flush();
          if (wrote) {
            const head = await readPath(root, `koali/coders/${engine.device}/head.json`).catch(() => null);
            if (head) saveMirror(projectId, engine.device, root, head.text, engine.journal.seq);
          }
          saveError = null;
          saveFailures = 0;
          setStatus();
          return wrote;
        } catch (e) {
          console.error("Saving failed:", e);
          saveError = e.message || String(e);
          saveFailures++;
          setStatus();
          return false;
        }
      })();
      try {
        return await flushing;
      } finally {
        flushing = null;
      }
    }
    async function poll(opts) {
      try {
        await io.poll(opts);
        pollFailures = 0;
      } catch (e) {
        pollFailures++;
        console.warn("Checking for changes failed:", e);
      }
      setStatus();
    }
    let closed = false;
    let releaseLock = null;
    async function takeLock() {
      if (typeof navigator === "undefined" || !navigator.locks?.request) return;
      const name = `koali:${namespace()}${projectId}:${engine.device}`;
      const got = await new Promise((resolve) => {
        navigator.locks.request(name, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false);
            return void 0;
          }
          resolve(true);
          return new Promise((release) => {
            releaseLock = release;
          });
        }).catch(() => resolve(true));
      });
      if (got) return;
      engine.setReadOnly("other-tab");
      navigator.locks.request(name, async () => {
        if (closed) return;
        await io.openOwn();
        await io.poll({ full: true });
        engine.setReadOnly(null);
        return new Promise((release) => {
          releaseLock = release;
        });
      });
    }
    await takeLock();
    const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
    let pollTimer;
    const schedulePoll = () => {
      pollTimer = setTimeout(async () => {
        if (closed) return;
        await poll();
        schedulePoll();
      }, visible() ? POLL_VISIBLE_MS : POLL_HIDDEN_MS);
    };
    const flushTimer = setInterval(() => {
      if (engine.journal.dirty) flush();
    }, FLUSH_MS);
    const myName = () => state2.get("coders")?.find((c) => c.id === engine.user)?.name || user?.displayName || null;
    const heartbeatTimer = setInterval(() => {
      if (!engine.readOnly) io.heartbeat(myName()).catch(() => {
      });
    }, HEARTBEAT_MS);
    const freeTimer = setInterval(applyRemoteWhenFree, 1e3);
    const onVisibility = () => {
      if (!visible()) flush();
    };
    const onBeforeUnload = (e) => {
      if (engine.journal.dirty) {
        flush();
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const onDragStart = () => {
      dragging = true;
    };
    const onDragEnd = () => {
      dragging = false;
      setTimeout(applyRemoteWhenFree, 0);
    };
    const onFree = () => setTimeout(applyRemoteWhenFree, 0);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("beforeunload", onBeforeUnload);
      document.addEventListener("dragstart", onDragStart, true);
      document.addEventListener("dragend", onDragEnd, true);
      document.addEventListener("drop", onDragEnd, true);
      document.addEventListener("mouseup", onFree, true);
      document.addEventListener("pointerup", onFree, true);
      document.addEventListener("keyup", onFree, true);
    }
    schedulePoll();
    project();
    applyToState();
    await loadMissingTexts();
    project();
    applyToState();
    setStatus();
    if (!engine.readOnly) io.heartbeat(myName()).catch(() => {
    });
    return {
      root,
      engine,
      io,
      ops: ops2,
      history,
      projectId,
      format,
      events,
      get view() {
        return view || project();
      },
      get readOnly() {
        return engine.readOnly;
      },
      text: (sourceId) => texts.get(sourceId),
      textProblem: (sourceId) => textProblems.get(sourceId) || null,
      /** Use this coder identity in this project on this browser (the "Which of these is you?" choice). */
      setIdentity(userId) {
        rememberIdentity(projectId, userId);
        engine.setUser(userId);
        history.clear();
        project();
        applyToState();
        setStatus();
        if (!engine.readOnly) io.heartbeat(myName()).catch(() => {
        });
      },
      /** Give yourself a name in this project if you don't have one yet (never overwrites a name). */
      ensureMyName(name) {
        const v = view || project();
        if (engine.readOnly || !name || v.project.users.some((u) => u.id === engine.user && u.name)) return;
        engine.write([{ key: `user:${engine.user}`, field: "name", value: name }], { label: "Your name" });
      },
      /**
       * Values that lost to a teammate's edit made at the same time (they hadn't
       * seen yours, or you theirs), for "Recent changes". Newest first.
       */
      otherVersions() {
        const v = view || project();
        const sees = canSee(v);
        const FIELDS = { note: ["title", "content"], code: ["name", "description", "color"], source: ["title", "description"], theme: ["name", "description"], group: ["name"], query: ["name"], project: ["name", "description"] };
        const out = [];
        for (const [kind, fields] of Object.entries(FIELDS)) {
          const keys = kind === "project" ? ["project"] : [...engine.store.keys(kind)];
          for (const key of keys) {
            const e = engine.store.get(key);
            if (!e || e.fields.get("deleted")?.v === true || !sees(kind, e)) continue;
            for (const field of fields) {
              const rec = e.fields.get(field);
              if (!rec?.alts?.length) continue;
              out.push({ key, kind, id: splitKey(key).id, field, label: labelOf(v, kind, splitKey(key).id, e), current: { v: rec.v, u: v.canon(rec.u), h: rec.h }, others: rec.alts.map((a) => ({ v: a.v, u: v.canon(a.u), h: a.h })) });
            }
          }
        }
        return out.sort((a, b) => a.current.h < b.current.h ? 1 : -1);
      },
      /** Things deleted in the last `days` days, newest first, so they can be restored. */
      recentlyDeleted({ days = 30 } = {}) {
        const v = view || project();
        const since = Date.now() - days * 864e5;
        const sees = canSee(v);
        const out = [];
        const kinds = v.project.independentForMe ? ["note", "source", "theme", "group", "query"] : ["code", "note", "source", "theme", "group", "query"];
        for (const kind of kinds) {
          for (const key of engine.store.keys(kind)) {
            const e = engine.store.get(key);
            const d = e.fields.get("deleted");
            if (d?.v !== true || !sees(kind, e)) continue;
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
        const src = (view || project()).sources.manifest.find((s) => s.id === sourceId);
        if (src) await loadText(src);
        project();
        applyToState();
        setStatus();
        return texts.get(sourceId);
      },
      async loadText(sourceId) {
        const src = (view || project()).sources.manifest.find((s) => s.id === sourceId);
        if (src) await loadText(src);
        return texts.get(sourceId);
      },
      /** Passages for exports: everyone's, unless you're coding independently and aren't the lead. */
      exportCodings() {
        const v = view || project();
        return v.project.independentForMe ? v.codings : v.codingsAll;
      },
      refresh() {
        project();
        applyToState();
      },
      /**
       * Hold teammates' changes back (a drag on the map, a name being typed).
       * Returns a release function; holds also end by themselves after `ms`.
       */
      hold(ms = 15e3) {
        if (closed) return () => {
        };
        holds++;
        let done2 = false;
        const release = () => {
          if (done2) return;
          done2 = true;
          clearTimeout(timer);
          holdTimers.delete(timer);
          holds--;
          setTimeout(applyRemoteWhenFree, 0);
        };
        const timer = setTimeout(release, ms);
        holdTimers.add(timer);
        return release;
      },
      get held() {
        return holds > 0;
      },
      /** Bring in teammates' changes that were waiting, now (before acting on what's on screen). Returns the view. */
      refreshNow() {
        if (pendingRemote) {
          pendingRemote = false;
          project();
          applyToState();
          loadMissingTexts();
        }
        return view || project();
      },
      get waiting() {
        return pendingRemote;
      },
      flush,
      poll,
      async close() {
        closed = true;
        for (const t of holdTimers) clearTimeout(t);
        holdTimers.clear();
        holds = 0;
        clearTimeout(pollTimer);
        clearInterval(flushTimer);
        clearInterval(heartbeatTimer);
        clearInterval(freeTimer);
        clearTimeout(textsTimer);
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibility);
          window.removeEventListener("beforeunload", onBeforeUnload);
          document.removeEventListener("dragstart", onDragStart, true);
          document.removeEventListener("dragend", onDragEnd, true);
          document.removeEventListener("drop", onDragEnd, true);
          document.removeEventListener("mouseup", onFree, true);
          document.removeEventListener("pointerup", onFree, true);
          document.removeEventListener("keyup", onFree, true);
        }
        await flush();
        releaseLock?.();
      }
    };
  }
  function labelOf(v, kind, id, e) {
    const f = (name) => e.fields.get(name)?.v;
    if (kind === "project") return "the project";
    if (kind === "note") return `the note “${f("title") || "Untitled"}”`;
    if (kind === "code") return `the code “${f("name") || "Unnamed"}”`;
    if (kind === "source") return `the document “${f("title") || e.i?.originalName || "Untitled"}”`;
    if (kind === "theme") return `the theme “${f("name") || "Theme"}”`;
    if (kind === "group") return `the group “${f("name") || "Group"}”`;
    if (kind === "query") return `the saved query “${f("name") || "Query"}”`;
    return kind;
  }

  // app/js/project/legacy-read.js
  async function listLegacyFiles(root) {
    const out = [];
    for (const name of ["koali.json", "codebook.json", "themes.json", "settings.json"]) {
      try {
        await root.getFileHandle(name);
        out.push(name);
      } catch {
      }
    }
    const sources = await getDir(root, "sources");
    if (sources) {
      try {
        await sources.getFileHandle("manifest.json");
        out.push("sources/manifest.json");
      } catch {
      }
    }
    for (const dirName of ["coding", "notes", "queries", ".koali"]) {
      const dir = await getDir(root, dirName);
      for (const [name, h] of await list(dir)) if (h.kind === "file") out.push(`${dirName}/${name}`);
    }
    return out;
  }
  async function readFiles(root, paths) {
    const files = {};
    const unreadable = [];
    for (const path of paths) {
      const parts = path.split("/");
      try {
        const dir = await getDir(root, parts.slice(0, -1).join("/"));
        const file = await (await dir.getFileHandle(parts[parts.length - 1])).getFile();
        files[path] = new Uint8Array(await file.arrayBuffer());
      } catch {
        unreadable.push(path);
      }
    }
    return { files, unreadable };
  }
  function parseLegacy(files) {
    const torn = [];
    const json = (path, fallback) => {
      const bytes = files[path];
      if (!bytes) return fallback;
      try {
        const v = JSON.parse(new TextDecoder().decode(bytes));
        if (v && typeof v === "object" && !Array.isArray(v)) return v;
      } catch {
      }
      torn.push(path);
      return fallback;
    };
    const project = json("koali.json", null);
    if (!project || typeof project !== "object") throw new Error("This folder’s koali.json can’t be read.");
    const codebook = json("codebook.json", { version: 1, codes: [] });
    const sourcesManifest = json("sources/manifest.json", { sources: [] });
    const notesManifest = json("notes/manifest.json", { notes: [] });
    const queries = json("queries/saved-queries.json", { queries: [] });
    const themes = json("themes.json", { version: 1, themes: [] });
    const sources = Array.isArray(sourcesManifest.sources) ? sourcesManifest.sources : [];
    const codings = {};
    for (const s of sources) {
      const c = json(`coding/${s?.id}.coding.json`, null);
      codings[s?.id] = c && Array.isArray(c.segments) ? c : { sourceId: s?.id, version: 0, segments: [] };
    }
    const items = {};
    const missingNotes = [];
    const noteRefs3 = Array.isArray(notesManifest.notes) ? notesManifest.notes : [];
    for (const ref of noteRefs3) {
      const path = `notes/${ref?.id}.json`;
      const n = json(path, null);
      if (n) items[ref.id] = n;
      else if (!files[path]) missingNotes.push(ref?.title || ref?.id || "?");
    }
    for (const path of Object.keys(files)) {
      if (!/\.json$/i.test(path) || torn.includes(path) || path.startsWith(".koali/")) continue;
      try {
        JSON.parse(new TextDecoder().decode(files[path]));
      } catch {
        torn.push(path);
      }
    }
    return {
      torn,
      missingNotes,
      project,
      codebook: { codes: Array.isArray(codebook.codes) ? codebook.codes : [] },
      sources: { manifest: sources, groups: Array.isArray(sourcesManifest.groups) ? sourcesManifest.groups : [] },
      codings,
      notes: { manifest: noteRefs3, items },
      themes: { themes: Array.isArray(themes.themes) ? themes.themes : [] },
      queries: { saved: Array.isArray(queries.queries) ? queries.queries : [] }
    };
  }
  function legacyStateView(data, user) {
    const paths = {
      project: data.project,
      user,
      "sources.manifest": data.sources.manifest,
      "sources.groups": data.sources.groups,
      codings: data.codings,
      "codebook.codes": data.codebook.codes,
      "notes.manifest": data.notes.manifest,
      "notes.items": data.notes.items,
      "themes.themes": data.themes.themes,
      "queries.saved": data.queries.saved,
      "project.users": Array.isArray(data.project.users) ? data.project.users : []
    };
    return { get: (p) => paths[p] };
  }

  // app/js/project/convert.js
  var CLAIM_FRESH_MS = 10 * 60 * 1e3;
  var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  var same2 = (a, b) => a && b && a.length === b.length && a.every((x3, i2) => x3 === b[i2]);
  var ConversionStopped = class extends Error {
    constructor(reason, message) {
      super(message);
      this.reason = reason;
    }
  };
  async function readClaims(root, { now = Date.now() } = {}) {
    const out = [];
    for (const [name, h] of await list(await getDir(root, "koali/converting"))) {
      if (h.kind !== "file" || !name.endsWith(".json")) continue;
      try {
        const c = JSON.parse(await (await h.getFile()).text());
        const age = now - Date.parse(c.at);
        out.push({ ...c, done: c.done === true, fresh: Math.abs(age) < CLAIM_FRESH_MS });
      } catch {
      }
    }
    return out.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.device).localeCompare(String(b.device)));
  }
  async function prepareConversion(root, { storage: storage2, user, onProgress = () => {
  } }) {
    const paths = await listLegacyFiles(root);
    const { files, unreadable } = await readFiles(root, paths);
    if (unreadable.length) {
      throw new ConversionStopped("unreadable", `${unreadable.length === 1 ? "One of this project’s files" : `${unreadable.length} of this project’s files`} couldn’t be read. If the project is in OneDrive, Dropbox or Google Drive, they may still be downloading; try again in a moment.`);
    }
    const data = parseLegacy(files);
    if (data.torn.length) {
      throw new ConversionStopped("torn", `${data.torn.length === 1 ? `This project’s file ${data.torn[0]} is` : `${data.torn.length} of this project’s files are`} incomplete or damaged, so Koali can’t update it safely. If the project is in OneDrive, Dropbox or Google Drive, ${data.torn.length === 1 ? "it" : "they"} may still be downloading; try again in a moment. Nothing was changed.`);
    }
    const conversion = await convertLegacyProject(legacyStateView(data, user), storage2, onProgress, { pdfAsText: true, includeDocx: false });
    const busyDocs = conversion.missingDocs.filter((d) => d.problem === "unreadable");
    if (busyDocs.length) {
      throw new ConversionStopped("unreadable", `${busyDocs.length === 1 ? `“${busyDocs[0].title}”` : `${busyDocs.length} documents`} couldn’t be read just now. If the project is in OneDrive, Dropbox or Google Drive, ${busyDocs.length === 1 ? "it" : "they"} may still be downloading; try again in a moment. Nothing was changed.`);
    }
    const docs = [];
    const segments = [];
    for (const src of conversion.input.sources) {
      const text = typeof src.text === "string" ? src.text : "";
      const render = typeof src.text === "string" ? src.render || null : null;
      docs.push({
        entry: {
          ...typeof src.text === "string" ? {} : { textMissing: true },
          id: src.id,
          title: src.title || src.originalName || "Untitled document",
          type: src.type || "text",
          textFile: `${src.id}.txt`,
          renderFile: render ? `${src.id}.render.json` : null,
          originalFile: src.filename || null,
          originalName: src.originalName || src.title || null,
          imported: src.imported || null,
          importedBy: src.importedBy || null,
          size: src.size || 0,
          pageCount: src.pageCount ?? null,
          speakers: Array.isArray(src.speakers) ? src.speakers : [],
          description: src.description || "",
          attributes: src.attributes || {}
        },
        text,
        render,
        original: null
      });
      const unreadableDoc = typeof src.text !== "string";
      for (const seg of conversion.input.codings[src.id]?.segments || []) {
        if (unreadableDoc || seg.unplaced) segments.push({ ...seg, sourceId: src.id, unplaced: true, legacyText: seg.legacyText ?? seg.text ?? "" });
        else segments.push({ ...seg, sourceId: src.id });
      }
    }
    const me = user?.id || null;
    const creators = new Set([...Array.isArray(data.project.creators) ? data.project.creators : [], ...segments.map((s) => s.createdBy), ...data.codebook.codes.map((c) => c?.createdBy), ...Object.values(data.notes.items).map((n) => n?.createdBy)].filter(Boolean));
    const named = new Map((Array.isArray(data.project.users) ? data.project.users : []).filter((u) => u?.id).map((u) => [u.id, u.name || null]));
    if (me) named.set(me, user.displayName || named.get(me) || null);
    const users = [.../* @__PURE__ */ new Set([...creators, ...named.keys()])].map((id) => ({ id, name: named.get(id) || null }));
    const noteIds = new Set(data.notes.manifest.map((r) => r?.id));
    const shape = {
      project: {
        name: data.project.name || "Untitled Project",
        description: data.project.description || "",
        settings: data.project.settings || {},
        lead: me,
        independentCoding: false,
        created: data.project.created || null
      },
      users,
      codes: data.codebook.codes,
      segments,
      notes: Object.values(data.notes.items).filter((n) => noteIds.has(n?.id)),
      themes: data.themes.themes,
      groups: data.sources.groups,
      queries: data.queries.saved
    };
    const t = conversion.totals;
    const unplaced = segments.filter((s) => s.unplaced).length;
    const summary = {
      projectName: shape.project.name,
      documents: docs.length,
      passages: segments.length,
      placed: segments.length - unplaced,
      check: t.ambiguous || 0,
      unplaced,
      missingDocs: conversion.missingDocs.map((d) => ({ title: d.title, problem: d.problem })),
      missingNotes: data.missingNotes,
      codes: data.codebook.codes.filter((c) => c && !c.deleted).length,
      notes: shape.notes.length
    };
    return { projectId: data.project.projectId || null, created: data.project.created || null, paths, files, docs, shape, summary, conversion };
  }
  var ALREADY = "Someone else has already updated this project. Close it and open it again in a minute (once your cloud app has caught up).";
  async function alreadyConverted(root) {
    if (await readPath(root, "koali/format.json").catch(() => "unreadable")) return true;
    return (await readClaims(root)).some((c) => c.done);
  }
  async function claim(root, { device, user, wait }) {
    if (await alreadyConverted(root)) throw new ConversionStopped("done", ALREADY);
    const earlier = (await readClaims(root)).find((c) => c.fresh && !c.done && c.device !== device);
    if (earlier) throw new ConversionStopped("claimed", `${earlier.name || "Someone else"} is updating this project right now. Wait for them to finish, then open it again.`);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    await writePath(root, `koali/converting/${device}.json`, JSON.stringify({ device, user: user?.id || null, name: user?.displayName || null, at: now }));
    await wait();
    const claims = await readClaims(root);
    const done2 = claims.find((c) => c.done);
    const first = claims.filter((c) => c.fresh && !c.done)[0];
    if (done2 || first && first.device !== device) {
      await removePath(root, `koali/converting/${device}.json`);
      if (done2) throw new ConversionStopped("done", ALREADY);
      throw new ConversionStopped("claimed", `${first.name || "Someone else"} is updating this project right now. Wait for them to finish, then open it again.`);
    }
  }
  async function backup(root, files, zipName) {
    const bytes = zipSync(files, { level: 6 });
    await writePath(root, zipName, bytes);
    const back = await readPath(root, zipName);
    const unzipped = unzipSync(new Uint8Array(await back.file.arrayBuffer()));
    for (const [path, b] of Object.entries(files)) {
      if (!same2(unzipped[path], b)) throw new ConversionStopped("backup", "Koali couldn’t check the backup of the old files, so nothing was changed. Try again.");
    }
  }
  async function verify(root, prepared, written) {
    const b = await readPath(root, `koali/baseline/${written.format.baseline.name}`);
    const parsed = b && parseBaseline(b.text);
    if (!parsed?.ok) throw new ConversionStopped("verify", "The updated project couldn’t be read back, so the old project was left as it was.");
    const meant = JSON.parse(written.baselineText).entities;
    if (b.text !== written.baselineText || parsed.dropped || Object.keys(parsed.baseline.entities).length !== Object.keys(meant).length || Object.keys(meant).some((k) => JSON.stringify(parsed.baseline.entities[k]) !== JSON.stringify(meant[k]))) {
      throw new ConversionStopped("verify", "Some of the project didn’t save correctly, so the old project was left as it was.");
    }
    const texts = /* @__PURE__ */ new Map();
    for (const d of prepared.docs) {
      const r = await readPath(root, `sources/${d.entry.textFile}`);
      if (!r || r.text !== d.text) throw new ConversionStopped("verify", `The text of “${d.entry.title}” didn’t save correctly, so the old project was left as it was.`);
      const entry = written.entries.find((e) => e.id === d.entry.id);
      if (!d.entry.textMissing && entry.textSha !== await sha256(r.text)) throw new ConversionStopped("verify", "A document’s text didn’t check out, so the old project was left as it was.");
      texts.set(d.entry.id, r.text);
    }
    const store = createStore();
    store.mergeEntities(parsed.baseline.entities, { device: "baseline" });
    const v = createProjector().project(store, { texts, me: prepared.shape.project.lead });
    const expected = new Map(prepared.shape.segments.filter((s) => !s.unplaced && !s.deleted).map((s) => [s.id, s.text]));
    const got = Object.values(v.codingsAll).flatMap((c) => c.segments);
    for (const seg of got) {
      if (expected.has(seg.id) && expected.get(seg.id) !== seg.text) throw new ConversionStopped("verify", "A coded passage didn’t land on the same words after updating, so the old project was left as it was.");
    }
    if (v.pending.skipped) throw new ConversionStopped("verify", "Part of the updated project couldn’t be shown, so the old project was left as it was.");
    if (v.sources.manifest.length !== prepared.docs.length) throw new ConversionStopped("verify", "Not every document made it into the updated project, so the old project was left as it was.");
  }
  async function unchangedSince(root, prepared) {
    const now = await listLegacyFiles(root);
    if (now.length !== prepared.paths.length || now.some((p) => !prepared.files[p])) return false;
    const { files, unreadable } = await readFiles(root, now);
    if (unreadable.length) return false;
    return now.every((p) => same2(files[p], prepared.files[p]));
  }
  async function removeAll(root, paths) {
    const order = [...paths.filter((p) => p === "koali.json"), ...paths.filter((p) => p !== "koali.json")];
    for (const p of order) await removePath(root, p);
    for (const dir of ["coding", "notes", "queries", ".koali"]) {
      const d = await getDir(root, dir);
      if (d && !(await list(d)).length) await removePath(root, dir);
    }
  }
  async function commitConversion(root, prepared, { device, user, wait = () => sleep(5e3), onProgress = () => {
  } }) {
    const projectId = prepared.projectId || uuid();
    onProgress("Checking nobody else is updating this project…");
    await claim(root, { device, user, wait });
    let committed = false;
    try {
      const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
      const zipName = `legacy-backup/${stamp}.zip`;
      onProgress("Backing up the old files…");
      await backup(root, prepared.files, zipName);
      onProgress("Saving the updated project…");
      const written = await writeProjectFolder(root, {
        projectId,
        created: prepared.created,
        docs: prepared.docs,
        shape: prepared.shape,
        baselineName: `conversion-${device}.json`,
        skipOriginals: true,
        writeFormat: false
      });
      onProgress("Checking the updated project…");
      await verify(root, prepared, written);
      if (!await unchangedSince(root, prepared)) {
        throw new ConversionStopped("changed", "Someone saved changes to this project while it was being updated, so it wasn’t finished. Ask everyone to close the project, then try again.");
      }
      if (await alreadyConverted(root)) throw new ConversionStopped("done", ALREADY);
      await writePath(root, "koali/migrated.json", JSON.stringify({
        from: "koali-json",
        at: (/* @__PURE__ */ new Date()).toISOString(),
        by: user?.id || null,
        backup: zipName,
        files: prepared.paths,
        summary: prepared.summary
      }, null, 2));
      if (await readPath(root, "koali/format.json").catch(() => "unreadable")) throw new ConversionStopped("done", ALREADY);
      await writePath(root, "koali/format.json", written.formatText);
      committed = true;
      await writePath(root, `koali/converting/${device}.json`, JSON.stringify({ device, user: user?.id || null, name: user?.displayName || null, at: (/* @__PURE__ */ new Date()).toISOString(), done: true }));
      const { late } = await tidyLeftovers(root);
      return { format: written.format, backup: zipName, report: written.report, late };
    } finally {
      if (!committed) await removePath(root, `koali/converting/${device}.json`);
    }
  }
  async function tidyLeftovers(root) {
    const migrated = await readPath(root, "koali/migrated.json").catch(() => null);
    if (!migrated) return { late: 0 };
    const paths = await listLegacyFiles(root);
    if (!paths.length) return { late: 0 };
    let info;
    try {
      info = JSON.parse(migrated.text);
    } catch {
      return { late: 0 };
    }
    let backupFiles = {};
    try {
      const zip = await readPath(root, info.backup);
      backupFiles = unzipSync(new Uint8Array(await zip.file.arrayBuffer()));
    } catch {
    }
    const { files, unreadable } = await readFiles(root, paths);
    const late = {};
    for (const p of paths) if (files[p] && !same2(files[p], backupFiles[p])) late[p] = files[p];
    if (Object.keys(late).length) {
      const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
      const zipName = `legacy-backup/${stamp}-late.zip`;
      await writePath(root, zipName, zipSync(late, { level: 6 }));
      const back = await readPath(root, zipName).catch(() => null);
      const unzipped = back ? unzipSync(new Uint8Array(await back.file.arrayBuffer())) : {};
      if (Object.keys(late).some((p) => !same2(unzipped[p], late[p]))) return { late: 0 };
    }
    await removeAll(root, paths.filter((p) => !unreadable.includes(p)));
    return { late: Object.keys(late).length };
  }
  async function repairText(root, source, { buildFromOriginal }) {
    if (!source.originalFile || !source.textSha && !source.textMissing) return false;
    const dir = await getDir(root, "sources");
    const r = dir ? await readText(dir, source.originalFile).catch(() => null) : null;
    if (!r) return false;
    const text = await buildFromOriginal(r.file, source.type);
    if (typeof text !== "string" || source.textSha && await sha256(text) !== source.textSha) return false;
    if (!source.textSha && !text.length) return false;
    await writePath(root, `sources/${source.textFile}`, text);
    return true;
  }

  // app/js/components/convert-dialog.js
  var plural5 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  var list2 = (items) => items.length ? `<ul class="refi-report-notes">${items.map((i2) => `<li>${i2}</li>`).join("")}</ul>` : "";
  function show(state2, html) {
    const modal = document.getElementById("modal-content");
    modal.innerHTML = html;
    state2.set("ui.modal", "convert", { trackDirty: false });
    return modal;
  }
  var close = (state2) => state2.set("ui.modal", null, { trackDirty: false });
  function convertFlow(state2, root) {
    return new Promise((resolve) => {
      const finish = (v) => {
        lockWhileSaving(state2, false);
        resolve(v);
      };
      const user = { ...state2.get("user"), id: userFor(null, state2.get("user")) };
      (async () => {
        const others = (await readClaims(root)).filter((c) => c.fresh && c.device !== deviceId());
        if (others.length) {
          const who = others[0].name || "Someone";
          const m = show(state2, `
          <div class="modal-header"><h2>This project is being updated</h2></div>
          <div class="modal-body refi-report"><p>${escapeHtml(who)} started updating this project to the new format ${escapeHtml(new Date(others[0].at).toLocaleTimeString())}. Wait for them to finish, then open it again.</p></div>
          <div class="modal-footer"><button class="btn" id="cv-notnow">Not now</button><button class="btn btn-primary" id="cv-again">Check again</button></div>`);
          m.querySelector("#cv-notnow").addEventListener("click", () => {
            close(state2);
            finish(false);
          });
          m.querySelector("#cv-again").addEventListener("click", () => {
            close(state2);
            convertFlow(state2, root).then(resolve);
          });
          return;
        }
        const m1 = show(state2, `
        <div class="modal-header"><h2>Reading the project…</h2></div>
        <div class="modal-body refi-report"><p id="cv-progress">Getting ready…</p></div>`);
        lockWhileSaving(state2, true);
        let prepared;
        try {
          const storage2 = new KoaliStorage(state2);
          storage2.dirHandle = root;
          prepared = await prepareConversion(root, { storage: storage2, user, onProgress: (s2) => {
            const p = m1.querySelector("#cv-progress");
            if (p) p.textContent = s2;
          } });
        } catch (e) {
          close(state2);
          finish(false);
          alert(e instanceof ConversionStopped ? e.message : `Koali couldn’t read this project. ${e.message || e}`);
          return;
        }
        lockWhileSaving(state2, false);
        const s = prepared.summary;
        const points = [];
        points.push(passagesPoint(s));
        if (s.check) points.push(`${plural5(s.check, "passage appears", "passages appear")} more than once in ${s.check === 1 ? "its document" : "their documents"}, so Koali will use the closest match. ${s.check === 1 ? "It’s" : "They’re"} listed under <strong>Needs checking</strong> in Explorer.`);
        if (s.unplaced) points.push(`${plural5(s.unplaced, "passage", "passages")} couldn’t be found in ${s.unplaced === 1 ? "its document" : "their documents"}. ${s.unplaced === 1 ? "It’s" : "They’re"} kept, listed under <strong>Needs checking</strong>.`);
        const WHY = {
          missing: "its file is missing from the project folder",
          replaced: "the file in the project folder has been replaced by a different one with the same name",
          corrupt: "its file seems to be damaged",
          unsupported: "Koali can’t read this type of file"
        };
        for (const d of s.missingDocs) {
          points.push(`“${escapeHtml(d.title)}” will have no text, because ${WHY[d.problem] || "its file couldn’t be read"}. Its coded passages are kept, listed under <strong>Needs checking</strong>. If you put the file back later, open the document to rebuild its text.`);
        }
        if (s.missingNotes?.length) points.push(`${plural5(s.missingNotes.length, "note is", "notes are")} listed in the project but ${s.missingNotes.length === 1 ? "its file is" : "their files are"} missing, so ${s.missingNotes.length === 1 ? "it" : "they"} can’t be kept: ${s.missingNotes.slice(0, 5).map((t) => `“${escapeHtml(t)}”`).join(", ")}${s.missingNotes.length > 5 ? "…" : ""}.`);
        const m2 = show(state2, `
        <div class="modal-header"><h2>Update “${escapeHtml(s.projectName)}”</h2></div>
        <div class="modal-body refi-report">
          <p>This project was saved by an older version of Koali. It needs updating so people can work on it together. A copy of the old files is kept in the project folder.</p>
          ${list2(points)}
          <p><strong>Ask anyone else who has this project open to close it first.</strong></p>
          <p class="refi-report-footnote" id="cv-progress"></p>
        </div>
        <div class="modal-footer"><button class="btn" id="cv-notnow">Not now</button><button class="btn btn-primary" id="cv-go">Update project</button></div>`);
        state2.set("ui.modalLocked", true, { trackDirty: false });
        m2.querySelector("#cv-notnow").addEventListener("click", () => {
          close(state2);
          finish(false);
        });
        m2.querySelector("#cv-go").addEventListener("click", async () => {
          const go = m2.querySelector("#cv-go");
          go.disabled = true;
          m2.querySelector("#cv-notnow").disabled = true;
          lockWhileSaving(state2, true);
          try {
            const done2 = await commitConversion(root, prepared, {
              device: deviceId(),
              user,
              onProgress: (t) => {
                const p = m2.querySelector("#cv-progress");
                if (p) p.textContent = t;
              }
            });
            lockWhileSaving(state2, false);
            close(state2);
            resolve({ updated: true, summary: s, backup: done2.backup, late: done2.late || 0 });
          } catch (e) {
            lockWhileSaving(state2, false);
            close(state2);
            finish(false);
            alert(e instanceof ConversionStopped ? e.message : `Koali couldn’t finish updating this project, so it was left as it was. ${e.message || e}`);
          }
        });
      })();
    });
  }
  function passagesPoint(s) {
    const exact = s.placed - (s.check || 0);
    if (!s.passages) return "There are no coded passages yet.";
    if (exact === s.passages) {
      return s.passages === 1 ? "Your coded passage will stay highlighted on the same words as before." : `All ${s.passages} coded passages will stay highlighted on the same words as before.`;
    }
    if (exact === 0) {
      return s.passages === 1 ? "Your coded passage needs a check after the update:" : `All ${s.passages} coded passages need a check after the update:`;
    }
    const rest = s.passages - exact;
    return `${exact} of ${plural5(s.passages, "coded passage", "coded passages")} will stay highlighted on the same words as before. ${rest === 1 ? "The other one needs" : `The other ${rest} need`} a check:`;
  }
  function showConversionReport(state2, { summary: s, backup: backup2, late = 0 }) {
    const points = [];
    points.push(`${plural5(s.documents, "document", "documents")}, ${plural5(s.codes, "code", "codes")}, ${plural5(s.passages, "coded passage", "coded passages")} and ${plural5(s.notes, "note", "notes")}.`);
    if (s.check || s.unplaced) points.push(`${plural5(s.check + s.unplaced, "passage needs", "passages need")} checking: see <strong>Needs checking</strong> in Explorer.`);
    points.push(`The old files are kept in <code>${escapeHtml(backup2)}</code> inside the project folder.`);
    if (late) points.push(`${plural5(late, "old file was", "old files were")} saved again while the project was being updated (an older Koali still open somewhere). ${late === 1 ? "It’s" : "They’re"} kept in a “-late” backup in the legacy-backup folder, but ${late === 1 ? "its changes weren’t" : "their changes weren’t"} added to the project.`);
    const m = show(state2, `
    <div class="modal-header"><h2>Project updated</h2><button class="modal-close" id="cv-x">&times;</button></div>
    <div class="modal-body refi-report">${list2(points)}<p>Teammates can now open it at the same time; everyone sees each other’s changes as their cloud storage syncs.</p></div>
    <div class="modal-footer"><button class="btn btn-primary" id="cv-ok">Done</button></div>`);
    m.querySelector("#cv-x").addEventListener("click", () => close(state2));
    m.querySelector("#cv-ok").addEventListener("click", () => close(state2));
  }

  // app/js/utils/coders.js
  function coderName(state2, id) {
    if (!id) return "";
    const users = state2.get("project.users");
    const known = Array.isArray(users) ? users.find((u) => u?.id === id) : null;
    if (known?.name) return known.name;
    const me = state2.get("user");
    if (me?.id === id) return me.displayName || "You";
    return `Coder ${String(id).slice(0, 4)}`;
  }

  // app/js/components/coders-panel.js
  var plural6 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function renderCodersPanel(state2, slot) {
    const s = active.session;
    if (!slot || !s) return;
    const project = state2.get("project") || {};
    const coders = state2.get("coders") || [];
    const me = s.view.canon(s.engine.user);
    const lead = s.view.canon(project.lead);
    const isLead = me === lead;
    slot.innerHTML = `
    <h3 style="margin-bottom:6px;">Coders in this project</h3>
    <p style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">Everyone sees these names. If one person shows up twice (for example after using another computer), set “Same person as”.</p>
    <div class="coders-list">
      ${coders.map((c) => `
        <div class="coder-row" data-id="${escapeHtml(c.id)}">
          <input type="text" class="coder-name" value="${escapeHtml(c.name || "")}" placeholder="${escapeHtml(coderName(state2, c.id))}" />
          <span class="coder-meta">${c.id === me ? "you · " : ""}${c.id === lead ? "lead · " : ""}${plural6(c.segments, "coded passage", "coded passages")}</span>
          ${c.id !== me ? `<select class="coder-same"><option value="">Same person as…</option>${coders.filter((o) => o.id !== c.id).map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(coderName(state2, o.id))}</option>`).join("")}</select>` : ""}
          ${c.aliases?.length ? `<div class="coder-aliases">Joined with: ${c.aliases.map((a) => `<span class="coder-alias">${escapeHtml(coderName(state2, a))} <button class="btn-link coder-separate" data-alias="${escapeHtml(a)}" title="Show this coder separately again">Separate</button></span>`).join(", ")}</div>` : ""}
        </div>`).join("")}
    </div>
    <p class="coders-me"><button class="btn btn-small" id="coders-change-me">Change who I am in this project</button></p>
    <div class="coders-lead">
      <p><strong>Lead:</strong> ${escapeHtml(lead ? coderName(state2, lead) : "nobody yet")}${isLead ? " (you)" : ""}. The lead turns independent coding on and off.</p>
      ${isLead ? "" : '<button class="btn btn-small" id="coders-take-lead">Make me the lead</button>'}
    </div>
    <label class="coders-independent ${isLead ? "" : "disabled"}">
      <input type="checkbox" id="coders-independent" ${project.independentCoding ? "checked" : ""} ${isLead ? "" : "disabled"} />
      <span><strong>Independent coding.</strong> While it’s on, each coder sees only their own coded passages, so you can compare coders fairly in the IRR tab; only the lead sees everyone’s. It works by agreement: the files are in a shared folder, so anyone could look at them.</span>
    </label>`;
    slot.querySelectorAll(".coder-row").forEach((row) => {
      const id = row.dataset.id;
      const input = row.querySelector(".coder-name");
      input.addEventListener("change", () => s.ops.setUserName(id, input.value.trim()));
      row.querySelector(".coder-same")?.addEventListener("change", (e) => {
        const other = e.target.value;
        if (!other) return;
        if (confirm(`Treat “${coderName(state2, id)}” and “${coderName(state2, other)}” as the same person? Their coded passages will be shown under one name.`)) s.ops.setSameAs(id, other);
        renderCodersPanel(state2, slot);
      });
    });
    slot.querySelectorAll(".coder-separate").forEach((b) => b.addEventListener("click", () => {
      s.ops.setSameAs(b.dataset.alias, null);
      renderCodersPanel(state2, slot);
    }));
    slot.querySelector("#coders-change-me")?.addEventListener("click", async () => {
      const others = coders.filter((c) => c.id !== me);
      const globalId = state2.get("user")?.id;
      const chosen = await pickIdentity(state2, others, state2.get("user"), {
        title: "Who are you in this project?",
        intro: "Pick the coder you are. New coding is saved under that name from now on; what you’ve already coded stays as it is (use “Same person as” to join two coders).",
        newLabel: me === s.view.canon(globalId) ? "Keep being me" : "Me, as myself on this browser",
        cancellable: true
      });
      if (chosen === void 0) {
        renderCodersPanel(state2, slot);
        return;
      }
      s.setIdentity(chosen || globalId || s.engine.user);
      renderCodersPanel(state2, slot);
    });
    slot.querySelector("#coders-take-lead")?.addEventListener("click", () => {
      if (!confirm("Become the lead of this project? Everyone will see that you took over, and you’ll control independent coding.")) return;
      s.ops.takeLead();
      renderCodersPanel(state2, slot);
    });
    slot.querySelector("#coders-independent")?.addEventListener("change", (e) => {
      s.ops.setIndependentCoding(e.target.checked);
      renderCodersPanel(state2, slot);
    });
  }
  function pickIdentity(state2, coders, user, { title, intro, newLabel, cancellable = false } = {}) {
    return new Promise((resolve) => {
      const modal = document.getElementById("modal-content");
      const label = (c) => c.name ? escapeHtml(c.name) : `${escapeHtml(coderName(state2, c.id))} · ${plural6(c.segments, "coded passage", "coded passages")}`;
      const newText = newLabel ? escapeHtml(newLabel) : `I’m new to this project${user?.displayName ? ` (as ${escapeHtml(user.displayName)})` : ""}`;
      modal.innerHTML = `
      <div class="modal-header"><h2>${escapeHtml(title || "Which of these is you?")}</h2></div>
      <div class="modal-body refi-report">
        <p>${intro ? escapeHtml(intro) : "This is the first time you’ve opened this project on this browser. If you’ve worked on it before (on another computer, or in another browser), pick yourself so your coding stays under one name."}</p>
        <div class="identity-list">
          ${coders.map((c, i2) => `<label class="identity-option"><input type="radio" name="identity" value="${i2}" /> ${label(c)}</label>`).join("")}
          <label class="identity-option"><input type="radio" name="identity" value="new" checked /> ${newText}</label>
        </div>
      </div>
      <div class="modal-footer">${cancellable ? '<button class="btn" id="identity-cancel">Cancel</button>' : ""}<button class="btn btn-primary" id="identity-ok">Continue</button></div>`;
      state2.set("ui.modalLocked", true, { trackDirty: false });
      state2.set("ui.modal", "identity", { trackDirty: false });
      const done2 = (value) => {
        state2.set("ui.modalLocked", false, { trackDirty: false });
        state2.set("ui.modal", null, { trackDirty: false });
        resolve(value);
      };
      modal.querySelector("#identity-cancel")?.addEventListener("click", () => done2(void 0));
      modal.querySelector("#identity-ok").addEventListener("click", () => {
        const v = modal.querySelector('input[name="identity"]:checked')?.value;
        done2(v && v !== "new" ? coders[Number(v)].id : null);
      });
    });
  }

  // app/js/components/project-home.js
  function initProjectHome(state2) {
    const btnCreate = document.getElementById("btn-create-project");
    const btnOpen = document.getElementById("btn-open-project");
    const btnImport = document.getElementById("btn-import-project");
    const nameInput = document.getElementById("input-user-name");
    const recentEl = document.getElementById("recent-projects");
    const warningEl = document.getElementById("no-fs-warning");
    if (!("showDirectoryPicker" in window)) {
      warningEl.classList.remove("hidden");
      btnCreate.disabled = true;
      btnOpen.disabled = true;
      if (btnImport) btnImport.disabled = true;
      return;
    }
    const savedUser = storeGet("koali-user");
    if (savedUser) {
      const user = JSON.parse(savedUser);
      state2.set("user", user, { trackDirty: false });
      nameInput.value = user.displayName || "";
    } else {
      const user = { id: uuid(), displayName: "", color: "#2196F3" };
      state2.set("user", user, { trackDirty: false });
    }
    nameInput.addEventListener("change", () => {
      const user = { ...state2.get("user"), displayName: nameInput.value.trim() };
      state2.set("user", user, { trackDirty: false });
      storeSet("koali-user", JSON.stringify(user));
    });
    renderRecent();
    async function openFolder(root) {
      const found = await detectFolder(root);
      if (found.kind === "newer") throw new Error("This project was saved by a newer version of Koali. Reload the page to get the latest Koali, then open it again.");
      if (found.kind === "syncing") {
        showStillSyncing(root, null, found.converting);
        return false;
      }
      if (found.kind === "legacy") {
        const done2 = await convertFlow(state2, root);
        if (!done2) return false;
        const opened = await openFolder(root);
        if (opened) showConversionReport(state2, done2);
        return opened;
      }
      if (found.kind !== "v2") throw new Error("This folder doesn’t contain a Koali project.");
      const missing = await missingFiles(root, found.format);
      if (missing.length) {
        showStillSyncing(root, missing.length);
        return false;
      }
      const { late } = await tidyLeftovers(root).catch(() => ({ late: 0 }));
      if (active.session) {
        await active.session.close();
        active.session = null;
      }
      state2.resetProject();
      state2.set("sources.activeSourceId", null, { trackDirty: false });
      active.session = await openSession({
        root,
        state: state2,
        format: found.format,
        user: state2.get("user"),
        confirmRestore: async ({ savedAt }) => confirm(`This computer has changes to this project that aren’t in the project folder (last saved ${new Date(savedAt).toLocaleString()}). This can happen if your cloud storage lost them, or if the folder was restored to an earlier version.

Put your changes back?`),
        onEvent: (e) => {
          if (e.type === "forked") state2.set("ui.status", "Another computer was using this browser’s identity, so Koali gave this one its own.", { trackDirty: false });
          if (e.type === "clock-skew") state2.set("ui.status", `A teammate’s computer clock is ${Math.round(e.aheadMs / 36e5)} hours ahead; their changes may look out of order.`, { trackDirty: false });
        }
      });
      const s = active.session;
      if (!hasChosenIdentity(s.projectId)) {
        const me = state2.get("user");
        const coders = (state2.get("coders") || []).filter((c) => c.id !== s.engine.user);
        const known = (state2.get("coders") || []).some((c) => c.id === s.engine.user && (c.segments || c.name));
        if (coders.length && !known) {
          const chosen = await pickIdentity(state2, coders, me);
          if (chosen) {
            const wasLead = state2.get("project.lead") === s.engine.user;
            s.setIdentity(chosen);
            if (wasLead) {
              s.ops.takeLead();
              s.history.clear();
            }
          } else rememberIdentity(s.projectId, s.engine.user);
        } else rememberIdentity(s.projectId, s.engine.user);
      }
      s.ensureMyName(state2.get("user")?.displayName);
      state2.set("ui.view", "workspace", { trackDirty: false });
      addRecent(state2.get("project.name"));
      if (late) state2.set("ui.status", "Changes made in an older version of Koali after this project was updated weren’t merged; they’re kept in the legacy-backup folder.", { trackDirty: false });
      return true;
    }
    function showStillSyncing(root, count, converting = false) {
      const modal = document.getElementById("modal-content");
      const what = converting ? "Someone has just updated this project to the new format, and the updated files haven’t all arrived on this computer yet." : count == null ? "Some of this project’s files haven’t fully arrived on this computer yet." : `${count === 1 ? "One file of this project hasn’t" : `${count} files of this project haven’t`} arrived on this computer yet.`;
      modal.innerHTML = `
      <div class="modal-header"><h2>Still syncing</h2><button class="modal-close" id="sync-wait-close">&times;</button></div>
      <div class="modal-body refi-report">
        <p>${what} Your cloud storage app (OneDrive, Dropbox, Google Drive…) is probably still downloading ${count === 1 ? "it" : "them"}.</p>
        <p>Keep the cloud app running, then check again.</p>
      </div>
      <div class="modal-footer"><button class="btn" id="sync-wait-cancel">Cancel</button><button class="btn btn-primary" id="sync-wait-again">Check again</button></div>`;
      state2.set("ui.modal", "still-syncing", { trackDirty: false });
      const close2 = () => state2.set("ui.modal", null, { trackDirty: false });
      modal.querySelector("#sync-wait-close").addEventListener("click", close2);
      modal.querySelector("#sync-wait-cancel").addEventListener("click", close2);
      modal.querySelector("#sync-wait-again").addEventListener("click", async () => {
        close2();
        try {
          await openFolder(root);
        } catch (e) {
          alert(e.message || String(e));
        }
      });
    }
    btnImport?.addEventListener("click", () => {
      importProjectFlow(state2, { openFolder, ensureUser }).catch((e) => {
        console.error("Import failed:", e);
        alert(`Import failed: ${e.message || e}`);
      });
    });
    btnCreate.addEventListener("click", async () => {
      try {
        ensureUser();
        const parent = await window.showDirectoryPicker({ mode: "readwrite" });
        const name = prompt("Project name:", "My Research Project");
        if (name === null) return;
        const target = await projectFolderIn(parent, name || "Untitled Project");
        await createProjectFolder(target.dir);
        if (await openFolder(target.dir)) {
          active.session.ops.setProjectInfo({ name: name || "Untitled Project" });
          active.session.ops.takeLead();
          active.session.history.clear();
          addRecent(name || "Untitled Project");
        }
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
        const root = await window.showDirectoryPicker({ mode: "readwrite" });
        await openFolder(root);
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
        const updated = { ...user, displayName: name };
        nameInput.value = name;
        state2.set("user", updated, { trackDirty: false });
        storeSet("koali-user", JSON.stringify(updated));
      } else if (!storeGet("koali-user")) {
        storeSet("koali-user", JSON.stringify(user));
      }
    }
    function addRecent(name) {
      if (!name) return;
      const recent = JSON.parse(storeGet("koali-recent") || "[]");
      const filtered = recent.filter((r) => r.name !== name);
      filtered.unshift({ name, lastOpened: (/* @__PURE__ */ new Date()).toISOString() });
      storeSet("koali-recent", JSON.stringify(filtered.slice(0, 10)));
      renderRecent();
    }
    function renderRecent() {
      const recent = JSON.parse(storeGet("koali-recent") || "[]");
      if (recent.length === 0) {
        recentEl.innerHTML = "";
        return;
      }
      recentEl.innerHTML = `<h3>Recent Projects</h3>` + recent.map((r) => `<div class="recent-item">${escapeHtml(r.name)}</div>`).join("");
    }
  }

  // app/js/utils/icons.js
  var PATHS = {
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
    settings: '<path d="M19.2 9.4 L21.8 10.1 L21.8 13.9 L19.2 14.6 L18.9 15.2 L20.3 17.6 L17.6 20.3 L15.2 18.9 L14.6 19.2 L13.9 21.8 L10.1 21.8 L9.4 19.2 L8.8 18.9 L6.4 20.3 L3.7 17.6 L5.1 15.2 L4.8 14.6 L2.2 13.9 L2.2 10.1 L4.8 9.4 L5.1 8.8 L3.7 6.4 L6.4 3.7 L8.8 5.1 L9.4 4.8 L10.1 2.2 L13.9 2.2 L14.6 4.8 L15.2 5.1 L17.6 3.7 L20.3 6.4 L18.9 8.8Z"/><circle cx="12" cy="12" r="3"/>',
    note: '<path d="M5 3.5h10.5L19 7v13.5H5z"/><path d="M15 3.5V7.5h4"/><path d="M8.5 11.5h7M8.5 15h7M8.5 18.5h4"/>',
    file: '<path d="M6 3h8.5L18.5 7v14H6z"/><path d="M14 3v4.5h4.5"/>',
    "file-text": '<path d="M6 3h8.5L18.5 7v14H6z"/><path d="M14 3v4.5h4.5"/><path d="M9 12h6M9 15.5h6M9 19h3.5"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21M9 21h6"/>',
    pencil: '<path d="M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.5 19z"/><path d="M13.5 7l3.5 3.5"/>',
    "chevron-right": '<path d="M9.5 6l6 6-6 6"/>',
    "chevron-down": '<path d="M6 9.5l6 6 6-6"/>',
    "chevron-up": '<path d="M6 14.5l6-6 6 6"/>'
  };
  function icon(name, { size = 16, className = "" } = {}) {
    const body = PATHS[name] || PATHS.file;
    return `<svg class="icon${className ? ` ${className}` : ""}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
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
    "pdf": "file-text",
    "docx": "file-text",
    "doc": "file-text",
    "text": "file",
    "transcript-vtt": "mic",
    "transcript-srt": "mic",
    "transcript-zoom-json": "mic",
    "transcript-teams-docx": "mic",
    "transcript-refi": "mic"
  };
  function detectSourceType(filename) {
    const ext = "." + filename.split(".").pop().toLowerCase();
    return TYPE_MAP[ext] || "text";
  }
  function getSourceIcon(type) {
    return icon(ICON_MAP[type] || "file-text", { size: 15 });
  }

  // app/js/project/add-documents.js
  var PARSERS2 = {
    "text": parseText,
    "transcript-vtt": parseVTT,
    "transcript-srt": parseSRT,
    "transcript-zoom-json": parseZoomJSON,
    "docx": parseDOCX,
    "transcript-teams-docx": parseDOCX,
    "pdf": parsePDF
  };
  function buildCanonical(type, parsed) {
    const { text, render } = buildLegacyMapping(type, parsed);
    return { text, render };
  }
  async function addDocument(session, file) {
    if (session.readOnly) throw new Error("This project is read-only here, so documents can’t be added.");
    const type = detectSourceType(file.name);
    const parser = PARSERS2[type];
    if (!parser) throw new Error(`Koali can’t read this type of file (${file.name}).`);
    const parsed = await parser(file);
    const actualType = parsed.type || type;
    const { text, render } = buildCanonical(actualType, parsed);
    const id = uuid();
    const ext = (file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1] || "bin").toLowerCase();
    const textFile = `${id}.txt`, renderFile = `${id}.render.json`, originalFile = `${id}.original.${ext}`;
    await writePath(session.root, `sources/${originalFile}`, new Uint8Array(await file.arrayBuffer()));
    await writePath(session.root, `sources/${renderFile}`, JSON.stringify(render));
    await writePath(session.root, `sources/${textFile}`, text);
    session.ops.createSource({
      id,
      title: file.name,
      info: {
        type: actualType,
        textFile,
        textSha: await sha256(text),
        renderFile,
        originalFile,
        originalName: file.name,
        size: file.size,
        pageCount: parsed.pageCount || parsed.pages?.length || null,
        speakers: parsed.speakers || []
      }
    });
    return id;
  }

  // app/js/utils/keep-focus.js
  function keepFocus(container, render) {
    const el2 = typeof document !== "undefined" ? document.activeElement : null;
    const inside = el2 && el2.id && container?.contains(el2) && (el2.tagName === "INPUT" || el2.tagName === "TEXTAREA");
    const id = inside ? el2.id : null;
    let start = null, end = null;
    if (inside) {
      try {
        start = el2.selectionStart;
        end = el2.selectionEnd;
      } catch {
      }
    }
    render();
    if (!id) return;
    const again = container.querySelector(`#${CSS.escape(id)}`);
    if (!again) return;
    again.focus();
    if (start != null) {
      try {
        again.setSelectionRange(start, end);
      } catch {
      }
    }
  }

  // app/js/components/source-panel.js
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
        <span>${icon("chevron-down", { size: 12 })} ${escapeHtml(group.name)} (${groupSources.length})</span>
      </div>`;
        html += groupSources.map((s) => renderSourceItem(s, activeId)).join("");
      }
      if (ungrouped.length > 0 || !sourceSearchQuery && groups.length > 0) {
        if (groups.length > 0) {
          html += `<div class="source-group-header"><span>Ungrouped (${ungrouped.length})</span></div>`;
        }
        html += ungrouped.map((s) => renderSourceItem(s, activeId)).join("");
      }
      keepFocus(listEl, () => {
        listEl.innerHTML = html;
      });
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
        const author = coderName(state2, note.createdBy);
        const meta = [date, author].filter(Boolean).join(" · ");
        return `<div class="note-item" data-id="${escapeAttr(note.id)}">
        <div>${icon("note", { size: 13 })} ${escapeHtml(note.title)}</div>
        ${meta ? `<div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">${escapeHtml(meta)}</div>` : ""}
      </div>`;
      }).join("");
      keepFocus(noteListEl, () => {
        noteListEl.innerHTML = html;
      });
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
      state2.set("ui.status", `Importing ${file.name}…`, { trackDirty: false });
      try {
        await addDocument(active.session, file);
        state2.set("ui.status", `Imported ${file.name}`, { trackDirty: false });
      } catch (e) {
        console.error("Import failed:", e);
        alert(`Koali couldn’t import ${file.name}. ${e.message || e}`);
      }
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
      ${groups.map((g) => g.sourceIds.includes(sourceId) ? `<div class="context-menu-item" data-action="remove-from-group" data-group-id="${escapeAttr(g.id)}">Remove from "${escapeHtml(g.name)}"</div>` : `<div class="context-menu-item" data-action="add-to-group" data-group-id="${escapeAttr(g.id)}">Add to "${escapeHtml(g.name)}"</div>`).join("")}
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
            if (newTitle && newTitle !== source.title) ops().updateSource(sourceId, { title: newTitle });
          } else if (action === "metadata") {
            showMetadataDialog(source);
          } else if (action === "add-to-group") {
            ops().addToGroup(item.dataset.groupId, sourceId);
          } else if (action === "remove-from-group") {
            ops().removeFromGroup(item.dataset.groupId, sourceId);
          } else if (action === "new-group") {
            const name = prompt("Group name:");
            if (!name) return;
            ops().createGroup({ name, sourceIds: [sourceId] });
          } else if (action === "delete") {
            if (confirm(`Remove “${source.title}” from this project? Its coded segments are removed too. You can undo this with Ctrl+Z, and the original file stays in the project folder.`)) {
              if (state2.get("sources.activeSourceId") === sourceId) state2.set("sources.activeSourceId", null, { trackDirty: false });
              ops().deleteSource(sourceId);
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
        if (readOnlyStop()) return;
        const newAttrs = {};
        const keys = modal.querySelectorAll(".attr-key");
        const vals = modal.querySelectorAll(".attr-val");
        keys.forEach((k, i2) => {
          const key = k.value.trim();
          if (key) Object.defineProperty(newAttrs, key, { value: vals[i2]?.value || "", enumerable: true, writable: true, configurable: true });
        });
        ops().updateSource(source.id, {
          title: modal.querySelector("#meta-title").value.trim() || source.title,
          description: modal.querySelector("#meta-desc").value.trim(),
          attributes: newAttrs
        });
        state2.set("ui.modal", null, { trackDirty: false });
      });
    }
    btnNewNote.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("koali-new-note"));
    });
    renderSources();
    renderNotes();
  }

  // app/js/components/canonical-view.js
  function renderCanonical(container, text, render) {
    const body = document.createElement("div");
    body.className = "doc-canonical";
    let mode = "plain";
    try {
      if (render?.kind === "html" && typeof render.html === "string") {
        body.classList.add("doc-html-content");
        body.appendChild(inertFragment(sanitizeHtmlForDisplay(render.html)));
        mode = "html";
      } else if (render?.kind === "pdf" && Array.isArray(render.pages) && render.pages.length > 1) {
        renderPages(body, text, render.pages);
        mode = "pdf";
      } else {
        const cues = render?.kind === "transcript" ? render.cues : detectTranscript(text)?.cues;
        if (Array.isArray(cues) && cues.length) {
          renderTranscript(body, text, cues);
          mode = "transcript";
        }
      }
    } catch {
      mode = "plain";
    }
    if (mode === "plain" || body.textContent !== text) {
      body.className = "doc-canonical doc-plain-text";
      body.textContent = text;
      mode = "plain";
    }
    container.appendChild(body);
    return mode;
  }
  var SAFE_TAGS = /* @__PURE__ */ new Set([
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "td",
    "th",
    "caption",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "sub",
    "sup",
    "br",
    "hr",
    "a",
    "img",
    "span",
    "div",
    "blockquote",
    "pre",
    "code",
    "dl",
    "dt",
    "dd"
  ]);
  var SAFE_ATTRS = { img: ["alt"], td: ["colspan", "rowspan"], th: ["colspan", "rowspan"] };
  function inertFragment(html) {
    const parsed = new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");
    const frag = document.createDocumentFragment();
    const copy = (from, to) => {
      for (const child of from.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          to.appendChild(document.createTextNode(child.data));
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = child.localName;
        const el2 = document.createElement(SAFE_TAGS.has(tag) ? tag : "span");
        for (const name of SAFE_ATTRS[tag] || []) {
          const v = child.getAttribute(name);
          if (v != null) el2.setAttribute(name, v);
        }
        if (tag === "img" && /^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(child.getAttribute("src") || "")) el2.setAttribute("src", child.getAttribute("src"));
        if (child.hasAttribute("hidden")) el2.hidden = true;
        copy(child, el2);
        to.appendChild(el2);
      }
    };
    copy(parsed.body, frag);
    return frag;
  }
  function renderTranscript(body, text, cues) {
    body.classList.add("doc-canonical-transcript");
    let pos2 = 0;
    cues.forEach((cue, i2) => {
      if (cue.start > pos2) body.appendChild(document.createTextNode(text.slice(pos2, cue.start)));
      const line = document.createElement("span");
      line.className = "canonical-cue";
      line.dataset.cueIndex = i2;
      const time = document.createElement("span");
      time.className = "cue-time";
      time.textContent = text.slice(cue.start, cue.speakerStart);
      line.appendChild(time);
      if (cue.textStart > cue.speakerStart) {
        const speaker = document.createElement("span");
        speaker.className = "cue-speaker";
        speaker.textContent = text.slice(cue.speakerStart, cue.textStart);
        line.appendChild(speaker);
      }
      line.appendChild(document.createTextNode(text.slice(cue.textStart, cue.end)));
      body.appendChild(line);
      pos2 = cue.end;
    });
    if (pos2 < text.length) body.appendChild(document.createTextNode(text.slice(pos2)));
  }
  function renderPages(body, text, pages) {
    let pos2 = 0;
    for (const page of pages) {
      if (page.start > pos2) body.appendChild(document.createTextNode(text.slice(pos2, page.start)));
      const el2 = document.createElement("span");
      el2.className = "canonical-page";
      el2.dataset.page = page.pageNum;
      el2.dataset.label = `Page ${page.pageNum}`;
      el2.textContent = text.slice(page.start, page.end);
      body.appendChild(el2);
      pos2 = page.end;
    }
    if (pos2 < text.length) body.appendChild(document.createTextNode(text.slice(pos2)));
  }
  function canonicalOffset(root, node, offset) {
    if (!root.contains(node)) return -1;
    const range = document.createRange();
    range.setStart(root, 0);
    try {
      range.setEnd(node, offset);
    } catch {
      return -1;
    }
    return range.toString().length;
  }
  function canonicalRange(root, start, end) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let count = 0, startNode = null, startOff = 0, endNode = null, endOff = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const len = node.data.length;
      if (!startNode && count + len > start) {
        startNode = node;
        startOff = start - count;
      }
      if (startNode && count + len >= end) {
        endNode = node;
        endOff = end - count;
        break;
      }
      count += len;
    }
    if (!startNode || !endNode) return null;
    const range = document.createRange();
    range.setStart(startNode, startOff);
    range.setEnd(endNode, endOff);
    return range;
  }
  function locateInRender(render, offset) {
    const list3 = render?.kind === "transcript" ? render.cues : render?.kind === "pdf" ? render.pages : null;
    if (!Array.isArray(list3)) return -1;
    for (let i2 = list3.length - 1; i2 >= 0; i2--) if (list3[i2].start <= offset) return offset <= list3[i2].end ? i2 : -1;
    return -1;
  }

  // app/js/components/document-viewer.js
  function initDocumentViewer(state2) {
    const viewer = document.getElementById("document-viewer");
    const toolbar = document.getElementById("document-toolbar");
    const titleEl = document.getElementById("doc-title");
    const searchEl = document.getElementById("doc-search");
    let currentSourceId = null;
    let contentRoot = null;
    let canonical = null;
    viewer.addEventListener("mouseup", handleSelection);
    const dropSelection = () => {
      if (state2.get("ui.selectedText")) state2.set("ui.selectedText", null, { trackDirty: false });
    };
    state2.subscribe("sources.activeSourceId", async (sourceId) => {
      if (state2.get("ui.selectedText")?.sourceId !== sourceId) dropSelection();
      const sources = state2.get("sources.manifest") || [];
      const source = sourceId ? sources.find((s) => s.id === sourceId) : null;
      if (!source) {
        if (sourceId && currentSourceId === sourceId) return;
        viewer.innerHTML = '<div class="empty-state">Select a document from the left panel to begin coding.</div>';
        toolbar.classList.add("hidden");
        currentSourceId = null;
        canonical = null;
        contentRoot = null;
        return;
      }
      titleEl.textContent = source.title;
      if (sourceId === currentSourceId && canonical) return;
      currentSourceId = sourceId;
      toolbar.classList.remove("hidden");
      viewer.innerHTML = '<div class="empty-state">Loading...</div>';
      contentRoot = null;
      canonical = null;
      const stillCurrent = () => currentSourceId === sourceId;
      try {
        const loaded = await loadDocument(source);
        if (!stillCurrent()) return;
        if (!loaded) {
          viewer.innerHTML = '<div class="empty-state">This document is still syncing to this computer. It will open once your cloud storage app has finished downloading it.</div>';
          currentSourceId = null;
          return;
        }
        canonical = loaded;
        renderDocument();
      } catch (e) {
        if (!stillCurrent()) return;
        console.error("Failed to load document:", e);
        viewer.innerHTML = `<div class="empty-state">Failed to load document: ${escapeHtml(e.message || String(e))}</div>`;
      }
    });
    async function loadDocument(source) {
      const session = active.session;
      const text = session?.text(source.id) ?? await session?.loadText(source.id);
      if (text === void 0) return null;
      let render = null;
      if (source.renderFile) {
        try {
          const dir = await getDir(session.root, "sources");
          const r = dir ? await readText(dir, source.renderFile) : null;
          if (r) render = JSON.parse(r.text);
        } catch {
        }
      }
      return { text, render, mismatch: session?.textProblem(source.id) === "mismatch", textMissing: !!source.textMissing && !text };
    }
    function renderDocument() {
      viewer.innerHTML = "";
      const container = document.createElement("div");
      container.className = "doc-content";
      contentRoot = container;
      if (canonical.mismatch || canonical.textMissing) {
        const source = (state2.get("sources.manifest") || []).find((s) => s.id === currentSourceId);
        const warn = document.createElement("div");
        warn.className = "warning";
        warn.innerHTML = canonical.textMissing ? `Koali has no text for this document: its original file wasn’t available when the project was updated. Its coded passages are kept under <strong>Needs checking</strong> in Explorer. If you put the file back in the project’s <code>sources</code> folder${source?.originalFile ? ` as <code>${escapeHtml(source.originalFile)}</code>` : ""}, Koali can rebuild the text. <button class="btn btn-small" id="doc-repair">Rebuild the text</button>` : 'This document’s text doesn’t match the text it was coded on, so highlights may be out of place. <button class="btn btn-small" id="doc-repair">Try to repair</button>';
        viewer.appendChild(warn);
        warn.querySelector("#doc-repair").addEventListener("click", async () => {
          const session = active.session;
          const source2 = (state2.get("sources.manifest") || []).find((s) => s.id === currentSourceId);
          const ok = source2 && await repairText(session.root, source2, {
            buildFromOriginal: async (file, type) => {
              const parser = PARSERS2[type];
              return parser ? buildCanonical(type, await parser(file)).text : null;
            }
          }).catch(() => false);
          if (ok) {
            await session.reloadText(source2.id);
            canonical = null;
            currentSourceId = null;
            state2.set("sources.activeSourceId", source2.id, { trackDirty: false });
          } else {
            warn.textContent = "Koali couldn’t rebuild this document’s text from its original file. Its coded passages are unchanged; check them before relying on them.";
          }
        });
      }
      renderCanonical(container, canonical.text, canonical.render);
      viewer.appendChild(container);
      setupSelectionHandler();
      renderHighlights();
    }
    state2.subscribe("codings", (_v, _old, changedPath) => {
      if (!currentSourceId || !contentRoot) return;
      if (changedPath === "codings" || changedPath === `codings.${currentSourceId}`) syncHighlights();
    });
    state2.subscribe("codebook.codes", () => {
      if (currentSourceId && contentRoot) syncHighlights();
    });
    state2.subscribe("sources", () => {
      if (!currentSourceId) return;
      const src = (state2.get("sources.manifest") || []).find((s) => s.id === currentSourceId);
      if (src) titleEl.textContent = src.title;
      else if (state2.get("sources.activeSourceId") === currentSourceId) state2.set("sources.activeSourceId", null, { trackDirty: false });
    });
    function setupSelectionHandler() {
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
        const segments = state2.get(`codings.${currentSourceId}`)?.segments || [];
        const codes = state2.get("codebook.codes") || [];
        const items = [];
        for (let el2 = mark; el2 && el2 !== contentRoot; el2 = el2.parentElement) {
          if (el2.tagName !== "MARK" || !el2.classList.contains("code-highlight")) continue;
          const segment = segments.find((s) => s.id === el2.dataset.segmentId);
          const code = codes.find((c) => c.id === el2.dataset.codeId);
          if (segment && code) items.unshift({ segment, code });
        }
        if (items.length) showSegmentPopover(e, items);
      });
    }
    function handleSelection() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        dropSelection();
        return;
      }
      if (!contentRoot || !canonical) return;
      if (!contentRoot.contains(sel.anchorNode) || !contentRoot.contains(sel.focusNode)) return;
      const range = sel.getRangeAt(0);
      const { text, render } = canonical;
      let start = canonicalOffset(contentRoot, range.startContainer, range.startOffset);
      let end = canonicalOffset(contentRoot, range.endContainer, range.endOffset);
      if (start < 0 || end < 0) return;
      while (start < end && /\s/.test(text[start])) start++;
      while (end > start && /\s/.test(text[end - 1])) end--;
      if (end <= start) return;
      const startInfo = {}, endInfo = {};
      let speaker = null;
      if (render?.kind === "transcript") {
        const i2 = locateInRender(render, start), j = locateInRender(render, end - 1);
        if (i2 >= 0) {
          startInfo.cueIndex = i2;
          speaker = render.cues[i2].speaker || null;
        }
        if (j >= 0) endInfo.cueIndex = j;
      } else if (render?.kind === "pdf") {
        const p = locateInRender(render, start);
        if (p >= 0) startInfo.page = render.pages[p].pageNum;
      }
      state2.set("ui.selectedText", {
        sourceId: currentSourceId,
        start: { offset: start, ...startInfo },
        end: { offset: end, ...endInfo },
        text: text.slice(start, end),
        speaker
      }, { trackDirty: false });
    }
    let drawn = /* @__PURE__ */ new Map();
    const marksOf = (id) => contentRoot.querySelectorAll(`.code-highlight[data-segment-id="${escapeAttr(id)}"]`);
    function renderHighlights() {
      contentRoot.querySelectorAll(".highlight-tag").forEach((el2) => el2.remove());
      contentRoot.querySelectorAll(".code-highlight").forEach((el2) => {
        const parent = el2.parentNode;
        while (el2.firstChild) parent.insertBefore(el2.firstChild, el2);
        parent.removeChild(el2);
      });
      contentRoot.normalize();
      drawn = /* @__PURE__ */ new Map();
      syncHighlights();
    }
    function removeHighlight(id) {
      contentRoot.querySelectorAll(`.highlight-tag[data-segment-id="${escapeAttr(id)}"]`).forEach((el2) => el2.remove());
      const parents = /* @__PURE__ */ new Set();
      marksOf(id).forEach((el2) => {
        const parent = el2.parentNode;
        while (el2.firstChild) parent.insertBefore(el2.firstChild, el2);
        parent.removeChild(el2);
        parents.add(parent);
      });
      for (const p of parents) if (p.isConnected) p.normalize();
      drawn.delete(id);
    }
    function syncHighlights() {
      if (!contentRoot || !currentSourceId) return;
      const segments = state2.get(`codings.${currentSourceId}`)?.segments || [];
      const codeMap = new Map((state2.get("codebook.codes") || []).map((c) => [c.id, c]));
      const want = /* @__PURE__ */ new Map();
      for (const seg of segments) {
        const code = codeMap.get(seg.codeId);
        if (code) {
          const hex = safeColor(code.color, "#FFD700");
          want.set(seg.id, { seg, color: hexToRGBA(hex, 0.3), stripe: hexToRGBA(hex, STRIPE_ALPHA), name: code.name });
        }
      }
      const remove = [];
      for (const [id, d] of drawn) {
        const w = want.get(id);
        if (!w || w.seg !== d.seg) {
          remove.push(id);
          continue;
        }
        if (w.color !== d.color || w.name !== d.name) drawn.set(id, w);
      }
      const removing = new Set(remove);
      const add = [...want.values()].filter((w) => !drawn.has(w.seg.id) || removing.has(w.seg.id));
      if (drawn.size && remove.length + add.length > Math.max(200, drawn.size / 2)) {
        drawn.clear();
        renderHighlights();
        return;
      }
      for (const id of remove) removeHighlight(id);
      add.sort((a, b) => (b.seg.start?.offset || 0) - (a.seg.start?.offset || 0));
      for (const w of add) drawHighlight(w);
      paintMarks();
    }
    const painted = /* @__PURE__ */ new WeakMap();
    function paintMarks() {
      for (const m of contentRoot.querySelectorAll("mark.code-highlight")) {
        const codes = /* @__PURE__ */ new Map();
        let depth = 0;
        for (let el2 = m; el2 && el2 !== contentRoot; el2 = el2.parentElement) {
          if (el2.tagName !== "MARK" || !el2.classList.contains("code-highlight")) continue;
          depth++;
          const d = drawn.get(el2.dataset.segmentId);
          if (d) codes.set(el2.dataset.codeId, d);
        }
        const list3 = [...codes.values()].reverse();
        if (!list3.length) continue;
        let color2 = list3[0].color, image = "";
        if (depth > 1) {
          color2 = "#fff";
          const band = 6;
          image = list3.length === 1 ? `linear-gradient(${list3[0].color},${list3[0].color})` : `repeating-linear-gradient(135deg,${list3.map((c, i2) => `${c.stripe} ${i2 * band}px ${(i2 + 1) * band}px`).join(",")})`;
        }
        const title = list3.map((c) => c.name).join(" + ");
        const key = `${color2}|${image}|${title}`;
        if (painted.get(m) === key) continue;
        painted.set(m, key);
        m.style.backgroundColor = color2;
        m.style.backgroundImage = image;
        m.title = title;
      }
    }
    function drawHighlight(w) {
      const segment = w.seg;
      try {
        const range = canonicalRange(contentRoot, segment.start.offset, segment.end.offset);
        if (!range) return;
        const mark = document.createElement("mark");
        mark.className = "code-highlight";
        mark.style.backgroundColor = w.color;
        mark.dataset.segmentId = segment.id;
        mark.dataset.codeId = segment.codeId;
        mark.title = w.name;
        highlightRange(range, mark);
        drawn.set(segment.id, w);
        if (segment.noteId && state2.get(`notes.items.${segment.noteId}`)) {
          const domMark = marksOf(segment.id)[0];
          if (domMark) {
            const noteTag = document.createElement("span");
            noteTag.className = "highlight-tag highlight-note-tag highlight-note-tag-css";
            noteTag.dataset.noteId = segment.noteId;
            noteTag.dataset.segmentId = segment.id;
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
        const clone2 = mark.cloneNode(false);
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
        target.parentNode.insertBefore(clone2, target);
        clone2.appendChild(target);
      }
    }
    function showSegmentPopover(e, items) {
      document.querySelectorAll(".segment-popover").forEach((el2) => el2.remove());
      const popover = document.createElement("div");
      popover.className = "segment-popover";
      popover.style.left = e.clientX + "px";
      popover.style.top = e.clientY + "px";
      popover.innerHTML = items.map(({ segment, code }, i2) => `
      <div class="segment-popover-item" data-index="${i2}">
        <div class="segment-popover-header">
          <span class="code-color" style="background:${safeColor(code.color)}"></span>
          <strong>${escapeHtml(code.name)}</strong>
        </div>
        <div class="segment-popover-text">${escapeHtml((segment.text || "").slice(0, 80))}${(segment.text || "").length > 80 ? "..." : ""}</div>
        <div class="segment-popover-actions">
          <button class="btn btn-small segment-note-btn">${segment.noteId ? "View Note" : "Add Note"}</button>
          <button class="btn btn-small btn-danger segment-uncode-btn">Remove Code</button>
        </div>
      </div>
    `).join("");
      document.body.appendChild(popover);
      const box = popover.getBoundingClientRect();
      popover.style.left = Math.max(8, Math.min(e.clientX, window.innerWidth - box.width - 8)) + "px";
      popover.style.top = Math.max(8, Math.min(e.clientY, window.innerHeight - box.height - 8)) + "px";
      popover.querySelectorAll(".segment-popover-item").forEach((itemEl) => {
        const { segment } = items[Number(itemEl.dataset.index)];
        itemEl.querySelector(".segment-note-btn").addEventListener("click", () => {
          popover.remove();
          if (segment.noteId) {
            window.dispatchEvent(new CustomEvent("koali-edit-note", { detail: { noteId: segment.noteId } }));
          } else {
            window.dispatchEvent(new CustomEvent("koali-new-note", {
              detail: { segmentId: segment.id, sourceId: currentSourceId, segmentText: segment.text }
            }));
          }
        });
        itemEl.querySelector(".segment-uncode-btn").addEventListener("click", () => {
          popover.remove();
          ops().removeSegment(segment.id);
        });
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
  var STRIPE_ALPHA = 0.45;
  function hexToRGBA(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  // app/js/utils/visible.js
  function renderWhenShown(state2, tab, render) {
    let stale = false;
    const shown = () => document.getElementById(`tab-${tab}`)?.classList.contains("active");
    state2.subscribe("ui.activeTab", (t) => {
      if (t === tab && stale) {
        stale = false;
        render();
      }
    });
    return () => {
      if (shown()) {
        stale = false;
        render();
      } else stale = true;
    };
  }

  // app/js/components/code-panel.js
  var LEAD_ONLY = "While independent coding is on, only the lead can merge or delete codes.";
  function initCodePanel(state2, storage2) {
    const treeEl = document.getElementById("code-tree");
    const searchEl = document.getElementById("code-search");
    const btnNewCode = document.getElementById("btn-new-code");
    const viewerEl = document.getElementById("document-viewer");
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
      expander.innerHTML = hasChildren ? icon(isExpanded ? "chevron-down" : "chevron-right", { size: 12 }) : "";
      expander.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isExpanded) expandedNodes.delete(node.id);
        else expandedNodes.add(node.id);
        renderTree();
      });
      const colorDot = document.createElement("span");
      colorDot.className = "code-color";
      colorDot.style.backgroundColor = safeColor(node.color);
      colorDot.title = "Change colour";
      colorDot.addEventListener("click", (e) => {
        e.stopPropagation();
        editCodeDialog(node.id);
      });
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
        if (draggedId && draggedId !== node.id) ops().moveCode(draggedId, node.id);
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
      if (sel.sourceId !== state2.get("sources.activeSourceId")) {
        state2.set("ui.selectedText", null, { trackDirty: false });
        return;
      }
      if (readOnlyStop()) return;
      ops().addSegment({ sourceId: sel.sourceId, codeId, start: sel.start, end: sel.end, speaker: sel.speaker ?? null });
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
      const { title, nameVal, descVal, colorVal, note, onSave } = options;
      const modal = document.getElementById("modal-content");
      let color2 = safeColor(colorVal, CODE_COLORS[0]);
      const custom = !CODE_COLORS.includes(color2);
      modal.innerHTML = `
      <div class="modal-header"><h2>${title || "New Code"}</h2><button class="modal-close" id="code-form-close">&times;</button></div>
      <div class="modal-body">
        ${note ? `<p style="margin:0 0 12px;font-size:13px;">${escapeHtml(note)}</p>` : ""}
        <div class="form-group"><label>Code Name</label><input type="text" id="code-form-name" value="${escapeHtml(nameVal || "")}" placeholder="Enter code name" /></div>
        <div class="form-group">
          <label id="code-form-color-label">Colour</label>
          <div class="color-picker-grid code-color-picker" id="code-form-colors" role="radiogroup" aria-labelledby="code-form-color-label">
            ${CODE_COLORS.map((c) => `<button type="button" class="color-swatch${c === color2 ? " selected" : ""}" data-color="${c}" style="background:${c}" role="radio" aria-checked="${c === color2}" title="${c}" aria-label="Colour ${c}"></button>`).join("")}
            <label class="color-swatch color-swatch-custom${custom ? " selected" : ""}" title="Choose any colour" style="${custom ? `background:${color2}` : ""}">
              <input type="color" id="code-form-custom-color" value="${color2.toLowerCase()}" aria-label="Choose any colour" />
            </label>
          </div>
        </div>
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
      const swatches = modal.querySelectorAll("#code-form-colors .color-swatch");
      const customSwatch = modal.querySelector(".color-swatch-custom");
      const pick = (c, el2) => {
        color2 = safeColor(c, color2);
        swatches.forEach((s) => {
          s.classList.toggle("selected", s === el2);
          if (s.dataset.color) s.setAttribute("aria-checked", String(s === el2));
        });
      };
      modal.querySelectorAll("#code-form-colors button.color-swatch").forEach((sw) => sw.addEventListener("click", () => {
        pick(sw.dataset.color, sw);
        customSwatch.style.background = "";
      }));
      modal.querySelector("#code-form-custom-color").addEventListener("input", (e) => {
        pick(e.target.value, customSwatch);
        customSwatch.style.background = color2;
      });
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
        if (readOnlyStop()) return;
        const description = descField.value.trim();
        state2.set("ui.modal", null, { trackDirty: false });
        onSave(name, description, color2);
      });
      setTimeout(() => modal.querySelector("#code-form-name")?.focus(), 50);
    }
    function newCodeDialog(parentId = null) {
      let passage = state2.get("ui.selectedText");
      if (passage && passage.sourceId !== state2.get("sources.activeSourceId")) passage = null;
      const live = window.getSelection?.();
      const range = passage && live && !live.isCollapsed && viewerEl?.contains(live.anchorNode) ? live.getRangeAt(0).cloneRange() : null;
      let saved = false;
      if (passage) {
        const stop = state2.subscribe("ui.modal", (m) => {
          if (m === "code-form") return;
          stop();
          queueMicrotask(() => {
            if (saved || !range || state2.get("ui.selectedText") !== passage) return;
            if (!range.startContainer.isConnected || !range.endContainer.isConnected) return;
            const s = window.getSelection();
            s.removeAllRanges();
            s.addRange(range);
          });
        });
      }
      const quote4 = passage ? passage.text.length > 80 ? passage.text.slice(0, 80) + "…" : passage.text : "";
      showCodeFormDialog({
        title: "New Code",
        colorVal: nextColor(state2.get("codebook.codes") || []),
        note: passage ? `The new code will be applied to the selected passage: “${quote4}”` : "",
        onSave: (name, description, color2) => {
          saved = true;
          const id = ops().createCode({ name, description, color: color2, parentId });
          if (parentId) expandedNodes.add(parentId);
          if (id && passage && state2.get("ui.selectedText") === passage) applyCode(id);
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
        colorVal: code.color,
        onSave: (name, description, color2) => {
          ops().updateCode(codeId, { name, description, color: color2 });
        }
      });
    }
    function showCodeContextMenu(e, codeId) {
      const menu = document.getElementById("context-menu");
      menu.innerHTML = `
      <div class="context-menu-item" data-action="edit">Edit</div>
      <div class="context-menu-item" data-action="edit">Change Colour</div>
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
          if (readOnlyStop()) return;
          const targets = codes.filter((c) => c.id !== codeId && !c.deleted);
          const targetName = prompt("Merge into which code? Enter name:\n" + targets.map((c) => `  - ${c.name}`).join("\n"));
          if (!targetName) return;
          const target = targets.find((c) => c.name.toLowerCase() === targetName.toLowerCase());
          if (!target) {
            alert("Code not found.");
            return;
          }
          if (!ops().mergeCodes(codeId, target.id)) alert(LEAD_ONLY);
          break;
        }
        case "delete":
          if (readOnlyStop()) return;
          if (!confirm(`Delete code "${code.name}"? Its sub-codes and coded segments are hidden too. You can undo this with Ctrl+Z.`)) return;
          if (!ops().deleteCode(codeId)) alert(LEAD_ONLY);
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
    const renderTreeSoon = renderWhenShown(state2, "workspace", renderTree);
    state2.subscribe("codebook.codes", renderTreeSoon);
    state2.subscribe("codings", renderTreeSoon);
    state2.subscribe("themes", renderTreeSoon);
    treeEl.addEventListener("dragover", (e) => e.preventDefault());
    treeEl.addEventListener("drop", (e) => {
      e.preventDefault();
      const draggedId = e.dataTransfer.getData("text/plain");
      if (draggedId && e.target === treeEl) ops().moveCode(draggedId, null);
    });
    renderTree();
  }

  // app/js/models/note.js
  var NOTE_TYPES2 = [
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
              ${NOTE_TYPES2.map((t) => `<option value="${t.value}" ${existing?.type === t.value ? "selected" : ""}>${t.label}</option>`).join("")}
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
      state2.set("ui.modal", "note", { trackDirty: false });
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
          quill.update("silent");
        }
      } else {
        editorEl.innerHTML = `<textarea id="note-textarea" style="width:100%;height:200px;font-family:inherit;padding:8px;">${escapeHtml(existing?.content || "")}</textarea>`;
      }
      const original = { content: quill ? quill.root.innerHTML : document.getElementById("note-textarea")?.value || "" };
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
          const hiddenLink = existing?.linkedTo?.type === "segment" && existing.linkedTo.id === preselectedId && !segments.some((s) => s.id === preselectedId);
          linkTargetEl.innerHTML = '<option value="">Select segment...</option>' + (hiddenLink ? `<option value="${escapeAttr(preselectedId)}" data-source-id="${escapeAttr(existing.linkedTo.sourceId || "")}" selected>(the linked passage, not shown in this view)</option>` : "") + segments.map((s) => {
            const label = (s.text || "").slice(0, 60) + ((s.text || "").length > 60 ? "..." : "");
            return `<option value="${escapeAttr(s.id)}" data-source-id="${escapeAttr(activeSourceId)}" ${s.id === preselectedId ? "selected" : ""}>${escapeHtml(label)}</option>`;
          }).join("");
        } else {
          linkTargetEl.innerHTML = '<option value="">None</option>';
        }
      }
      let linkTouched = false;
      linkTypeEl.addEventListener("change", () => {
        linkTouched = true;
        updateLinkTargets();
      });
      linkTargetEl.addEventListener("change", () => {
        linkTouched = true;
      });
      updateLinkTargets();
      const close2 = () => state2.set("ui.modal", null, { trackDirty: false });
      document.getElementById("note-close").addEventListener("click", close2);
      document.getElementById("note-cancel").addEventListener("click", close2);
      document.getElementById("note-save").addEventListener("click", () => {
        if (readOnlyStop()) return;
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
        if (existing) {
          const changes = {};
          const sameJSON = (a, b) => JSON.stringify(a) === JSON.stringify(b);
          if (title !== existing.title) changes.title = title;
          if (type !== existing.type) changes.type = type;
          if (content !== original.content) changes.content = content;
          if (linkTouched && !sameJSON(linkedTo, existing.linkedTo || null)) changes.linkedTo = linkedTo;
          if (!sameJSON([...tags].sort(), [...existing.tags || []].sort())) changes.tags = tags;
          if (!sameJSON([...linkedNotes].sort(), [...existing.linkedNotes || []].sort())) changes.linkedNotes = linkedNotes;
          if (Object.keys(changes).length) ops().updateNote(noteId, changes);
        } else {
          ops().createNote({ title, type, content, linkedTo, tags, linkedNotes });
        }
        close2();
      });
      if (existing) {
        document.getElementById("note-delete").addEventListener("click", () => {
          if (readOnlyStop()) return;
          if (!confirm("Delete this note? You can undo this with Ctrl+Z.")) return;
          ops().deleteNote(noteId);
          close2();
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
              <button class="btn btn-small theme-select-btn" data-theme-id="${escapeAttr(t.id)}" style="border-left:3px solid ${safeColor(t.color)}" title="${(t.childIds || []).length ? "Includes its subthemes’ codes" : ""}">
                ${escapeHtml(themePath(t, themes))} (${(t.allCodeIds || t.codeIds).length})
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
                <button class="btn btn-small saved-query-rename" data-query-id="${escapeAttr(sq.id)}" title="Rename" aria-label="Rename" style="padding:2px 4px;">${icon("pencil", { size: 13 })}</button>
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
          const codeIdSet = new Set(theme.allCodeIds || theme.codeIds);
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
          const sq = savedQueries.find((q3) => q3.id === btn.dataset.queryId);
          if (sq) {
            applyQuery(sq.query);
            runQuery();
          }
        });
      });
      container.querySelectorAll(".saved-query-rename").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sq = savedQueries.find((q3) => q3.id === btn.dataset.queryId);
          if (!sq) return;
          const name = prompt("Rename query:", sq.name);
          if (name && name !== sq.name) ops().renameQuery(sq.id, name);
        });
      });
      container.querySelectorAll(".saved-query-delete").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!confirm("Delete this saved query?")) return;
          ops().deleteQuery(btn.dataset.queryId);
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
      if (readOnlyStop()) return;
      const name = prompt("Query name:");
      if (!name) return;
      ops().saveQuery({ name, query });
    }
    function exportResults() {
      if (!lastResults || lastResults.length === 0) return;
      const sources = state2.get("sources.manifest") || [];
      const csv = queryResultsToCSV(lastResults, lastQuery, sources, (id) => coderName(state2, id));
      downloadCSV(csv, "query-results.csv");
    }
    state2.subscribe("ui.activeTab", (tab) => {
      if (tab === "queries") render();
    });
    state2.subscribe("queries", () => {
      if (state2.get("ui.activeTab") === "queries") render();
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
      const allThemes = (state2.get("themes.themes") || []).filter((t) => !t.deleted);
      const themes = themesInTreeOrder(allThemes).map(({ theme: t }) => ({ ...t, name: themePath(t, allThemes), codeIds: t.allCodeIds || t.codeIds }));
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
        const val2 = matrix[c.id][s.id];
        const intensity = maxVal > 0 ? val2 / maxVal : 0;
        const bg = `rgba(37,99,235,${intensity * 0.8})`;
        const textColor = intensity > 0.5 ? "white" : "var(--text)";
        return `<td class="heatmap-cell" data-code-id="${escapeAttr(c.id)}" data-source-id="${escapeAttr(s.id)}" style="background:${bg};color:${textColor};cursor:${val2 ? "pointer" : "default"};">${val2 || ""}</td>`;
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
        const val2 = matrix[t.id][s.id];
        const intensity = val2 / maxVal;
        const bg = `rgba(37,99,235,${intensity * 0.8})`;
        const textColor = intensity > 0.5 ? "white" : "var(--text)";
        return `<td class="heatmap-cell" style="background:${bg};color:${textColor};">${val2 || ""}</td>`;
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
  var UNIT = 50;
  function initIRRDashboard(state2) {
    const container = document.getElementById("irr-dashboard");
    function render() {
      const codings = active.session?.view.codingsAll || state2.get("codings") || {};
      const project = state2.get("project") || {};
      if (project.independentForMe) {
        container.innerHTML = `<h2 style="margin-bottom:16px;">Inter-Rater Reliability</h2>
        <p style="color:var(--text-muted);">Independent coding is on, so only the lead (${escapeHtml(coderName(state2, project.lead))}) can compare coders. You’ll see the results once the lead turns it off.</p>`;
        return;
      }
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
              ${coders.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(coderName(state2, c))}</option>`).join("")}
            </select>
          </div>
          <div class="form-group" style="flex:1">
            <label>Coder 2</label>
            <select id="irr-coder2">
              ${coders.map((c, i2) => `<option value="${escapeHtml(c)}" ${i2 === 1 ? "selected" : ""}>${escapeHtml(coderName(state2, c))}</option>`).join("")}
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
        document.getElementById("irr-calculate").addEventListener("click", () => calculate(active.session?.view.codingsAll || codings, codes, sources));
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
      const spans = [];
      for (const [sourceId, coding] of sourcesToCheck) {
        const src = sources.find((s) => s.id === sourceId);
        const text = active.session?.text(sourceId);
        let len = typeof text === "string" ? text.length : 0;
        for (const seg of coding.segments || []) len = Math.max(len, seg.end?.offset || 0);
        if (!len) continue;
        const shift = (seg) => ({ ...seg, start: { offset: (seg.start?.offset || 0) + totalLength }, end: { offset: (seg.end?.offset || 0) + totalLength } });
        for (const seg of coding.segments || []) {
          if (seg.createdBy === coder1) seg1.push(shift(seg));
          else if (seg.createdBy === coder2) seg2.push(shift(seg));
        }
        spans.push({ start: totalLength, end: totalLength + len, title: src?.title || "Document" });
        totalLength += Math.ceil(len / UNIT) * UNIT;
      }
      const where = (offset) => {
        const sp = spans.find((x3) => offset >= x3.start && offset < x3.end) || spans[spans.length - 1];
        return sp ? { title: sp.title, local: offset - sp.start } : { title: "", local: offset };
      };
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
                <td>${escapeHtml(where(d.offsetStart).title)}, characters ${where(d.offsetStart).local}–${where(d.offsetStart).local + (d.offsetEnd - d.offsetStart)}</td>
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
        lines.push(`Coder 1,${csvEscape(coderName(state2, coder1))}`);
        lines.push(`Coder 2,${csvEscape(coderName(state2, coder2))}`);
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
          lines.push(`${csvEscape(r.code.name)},${r.kappa.toFixed(4)},${(r.agreement * 100).toFixed(2)}%,${r.c1Count},${r.c2Count}`);
        }
        lines.push("");
        lines.push("=== Disagreements ===");
        lines.push("Code,Document,Location Start,Location End,Coder 1 Applied,Coder 2 Applied");
        for (const d of disagreements) {
          const w = where(d.offsetStart);
          lines.push(`${csvEscape(d.codeName)},${csvEscape(w.title)},${w.local},${w.local + (d.offsetEnd - d.offsetStart)},${d.coder1Applied},${d.coder2Applied}`);
        }
        downloadCSV(lines.join("\n"), "irr-full-report.csv");
      });
      const exportBtn = document.getElementById("irr-export");
      if (exportBtn) {
        exportBtn.addEventListener("click", () => {
          const header = "Code,Document,Location Start,Location End,Coder 1 Applied,Coder 2 Applied";
          const rows = disagreements.map((d) => {
            const w = where(d.offsetStart);
            return `${csvEscape(d.codeName)},${csvEscape(w.title)},${w.local},${w.local + (d.offsetEnd - d.offsetStart)},${d.coder1Applied},${d.coder2Applied}`;
          });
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
    state2.subscribe("project", () => {
      if (state2.get("ui.activeTab") === "irr") render();
    });
    render();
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

        <div id="coders-panel-slot"></div>

        <hr style="margin:16px 0;border:none;border-top:1px solid var(--border);" />

        <h3 style="margin-bottom:12px;">Actions</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn" id="settings-save-all">Save Now</button>
        </div>

        <h4 style="margin:12px 0 8px;font-size:13px;color:var(--text-secondary);">REFI-QDA (for NVivo, ATLAS.ti, MAXQDA, QualCoder and other QDA tools)</h4>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-small" id="settings-export-qdpx">Export REFI-QDA Project (.qdpx)</button>
          <button class="btn btn-small" id="settings-export-qdc">Export REFI-QDA Codebook (.qdc)</button>
          <button class="btn btn-small" id="settings-import-qdc">Import Codebook (.qdc)…</button>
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
      renderCodersPanel(state2, document.getElementById("coders-panel-slot"));
      let selectedColor = user.color;
      modal.querySelectorAll(".color-swatch").forEach((swatch) => {
        swatch.addEventListener("click", () => {
          modal.querySelectorAll(".color-swatch").forEach((s) => s.classList.remove("selected"));
          swatch.classList.add("selected");
          selectedColor = swatch.dataset.color;
        });
      });
      const close2 = () => {
        state2.set("ui.modal", null, { trackDirty: false });
      };
      document.getElementById("settings-close").addEventListener("click", close2);
      document.getElementById("settings-cancel").addEventListener("click", close2);
      document.getElementById("settings-save").addEventListener("click", () => {
        const name = document.getElementById("settings-name").value.trim();
        const newUser = { ...user, displayName: name, color: selectedColor };
        state2.set("user", newUser, { trackDirty: false });
        storeSet("koali-user", JSON.stringify(newUser));
        if (name && name !== user.displayName && active.session) ops().setUserName(active.session.engine.user, name);
        const projName = document.getElementById("settings-project-name").value.trim();
        const projDesc = document.getElementById("settings-project-desc").value.trim();
        const changes = {};
        if (projName && projName !== project.name) changes.name = projName;
        if (projDesc !== (project.description || "")) changes.description = projDesc;
        if (Object.keys(changes).length) ops().setProjectInfo(changes);
        close2();
      });
      document.getElementById("settings-save-all").addEventListener("click", () => {
        active.session?.flush();
      });
      document.getElementById("settings-export-codebook").addEventListener("click", () => {
        const codes = state2.get("codebook.codes") || [];
        const header = "Code Name,Description,Color,Parent,Created";
        const rows = codes.filter((c) => !c.deleted).map((c) => {
          const parent = c.parentId ? codes.find((p) => p.id === c.parentId)?.name || "" : "";
          return [csvEscape(c.name), csvEscape(c.description), c.color, csvEscape(parent), c.created].join(",");
        });
        downloadCSV([header, ...rows].join("\n"), "codebook.csv");
      });
      const refiButtons = ["settings-export-qdpx", "settings-export-qdc", "settings-import-qdc"].map((id) => document.getElementById(id));
      async function runExport(button, busyLabel, task, failure = { status: "Export failed", message: "Koali couldn’t export this project." }) {
        const label = button.textContent;
        refiButtons.forEach((b) => {
          b.disabled = true;
        });
        button.textContent = busyLabel;
        try {
          await task();
        } catch (e) {
          console.error(`REFI-QDA: ${failure.status}`, e);
          state2.set("ui.status", failure.status, { trackDirty: false });
          alert(`${failure.message} ${e.message || e}`);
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
      document.getElementById("settings-import-qdc").addEventListener("click", (ev) => {
        runExport(ev.currentTarget, "Importing…", () => importCodebookFlow(state2), { status: "Import failed", message: "Koali couldn’t import the codebook." });
      });
      document.getElementById("settings-export-segments").addEventListener("click", () => {
        const codings = active.session?.exportCodings() || state2.get("codings") || {};
        const sources = state2.get("sources.manifest") || [];
        const codes = state2.get("codebook.codes") || [];
        downloadCSV(allCodedSegmentsToCSV(codings, sources, codes, (id) => coderName(state2, id)), "coded-segments.csv");
      });
      document.getElementById("settings-export-notes").addEventListener("click", () => {
        const items = state2.get("notes.items") || {};
        const notes = Object.values(items);
        downloadCSV(notesToCSV(notes, (id) => coderName(state2, id)), "notes.csv");
      });
      document.getElementById("settings-export-themes").addEventListener("click", () => {
        const themes = state2.get("themes.themes") || [];
        const codes = state2.get("codebook.codes") || [];
        const codings = state2.get("codings") || {};
        downloadCSV(themesToCSV(themes, codes, codings, (id) => coderName(state2, id)), "themes.csv");
      });
    }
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
    const reviewCount = () => {
      const r = state2.get("review") || {};
      return (r.unplaced || []).length + (r.toCheck || []).length;
    };
    function renderToolbar() {
      const n = reviewCount();
      if (mode === "check" && !n) mode = "browse";
      toolbarEl.innerHTML = `
      <button class="mode-btn ${mode === "browse" ? "active" : ""}" data-mode="browse">Browse</button>
      <button class="mode-btn ${mode === "group" ? "active" : ""}" data-mode="group">Group into Themes</button>
      ${n ? `<button class="mode-btn ${mode === "check" ? "active" : ""}" data-mode="check">Needs checking (${n})</button>` : ""}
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
        segments.sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")));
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
        ops().createTheme({ name, color: nextThemeColor(state2.get("themes.themes") || []), codeIds: [codeId] });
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
      <strong style="font-size:13px;">${escapeHtml(themePath(theme, state2.get("themes.themes") || []))}</strong>`;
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
          ops().removeCodesFromTheme(theme.id, [codeId]);
          renderContent();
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
        if (!theme.codeIds.includes(codeId) && ops().addCodesToTheme(theme.id, [codeId])) renderContent();
      });
      return zone;
    }
    function renderContent() {
      if (mode === "group") {
        renderGroup();
      } else if (mode === "check") {
        renderReview();
      } else {
        renderBrowse();
      }
    }
    function renderReview() {
      const review = state2.get("review") || { unplaced: [], toCheck: [] };
      const sources = new Map((state2.get("sources.manifest") || []).map((s) => [s.id, s]));
      const codes = new Map((state2.get("codebook.codes") || []).map((c) => [c.id, c]));
      const item = ({ sourceId, segment }, kind) => `
      <div class="explorer-segment">
        <div class="explorer-segment-header">
          <span class="code-color" style="background:${safeColor(codes.get(segment.codeId)?.color, "#999")}"></span>
          <strong>${escapeHtml(codes.get(segment.codeId)?.name || "")}</strong>
          <span style="color:var(--text-muted);font-size:12px;"> · ${escapeHtml(sources.get(sourceId)?.title || "")}</span>
        </div>
        <div class="explorer-segment-text">“${escapeHtml((segment.legacyText ?? segment.text ?? "").slice(0, 300))}”</div>
        <div style="display:flex;gap:6px;margin-top:6px;">
          ${kind === "toCheck" ? `<button class="btn btn-small review-open" data-source-id="${escapeHtml(sourceId)}">Show in document</button>` : ""}
          <button class="btn btn-small review-checked" data-segment-id="${escapeHtml(segment.id)}">Mark as checked</button>
        </div>
      </div>`;
      contentEl.innerHTML = `
      ${review.toCheck.length ? `<h4 style="margin:4px 0 8px;">Check the right passage is coded (${review.toCheck.length})</h4>
        <p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">These passages appear more than once in their document, so Koali used the closest match when the project was updated.</p>
        ${review.toCheck.map((r) => item(r, "toCheck")).join("")}` : ""}
      ${review.unplaced.length ? `<h4 style="margin:16px 0 8px;">Couldn’t be placed (${review.unplaced.length})</h4>
        <p style="font-size:13px;color:var(--text-secondary);margin-bottom:8px;">Koali couldn’t find these passages in their document when the project was updated. They’re kept here with their text; code the passage again if you still need it.</p>
        ${review.unplaced.map((r) => item(r, "unplaced")).join("")}` : ""}`;
      contentEl.querySelectorAll(".review-checked").forEach((b) => b.addEventListener("click", () => ops().markChecked(b.dataset.segmentId)));
      contentEl.querySelectorAll(".review-open").forEach((b) => b.addEventListener("click", () => {
        document.querySelector('.tab-btn[data-tab="workspace"]')?.click();
        state2.set("sources.activeSourceId", b.dataset.sourceId, { trackDirty: false });
      }));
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
    state2.subscribe("review", () => {
      renderToolbar();
      if (mode === "check") renderContent();
    });
    renderToolbar();
    renderCodeList();
  }

  // app/js/themagic/menus.js
  var menuKeys = null;
  function dropMenuKeys() {
    if (menuKeys) document.removeEventListener("keydown", menuKeys, true);
    menuKeys = null;
  }
  function openMenu(items, x3, y, { returnFocus = document.activeElement } = {}) {
    const menu = document.getElementById("context-menu");
    if (!menu) return;
    dropMenuKeys();
    menu.innerHTML = items.map((it, i2) => it.sep ? '<div class="context-menu-sep"></div>' : `<div class="context-menu-item${it.danger ? " danger" : ""}" data-i="${i2}" role="menuitem" tabindex="-1">${escapeHtml(it.label)}</div>`).join("");
    menu.setAttribute("role", "menu");
    menu.style.left = `${Math.min(x3, window.innerWidth - 220)}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 30 * items.length - 16))}px`;
    menu.classList.remove("hidden");
    const close2 = (restore) => {
      menu.classList.add("hidden");
      dropMenuKeys();
      if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
    menu.querySelectorAll(".context-menu-item").forEach((el2) => el2.addEventListener("click", (e) => {
      e.stopPropagation();
      close2(true);
      items[Number(el2.dataset.i)]?.run?.();
    }, { once: true }));
    menu.querySelector(".context-menu-item")?.focus();
    menuKeys = (e) => {
      if (menu.classList.contains("hidden")) {
        dropMenuKeys();
        return;
      }
      const all = [...menu.querySelectorAll(".context-menu-item")];
      const i2 = all.indexOf(document.activeElement);
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        close2(true);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        all[(i2 + 1) % all.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        all[(i2 - 1 + all.length) % all.length]?.focus();
      } else if (e.key === "Enter" && i2 >= 0) {
        e.preventDefault();
        e.stopPropagation();
        all[i2].click();
      }
    };
    document.addEventListener("keydown", menuKeys, true);
  }
  function swallowNextClick(x3, y, ms = 400) {
    const kill = (e) => {
      if (Math.hypot(e.clientX - x3, e.clientY - y) > 14) return;
      e.stopPropagation();
      e.preventDefault();
      done2();
    };
    const done2 = () => {
      window.removeEventListener("click", kill, true);
      clearTimeout(timer);
    };
    window.addEventListener("click", kill, true);
    const timer = setTimeout(done2, ms);
  }
  var openPicker = null;
  function pickTheme({ title, themes, x: x3, y, hold, allowNone = null, returnFocus = document.activeElement, noun = "theme", nouns = "themes" }) {
    return new Promise((resolve) => {
      openPicker?.(null);
      const release = hold?.();
      const el2 = document.createElement("div");
      el2.className = "tm-picker tm-ui";
      el2.setAttribute("role", "dialog");
      el2.setAttribute("aria-label", title);
      el2.innerHTML = `<div class="tm-picker-title">${escapeHtml(title)}</div>
      <input type="search" class="search-input tm-picker-search" placeholder="Find a ${escapeAttr(noun)}…" aria-label="Find a ${escapeAttr(noun)}" />
      <div class="tm-picker-list" role="listbox"></div>`;
      document.body.appendChild(el2);
      const list3 = el2.querySelector(".tm-picker-list");
      const search = el2.querySelector(".tm-picker-search");
      const render = () => {
        const q3 = search.value.trim().toLowerCase();
        const rows = themes.filter((t) => !q3 || t.path.toLowerCase().includes(q3));
        list3.innerHTML = (allowNone && !q3 ? `<button type="button" class="tm-picker-row" data-id="" role="option">${escapeHtml(allowNone)}</button>` : "") + (rows.length ? rows.map((t) => `<button type="button" class="tm-picker-row" data-id="${escapeAttr(t.id)}" role="option" style="--d:${q3 ? 0 : t.depth}"><span class="tm-chip-dot" style="background:${safeColor(t.color, "#8B5CF6")}"></span>${escapeHtml(q3 ? t.path : t.name)}</button>`).join("") : `<div class="tm-dock-empty">No ${escapeHtml(nouns)} to choose.</div>`);
      };
      render();
      const r = el2.getBoundingClientRect();
      el2.style.left = `${Math.max(8, Math.min(x3, window.innerWidth - r.width - 8))}px`;
      el2.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
      search.focus();
      let finished = false;
      const finish = (v) => {
        if (finished) return;
        finished = true;
        if (openPicker === finish) openPicker = null;
        el2.remove();
        document.removeEventListener("pointerdown", outside, true);
        release?.();
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        resolve(v);
      };
      openPicker = finish;
      el2.addEventListener("focusout", (e) => {
        if (!el2.contains(e.relatedTarget)) setTimeout(() => {
          if (!el2.contains(document.activeElement) && document.hasFocus()) finish(null);
        }, 0);
      });
      el2.addEventListener("mousedown", (e) => {
        if (!e.target.closest("button, input")) e.preventDefault();
      });
      const outside = (e) => {
        if (!el2.contains(e.target)) finish(null);
      };
      setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
      search.addEventListener("input", render);
      el2.addEventListener("click", (e) => {
        const b = e.target.closest(".tm-picker-row");
        if (b) finish(b.dataset.id || "");
      });
      el2.addEventListener("keydown", (e) => {
        const rows = [...list3.querySelectorAll(".tm-picker-row")];
        const i2 = rows.indexOf(document.activeElement);
        if (e.key === "Escape" || e.key === "Tab") {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          rows[Math.min(rows.length - 1, i2 + 1)]?.focus();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (i2 <= 0) search.focus();
          else rows[i2 - 1]?.focus();
        } else if (e.key === "Enter" && document.activeElement === search) {
          e.preventDefault();
          (search.value.trim() ? rows.find((r2) => r2.dataset.id) : rows[0])?.click();
        }
      });
    });
  }

  // app/js/utils/navigate.js
  function openPassage(state2, { sourceId, codeId = null, segmentId = null }) {
    document.querySelector('.tab-btn[data-tab="workspace"]')?.click();
    state2.set("sources.activeSourceId", sourceId, { trackDirty: false });
    if (codeId) state2.set("ui.activeCodeId", codeId, { trackDirty: false });
    if (!segmentId) return;
    let tries = 0;
    const find = () => {
      const mark = document.querySelector(`#document-viewer .code-highlight[data-segment-id="${escapeAttr(segmentId)}"]`);
      if (mark) {
        mark.scrollIntoView({ behavior: "smooth", block: "center" });
        if (!mark.hasAttribute("tabindex")) mark.tabIndex = -1;
        mark.focus({ preventScroll: true });
        mark.classList.add("flash-highlight");
        setTimeout(() => mark.classList.remove("flash-highlight"), 1600);
        return;
      }
      if (++tries < 30) setTimeout(find, 50);
    };
    setTimeout(find, 0);
  }

  // app/js/components/theme-panel.js
  function familyIds(themes, id) {
    const out = /* @__PURE__ */ new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of themes) if (t.parentId && out.has(t.parentId) && !out.has(t.id)) {
        out.add(t.id);
        grew = true;
      }
    }
    return out;
  }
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
        <button id="btn-open-themagic" class="btn btn-small btn-secondary" title="Build themes on a map">Open in Themagic ✦</button>
      </div>
      <div class="themes-list">
        ${themes.length === 0 ? '<div class="empty-state" style="height:80px;font-size:13px;">No themes yet. Create a theme to group codes into higher-order patterns.</div>' : ""}
        ${themesInTreeOrder(themes).map(({ theme, depth }) => {
        const hasSubs = (theme.childIds || []).length > 0;
        const segments = getThemeSegments({ ...theme, codeIds: theme.allCodeIds || theme.codeIds }, codings);
        const themeCodes = codes.filter((c) => theme.codeIds.includes(c.id));
        const isExpanded = expandedThemes.has(theme.id);
        const codeMap = {};
        for (const c of codes) if ((theme.allCodeIds || theme.codeIds).includes(c.id)) codeMap[c.id] = c;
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
                      <div class="theme-segment-item" data-source-id="${escapeAttr(seg.sourceId)}" data-code-id="${escapeAttr(seg.codeId)}" data-segment-id="${escapeAttr(seg.id)}">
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
            <div class="theme-card${isExpanded ? " expanded" : ""}${depth ? " theme-card-sub" : ""}" data-theme-id="${escapeAttr(theme.id)}" style="--depth:${depth}">
              <div class="theme-card-header">
                <span class="theme-color-swatch" style="background:${safeColor(theme.color)}"></span>
                <span class="theme-name">${depth ? '<span class="theme-sub-mark" aria-hidden="true">↳</span> ' : ""}${escapeHtml(theme.name)}</span>
                <span class="theme-stats">${themeCodes.length} code${themeCodes.length === 1 ? "" : "s"}${hasSubs ? ` &middot; ${theme.childIds.length} subtheme${theme.childIds.length === 1 ? "" : "s"}` : ""} &middot; ${segments.length} segment${segments.length === 1 ? "" : "s"}${hasSubs ? " (incl. subthemes)" : ""}</span>
                ${segments.length > 0 ? `<button class="theme-expand-btn" data-theme-id="${escapeAttr(theme.id)}" title="${isExpanded ? "Collapse" : "Explore segments"}" aria-label="${isExpanded ? "Collapse" : "Explore segments"}">${icon(isExpanded ? "chevron-up" : "chevron-down", { size: 14 })}</button>` : ""}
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
      container.querySelector("#btn-open-themagic")?.addEventListener("click", () => document.querySelector('.tab-btn[data-tab="themagic"]')?.click());
      container.querySelectorAll(".theme-card").forEach((card) => {
        card.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          showThemeContextMenu(e, card.dataset.themeId);
        });
      });
      container.querySelectorAll(".theme-add-code-btn").forEach((btn) => {
        btn.addEventListener("click", () => showAddCodeDialog(btn.dataset.themeId, btn));
      });
      container.querySelectorAll(".theme-code-remove").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          ops().removeCodesFromTheme(btn.dataset.themeId, [btn.dataset.codeId]);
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
          if (codeId) ops().addCodesToTheme(card.dataset.themeId, [codeId]);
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
        item.addEventListener("click", () => openPassage(state2, { sourceId: item.dataset.sourceId, codeId: item.dataset.codeId, segmentId: item.dataset.segmentId }));
      });
    }
    function showThemeDialog(existingTheme = null) {
      const codes = (state2.get("codebook.codes") || []).filter((c) => !c.deleted);
      const isEdit = !!existingTheme;
      const selectedCodeIds = new Set(existingTheme?.codeIds || []);
      const initialColor = safeColor(existingTheme?.color, null) || nextThemeColor(state2.get("themes.themes") || []);
      const palette = THEME_COLORS.includes(initialColor) ? THEME_COLORS : [...THEME_COLORS, initialColor];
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
          <label for="theme-parent-input">Part of theme</label>
          <select id="theme-parent-input">
            <option value="">— none (a top-level theme) —</option>
            ${themesInTreeOrder((state2.get("themes.themes") || []).filter((t) => !existingTheme || !familyIds(state2.get("themes.themes") || [], existingTheme.id).has(t.id))).map(({ theme: t }) => `<option value="${escapeAttr(t.id)}"${t.id === existingTheme?.parentId ? " selected" : ""}>${escapeHtml(themePath(t, state2.get("themes.themes") || []))}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>Color</label>
          <div class="color-picker-grid" id="theme-color-picker">
            ${palette.map((c) => `
              <span class="color-swatch${c === initialColor ? " selected" : ""}" data-color="${c}" style="background:${c}"></span>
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
      let selectedColor = initialColor;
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
        if (readOnlyStop()) return;
        const description = modal.querySelector("#theme-desc-input").value.trim();
        const checkedCodes = [...modal.querySelectorAll("#theme-code-selector input:checked")].map((cb) => cb.value);
        const parentId = modal.querySelector("#theme-parent-input").value || null;
        if (isEdit) ops().updateTheme(existingTheme.id, { name, description, color: selectedColor, codeIds: checkedCodes, parentId });
        else ops().createTheme({ name, description, color: selectedColor, codeIds: checkedCodes, parentId });
        state2.set("ui.modal", null, { trackDirty: false });
      });
    }
    async function showAddCodeDialog(themeId, anchor) {
      const theme = (state2.get("themes.themes") || []).find((t) => t.id === themeId);
      if (!theme) return;
      const choices = [];
      const walk = (nodes, depth, path) => {
        for (const n of nodes) {
          const p = path ? `${path} › ${n.name}` : n.name;
          if (!theme.codeIds.includes(n.id)) choices.push({ id: n.id, name: n.name, path: p, color: n.color, depth });
          walk(n.childNodes, depth + 1, p);
        }
      };
      walk(codesToTree(state2.get("codebook.codes") || []), 0, "");
      if (!choices.length) {
        alert("All codes are already in this theme.");
        return;
      }
      const r = anchor?.getBoundingClientRect();
      const id = await pickTheme({
        title: `Add a code to “${theme.name}”`,
        themes: choices,
        noun: "code",
        nouns: "codes",
        x: r ? r.left : 200,
        y: r ? r.bottom + 4 : 120,
        hold: () => active.session?.hold?.() || (() => {
        }),
        returnFocus: anchor
      });
      if (id) ops().addCodesToTheme(themeId, [id]);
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
            const subs = (theme.childIds || []).length;
            const parentName = themes.find((x3) => x3.id === theme.parentId)?.name;
            const up = parentName ? `move ${subs === 1 ? "it" : "them"} up into "${parentName}"` : `keep ${subs === 1 ? "it as a theme" : "them as themes"} of ${subs === 1 ? "its" : "their"} own`;
            const withSubthemes = subs > 0 && confirm(`"${theme.name}" has ${subs === 1 ? "a subtheme" : `${subs} subthemes`}. Delete ${subs === 1 ? "it" : "them"} too?

OK: delete ${subs === 1 ? "it" : "them"} too. Cancel: ${up}.`);
            ops().deleteTheme(themeId, { withSubthemes });
          }
        }, { once: true });
      });
    }
    const renderSoon = renderWhenShown(state2, "themes", render);
    state2.subscribe("themes", renderSoon);
    state2.subscribe("codebook.codes", renderSoon);
    state2.subscribe("codings", renderSoon);
    render();
  }

  // app/js/components/collab.js
  function initCollab(state2) {
    const presenceEl = document.getElementById("presence");
    const filterEl = document.getElementById("coder-filter");
    const changesBtn = document.getElementById("btn-changes");
    function renderPresence() {
      const sync = state2.get("ui.sync");
      const here = (sync?.here || []).filter((h) => h.userId);
      const byUser = /* @__PURE__ */ new Map();
      for (const h of here) byUser.set(h.userId, h);
      const me = active.session?.engine.user;
      presenceEl.innerHTML = [...byUser.values()].map((h) => {
        const name = coderName(state2, h.userId);
        const self = h.userId === me;
        const initials = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
        return `<span class="presence-chip" title="${escapeHtml(self ? "You, on another computer" : `${name} has this project open`)}">${escapeHtml(initials)}</span>`;
      }).join("");
    }
    state2.subscribe("ui.sync", renderPresence);
    state2.subscribe("project", renderPresence);
    function renderFilter() {
      const project = state2.get("project") || {};
      const coders = state2.get("coders") || [];
      const locked = !!project.independentForMe;
      const value = locked ? "me" : state2.get("ui.coderFilter") || "all";
      const me = active.session?.engine.user;
      filterEl.innerHTML = `
      <option value="all">Coding from everyone</option>
      <option value="me">Only my coding</option>
      ${coders.filter((c) => c.id !== me).map((c) => `<option value="${escapeHtml(c.id)}">Only ${escapeHtml(coderName(state2, c.id))}</option>`).join("")}`;
      filterEl.value = [...filterEl.options].some((o) => o.value === value) ? value : "all";
      filterEl.disabled = locked;
      filterEl.title = locked ? "Independent coding is on: you see only your own coding until the lead turns it off." : "Whose coded passages to show";
      filterEl.classList.toggle("hidden", !locked && coders.length < 2);
    }
    filterEl.addEventListener("change", () => {
      state2.set("ui.coderFilter", filterEl.value, { trackDirty: false });
      active.session?.refresh();
    });
    state2.subscribe("coders", renderFilter);
    state2.subscribe("project", renderFilter);
    const show2 = (v) => {
      if (v == null) return "<em>(empty)</em>";
      const t = typeof v === "string" && /<[a-z][\s\S]*>/i.test(v) ? htmlToPlainText(v) : String(v);
      return escapeHtml(t.length > 400 ? `${t.slice(0, 400)}…` : t);
    };
    function counts() {
      const s = active.session;
      if (!s) return 0;
      const me = s.view.canon(s.engine.user);
      return s.otherVersions().filter((o) => o.current.u === me || o.others.some((x3) => x3.u === me)).length;
    }
    function renderBadge() {
      const n = counts();
      changesBtn.dataset.count = n ? String(n) : "";
      changesBtn.title = n ? `Recent changes: ${n} edit${n === 1 ? "" : "s"} made at the same time as a teammate’s` : "Recent changes";
    }
    state2.subscribe("codebook", renderBadge);
    state2.subscribe("notes", renderBadge);
    state2.subscribe("sources", renderBadge);
    function openChanges() {
      const s = active.session;
      if (!s) return;
      const versions = s.otherVersions();
      const deleted = s.recentlyDeleted();
      const notes = state2.get("ui.historyNotes") || [];
      const name = (u) => escapeHtml(coderName(state2, u));
      const modal = document.getElementById("modal-content");
      modal.innerHTML = `
      <div class="modal-header"><h2>Recent changes</h2><button class="modal-close" id="rc-close">&times;</button></div>
      <div class="modal-body refi-report">
        ${versions.length ? `<h4>Edited at the same time</h4>
          <p>When two people change the same thing before seeing each other’s change, the later one is kept. The other version is here if you want it back.</p>
          ${versions.map((o, i2) => `
            <div class="rc-item">
              <div><strong>${escapeHtml(o.label)}</strong> (${escapeHtml(o.field)})</div>
              <div class="rc-version"><span class="rc-who">Now, by ${name(o.current.u)}:</span> ${show2(o.current.v)}</div>
              ${o.others.map((x3, j) => `<div class="rc-version"><span class="rc-who">${name(x3.u)}’s version:</span> ${show2(x3.v)} <button class="btn btn-small rc-use" data-i="${i2}" data-j="${j}">Use this version</button></div>`).join("")}
            </div>`).join("")}` : ""}
        ${deleted.length ? `<h4>Deleted in the last 30 days</h4>
          ${deleted.map((d, i2) => `<div class="rc-item">${escapeHtml(d.label)} <span class="rc-who">deleted by ${name(d.by)}, ${escapeHtml(new Date(d.at).toLocaleString())}</span> <button class="btn btn-small rc-restore" data-i="${i2}">Restore</button></div>`).join("")}` : ""}
        ${notes.length ? `<h4>Not undone</h4><ul class="refi-report-notes">${notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>` : ""}
        ${!versions.length && !deleted.length && !notes.length ? "<p>Nothing to show: no edits made at the same time as a teammate’s, and nothing deleted lately.</p>" : ""}
      </div>
      <div class="modal-footer"><button class="btn btn-primary" id="rc-done">Done</button></div>`;
      state2.set("ui.modal", "recent-changes", { trackDirty: false });
      const close2 = () => state2.set("ui.modal", null, { trackDirty: false });
      modal.querySelector("#rc-close").addEventListener("click", close2);
      modal.querySelector("#rc-done").addEventListener("click", close2);
      modal.querySelectorAll(".rc-use").forEach((b) => b.addEventListener("click", () => {
        const o = versions[Number(b.dataset.i)];
        s.ops.useVersion(o.key, o.field, o.others[Number(b.dataset.j)].v);
        openChanges();
      }));
      modal.querySelectorAll(".rc-restore").forEach((b) => b.addEventListener("click", () => {
        const d = deleted[Number(b.dataset.i)];
        s.ops.useVersion(d.key, "deleted", false);
        openChanges();
      }));
    }
    changesBtn.addEventListener("click", openChanges);
    renderPresence();
    renderFilter();
    renderBadge();
  }

  // app/js/themagic/rules.js
  var RULES = {
    catchMargin: 40,
    // around a bubble, where a dropped code ties on
    smallMove: 20,
    // a move shorter than this never changes membership
    nestDwellMs: 420,
    // rest a bubble inside another this long to nest it
    mergeDwellMs: 320,
    // rest a loose code on another this long to start a theme
    branchRest: 150
  };
  var restLength = (theme) => 64 + 14 * Math.sqrt(theme.codeIds?.length || 0);
  function themeUnder(themes, pointer, margin = RULES.catchMargin, exclude = null) {
    let best = null, bestGap = Infinity;
    for (const t of themes) {
      if (exclude && exclude.has(t.id)) continue;
      const gap = dist(t.p, pointer) - t.r;
      if (gap > margin) continue;
      if (gap < bestGap || gap === bestGap && t.id < best.id) {
        best = t;
        bestGap = gap;
      }
    }
    return best;
  }
  function bubbleUnder(themes, pointer, exclude = null) {
    let best = null;
    for (const t of themes) {
      if (exclude && exclude.has(t.id)) continue;
      if (dist(t.p, pointer) > t.r) continue;
      if (!best || t.r < best.r || t.r === best.r && t.id < best.id) best = t;
    }
    return best;
  }
  var q = (s) => `“${s}”`;
  function codeDrop(ctx) {
    const { code, from, at, pointer, themes, move = false, partner = null, nameOf = (id) => id } = ctx;
    const none = { tie: null, untie: [], snapped: [], newThemeWith: null, outcome: "none", label: "" };
    if (dist(from, at) < RULES.smallMove) return none;
    const hover = themeUnder(themes, pointer);
    const current = code.themeIds;
    if (hover) {
      const member = current.includes(hover.id);
      if (move) {
        const untie = current.filter((id) => id !== hover.id);
        if (member && !untie.length) return { ...none, outcome: "already", label: `Already in ${q(nameOf(hover.id))}` };
        return { tie: member ? null : hover.id, untie, snapped: untie, newThemeWith: null, outcome: "move", label: `Move to ${q(nameOf(hover.id))}${untie.length ? ` · out of ${untie.map((id) => q(nameOf(id))).join(", ")}` : ""}` };
      }
      if (member) return { ...none, outcome: "already", label: `Already in ${q(nameOf(hover.id))}` };
      const label = `Add to ${q(nameOf(hover.id))}${current.length ? ` · also in ${current.map((id) => q(nameOf(id))).join(", ")} (Alt: move)` : ""}`;
      return { tie: hover.id, untie: [], snapped: [], newThemeWith: null, outcome: "add", label };
    }
    if (partner && code.loose && !current.length) return { ...none, newThemeWith: partner, outcome: "new-theme", label: "Start a new theme" };
    return none;
  }
  function groupDrop(ctx) {
    const { codes, themeCount = 0, from, at, pointer, themes, exclude = null, move = false, nameOf = (id) => id } = ctx;
    const n = codes.length + themeCount;
    const what = [codes.length ? `${codes.length} ${codes.length === 1 ? "code" : "codes"}` : "", themeCount ? `${themeCount} ${themeCount === 1 ? "theme" : "themes"}` : ""].filter(Boolean).join(" and ");
    const none = { tie: null, adds: [], unties: [], outcome: "none", label: "" };
    if (dist(from, at) < RULES.smallMove) return none;
    const under = bubbleUnder(themes, pointer, exclude);
    if (!under || themeCount || !codes.length) {
      return { ...none, outcome: "move", label: `Move ${what || `${n} items`}${under && themeCount && codes.length ? " (select only codes to add them to a theme)" : ""}` };
    }
    const adds = codes.filter((c) => !c.themeIds.includes(under.id)).map((c) => c.id);
    const unties = move ? codes.flatMap((c) => c.themeIds.filter((t) => t !== under.id).map((t) => ({ themeId: t, codeId: c.id }))) : [];
    const already = codes.length - adds.length;
    if (!adds.length && !unties.length) return { ...none, outcome: "already", label: `Already in ${q(nameOf(under.id))}` };
    if (move) {
      const left = [...new Set(unties.map((u) => u.themeId))];
      return { tie: under.id, adds, unties, outcome: "regroup", label: `Move ${what} to ${q(nameOf(under.id))}${left.length ? ` · out of ${left.map((id) => q(nameOf(id))).join(", ")}` : ""}` };
    }
    const label = already ? `Add ${adds.length} of ${codes.length} codes to ${q(nameOf(under.id))} (${already} already in it)` : `Add ${what} to ${q(nameOf(under.id))}`;
    return { tie: under.id, adds, unties: [], outcome: "add", label: `${label}${codes.some((c) => c.themeIds.length) ? " (Alt: move)" : ""}` };
  }
  function themeDrop(ctx) {
    const { theme, from, at, pointer, themes, family, nestOn = null, nameOf = (id) => id } = ctx;
    const none = { nest: null, unnest: false, refused: false, outcome: "none", label: "" };
    if (dist(from, at) < RULES.smallMove) return none;
    const under = bubbleUnder(themes, pointer, /* @__PURE__ */ new Set([theme.id]));
    if (under && family.has(under.id)) return { ...none, refused: true, outcome: "refused", label: "A theme can’t go inside its own subtheme" };
    if (nestOn && under && under.id === nestOn && nestOn !== theme.parentId) return { ...none, nest: nestOn, outcome: "nest", label: `Make subtheme of ${q(nameOf(nestOn))}` };
    if (under && under.id !== theme.parentId) return { ...none, outcome: "hover-nest", label: `Hold here to make it a subtheme of ${q(nameOf(under.id))}` };
    return none;
  }

  // app/js/themagic/motion.js
  var STIFF = 190;
  var DAMP = 21;
  var STIFF_FAST = 900;
  var DAMP_FAST = 60;
  function createSprings({ reduced = () => false } = {}) {
    const items = /* @__PURE__ */ new Map();
    return {
      has: (key) => items.has(key),
      get: (key) => items.get(key),
      /** Start an item at a position (no animation). */
      place(key, x3, y) {
        items.set(key, { x: x3, y, vx: 0, vy: 0, tx: x3, ty: y });
      },
      remove(key) {
        items.delete(key);
      },
      target(key, x3, y) {
        const it = items.get(key);
        if (!it) {
          items.set(key, { x: x3, y, vx: 0, vy: 0, tx: x3, ty: y });
          return;
        }
        it.tx = x3;
        it.ty = y;
      },
      /** Jump an item to where it's going (and stop it). */
      settle(key) {
        const it = items.get(key);
        if (it) {
          it.x = it.tx;
          it.y = it.ty;
          it.vx = it.vy = 0;
        }
      },
      /** Drive an item directly (being dragged): no spring. */
      hold(key, x3, y) {
        const it = items.get(key);
        if (!it) {
          items.set(key, { x: x3, y, vx: 0, vy: 0, tx: x3, ty: y });
          return;
        }
        it.vx = 0;
        it.vy = 0;
        it.x = x3;
        it.y = y;
        it.tx = x3;
        it.ty = y;
      },
      /** Advance every spring by dt seconds. Returns the keys that moved. */
      step(dt) {
        const moved = [];
        const fast = reduced();
        const k = fast ? STIFF_FAST : STIFF, c = fast ? DAMP_FAST : DAMP;
        const h = Math.min(dt, 1 / 30);
        for (const [key, it] of items) {
          const dx = it.tx - it.x, dy = it.ty - it.y;
          if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 && Math.abs(it.vx) < 0.05 && Math.abs(it.vy) < 0.05) {
            if (dx || dy) {
              it.x = it.tx;
              it.y = it.ty;
              it.vx = it.vy = 0;
              moved.push(key);
            }
            continue;
          }
          for (let s = 0; s < 2; s++) {
            const hh = h / 2;
            it.vx += (k * (it.tx - it.x) - c * it.vx) * hh;
            it.vy += (k * (it.ty - it.y) - c * it.vy) * hh;
            it.x += it.vx * hh;
            it.y += it.vy * hh;
          }
          moved.push(key);
        }
        return moved;
      },
      /** Whether anything is still moving. */
      busy() {
        for (const it of items.values()) {
          if (Math.abs(it.tx - it.x) > 0.05 || Math.abs(it.ty - it.y) > 0.05 || Math.abs(it.vx) > 0.05 || Math.abs(it.vy) > 0.05) return true;
        }
        return false;
      },
      keys: () => items.keys(),
      clear: () => items.clear()
    };
  }
  function sag(rest, length, pluck = null, now = 0) {
    const slack = Math.max(0, rest - length);
    let s = Math.min(40, slack * 0.5, length * 0.28);
    if (pluck) {
      const t = (now - pluck.t0) / 1e3;
      if (t >= 0 && t < 0.9) s += pluck.amp * Math.min(1, length / 90) * Math.exp(-t * 6) * Math.cos(t * 2 * Math.PI * 6);
    }
    return s;
  }
  function stringPath(a, b, s) {
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 + s * 2;
    return `M${a.x.toFixed(1)} ${a.y.toFixed(1)}Q${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }
  function createLoop(frame) {
    let raf = 0, last = 0;
    const tick2 = (now) => {
      const dt = last ? (now - last) / 1e3 : 1 / 60;
      last = now;
      raf = 0;
      let more = false;
      try {
        more = frame(dt, now) !== false;
      } catch (e) {
        console.error("Themagic frame failed:", e);
        more = true;
      }
      if (more) {
        if (!raf) raf = requestAnimationFrame(tick2);
      } else if (!raf) last = 0;
    };
    return {
      wake() {
        if (!raf) raf = requestAnimationFrame(tick2);
      },
      stop() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        last = 0;
      },
      get running() {
        return !!raf;
      }
    };
  }

  // app/js/themagic/camera.js
  var MIN_ZOOM = 0.2;
  var MAX_ZOOM = 2.5;
  var toWorld = (cam, sx, sy) => ({ x: (sx - cam.x) / cam.k, y: (sy - cam.y) / cam.k });
  var toScreen = (cam, wx, wy) => ({ x: wx * cam.k + cam.x, y: wy * cam.k + cam.y });
  var clampZoom = (k) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));
  function zoomAt(cam, factor, sx, sy) {
    const k = clampZoom(cam.k * factor);
    const f = k / cam.k;
    return { x: sx - (sx - cam.x) * f, y: sy - (sy - cam.y) * f, k };
  }
  var panBy = (cam, dx, dy) => ({ x: cam.x + dx, y: cam.y + dy, k: cam.k });
  function fit(bounds2, w, h, pad = 60, maxK = 1.2) {
    if (!bounds2 || !(bounds2.x1 > bounds2.x0) || !(bounds2.y1 > bounds2.y0) || w <= 0 || h <= 0) return { x: w / 2, y: h / 2, k: 1 };
    const bw = bounds2.x1 - bounds2.x0, bh = bounds2.y1 - bounds2.y0;
    const k = clampZoom(Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh, maxK));
    return { x: w / 2 - (bounds2.x0 + bw / 2) * k, y: h / 2 - (bounds2.y0 + bh / 2) * k, k };
  }
  var centreOn = (cam, p, w, h) => ({ x: w / 2 - p.x * cam.k, y: h / 2 - p.y * cam.k, k: cam.k });
  function lerpCamera(a, b, t) {
    const k = a.k * Math.pow(b.k / a.k, t);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, k };
  }
  function wheel(cam, e, sx, sy) {
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (e.ctrlKey || e.metaKey) return zoomAt(cam, Math.exp(-dy * 25e-4), sx, sy);
    if (e.shiftKey && !dx) return panBy(cam, -dy, 0);
    return panBy(cam, -dx, -dy);
  }

  // app/js/themagic/render.js
  var SVG = "http://www.w3.org/2000/svg";
  var plural7 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function createRenderer({ layer, ink }) {
    const gBranches = ink.querySelector(".tm-branches");
    const gStrings = ink.querySelector(".tm-strings");
    const gHits = ink.querySelector(".tm-hits");
    const nodes = /* @__PURE__ */ new Map();
    const strings = /* @__PURE__ */ new Map();
    const hits = /* @__PURE__ */ new Map();
    const branches = /* @__PURE__ */ new Map();
    function bubbleHtml(t, folded) {
      const meta = [plural7(t.codeIds.length, "code", "codes")];
      if (t.childIds.length) meta.push(plural7(t.childIds.length, "subtheme", "subthemes"));
      const n = folded ? folded.codes + folded.subthemes : 0;
      return `<div class="tm-bubble-gloss"></div>
      <div class="tm-bubble-name">${escapeHtml(t.name)}</div>
      <div class="tm-bubble-meta">${escapeHtml(meta.join(" · "))}<br>${escapeHtml(plural7(t.passages || 0, "passage", "passages"))}</div>
      <div class="tm-bubble-ring"></div>${n ? `<div class="tm-bubble-badge" aria-hidden="true">+${n}</div>` : ""}`;
    }
    const foldedText = (f) => [f.codes ? plural7(f.codes, "code", "codes") : "", f.subthemes ? plural7(f.subthemes, "subtheme", "subthemes") : ""].filter(Boolean).join(" and ");
    function chipHtml(c) {
      return `<span class="tm-chip-dot" style="background:${safeColor(c.color)}"></span><span class="tm-chip-name">${escapeHtml(c.name)}</span><span class="tm-chip-count">${c.count || ""}</span>`;
    }
    function makeNode(key, cls, attrs) {
      const el2 = document.createElement("div");
      el2.className = "tm-node";
      el2.dataset.key = key;
      const inner = document.createElement("div");
      inner.className = cls;
      for (const [k, v] of Object.entries(attrs)) inner.setAttribute(k, v);
      el2.appendChild(inner);
      layer.appendChild(el2);
      return { el: el2, inner, sig: "" };
    }
    function svgPath(cls, parent) {
      const p = document.createElementNS(SVG, "path");
      p.setAttribute("class", cls);
      p.setAttribute("pathLength", "100");
      parent.appendChild(p);
      return p;
    }
    return {
      nodes,
      strings,
      branches,
      hits,
      /**
       * Make the DOM match the model (less what `view` hides: a person's
       * collapsed themes). Returns what appeared and disappeared, so the caller
       * can animate it.
       */
      sync(model, view = null) {
        const hidden = view?.hidden || /* @__PURE__ */ new Set();
        const folded = (id) => view?.collapsed?.has(id) ? view.inside.get(id) || { codes: 0, subthemes: 0 } : null;
        const added = { themes: [], codes: [], strings: [], branches: [] };
        const removed = { themes: [], codes: [], strings: [], branches: [] };
        const want = /* @__PURE__ */ new Set();
        for (const t of model.themes) {
          const key = `t:${t.id}`;
          if (hidden.has(key)) continue;
          want.add(key);
          let n = nodes.get(key);
          if (!n) {
            n = makeNode(key, "tm-bubble", { tabindex: "-1", role: "button", "data-theme-id": t.id });
            nodes.set(key, n);
            added.themes.push(t.id);
          }
          const color2 = safeColor(t.color, "#8B5CF6");
          const f = folded(t.id);
          const sig = `${t.name}|${color2}|${t.r}|${t.codeIds.length}|${t.childIds.length}|${t.passages}|${t.depth}|${f ? `${f.codes}/${f.subthemes}` : ""}`;
          if (!n.toggle) {
            n.toggle = document.createElement("button");
            n.toggle.type = "button";
            n.toggle.className = "tm-collapse-btn tm-ui";
            n.toggle.tabIndex = -1;
            n.toggle.setAttribute("aria-hidden", "true");
            n.toggle.dataset.themeId = t.id;
            n.el.appendChild(n.toggle);
          }
          if (n.sig !== sig) {
            n.sig = sig;
            n.el.classList.toggle("tm-collapsed", !!f);
            n.el.classList.toggle("tm-can-collapse", !!(t.codeIds.length || t.childIds.length));
            n.toggle.textContent = f ? "+" : "−";
            n.toggle.title = f ? `Expand “${t.name}”` : `Collapse “${t.name}”`;
            n.toggle.style.setProperty("--r", `${t.r}px`);
            n.inner.innerHTML = bubbleHtml(t, f);
            const paint = bubblePaint(color2);
            n.inner.style.setProperty("--c", color2);
            n.inner.style.setProperty("--fill", paint.fill);
            n.inner.style.setProperty("--ink", paint.ink);
            n.inner.style.width = n.inner.style.height = `${2 * t.r}px`;
            n.inner.style.margin = `${-t.r}px 0 0 ${-t.r}px`;
            n.inner.classList.toggle("tm-sub", t.depth > 0);
            n.inner.setAttribute("aria-label", `Theme ${t.name}: ${plural7(t.codeIds.length, "code", "codes")}, ${plural7(t.passages || 0, "passage", "passages")}${t.childIds.length ? `, ${plural7(t.childIds.length, "subtheme", "subthemes")}` : ""}${f ? `; collapsed${foldedText(f) ? `, ${foldedText(f)} hidden` : ""}; press C to expand` : ""}`);
          }
        }
        for (const c of model.codes) {
          if (!c.onMap) continue;
          const key = `c:${c.id}`;
          if (hidden.has(key)) continue;
          want.add(key);
          let n = nodes.get(key);
          if (!n) {
            n = makeNode(key, "tm-chip", { tabindex: "-1", role: "button", "data-code-id": c.id });
            nodes.set(key, n);
            added.codes.push(c.id);
          }
          const sig = `${c.name}|${c.color}|${c.count}|${c.w}|${c.themeIds.length}`;
          if (n.sig !== sig) {
            n.sig = sig;
            n.inner.innerHTML = chipHtml(c);
            n.inner.style.width = `${c.w}px`;
            n.inner.style.height = `${c.h}px`;
            n.inner.style.margin = `${-c.h / 2}px 0 0 ${-c.w / 2}px`;
            n.inner.title = c.name;
            n.inner.setAttribute("aria-label", `Code ${c.name}: ${plural7(c.count || 0, "passage", "passages")}${c.themeIds.length ? `, in ${plural7(c.themeIds.length, "theme", "themes")}` : ", not in a theme"}`);
          }
          n.inner.classList.toggle("tm-loose", !c.themeIds.length);
        }
        for (const [key, n] of nodes) {
          if (want.has(key)) continue;
          nodes.delete(key);
          (key.startsWith("t:") ? removed.themes : removed.codes).push({ id: key.slice(2), el: n.el });
        }
        const wantS = /* @__PURE__ */ new Set();
        for (const s of model.strings) {
          if (hidden.has(`c:${s.codeId}`) || hidden.has(`t:${s.themeId}`) && !view?.insideStrings.has(s.id)) continue;
          wantS.add(s.id);
          strings.get(s.id)?.classList.toggle("tm-string-inside", !!view?.insideStrings.has(s.id));
          if (strings.has(s.id)) continue;
          const p = svgPath("tm-string", gStrings);
          p.dataset.theme = s.themeId;
          p.dataset.code = s.codeId;
          p.classList.toggle("tm-string-inside", !!view?.insideStrings.has(s.id));
          strings.set(s.id, p);
          const h = document.createElementNS(SVG, "path");
          h.setAttribute("class", "tm-string-hit");
          h.dataset.theme = s.themeId;
          h.dataset.code = s.codeId;
          gHits.appendChild(h);
          hits.set(s.id, h);
          added.strings.push(s.id);
        }
        for (const [id, p] of strings) {
          if (wantS.has(id)) continue;
          strings.delete(id);
          hits.get(id)?.remove();
          hits.delete(id);
          removed.strings.push({ id, el: p });
        }
        const wantB = /* @__PURE__ */ new Set();
        for (const b of model.branches) {
          if (hidden.has(`t:${b.childId}`)) continue;
          wantB.add(b.id);
          if (branches.has(b.id)) continue;
          const p = svgPath("tm-branch", gBranches);
          p.dataset.theme = b.childId;
          p.dataset.parent = b.parentId;
          branches.set(b.id, p);
          added.branches.push(b.id);
        }
        for (const [id, p] of branches) if (!wantB.has(id)) {
          branches.delete(id);
          removed.branches.push({ id, el: p });
        }
        for (const s of model.strings) {
          const p = strings.get(s.id);
          if (p) p.style.stroke = safeColor(model.themeById.get(s.themeId)?.color, "#8B5CF6");
        }
        for (const b of model.branches) {
          const p = branches.get(b.id);
          if (p) p.style.stroke = safeColor(model.themeById.get(b.parentId)?.color, "#8B5CF6");
        }
        return { added, removed };
      },
      move(key, x3, y) {
        const n = nodes.get(key);
        if (n) n.el.style.transform = `translate3d(${x3.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      },
      inner: (key) => nodes.get(key)?.inner || null,
      clear() {
        for (const n of nodes.values()) n.el.remove();
        for (const p of strings.values()) p.remove();
        for (const p of hits.values()) p.remove();
        for (const p of branches.values()) p.remove();
        nodes.clear();
        strings.clear();
        hits.clear();
        branches.clear();
      }
    };
  }

  // app/js/themagic/gestures.js
  var THRESHOLD = 4;
  var TOUCH_SLOP = 12;
  var MOD_SLOP = 12;
  var LONG_PRESS_MS = 500;
  function attachGestures(stage, h) {
    let press = null;
    let pinch = null;
    const measure = (a, b) => ({ d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
    function startPinch(e) {
      const first = press.last, idA = press.pointerId;
      if (press.mode === "lasso") h.lassoEnd(first, true);
      finish();
      pinch = { pts: /* @__PURE__ */ new Map([[idA, first], [e.pointerId, local(e)]]) };
      pinch.last = measure(...pinch.pts.values());
      document.addEventListener("pointermove", pinchMove, true);
      document.addEventListener("pointerup", pinchEnd, true);
      document.addEventListener("pointercancel", pinchEnd, true);
    }
    function pinchMove(e) {
      if (!pinch?.pts.has(e.pointerId)) return;
      pinch.pts.set(e.pointerId, local(e));
      const m = measure(...pinch.pts.values());
      h.pinch?.(m.d / pinch.last.d, m.mid, m.mid.x - pinch.last.mid.x, m.mid.y - pinch.last.mid.y);
      pinch.last = m;
    }
    function pinchEnd(e) {
      if (!pinch?.pts.has(e?.pointerId)) return;
      document.removeEventListener("pointermove", pinchMove, true);
      document.removeEventListener("pointerup", pinchEnd, true);
      document.removeEventListener("pointercancel", pinchEnd, true);
      pinch = null;
    }
    const local = (e) => {
      const r = stage.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY };
    };
    function onDown(e) {
      if (pinch) return;
      if (press && e.pointerType === "touch" && press.pointerType === "touch" && e.pointerId !== press.pointerId && press.mode !== "drag") {
        e.preventDefault();
        startPinch(e);
        return;
      }
      if (press) {
        if (e.pointerId == null || e.pointerId !== press.pointerId) return;
        onCancel();
      }
      if (e.button !== void 0 && e.button !== 0) return;
      if (e.target.closest(".tm-ui")) return;
      const hit = h.hit(e.target);
      const p = local(e);
      const mods = { shift: e.shiftKey, alt: e.altKey, meta: e.metaKey || e.ctrlKey };
      press = { hit, sx: p.x, sy: p.y, started: false, mode: null, last: p, pointerId: e.pointerId, pointerType: e.pointerType, t: performance.now(), vx: 0, vy: 0, menu: null, mods, timer: null };
      if (e.pointerType === "touch") {
        const pr = press;
        pr.timer = setTimeout(() => {
          if (press === pr && !pr.started && !pr.menu) {
            pr.menu = { clientX: p.cx, clientY: p.cy };
            h.armed?.(pr.hit, true);
          }
        }, LONG_PRESS_MS);
      }
      document.addEventListener("pointermove", onMove, true);
      document.addEventListener("pointerup", onUp, true);
      document.addEventListener("pointercancel", onCancel, true);
      document.addEventListener("keydown", onKey, true);
      if (hit.kind !== "empty" && hit.kind !== "string" || mods.shift || h.lassoWanted?.(hit, mods)) e.preventDefault();
    }
    function onMove(e) {
      if (!press || press.pointerId != null && e.pointerId != null && e.pointerId !== press.pointerId) return;
      const p = local(e);
      if (!press.started) {
        const slop = press.menu ? TOUCH_SLOP : press.mods.shift || press.mods.meta ? MOD_SLOP : THRESHOLD;
        if (Math.hypot(p.x - press.sx, p.y - press.sy) < slop) return;
        clearTimeout(press.timer);
        if (press.menu) {
          h.armed?.(press.hit, false);
          press.menu = null;
        }
        press.started = true;
        const start = { x: press.sx, y: press.sy };
        if (h.lassoWanted?.(press.hit, press.mods)) {
          press.mode = "lasso";
          h.lassoStart(start, press.mods);
        } else {
          const wantsDrag = press.hit.kind === "chip" || press.hit.kind === "bubble";
          press.mode = wantsDrag && h.dragStart(press.hit, start, e, press.mods) ? "drag" : "pan";
        }
        if (press.mode === "pan") stage.classList.add("tm-panning");
      }
      const now = performance.now();
      const dt = Math.max(1, now - press.t);
      press.vx = 0.7 * press.vx + 0.3 * ((p.x - press.last.x) / dt);
      press.vy = 0.7 * press.vy + 0.3 * ((p.y - press.last.y) / dt);
      press.t = now;
      if (press.mode === "drag") h.dragMove(p, e);
      else if (press.mode === "lasso") h.lassoMove(p, e);
      else h.pan(p.x - press.last.x, p.y - press.last.y);
      press.last = p;
    }
    function finish() {
      if (press?.menu) h.armed?.(press.hit, false);
      clearTimeout(press?.timer);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("keydown", onKey, true);
      stage.classList.remove("tm-panning");
      press = null;
    }
    const other = (e) => press && press.pointerId != null && e?.pointerId != null && e.pointerId !== press.pointerId;
    function onUp(e) {
      if (!press || other(e)) return;
      const p = local(e);
      const pr = press;
      finish();
      if (!pr.started) {
        if (pr.menu) {
          swallowNextClick(e.clientX, e.clientY);
          h.context(pr.hit, pr.menu);
        } else h.click(pr.hit, e);
        return;
      }
      if (pr.mode === "drag") h.dragEnd(p, e, false);
      else if (pr.mode === "lasso") h.lassoEnd(p, false);
      else h.panEnd(pr.vx * 16, pr.vy * 16);
    }
    function onCancel(e) {
      if (!press || other(e)) return;
      const pr = press;
      finish();
      if (pr.started && pr.mode === "drag") h.dragEnd(pr.last, null, true);
      else if (pr.started && pr.mode === "lasso") h.lassoEnd(pr.last, true);
    }
    function onKey(e) {
      if (e.key === "Escape" && press) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (press?.mode === "drag" && (e.key === "Alt" || e.key === "Shift")) h.dragModifiers?.(e);
    }
    function onWheel(e) {
      if (e.target.closest(".tm-ui")) return;
      e.preventDefault();
      const p = local(e);
      h.wheel(e, p.x, p.y);
    }
    stage.addEventListener("pointerdown", onDown);
    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("dblclick", (e) => {
      if (!e.target.closest(".tm-ui")) h.dblclick(h.hit(e.target), local(e), e);
    });
    stage.addEventListener("contextmenu", (e) => {
      if (e.target.closest(".tm-ui")) return;
      e.preventDefault();
      if (press?.started) return;
      if (press && press.pointerType === "touch") {
        if (!press.menu) {
          press.menu = { clientX: e.clientX, clientY: e.clientY };
          h.armed?.(press.hit, true);
        }
        return;
      }
      if (press) finish();
      h.context(h.hit(e.target), e);
    });
    return {
      get active() {
        return !!press?.started;
      },
      get mode() {
        return press?.started ? press.mode : null;
      },
      /** End whatever is in progress, as if cancelled (the window lost focus mid-drag). */
      cancel: () => {
        onCancel();
        if (pinch) pinchEnd({ pointerId: [...pinch.pts.keys()][0] });
      }
    };
  }

  // app/js/themagic/fx.js
  var SVG2 = "http://www.w3.org/2000/svg";
  var SPRING_OUT = "cubic-bezier(.22,1.4,.36,1)";
  var done = (anim, fn) => {
    if (anim) anim.onfinish = anim.oncancel = fn;
    else fn();
  };
  function pop(inner, reduced, big = false) {
    if (!inner?.animate) return;
    if (reduced) {
      inner.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 160 });
      return;
    }
    inner.animate([{ scale: big ? "0.4" : "0.7" }, { scale: big ? "1.12" : "1.14", offset: 0.55 }, { scale: "1" }], { duration: big ? 560 : 420, easing: SPRING_OUT });
  }
  function shake(inner, reduced) {
    if (!inner?.animate || reduced) return;
    inner.animate([{ translate: "0 0" }, { translate: "-6px 0" }, { translate: "5px 0" }, { translate: "-3px 0" }, { translate: "0 0" }], { duration: 360, easing: "ease-out" });
  }
  function ripple(inner, reduced) {
    if (!inner || reduced) return;
    const r = document.createElement("div");
    r.className = "tm-ripple";
    inner.appendChild(r);
    done(r.animate([{ scale: "1", opacity: 0.55 }, { scale: "1.45", opacity: 0 }], { duration: 650, easing: "cubic-bezier(.2,.7,.3,1)" }), () => r.remove());
  }
  function sparks(fx, x3, y, color2, reduced, n = 7) {
    if (!fx || reduced) return;
    for (let i2 = 0; i2 < n; i2++) {
      const c = document.createElementNS(SVG2, "circle");
      c.setAttribute("cx", x3);
      c.setAttribute("cy", y);
      c.setAttribute("r", String(2 + i2 % 3 * 0.8));
      c.setAttribute("class", "tm-spark");
      c.style.fill = color2;
      fx.appendChild(c);
      const a = i2 / n * Math.PI * 2 + 0.4, d = 22 + i2 % 3 * 10;
      done(c.animate([{ transform: "translate(0,0)", opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d + 6}px)`, opacity: 0 }], { duration: 520 + i2 % 3 * 90, easing: "cubic-bezier(.1,.7,.3,1)" }), () => c.remove());
    }
  }
  function snap(fx, d, color2, reduced) {
    if (!fx || !d) return;
    const p = document.createElementNS(SVG2, "path");
    p.setAttribute("d", d);
    p.setAttribute("pathLength", "100");
    p.setAttribute("class", "tm-string tm-snapping");
    p.style.stroke = color2;
    fx.appendChild(p);
    if (reduced) {
      done(p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200 }), () => p.remove());
      return;
    }
    done(p.animate([
      { strokeDasharray: "50 0 50", opacity: 1 },
      { strokeDasharray: "30 40 30", opacity: 0.9, offset: 0.25 },
      { strokeDasharray: "4 92 4", opacity: 0 }
    ], { duration: 460, easing: "cubic-bezier(.2,.8,.2,1)" }), () => p.remove());
  }
  function drawOn(path, reduced, delay = 0) {
    if (!path?.animate || reduced) return;
    path.animate([{ strokeDasharray: "0 100" }, { strokeDasharray: "100 0" }], { duration: 380, delay, easing: "cubic-bezier(.3,.8,.3,1)", fill: "backwards" });
  }
  function vanish(el2, reduced) {
    const inner = el2.firstElementChild || el2;
    if (!inner.animate || reduced) {
      el2.remove();
      return;
    }
    el2.style.pointerEvents = "none";
    done(inner.animate([{ scale: "1", opacity: 1 }, { scale: "0.3", opacity: 0 }], { duration: 260, easing: "ease-in" }), () => el2.remove());
  }
  function swallow(el2, to, reduced) {
    const inner = el2.firstElementChild || el2;
    el2.style.pointerEvents = "none";
    if (!el2.animate) {
      el2.remove();
      return;
    }
    if (reduced || !to) {
      done(inner.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }), () => el2.remove());
      return;
    }
    done(el2.animate([{ transform: el2.style.transform }, { transform: `translate3d(${to.x}px, ${to.y}px, 0)` }], { duration: 360, easing: "cubic-bezier(.55,0,.8,.2)" }), () => el2.remove());
    inner.animate([{ scale: "1", opacity: 1 }, { scale: "0.25", opacity: 0.15 }], { duration: 360, easing: "ease-in", fill: "forwards" });
  }
  function bloom(renderer, model, lay, reduced) {
    const count = model.themes.length + model.codes.filter((c) => c.onMap).length;
    if (reduced || count > 250) return;
    let cx = 0, cy = 0, n = 0;
    for (const p of lay.themes.values()) {
      cx += p.x;
      cy += p.y;
      n++;
    }
    if (n) {
      cx /= n;
      cy /= n;
    }
    const delayOf = (p) => Math.min(520, Math.sqrt((p.x - cx) ** 2 + (p.y - cy) ** 2) * 0.35);
    for (const t of model.themes) {
      const inner = renderer.inner(`t:${t.id}`);
      const p = lay.themes.get(t.id);
      if (!inner || !p) continue;
      inner.animate([{ scale: "0", opacity: 0 }, { scale: "1.08", opacity: 1, offset: 0.6 }, { scale: "1", opacity: 1 }], { duration: 640, delay: delayOf(p), easing: SPRING_OUT, fill: "backwards" });
    }
    for (const c of model.codes) {
      const inner = renderer.inner(`c:${c.id}`);
      const p = lay.codes.get(c.id);
      if (!inner || !p) continue;
      inner.animate([{ scale: "0", opacity: 0 }, { scale: "1.1", opacity: 1, offset: 0.6 }, { scale: "1", opacity: 1 }], { duration: 480, delay: 260 + delayOf(p), easing: SPRING_OUT, fill: "backwards" });
    }
    for (const s of model.strings) {
      const p = renderer.strings.get(s.id);
      const q3 = lay.codes.get(s.codeId);
      if (p && q3) drawOn(p, false, 200 + delayOf(q3));
    }
    for (const b of model.branches) {
      const p = renderer.branches.get(b.id);
      const q3 = lay.themes.get(b.childId);
      if (p && q3) drawOn(p, false, 120 + delayOf(q3));
    }
  }
  function toast(container, text, { action = null, onAction = null, ms = 8e3 } = {}) {
    if (!container) return null;
    const el2 = document.createElement("div");
    el2.className = "tm-toast";
    el2.setAttribute("role", "status");
    const span = document.createElement("span");
    span.textContent = text;
    el2.appendChild(span);
    if (action && onAction) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tm-toast-action";
      b.textContent = action;
      b.addEventListener("click", () => {
        onAction();
        close2();
      });
      el2.appendChild(b);
    }
    container.appendChild(el2);
    while (container.children.length > 3) container.firstElementChild.remove();
    el2.animate?.([{ translate: "0 12px", opacity: 0 }, { translate: "0 0", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
    let timer = setTimeout(close2, ms);
    el2.addEventListener("mouseenter", () => clearTimeout(timer));
    el2.addEventListener("mouseleave", () => {
      timer = setTimeout(close2, 3e3);
    });
    function close2() {
      clearTimeout(timer);
      if (!el2.isConnected) return;
      done(el2.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 180 }), () => el2.remove());
    }
    return { close: close2 };
  }
  function announce(live, text) {
    if (!live) return;
    live.textContent = "";
    setTimeout(() => {
      live.textContent = text;
    }, 30);
  }

  // app/js/themagic/dock.js
  function createDock(root, { onDragStart, onActivate, onContext }) {
    root.innerHTML = `
    <div class="tm-dock-head">
      <input type="search" class="search-input tm-dock-search" placeholder="Find a code…" aria-label="Find a code" />
    </div>
    <div class="tm-dock-body" role="listbox" aria-multiselectable="true" aria-label="Codes"></div>
    <p class="tm-dock-tip">Drag codes onto the map. Shift- or ⌘-click to pick several.</p>`;
    const search = root.querySelector(".tm-dock-search");
    const body = root.querySelector(".tm-dock-body");
    const selected = /* @__PURE__ */ new Set();
    let model = null;
    let insideOf = () => null;
    let lastClicked = null;
    let current = null;
    let touchPress = null;
    const closed = /* @__PURE__ */ new Set();
    function render() {
      if (!model) return;
      const ae = body.contains(document.activeElement) ? document.activeElement : null;
      const focusedId = ae?.closest(".tm-dock-row")?.dataset.codeId || null;
      const focusedSection = ae?.closest(".tm-dock-section")?.dataset.section || null;
      const q3 = search.value.trim().toLowerCase();
      const rows = model.dock.map((d) => ({ ...d, c: model.codeById.get(d.id) })).filter((r) => r.c && (!q3 || r.c.name.toLowerCase().includes(q3)));
      const off = rows.filter((r) => !r.c.onMap), on = rows.filter((r) => r.c.onMap);
      const row = (r) => {
        const dots = r.c.themeIds.slice(0, 4).map((t) => `<span class="tm-dock-tdot" style="background:${safeColor(model.themeById.get(t)?.color, "#8B5CF6")}" title="${escapeAttr(model.themeById.get(t)?.name || "")}"></span>`).join("");
        const folded = r.c.onMap ? insideOf(r.c.id) : null;
        return `<div class="tm-dock-row${selected.has(r.c.id) ? " selected" : ""}" role="option" aria-selected="${selected.has(r.c.id)}" tabindex="-1" data-code-id="${escapeAttr(r.c.id)}" style="--d:${q3 ? 0 : r.depth}"${folded ? ` aria-description="inside the collapsed theme ${escapeAttr(folded)}"` : ""}>
        <span class="tm-chip-dot" style="background:${safeColor(r.c.color)}"></span>
        <span class="tm-dock-name">${escapeHtml(r.c.name)}${folded ? `<span class="tm-dock-inside">in ${escapeHtml(folded)}</span>` : ""}</span>
        <span class="tm-dock-tdots">${dots}</span>
        <span class="tm-dock-count">${r.c.count || ""}</span>
      </div>`;
      };
      const section = (key, title, list3, empty) => `
      <button type="button" class="tm-dock-section${closed.has(key) ? " closed" : ""}" data-section="${key}" aria-expanded="${!closed.has(key)}">${title} <span>${list3.length}</span></button>
      <div class="tm-dock-list${closed.has(key) ? " hidden" : ""}">${list3.length ? list3.map(row).join("") : `<div class="tm-dock-empty">${empty}</div>`}</div>`;
      body.innerHTML = section("off", "Not on the map", off, q3 ? "No matches." : model.dock.length ? "Every code is on the map." : "No codes yet. Make codes in the Workspace, then sort them here.") + section("on", "On the map", on, q3 ? "No matches." : "Nothing yet.");
      const rowsNow = shownRows();
      const stop = rowsNow.find((r) => r.dataset.codeId === (focusedId || current)) || rowsNow[0];
      if (stop) stop.tabIndex = 0;
      if (focusedId && stop?.dataset.codeId === focusedId) stop.focus({ preventScroll: true });
      else if (focusedSection) body.querySelector(`.tm-dock-section[data-section="${focusedSection}"]`)?.focus({ preventScroll: true });
      else if (focusedId) {
        const row2 = [...body.querySelectorAll(".tm-dock-row")].find((r) => r.dataset.codeId === focusedId);
        const heading = row2?.closest(".tm-dock-list")?.previousElementSibling;
        (heading?.classList.contains("tm-dock-section") ? heading : stop || search).focus({ preventScroll: true });
      }
    }
    const shownRows = () => [...body.querySelectorAll(".tm-dock-list:not(.hidden) .tm-dock-row")];
    search.addEventListener("input", render);
    body.addEventListener("click", (e) => {
      const sec = e.target.closest(".tm-dock-section");
      if (sec) {
        const k = sec.dataset.section;
        if (closed.has(k)) closed.delete(k);
        else closed.add(k);
        render();
        return;
      }
      const r = e.target.closest(".tm-dock-row");
      if (!r) return;
      const id = r.dataset.codeId;
      if (e.shiftKey && lastClicked) {
        const ids2 = shownRows().map((x3) => x3.dataset.codeId);
        const a = ids2.indexOf(lastClicked), b = ids2.indexOf(id);
        if (a >= 0 && b >= 0) for (const x3 of ids2.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(x3);
      } else if (e.metaKey || e.ctrlKey) {
        if (selected.has(id)) selected.delete(id);
        else selected.add(id);
      } else {
        selected.clear();
        selected.add(id);
        onActivate?.(id);
      }
      lastClicked = id;
      render();
    });
    body.addEventListener("focusin", (e) => {
      const r = e.target.closest(".tm-dock-row");
      if (!r) return;
      current = r.dataset.codeId;
      for (const x3 of body.querySelectorAll(".tm-dock-row")) x3.tabIndex = x3 === r ? 0 : -1;
    });
    body.addEventListener("keydown", (e) => {
      const r = e.target.closest(".tm-dock-row");
      if (!r) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onActivate?.(r.dataset.codeId, { keyboard: true });
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const rows = shownRows();
        rows[rows.indexOf(r) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
      }
    });
    body.addEventListener("contextmenu", (e) => {
      const r = e.target.closest(".tm-dock-row");
      if (!r) return;
      e.preventDefault();
      if (touchPress) {
        touchPress.menu = { clientX: e.clientX, clientY: e.clientY };
        return;
      }
      onContext?.(r.dataset.codeId, e);
    });
    body.addEventListener("pointerdown", (e) => {
      const r = e.target.closest(".tm-dock-row");
      if (!r || e.button !== void 0 && e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey) return;
      const sx = e.clientX, sy = e.clientY, pid = e.pointerId;
      const touch = e.pointerType === "touch";
      const mine = { menu: null };
      if (touch) touchPress = mine;
      let armed = !touch;
      const timer = touch ? setTimeout(() => {
        armed = true;
        r.classList.add("tm-dock-armed");
      }, 380) : null;
      const menuTimer = touch ? setTimeout(() => {
        if (!mine.menu) mine.menu = { clientX: sx, clientY: sy };
      }, 500) : null;
      const move = (ev) => {
        if (pid != null && ev.pointerId != null && ev.pointerId !== pid) return;
        if (ev.pointerType === "mouse" && ev.buttons === 0) {
          cleanup();
          return;
        }
        const d = Math.hypot(ev.clientX - sx, ev.clientY - sy);
        if (!armed) {
          if (d > 8) cleanup();
          return;
        }
        if (d < (mine.menu ? 12 : 4)) return;
        mine.menu = null;
        cleanup();
        const id = r.dataset.codeId;
        const ids2 = selected.has(id) ? [...selected] : [id];
        onDragStart(ids2, ev);
      };
      const up = (ev) => {
        if (pid != null && ev?.pointerId != null && ev.pointerId !== pid) return;
        const menu = mine.menu;
        cleanup();
        if (menu) {
          swallowNextClick(ev?.clientX ?? menu.clientX, ev?.clientY ?? menu.clientY);
          onContext?.(r.dataset.codeId, menu);
        }
      };
      const cleanup = () => {
        if (touchPress === mine) touchPress = null;
        clearTimeout(timer);
        clearTimeout(menuTimer);
        r.classList.remove("tm-dock-armed");
        document.removeEventListener("pointermove", move, true);
        document.removeEventListener("pointerup", up, true);
        document.removeEventListener("pointercancel", cleanup, true);
        window.removeEventListener("blur", cleanup);
        document.removeEventListener("visibilitychange", cleanup);
      };
      document.addEventListener("pointermove", move, true);
      document.addEventListener("pointerup", up, true);
      document.addEventListener("pointercancel", cleanup, true);
      window.addEventListener("blur", cleanup);
      document.addEventListener("visibilitychange", cleanup);
    });
    return {
      update(m, opts = {}) {
        model = m;
        if (opts.insideOf) insideOf = opts.insideOf;
        for (const id of [...selected]) if (!m.codeById.has(id)) selected.delete(id);
        render();
      },
      clearSelection() {
        selected.clear();
        render();
      },
      focusSearch() {
        search.focus();
        search.select();
      },
      get query() {
        return search.value.trim().toLowerCase();
      },
      get selected() {
        return [...selected];
      }
    };
  }

  // app/js/themagic/inspector.js
  var MAX_PASSAGES = 120;
  var plural8 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function createInspector(root, { state: state2, actions, readOnly, hold, movedBy }) {
    let current = null;
    let model = null;
    let release = null;
    let arriving = false;
    let lastPress = null;
    root.tabIndex = -1;
    root.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (b) lastPress = { cls: b.classList[0] || "", t: performance.now() };
    }, true);
    const FOCUSABLE = "button, input, textarea, select";
    const sigOf = (el2) => `${el2.tagName}|${el2.classList[0] || ""}|${JSON.stringify({ ...el2.dataset })}`;
    root.addEventListener("focusin", (e) => {
      if (e.target.matches("input, textarea, select") && !release) release = hold();
    });
    root.addEventListener("focusout", (e) => {
      if (!e.target.matches("input, textarea, select")) return;
      setTimeout(() => {
        if (!root.contains(document.activeElement) || !document.activeElement.matches("input, textarea, select")) {
          release?.();
          release = null;
        }
      }, 0);
    });
    function passagesHtml(codeIds) {
      const codings = state2.get("codings") || {};
      const titles = new Map((state2.get("sources.manifest") || []).map((s) => [s.id, s.title]));
      const want = new Set(codeIds);
      const byCode = new Map(codeIds.map((c) => [c, []]));
      let total = 0;
      for (const [sourceId, coding] of Object.entries(codings)) {
        for (const seg of coding?.segments || []) if (want.has(seg.codeId)) {
          byCode.get(seg.codeId).push({ seg, sourceId });
          total++;
        }
      }
      if (!total) return '<p class="tm-insp-empty">No coded passages yet.</p>';
      let shown = 0;
      const groups = [];
      for (const [codeId, list3] of byCode) {
        if (!list3.length || shown >= MAX_PASSAGES) continue;
        const c = model.codeById.get(codeId);
        const items = list3.slice(0, Math.max(0, MAX_PASSAGES - shown)).map(({ seg, sourceId }) => {
          shown++;
          const text = String(seg.text || "").replace(/\s+/g, " ").trim();
          return `<button type="button" class="tm-passage" data-source-id="${escapeAttr(sourceId)}" data-segment-id="${escapeAttr(seg.id)}" data-code-id="${escapeAttr(codeId)}">
          <span class="tm-passage-text">${escapeHtml(text.length > 220 ? `${text.slice(0, 220)}…` : text)}</span>
          <span class="tm-passage-doc">${escapeHtml(titles.get(sourceId) || "Document")}</span></button>`;
        }).join("");
        groups.push(`<div class="tm-passage-group"><div class="tm-passage-code"><span class="tm-chip-dot" style="background:${safeColor(c?.color)}"></span>${escapeHtml(c?.name || "")} <span>${list3.length}</span></div>${items}</div>`);
      }
      return `${groups.join("")}${total > shown ? `<p class="tm-insp-empty">${total - shown} more not shown.</p>` : ""}`;
    }
    const swatches = (palette, color2) => {
      const c = safeColor(color2, palette[0]);
      const list3 = palette.includes(c) ? palette : [...palette, c];
      return `<div class="tm-insp-swatches" role="radiogroup" aria-label="Colour">${list3.map((x3) => `<button type="button" class="color-swatch${x3 === c ? " selected" : ""}" data-color="${x3}" style="background:${x3}" role="radio" aria-checked="${x3 === c}" aria-label="Colour ${x3}"></button>`).join("")}</div>`;
    };
    function groupHtml() {
      const g = actions.group();
      const ro = readOnly();
      const n = g.codes.length;
      const btn = (act, label) => `<button type="button" class="btn btn-small tm-insp-act" data-group-act="${act}">${escapeHtml(label)}</button>`;
      const acts = [];
      if (!ro && n) {
        acts.push(btn("add", `Add ${n === 1 ? "the code" : `the ${n} codes`} to a theme…`));
        if (g.tied) acts.push(btn("move", `Move ${n === 1 ? "it" : "them"} to a theme…`));
        acts.push(btn("new-theme", `Make a theme from ${n === 1 ? "it" : "them"}`));
        if (g.loose) acts.push(btn("off", `Take ${g.loose === 1 ? "the loose code" : `${g.loose} loose codes`} off the map`));
      }
      if (g.themes.length) {
        const open2 = g.themes.length - actions.collapsedCount();
        acts.push(btn("collapse", open2 ? `Collapse ${open2 === 1 ? "the theme" : `${open2} themes`} on my map` : `Expand ${g.themes.length === 1 ? "the theme" : `the ${g.themes.length} themes`}`));
      }
      acts.push(btn("clear", "Clear selection"));
      return `
      <div class="tm-insp-head tm-insp-group">
        <span class="tm-insp-title">${escapeHtml(g.summary)} selected</span>
        <button type="button" class="tm-insp-close" aria-label="Close">×</button>
      </div>
      <div class="tm-insp-body">
        <div class="tm-insp-acts">${acts.join("")}</div>
        ${n ? `<label class="tm-insp-label">Codes <span>${n}</span></label><div class="tm-insp-chips">${g.codes.map((c) => `<button type="button" class="tm-insp-link" data-inspect-code="${escapeAttr(c.id)}"><span class="tm-chip-dot" style="background:${safeColor(c.color)}"></span>${escapeHtml(c.name)}</button>`).join("")}</div>` : ""}
        ${g.themes.length ? `<label class="tm-insp-label">Themes <span>${g.themes.length}</span></label><div class="tm-insp-chips">${g.themes.map((t) => `<button type="button" class="tm-insp-link tm-insp-sub" data-inspect-theme="${escapeAttr(t.id)}" style="--c:${safeColor(t.color)}">${escapeHtml(pathName(model, t.id))}</button>`).join("")}</div>` : ""}
        <p class="tm-insp-empty">Shift-click or ⌘/Ctrl-click to add or take away; Shift-drag round things to add more.</p>
      </div>`;
    }
    function render() {
      if (!current || !model) {
        root.classList.add("hidden");
        return;
      }
      const ae = root.contains(document.activeElement) ? document.activeElement : null;
      const focusSig = ae && ae !== root ? sigOf(ae) : null;
      const focusIdx = ae ? [...root.querySelectorAll(FOCUSABLE)].indexOf(ae) : -1;
      const moving = arriving;
      arriving = false;
      const ro = readOnly();
      const dis = ro ? "disabled" : "";
      const moved = movedBy(current.kind, current.id);
      if (current.kind === "group") {
        root.innerHTML = groupHtml();
      } else if (current.kind === "theme") {
        const t = model.themeById.get(current.id);
        if (!t) {
          close2();
          return;
        }
        const family = new Set(familyOf(model, t.id));
        const parents = model.themes.filter((x3) => !family.has(x3.id));
        root.innerHTML = `
        <div class="tm-insp-head" style="--c:${safeColor(t.color)}">
          <span class="tm-insp-swatch"></span>
          <input class="tm-insp-name" value="${escapeAttr(t.name)}" aria-label="Theme name" ${dis} />
          <button type="button" class="tm-insp-close" aria-label="Close">×</button>
        </div>
        <div class="tm-insp-body">
          ${t.parentId ? `<p class="tm-insp-path">${escapeHtml(pathName(model, t.id))}</p>` : ""}
          ${t.codeIds.length || t.childIds.length || actions.isCollapsed(t.id) ? `<button type="button" class="btn btn-small tm-insp-fold">${actions.isCollapsed(t.id) ? "Expand on my map" : "Collapse on my map"}</button>` : ""}
          <label class="tm-insp-label">Definition</label>
          <textarea class="tm-insp-desc" rows="3" placeholder="What this theme is about, and what belongs in it…" ${dis}>${escapeHtml(t.description)}</textarea>
          <label class="tm-insp-label">Colour</label>
          ${swatches(THEME_COLORS, t.color)}
          <label class="tm-insp-label" for="tm-insp-parent">Part of</label>
          <select id="tm-insp-parent" class="tm-insp-parent" ${dis}>
            <option value="">— none (a top-level theme) —</option>
            ${parents.map((p) => `<option value="${escapeAttr(p.id)}"${p.id === t.parentId ? " selected" : ""}>${escapeHtml(pathName(model, p.id))}</option>`).join("")}
          </select>
          <label class="tm-insp-label">Codes <span>${t.codeIds.length}</span></label>
          <div class="tm-insp-chips">${t.codeIds.map((cid) => {
          const c = model.codeById.get(cid);
          return `<span class="tm-insp-chip"><button type="button" class="tm-insp-link" data-inspect-code="${escapeAttr(cid)}"><span class="tm-chip-dot" style="background:${safeColor(c?.color)}"></span>${escapeHtml(c?.name || "")}</button>${ro ? "" : `<button type="button" class="tm-insp-x" data-untie="${escapeAttr(cid)}" aria-label="Take ${escapeAttr(c?.name || "")} out of this theme">×</button>`}</span>`;
        }).join("") || '<span class="tm-insp-empty">No codes yet: drop some on the bubble.</span>'}</div>
          ${t.childIds.length ? `<label class="tm-insp-label">Subthemes</label><div class="tm-insp-chips">${t.childIds.map((id) => `<button type="button" class="tm-insp-link tm-insp-sub" data-inspect-theme="${escapeAttr(id)}" style="--c:${safeColor(model.themeById.get(id)?.color)}">${escapeHtml(model.themeById.get(id)?.name || "")}</button>`).join("")}</div>` : ""}
          <label class="tm-insp-label">Passages${t.childIds.length ? " (incl. subthemes)" : ""} <span>${t.passages || 0}</span></label>
          <div class="tm-insp-passages">${passagesHtml(t.allCodeIds)}</div>
          ${moved ? `<p class="tm-insp-moved">Moved on the map by ${escapeHtml(moved)}</p>` : ""}
        </div>`;
      } else {
        const c = model.codeById.get(current.id);
        if (!c) {
          close2();
          return;
        }
        root.innerHTML = `
        <div class="tm-insp-head tm-insp-code" style="--c:${safeColor(c.color)}">
          <span class="tm-insp-swatch"></span>
          <input class="tm-insp-name" value="${escapeAttr(c.name)}" aria-label="Code name" ${dis} />
          <button type="button" class="tm-insp-close" aria-label="Close">×</button>
        </div>
        <div class="tm-insp-body">
          <label class="tm-insp-label">Description</label>
          <textarea class="tm-insp-desc" rows="3" placeholder="Describe this code…" ${dis}>${escapeHtml(c.description)}</textarea>
          <label class="tm-insp-label">Colour</label>
          ${swatches(CODE_COLORS, c.color)}
          <label class="tm-insp-label">In themes <span>${c.themeIds.length}</span></label>
          <div class="tm-insp-chips">${c.themeIds.map((tid) => {
          const t = model.themeById.get(tid);
          return `<span class="tm-insp-chip"><button type="button" class="tm-insp-link tm-insp-sub" data-inspect-theme="${escapeAttr(tid)}" style="--c:${safeColor(t?.color)}">${escapeHtml(pathName(model, tid))}</button>${ro ? "" : `<button type="button" class="tm-insp-x" data-untie-theme="${escapeAttr(tid)}" aria-label="Take it out of ${escapeAttr(t?.name || "")}">×</button>`}</span>`;
        }).join("") || '<span class="tm-insp-empty">Not in a theme yet.</span>'}</div>
          ${ro ? "" : '<button type="button" class="btn btn-small tm-insp-add">Add to a theme…</button>'}
          <label class="tm-insp-label">Passages <span>${c.count || 0}</span></label>
          <div class="tm-insp-passages">${passagesHtml([c.id])}</div>
          ${moved ? `<p class="tm-insp-moved">Moved on the map by ${escapeHtml(moved)}</p>` : ""}
        </div>`;
      }
      root.classList.remove("hidden");
      wire();
      if (ae) {
        const all = [...root.querySelectorAll(FOCUSABLE)].filter((el2) => !el2.disabled);
        const same3 = focusSig && all.find((el2) => sigOf(el2) === focusSig);
        const kind = focusSig ? focusSig.split("|")[1] : null;
        const own = kind && lastPress && lastPress.cls === kind && performance.now() - lastPress.t < 3e3;
        const near = own && focusIdx >= 0 && all.slice(Math.min(focusIdx, all.length - 1)).concat(all.slice(0, focusIdx).reverse()).find((el2) => el2.tagName === "BUTTON" && el2.classList[0] === kind);
        const back = moving || ae === root ? root : same3 || near || root;
        back.focus({ preventScroll: true });
      }
    }
    function wire() {
      const { kind, id } = current;
      root.querySelector(".tm-insp-close").addEventListener("click", close2);
      if (kind === "group") {
        root.querySelectorAll("[data-group-act]").forEach((b) => b.addEventListener("click", () => actions.groupAction(b.dataset.groupAct, b)));
        root.querySelectorAll("[data-inspect-code]").forEach((b) => b.addEventListener("click", () => show2("code", b.dataset.inspectCode)));
        root.querySelectorAll("[data-inspect-theme]").forEach((b) => b.addEventListener("click", () => show2("theme", b.dataset.inspectTheme)));
        return;
      }
      const name = root.querySelector(".tm-insp-name");
      const commitName = () => {
        const v = name.value.trim();
        if (v && v !== (kind === "theme" ? model.themeById.get(id)?.name : model.codeById.get(id)?.name)) actions.rename(kind, id, v);
      };
      name.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          name.blur();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          close2();
        }
      });
      name.addEventListener("change", commitName);
      const desc = root.querySelector(".tm-insp-desc");
      desc.addEventListener("change", () => actions.describe(kind, id, desc.value.trim()));
      root.querySelectorAll(".tm-insp-swatches .color-swatch").forEach((b) => b.addEventListener("click", () => {
        if (!readOnly()) actions.recolour(kind, id, b.dataset.color);
      }));
      const sel = root.querySelector(".tm-insp-parent");
      if (sel) {
        let viaKeys = false;
        const commit = () => {
          viaKeys = false;
          const v = sel.value || null;
          if (v !== (model.themeById.get(id)?.parentId || null) && actions.setParent(id, v) === false) render();
        };
        sel.addEventListener("keydown", (e) => {
          if (e.key.startsWith("Arrow")) viaKeys = true;
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        });
        sel.addEventListener("change", () => {
          if (!viaKeys) commit();
        });
        sel.addEventListener("blur", () => {
          if (viaKeys) commit();
        });
      }
      root.querySelectorAll("[data-untie]").forEach((b) => b.addEventListener("click", () => actions.untie(id, b.dataset.untie)));
      root.querySelectorAll("[data-untie-theme]").forEach((b) => b.addEventListener("click", () => actions.untie(b.dataset.untieTheme, id)));
      root.querySelectorAll("[data-inspect-code]").forEach((b) => b.addEventListener("click", () => show2("code", b.dataset.inspectCode)));
      root.querySelectorAll("[data-inspect-theme]").forEach((b) => b.addEventListener("click", () => show2("theme", b.dataset.inspectTheme)));
      root.querySelector(".tm-insp-add")?.addEventListener("click", (e) => actions.pickTheme(id, e.currentTarget));
      root.querySelector(".tm-insp-fold")?.addEventListener("click", () => actions.toggleCollapse(id));
      root.querySelectorAll(".tm-passage").forEach((b) => b.addEventListener("click", () => actions.openPassage(b.dataset)));
    }
    function show2(kind, id) {
      arriving = root.contains(document.activeElement) && (current?.kind !== kind || current?.id !== id);
      current = { kind, id };
      render();
      actions.focusItem?.(kind, id);
    }
    function close2() {
      release?.();
      release = null;
      const was = current;
      const hadFocus = root.contains(document.activeElement);
      current = null;
      root.classList.add("hidden");
      root.innerHTML = "";
      actions.closed?.();
      if (hadFocus) actions.focusBack?.(was);
    }
    function showGroup() {
      arriving = root.contains(document.activeElement) && current?.kind !== "group";
      current = { kind: "group", id: null };
      render();
    }
    return {
      show: show2,
      showGroup,
      close: close2,
      get current() {
        return current;
      },
      /** The map changed: redraw, unless something is being typed here. */
      update(m) {
        model = m;
        if (!current) return;
        if (root.contains(document.activeElement) && document.activeElement.matches("input, textarea, select")) return;
        render();
      },
      describeCounts: (t) => `${plural8(t.codeIds.length, "code", "codes")}`
    };
  }

  // app/js/themagic/export-image.js
  var FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
  var MAX_SIDE = 8192;
  var MAX_PIXELS = 4e7;
  var x2 = (s) => escapeHtml(String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ""));
  function wrap(text, per, lines) {
    const words = String(text || "").split(/\s+/).filter(Boolean);
    const out = [];
    let cur = "";
    for (const w of words) {
      if (!cur) cur = w;
      else if ((cur + " " + w).length <= per) cur += " " + w;
      else {
        out.push(cur);
        cur = w;
      }
    }
    if (cur) out.push(cur);
    const fit2 = out.map((l) => l.length > per ? `${l.slice(0, per - 1)}…` : l);
    if (fit2.length > lines) {
      fit2.length = lines;
      fit2[lines - 1] = `${fit2[lines - 1].slice(0, per - 1)}…`;
    }
    return fit2.length ? fit2 : [""];
  }
  function foldModel(model, vis) {
    const hid = (k) => vis.hidden.has(k);
    const themes = model.themes.filter((t) => !hid(`t:${t.id}`)).map((t) => {
      const f = vis.inside.get(t.id);
      const n = f ? [f.codes ? `${f.codes} code${f.codes === 1 ? "" : "s"}` : "", f.subthemes ? `${f.subthemes} subtheme${f.subthemes === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ") : "";
      return vis.collapsed.has(t.id) && n ? { ...t, note: `${n} not shown` } : t;
    });
    const themeById = new Map(themes.map((t) => [t.id, t]));
    const codes = model.codes.map((c) => hid(`c:${c.id}`) ? { ...c, onMap: false } : c);
    const seen = /* @__PURE__ */ new Set();
    const strings = [];
    for (const s0 of model.strings) {
      if (hid(`c:${s0.codeId}`)) continue;
      const themeId = vis.insideStrings.get(s0.id) || s0.themeId;
      if (!themeById.has(themeId) || seen.has(`${themeId}|${s0.codeId}`)) continue;
      seen.add(`${themeId}|${s0.codeId}`);
      strings.push({ ...s0, themeId });
    }
    return {
      ...model,
      themes,
      themeById,
      codes,
      codeById: new Map(codes.map((c) => [c.id, c])),
      strings,
      branches: model.branches.filter((b) => !hid(`t:${b.childId}`)),
      themesByDepth: model.themesByDepth.filter((t) => themeById.has(t.id)).map((t) => themeById.get(t.id))
    };
  }
  function mapToSvg(model, pos2, { area = null, background = "white", counts = true, title = "Thematic map", desc = "" } = {}) {
    let b = area;
    if (!b) {
      b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (const t of model.themes) {
        const p = pos2(`t:${t.id}`);
        if (p) {
          b.x0 = Math.min(b.x0, p.x - t.r);
          b.y0 = Math.min(b.y0, p.y - t.r);
          b.x1 = Math.max(b.x1, p.x + t.r);
          b.y1 = Math.max(b.y1, p.y + t.r);
        }
      }
      for (const c of model.codes) {
        const p = c.onMap && pos2(`c:${c.id}`);
        if (p) {
          b.x0 = Math.min(b.x0, p.x - c.w / 2);
          b.y0 = Math.min(b.y0, p.y - c.h / 2);
          b.x1 = Math.max(b.x1, p.x + c.w / 2);
          b.y1 = Math.max(b.y1, p.y + c.h / 2);
        }
      }
      if (!Number.isFinite(b.x0)) b = { x0: 0, y0: 0, x1: 400, y1: 300 };
    }
    const pad = 40;
    const vx = Math.floor(b.x0 - pad), vy = Math.floor(b.y0 - pad);
    const width = Math.ceil(b.x1 - b.x0 + 2 * pad), height = Math.ceil(b.y1 - b.y0 + 2 * pad);
    const parts = [];
    const grads = /* @__PURE__ */ new Map();
    const grad = (color2) => {
      if (!grads.has(color2)) grads.set(color2, `g${grads.size}`);
      return grads.get(color2);
    };
    for (const br of model.branches) {
      const P = model.themeById.get(br.parentId), C = model.themeById.get(br.childId);
      const pp = pos2(`t:${br.parentId}`), cp = pos2(`t:${br.childId}`);
      if (!pp || !cp) continue;
      const d = dist(pp, cp) || 1;
      const a = { x: pp.x + (cp.x - pp.x) / d * P.r, y: pp.y + (cp.y - pp.y) / d * P.r };
      const e = { x: cp.x - (cp.x - pp.x) / d * C.r, y: cp.y - (cp.y - pp.y) / d * C.r };
      parts.push(`<path d="${stringPath(a, e, 0)}" fill="none" stroke="${safeColor(P.color, "#8B5CF6")}" stroke-width="5" stroke-linecap="round" stroke-opacity="0.55"/>`);
    }
    for (const s of model.strings) {
      const t = model.themeById.get(s.themeId), c = model.codeById.get(s.codeId);
      const tp = pos2(`t:${s.themeId}`), cp = pos2(`c:${s.codeId}`);
      if (!tp || !cp) continue;
      const d = dist(tp, cp) || 1;
      const a = { x: tp.x + (cp.x - tp.x) / d * t.r, y: tp.y + (cp.y - tp.y) / d * t.r };
      const e = rectEdgeToward(cp, c.w, c.h, tp);
      const L = dist(a, e), rest = restLength(t);
      parts.push(`<path d="${stringPath(a, e, sag(rest, L))}" fill="none" stroke="${safeColor(t.color, "#8B5CF6")}" stroke-width="${Math.max(1, Math.min(2.2, 2.2 * rest / Math.max(L, 1))).toFixed(2)}" stroke-linecap="round" stroke-opacity="0.7"/>`);
    }
    for (const t of model.themesByDepth) {
      const p = pos2(`t:${t.id}`);
      if (!p) continue;
      const color2 = safeColor(t.color, "#8B5CF6");
      const { ink, fill } = bubblePaint(color2);
      const fs = t.depth ? 13 : 15;
      const per = Math.max(6, Math.floor(t.r * 1.5 / (fs * 0.56)));
      const lines = wrap(t.name, per, 3);
      const meta = counts ? `${t.codeIds.length} code${t.codeIds.length === 1 ? "" : "s"} · ${t.passages || 0} passage${t.passages === 1 ? "" : "s"}` : "";
      const total = lines.length * fs * 1.2 + (meta ? 16 : 0) + (t.note ? 15 : 0);
      let ty = p.y - total / 2 + fs * 0.95;
      parts.push(`<g><circle cx="${p.x}" cy="${p.y + 4}" r="${t.r}" fill="#000" fill-opacity="0.08"/><circle cx="${p.x}" cy="${p.y}" r="${t.r}" fill="url(#${grad(fill)})" stroke="${color2}" stroke-width="1.5"/>`);
      for (const l of lines) {
        parts.push(`<text x="${p.x}" y="${ty.toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${fs}" font-weight="650" fill="${ink}">${x2(l)}</text>`);
        ty += fs * 1.2;
      }
      const fit2 = (text, size) => Math.max(7, Math.min(size, t.r * 1.8 / (text.length * 0.52)));
      if (meta) {
        parts.push(`<text x="${p.x}" y="${(ty + 2).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${fit2(meta, 11).toFixed(1)}" fill="${ink}" fill-opacity="0.8">${x2(meta)}</text>`);
        ty += 15;
      }
      if (t.note) parts.push(`<text x="${p.x}" y="${(ty + 2).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="${fit2(`(${t.note})`, 10.5).toFixed(1)}" font-style="italic" fill="${ink}" fill-opacity="0.8">${x2(`(${t.note})`)}</text>`);
      parts.push("</g>");
    }
    for (const c of model.codes) {
      const p = c.onMap && pos2(`c:${c.id}`);
      if (!p) continue;
      const left = p.x - c.w / 2, top = p.y - c.h / 2;
      const room = Math.max(3, Math.floor((c.w - 26 - (counts && c.count ? 24 : 12)) / 6.4));
      const name = c.name.length > room ? `${c.name.slice(0, room - 1)}…` : c.name;
      parts.push(`<g><rect x="${left}" y="${top}" width="${c.w}" height="${c.h}" rx="${c.h / 2}" fill="#ffffff" stroke="#D4DDD5"/><circle cx="${left + 15}" cy="${p.y}" r="4.5" fill="${safeColor(c.color)}"/><text x="${left + 26}" y="${p.y + 4.5}" font-family="${FONT}" font-size="12.5" fill="#1E2B1F">${x2(name)}</text>` + (counts && c.count ? `<text x="${left + c.w - 11}" y="${p.y + 4}" text-anchor="end" font-family="${FONT}" font-size="10.5" fill="#8A9A8C">${c.count}</text>` : "") + "</g>");
    }
    const defs = [...grads].map(([color2, id]) => `<radialGradient id="${id}" cx="35%" cy="30%" r="80%"><stop offset="0" stop-color="#ffffff" stop-opacity="0.35"/><stop offset="0.3" stop-color="${color2}"/><stop offset="1" stop-color="${color2}"/></radialGradient>`).join("");
    const bg = background === "transparent" ? "" : `<rect x="${vx}" y="${vy}" width="${width}" height="${height}" fill="#ffffff"/>`;
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${vx} ${vy} ${width} ${height}"><title>${x2(title)}</title>${desc ? `<desc>${x2(desc)}</desc>` : ""}<defs>${defs}</defs>${bg}${parts.join("")}</svg>`;
    return { svg, width, height };
  }
  async function svgToPng(svg, width, height, scale = 2) {
    let s = scale;
    while ((width * s > MAX_SIDE || height * s > MAX_SIDE || width * height * s * s > MAX_PIXELS) && s > 0.1) s *= 0.8;
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
      const img = new Image();
      img.decoding = "async";
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("The image couldn’t be drawn."));
        img.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * s));
      canvas.height = Math.max(1, Math.round(height * s));
      const ctx = canvas.getContext("2d");
      ctx.scale(s, s);
      ctx.drawImage(img, 0, 0, width, height);
      return await new Promise((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error("The image was too big to save.")), "image/png"));
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function exportMapImage({ state: state2, model, lay, project, toast: toast2, view = null, folded = null, returnFocus = null }) {
    const anyFolded = !!folded?.collapsed?.size;
    const modal = document.getElementById("modal-content");
    modal.innerHTML = `
    <div class="modal-header"><h2>Save the map as an image</h2><button class="modal-close" id="tm-img-close">&times;</button></div>
    <div class="modal-body tm-img-dialog">
      <fieldset><legend>Format</legend>
        <label><input type="radio" name="tm-img-format" value="svg" checked> SVG <span>sharp at any size; best for Word, PowerPoint and print</span></label>
        <label><input type="radio" name="tm-img-format" value="png"> PNG <span>a picture, twice screen resolution</span></label>
      </fieldset>
      <fieldset><legend>Background</legend>
        <label><input type="radio" name="tm-img-bg" value="white" checked> White</label>
        <label><input type="radio" name="tm-img-bg" value="transparent"> Transparent</label>
      </fieldset>
      <label class="tm-img-check"><input type="checkbox" id="tm-img-counts" checked> Show passage counts</label>
      ${view ? '<label class="tm-img-check"><input type="checkbox" id="tm-img-view"> Only what’s on screen now</label>' : ""}
      ${anyFolded ? `<fieldset><legend>Collapsed themes</legend>
        <label><input type="radio" name="tm-img-fold" value="open" checked> Show everything <span>as if no theme were collapsed</span></label>
        <label><input type="radio" name="tm-img-fold" value="folded"> As on my map <span>${folded.collapsed.size} collapsed: what they hold isn’t shown (each says so)</span></label>
      </fieldset>` : ""}
    </div>
    <div class="modal-footer"><button class="btn btn-secondary" id="tm-img-cancel">Cancel</button><button class="btn btn-primary" id="tm-img-save">Save image</button></div>`;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close2();
      }
    };
    const close2 = () => {
      document.removeEventListener("keydown", onKey, true);
      state2.set("ui.modal", null, { trackDirty: false });
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
    state2.set("ui.modal", "themagic-image", { trackDirty: false });
    document.addEventListener("keydown", onKey, true);
    setTimeout(() => modal.querySelector('input[name="tm-img-format"]:checked')?.focus(), 0);
    modal.querySelector("#tm-img-close").addEventListener("click", close2);
    modal.querySelector("#tm-img-cancel").addEventListener("click", close2);
    modal.querySelector("#tm-img-save").addEventListener("click", async () => {
      const format = modal.querySelector('input[name="tm-img-format"]:checked').value;
      const background = modal.querySelector('input[name="tm-img-bg"]:checked').value;
      const counts = modal.querySelector("#tm-img-counts").checked;
      const area = modal.querySelector("#tm-img-view")?.checked ? view : null;
      const pos2 = (key) => (key.startsWith("t:") ? lay.themes.get(key.slice(2)) : lay.codes.get(key.slice(2))) || null;
      const name = `${safeName(project?.name)} thematic map`;
      const asFolded = anyFolded && modal.querySelector('input[name="tm-img-fold"]:checked')?.value === "folded";
      const { svg, width, height } = mapToSvg(asFolded ? foldModel(model, folded) : model, pos2, {
        area,
        background,
        counts,
        title: `${project?.name || "Project"}: thematic map`,
        desc: asFolded ? `${folded.collapsed.size} theme${folded.collapsed.size === 1 ? " is" : "s are"} shown collapsed; what they hold isn’t drawn.` : ""
      });
      close2();
      try {
        if (format === "svg") downloadBlob(new Blob([svg], { type: "image/svg+xml" }), `${name}.svg`);
        else downloadBlob(await svgToPng(svg, width, height, 2), `${name}.png`);
        toast2?.(`Saved ${name}.${format}`);
      } catch (e) {
        toast2?.(e.message || "The image couldn’t be saved.");
      }
    });
  }

  // app/js/themagic/index.js
  var q2 = (s) => `“${s}”`;
  var IS_MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || "");
  var SKELETON = `
<div class="tm-root">
  <aside class="tm-dock" aria-label="Codes"></aside>
  <div class="tm-stage" tabindex="0" role="application" aria-roledescription="thematic map"
       aria-label="Themagic map. Arrow keys move between themes and codes; Space picks one up, Enter puts it down; A adds a code to a theme; S selects, Ctrl or Command A selects everything, Escape clears.">
    <div class="tm-world">
      <svg class="tm-ink" aria-hidden="true" width="1" height="1">
        <g class="tm-footprints"></g><g class="tm-branches"></g><g class="tm-strings"></g><g class="tm-hits"></g>
        <g class="tm-preview"><path class="tm-ghost-string"></path></g>
        <g class="tm-fx"></g>
      </svg>
      <div class="tm-layer"></div>
    </div>
    <div class="tm-toolbar tm-ui" role="toolbar" aria-label="Map">
      <button type="button" data-act="new-theme" title="Make a new theme (or double-click the map)">+ Theme</button>
      <span class="tm-tb-sep"></span>
      <button type="button" data-act="zoom-out" title="Zoom out" aria-label="Zoom out">−</button>
      <button type="button" data-act="fit" class="tm-zoom" title="Fit the whole map">100%</button>
      <button type="button" data-act="zoom-in" title="Zoom in" aria-label="Zoom in">+</button>
      <span class="tm-tb-sep"></span>
      <button type="button" data-act="select" aria-pressed="false" title="Select: drag to draw round things, tap to pick them (Shift-drag works any time)">Select</button>
      <button type="button" data-act="arrange" title="Lay the map out tidily (you can undo it)">Arrange</button>
      <button type="button" data-act="image" title="Save the map as an image">Image</button>
      <button type="button" data-act="help" title="How Themagic works" aria-label="How Themagic works">?</button>
      <span class="tm-lock hidden" title="This tab can’t change the project">Read-only</span>
    </div>
    <div class="tm-label tm-ui hidden" aria-hidden="true"></div>
    <svg class="tm-lasso hidden" aria-hidden="true"><path></path></svg>
    <div class="tm-lasso-count hidden" aria-hidden="true"></div>
    <span id="tm-sel-desc" hidden>selected</span>
    <div class="tm-empty hidden"><div><strong>Your thematic map</strong><p>Drag a code from the left onto the map to begin, or double-click anywhere to start a theme.</p></div></div>
    <div class="tm-hint tm-ui hidden" role="note">
      <strong>Codes on strings</strong>
      <ul>
        <li>Drag codes from the left onto the map.</li>
        <li>Drop a code on a theme to <b>tie it on</b> (it keeps its other themes); right-click a string to <b>untie</b> it.</li>
        <li>Drop one loose code on another to <b>start a theme</b>.</li>
        <li>Rest a theme inside another to make it a <b>subtheme</b>.</li>
        <li><b>Shift-drag</b> round things (or use <b>Select</b>) to pick several, then drag them together.</li>
        <li><b>Collapse</b> a theme with its <b>−</b> button (or <kbd>C</kbd>) to tidy it away on your screen.</li>
        <li>Right-click anything for more; every change can be undone.</li>
      </ul>
      <button type="button" class="btn btn-small btn-primary tm-hint-ok">Got it</button>
    </div>
    <div class="tm-toasts tm-ui"></div>
    <div class="tm-live sr-only" aria-live="polite"></div>
  </div>
  <aside class="tm-inspector tm-ui hidden" aria-label="Details"></aside>
</div>`;
  function initThemagic(state2) {
    const host = document.getElementById("themagic");
    if (!host) return null;
    host.innerHTML = SKELETON;
    const root = host.querySelector(".tm-root");
    const stage = root.querySelector(".tm-stage");
    const world = root.querySelector(".tm-world");
    const ink = root.querySelector(".tm-ink");
    const layer = root.querySelector(".tm-layer");
    const fxLayer = ink.querySelector(".tm-fx");
    const ghost = ink.querySelector(".tm-ghost-string");
    const labelEl = root.querySelector(".tm-label");
    const toasts = root.querySelector(".tm-toasts");
    const live = root.querySelector(".tm-live");
    const hintEl = root.querySelector(".tm-hint");
    const lassoEl = root.querySelector(".tm-lasso");
    const lassoCount = root.querySelector(".tm-lasso-count");
    const emptyEl = root.querySelector(".tm-empty");
    const lockEl = root.querySelector(".tm-lock");
    const dockEl = root.querySelector(".tm-dock");
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const syncReduced = () => root.classList.toggle("tm-reduced", !!mq?.matches || window.__koaliReducedMotion === true);
    syncReduced();
    mq?.addEventListener?.("change", syncReduced);
    const reduced = () => root.classList.contains("tm-reduced");
    const session = () => active.session;
    const readOnly = () => !!session()?.readOnly;
    const hold = () => session()?.hold?.() || (() => {
    });
    const renderer = createRenderer({ layer, ink });
    const springs = createSprings({ reduced });
    const loop = createLoop(frame);
    let model = null, lay = null;
    let cam = { x: 0, y: 0, k: 1 };
    let camVel = null, flight = null;
    let projectId = null, firstPaint = true;
    let drag = null;
    let lastDrop = 0;
    let hoverKey = null, focusLock = null;
    const plucks = /* @__PURE__ */ new Map();
    const pins = /* @__PURE__ */ new Map();
    const spawn = /* @__PURE__ */ new Map();
    let pending = null;
    let dockDragging = false;
    const selected = /* @__PURE__ */ new Set();
    let selectMode = false;
    let lasso = null;
    let collapsed = /* @__PURE__ */ new Set();
    let vis = null;
    let queued = false;
    const visible = () => state2.get("ui.activeTab") === "themagic" && document.getElementById("tab-themagic")?.classList.contains("active");
    const disp = (key) => springs.get(key) || null;
    const themesDisplay = () => model.themes.filter((t) => !vis?.hidden.has(`t:${t.id}`)).map((t) => ({ id: t.id, r: t.r, codeIds: t.codeIds, p: disp(`t:${t.id}`) || lay.themes.get(t.id) })).filter((t) => t.p);
    const nameOf = (id) => model?.themeById.get(id)?.name || "Theme";
    const far = () => cam.k < 0.55;
    const chipW = (c) => far() ? Math.min(18, c.w) : c.w;
    const chipH = (c) => far() ? Math.min(18, c.h) : c.h;
    const say = (text) => announce(live, text);
    function schedule() {
      if (!visible()) return;
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        rebuild();
      });
    }
    function rebuild() {
      if (!visible() || !session()) return;
      const pid = state2.get("project.projectId") || null;
      if (pid !== projectId) resetForProject(pid);
      model = buildModel({
        codes: state2.get("codebook.codes") || [],
        themes: state2.get("themes.themes") || [],
        themeMap: state2.get("themeMap"),
        codings: state2.get("codings") || {}
      });
      lay = layout(model);
      pins.clear();
      const was = vis;
      vis = hiddenBy(model, collapsed);
      if (vis.collapsed.size !== collapsed.size) {
        collapsed = new Set(vis.collapsed);
        saveCollapsed();
      }
      if (drag) for (const k of drag.kind === "group" ? drag.members.map((m) => m.key) : [`${drag.kind === "code" ? "c" : "t"}:${drag.id}`]) vis.hidden.delete(k);
      const focusGone = layer.contains(document.activeElement) ? document.activeElement.closest(".tm-node")?.dataset.key || null : null;
      const focusAt = focusGone ? disp(focusGone) : null;
      if (was) {
        for (const k of was.hidden) if (!vis.hidden.has(k)) {
          const h = disp(`t:${was.holder.get(k)}`);
          if (h) spawn.set(k, h);
        }
      }
      const { added, removed } = renderer.sync(model, vis);
      const now = performance.now();
      for (const id of added.themes) {
        const key = `t:${id}`;
        const p = spawn.get(key) || lay.themes.get(id);
        springs.place(key, p.x, p.y);
        renderer.move(key, p.x, p.y);
        if (!firstPaint) pop(renderer.inner(key), reduced(), true);
      }
      for (const id of added.codes) {
        const key = `c:${id}`;
        const p = spawn.get(key) || lay.codes.get(id);
        springs.place(key, p.x, p.y);
        renderer.move(key, p.x, p.y);
        if (!firstPaint) pop(renderer.inner(key), reduced());
      }
      spawn.clear();
      for (const r of [...removed.themes, ...removed.codes]) {
        const key = `${removed.themes.includes(r) ? "t" : "c"}:${r.id}`;
        springs.remove(key);
        r.el.inert = true;
        if (vis.hidden.has(key)) swallow(r.el, disp(`t:${vis.holder.get(key)}`), reduced());
        else vanish(r.el, reduced());
      }
      if (focusGone && !renderer.nodes.has(focusGone) && vis.hidden.has(focusGone) && renderer.nodes.has(`t:${vis.holder.get(focusGone)}`)) {
        renderer.inner(`t:${vis.holder.get(focusGone)}`).focus({ preventScroll: true });
        say(`${nameOfKey(focusGone)} is inside the collapsed theme ${q2(nameOf(vis.holder.get(focusGone)))}`);
      } else if (focusGone && !renderer.nodes.has(focusGone)) {
        let best = null, bestD = Infinity;
        if (focusAt) for (const [k] of renderer.nodes) {
          const it = springs.get(k);
          const d = it ? dist(it, focusAt) : Infinity;
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        }
        (best && renderer.inner(best) || stage).focus({ preventScroll: true });
      }
      for (const s of removed.strings) s.el.remove();
      for (const b of removed.branches) b.el.remove();
      if (!firstPaint) {
        for (const id of added.strings) {
          const back = was && (was.hidden.has(`c:${id.split("|")[1]}`) || was.hidden.has(`t:${id.split("|")[0]}`) || was.insideStrings.has(id));
          if (back) continue;
          if (!reduced()) plucks.set(id, { amp: 16, t0: now });
          drawOn(renderer.strings.get(id), reduced());
        }
        for (const id of added.branches) drawOn(renderer.branches.get(id), reduced());
      }
      if (firstPaint) {
        firstPaint = false;
        const saved = loadCamera();
        if (saved) cam = saved;
        else fitAll(false);
        applyCamera();
        computeTargets();
        for (const key of springs.keys()) springs.settle(key);
        for (const [key] of renderer.nodes) {
          const it = springs.get(key);
          if (it) renderer.move(key, it.x, it.y);
        }
        drawStrings(now);
        bloom(renderer, model, lay, reduced());
        maybeHint();
      }
      let pruned = 0;
      for (const k of [...selected]) if (!renderer.nodes.has(k)) {
        selected.delete(k);
        pruned++;
      }
      if (pruned) say(`${pruned === 1 ? "One selected item" : `${pruned} selected items`} left the selection; ${selected.size} selected`);
      applySelection();
      if (pruned) syncInspector();
      dock.update(model, { insideOf: (id) => {
        const h = vis?.holder.get(`c:${id}`);
        return h ? nameOf(h) : null;
      } });
      inspector.update(model);
      emptyEl.classList.toggle("hidden", model.themes.length > 0 || model.codes.some((c) => c.onMap));
      updateReadOnly();
      applyFocus();
      if (drag) {
        if (drag.kind === "group") {
          const before = drag.members.length;
          drag.members = drag.members.filter((m) => renderer.nodes.has(m.key));
          if (!drag.members.length) {
            cancelDrag();
            toast(toasts, "What you were moving was just removed.");
          } else {
            if (drag.members.length < before) toast(toasts, `${before - drag.members.length === 1 ? "One of the things" : `${before - drag.members.length} of the things`} you were moving went (a teammate's change); the rest carry on.`);
            if (!drag.members.some((m) => m.key === drag.id)) {
              const a = drag.members[0], dx = drag.at.x - drag.from.x, dy = drag.at.y - drag.from.y;
              drag.id = a.key;
              drag.from = { ...a.from };
              drag.at = { x: a.from.x + dx, y: a.from.y + dy };
              drag.grab = { x: drag.pointer.x - drag.at.x, y: drag.pointer.y - drag.at.y };
            }
            preview(performance.now());
          }
        } else {
          const gone = drag.kind === "code" ? !model.codeById.get(drag.id)?.onMap : !model.themeById.has(drag.id);
          if (gone) {
            cancelDrag();
            toast(toasts, "What you were moving was just removed.");
          } else preview(performance.now());
        }
      }
      loop.wake();
    }
    function resetForProject(pid) {
      if (drag) cancelDrag();
      selected.clear();
      lasso = null;
      collapsed = loadCollapsed(pid);
      vis = null;
      renderer.clear();
      springs.clear();
      plucks.clear();
      pins.clear();
      spawn.clear();
      inspector.close();
      pending?.cancel?.();
      focusLock = null;
      hoverKey = null;
      projectId = pid;
      firstPaint = true;
    }
    function computeTargets() {
      const carried = drag?.kind === "group" ? new Set(drag.members.map((m) => m.key)) : null;
      for (const t of model.themesByDepth) {
        const key = `t:${t.id}`;
        if (drag?.kind === "theme" && drag.id === t.id) continue;
        if (carried?.has(key)) continue;
        if (pins.has(key)) {
          const p2 = pins.get(key);
          springs.target(key, p2.x, p2.y);
          continue;
        }
        let p = lay.themes.get(t.id);
        if (!p) continue;
        if (t.parentId) {
          const pd = disp(`t:${t.parentId}`), pl = lay.themes.get(t.parentId);
          if (pd && pl) p = { x: pd.x + p.x - pl.x, y: pd.y + p.y - pl.y };
        }
        springs.target(key, p.x, p.y);
      }
      const dragged = drag?.kind === "code" ? drag.id : null;
      const dragRect = dragged ? { p: disp(`c:${dragged}`), c: model.codeById.get(dragged) } : null;
      for (const c of model.codes) {
        if (!c.onMap || c.id === dragged) continue;
        const key = `c:${c.id}`;
        if (carried?.has(key)) continue;
        if (pins.has(key)) {
          const p2 = pins.get(key);
          springs.target(key, p2.x, p2.y);
          continue;
        }
        let p = lay.codes.get(c.id);
        if (!p) continue;
        if (c.themeIds.length) {
          let dx = 0, dy = 0, n = 0;
          for (const tid of c.themeIds) {
            const td2 = disp(`t:${tid}`), tl = lay.themes.get(tid);
            if (td2 && tl) {
              dx += td2.x - tl.x;
              dy += td2.y - tl.y;
              n++;
            }
          }
          if (n) p = { x: p.x + dx / n, y: p.y + dy / n };
        }
        if (dragRect?.p && drag.partnerCand !== c.id) {
          const v = rectPush(dragRect.p, dragRect.c.w, dragRect.c.h, p, c.w, c.h, 10);
          if (v) p = { x: p.x + v.x, y: p.y + v.y };
        }
        springs.target(key, p.x, p.y);
      }
    }
    function frame(dt, now) {
      if (!model || !visible()) return false;
      let camMoving = false;
      if (flight) {
        const t = Math.min(1, (now - flight.t0) / flight.ms);
        const e = 1 - Math.pow(1 - t, 3);
        cam = lerpCamera(flight.from, flight.to, e);
        if (t >= 1) flight = null;
        applyCamera();
        camMoving = true;
      } else if (camVel) {
        cam = panBy(cam, camVel.x, camVel.y);
        camVel = { x: camVel.x * 0.9, y: camVel.y * 0.9 };
        if (Math.abs(camVel.x) + Math.abs(camVel.y) < 0.3) camVel = null;
        applyCamera();
        camMoving = true;
      }
      if (drag?.edge) {
        const e = drag.edge;
        cam = panBy(cam, e.x, e.y);
        applyCamera();
        dragMoveAt(drag.screen);
        camMoving = true;
      }
      if (lasso?.edge) {
        const e = lasso.edge;
        cam = panBy(cam, e.x, e.y);
        applyCamera();
        lassoAt(lasso.screen);
        camMoving = true;
      }
      if (drag && !drag.keyboard) updateDwell(now);
      computeTargets();
      const moved = springs.step(dt);
      for (const key of moved) {
        const it = springs.get(key);
        renderer.move(key, it.x, it.y);
      }
      let plucking = false;
      for (const [id, p] of plucks) {
        if (now - p.t0 > 900) plucks.delete(id);
        else plucking = true;
      }
      if (moved.length || plucking || drag || camMoving) drawStrings(now);
      return springs.busy() || plucking || camMoving || !!drag && !drag.keyboard || !!lasso?.edge;
    }
    function drawStrings(now) {
      drawFootprints();
      for (const s of model.strings) {
        const path = renderer.strings.get(s.id);
        const tid = vis?.insideStrings.get(s.id) || s.themeId;
        const t2 = model.themeById.get(tid), c2 = model.codeById.get(s.codeId);
        const tp2 = disp(`t:${tid}`), cp2 = disp(`c:${s.codeId}`);
        if (!path || !tp2 || !cp2) continue;
        const d = dist(tp2, cp2) || 1;
        const a = { x: tp2.x + (cp2.x - tp2.x) / d * t2.r, y: tp2.y + (cp2.y - tp2.y) / d * t2.r };
        const b = rectEdgeToward(cp2, chipW(c2), chipH(c2), tp2);
        const L = dist(a, b), rest = restLength(t2);
        const shape = stringPath(a, b, sag(rest, L, plucks.get(s.id), now));
        path.setAttribute("d", shape);
        renderer.hits.get(s.id)?.setAttribute("d", shape);
        path.style.strokeWidth = String(Math.max(0.8, Math.min(2.2, 2.2 * rest / Math.max(L, 1))));
        const snapping = drag?.kind === "code" && drag.id === s.codeId && drag.result?.untie?.includes(s.themeId) || drag?.kind === "group" && drag.result?.unties?.some((u) => u.codeId === s.codeId && u.themeId === s.themeId);
        path.classList.toggle("tm-breaking", !!snapping);
      }
      for (const b of model.branches) {
        const path = renderer.branches.get(b.id);
        const P = model.themeById.get(b.parentId), C = model.themeById.get(b.childId);
        const pp = disp(`t:${b.parentId}`), cp2 = disp(`t:${b.childId}`);
        if (!path || !pp || !cp2) continue;
        const d = dist(pp, cp2) || 1;
        const a = { x: pp.x + (cp2.x - pp.x) / d * P.r, y: pp.y + (cp2.y - pp.y) / d * P.r };
        const e = { x: cp2.x - (cp2.x - pp.x) / d * C.r, y: cp2.y - (cp2.y - pp.y) / d * C.r };
        path.setAttribute("d", stringPath(a, e, 0.5 * sag(RULES.branchRest, dist(a, e))));
      }
      const tie = drag?.kind === "code" ? drag.result?.tie : null;
      const t = tie && model.themeById.get(tie), tp = tie && disp(`t:${tie}`), cp = tie && disp(`c:${drag.id}`), c = tie && model.codeById.get(drag.id);
      if (t && tp && cp && c) {
        const d = dist(tp, cp) || 1;
        const a = { x: tp.x + (cp.x - tp.x) / d * t.r, y: tp.y + (cp.y - tp.y) / d * t.r };
        ghost.setAttribute("d", stringPath(a, rectEdgeToward(cp, chipW(c), chipH(c), tp), 6));
        ghost.style.stroke = safeColor(t.color, "#8B5CF6");
        ghost.style.display = "";
      } else ghost.style.display = "none";
    }
    function loadCollapsed(pid) {
      try {
        const a = JSON.parse(storeGet(`koali-themagic-collapsed:${pid}`) || "[]");
        return new Set(Array.isArray(a) ? a.filter((x3) => typeof x3 === "string") : []);
      } catch {
        return /* @__PURE__ */ new Set();
      }
    }
    function saveCollapsed() {
      if (projectId) storeSet(`koali-themagic-collapsed:${projectId}`, JSON.stringify([...collapsed]));
    }
    const foldedText = (f) => [f?.codes ? plural9(f.codes, "code", "codes") : "", f?.subthemes ? plural9(f.subthemes, "subtheme", "subthemes") : ""].filter(Boolean).join(" and ");
    function setCollapsed(ids2, on) {
      if (!model) return;
      const changed = [];
      for (const id of ids2) {
        const t = model.themeById.get(id);
        if (!t || on === collapsed.has(id)) continue;
        if (on && !t.codeIds.length && !t.childIds.length) continue;
        if (on) collapsed.add(id);
        else collapsed.delete(id);
        changed.push(t);
      }
      if (!changed.length) {
        say(on ? "Nothing to collapse" : "Nothing to expand");
        return;
      }
      saveCollapsed();
      rebuildNow();
      if (on) for (const t of changed) pop(renderer.inner(`t:${t.id}`), reduced(), true);
      const one = changed.length === 1 ? changed[0] : null;
      if (on) say(one ? `Collapsed ${q2(one.name)}${foldedText(vis?.inside.get(one.id)) ? `: ${foldedText(vis.inside.get(one.id))} hidden` : ""}` : `Collapsed ${changed.length} themes`);
      else say(one ? `Expanded ${q2(one.name)}` : `Expanded ${changed.length} themes`);
      inspector.update(model);
    }
    function collapseAll(on) {
      const ids2 = model.themes.filter((t) => !t.parentId || on === false).map((t) => t.id);
      setCollapsed(on ? ids2.filter((id) => !vis?.hidden.has(`t:${id}`)) : [...collapsed], on);
    }
    const footprints = /* @__PURE__ */ new Map();
    function drawFootprints() {
      const g = ink.querySelector(".tm-footprints");
      const want = /* @__PURE__ */ new Set();
      for (const id of vis?.collapsed || []) {
        const tp = disp(`t:${id}`), base = lay.themes.get(id), T = model.themeById.get(id);
        if (!tp || !base || !T) continue;
        let r = 0;
        for (const [k, h] of vis.holder) {
          if (h !== id) continue;
          const it = k.startsWith("t:") ? model.themeById.get(k.slice(2)) : model.codeById.get(k.slice(2));
          const p = k.startsWith("t:") ? lay.themes.get(k.slice(2)) : lay.codes.get(k.slice(2));
          if (it && p) r = Math.max(r, dist(p, base) + (k.startsWith("t:") ? it.r : Math.max(it.w, it.h) / 2));
        }
        if (r <= T.r + 4) continue;
        want.add(id);
        let c = footprints.get(id);
        if (!c) {
          c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
          c.setAttribute("class", "tm-footprint");
          g.appendChild(c);
          footprints.set(id, c);
        }
        c.setAttribute("cx", tp.x.toFixed(1));
        c.setAttribute("cy", tp.y.toFixed(1));
        c.setAttribute("r", r.toFixed(1));
        c.style.stroke = safeColor(T.color, "#8B5CF6");
      }
      for (const [id, c] of footprints) if (!want.has(id)) {
        c.remove();
        footprints.delete(id);
      }
    }
    let camSaveTimer = null;
    function applyCamera() {
      world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`;
      stage.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
      stage.style.backgroundSize = `${26 * cam.k}px ${26 * cam.k}px`;
      stage.style.setProperty("--k", String(cam.k));
      stage.classList.toggle("tm-far", cam.k < 0.55);
      root.querySelector(".tm-zoom").textContent = `${Math.round(cam.k * 100)}%`;
      if (pending) pending.place();
      clearTimeout(camSaveTimer);
      camSaveTimer = setTimeout(() => {
        if (projectId) storeSet(`koali-themagic-cam:${projectId}`, JSON.stringify({ x: Math.round(cam.x), y: Math.round(cam.y), k: +cam.k.toFixed(3) }));
      }, 400);
    }
    function loadCamera() {
      try {
        const c = JSON.parse(storeGet(`koali-themagic-cam:${projectId}`) || "null");
        return c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.k) ? c : null;
      } catch {
        return null;
      }
    }
    const viewSize = () => ({ w: stage.clientWidth || 800, h: stage.clientHeight || 600 });
    function flyTo(to, ms = 520) {
      if (reduced()) {
        cam = to;
        applyCamera();
        return;
      }
      flight = { from: { ...cam }, to, t0: performance.now(), ms };
      camVel = null;
      loop.wake();
    }
    function fitAll(animate = true) {
      const b = model ? bounds(model, lay) : null;
      const { w, h } = viewSize();
      const to = b ? fit(b, w, h, 80) : { x: w / 2, y: h / 2, k: 1 };
      if (animate) flyTo(to);
      else cam = to;
    }
    const centreWorld = () => {
      const { w, h } = viewSize();
      return toWorld(cam, w / 2, h / 2);
    };
    function litSet(key) {
      const lit = /* @__PURE__ */ new Set();
      if (!key || !model) return null;
      if (key.startsWith("t:")) {
        const fam = familyOf(model, key.slice(2));
        for (const id of fam) {
          lit.add(`t:${id}`);
          for (const c of model.themeById.get(id).codeIds) lit.add(`c:${c}`);
        }
        const p = model.themeById.get(key.slice(2))?.parentId;
        if (p) lit.add(`t:${p}`);
      } else {
        const c = model.codeById.get(key.slice(2));
        if (!c || !c.themeIds.length) return null;
        lit.add(key);
        for (const t of c.themeIds) lit.add(`t:${t}`);
      }
      return lit;
    }
    function applyFocus() {
      const key = drag ? null : hoverKey || focusLock;
      const lit = litSet(key);
      stage.classList.toggle("tm-dim", !!lit);
      for (const [k, n] of renderer.nodes) n.el.classList.toggle("tm-lit", !!lit?.has(k));
      for (const s of model?.strings || []) renderer.strings.get(s.id)?.classList.toggle("tm-lit", !!lit && lit.has(`t:${s.themeId}`) && lit.has(`c:${s.codeId}`));
      for (const b of model?.branches || []) renderer.branches.get(b.id)?.classList.toggle("tm-lit", !!lit && lit.has(`t:${b.childId}`) && lit.has(`t:${b.parentId}`));
    }
    let hoverTimer = null;
    stage.addEventListener("pointerover", (e) => {
      if (drag) return;
      const n = e.target.closest(".tm-node");
      const key = n?.dataset.key || null;
      if (key === hoverKey) return;
      clearTimeout(hoverTimer);
      if (!key) {
        hoverKey = null;
        applyFocus();
        return;
      }
      hoverTimer = setTimeout(() => {
        if (!drag) {
          hoverKey = key;
          applyFocus();
        }
      }, 140);
    });
    stage.addEventListener("pointerleave", () => {
      clearTimeout(hoverTimer);
      if (hoverKey) {
        hoverKey = null;
        applyFocus();
      }
    });
    let hoverString = null;
    stage.addEventListener("pointerover", (e) => {
      const h = e.target.closest?.(".tm-string-hit");
      const id = h && !drag ? `${h.dataset.theme}|${h.dataset.code}` : null;
      if (id === hoverString) return;
      if (hoverString) renderer.strings.get(hoverString)?.classList.remove("tm-string-hover");
      hoverString = id;
      if (id) renderer.strings.get(id)?.classList.add("tm-string-hover");
    });
    function freeze() {
      const ctx = ctxNow();
      const moves = [];
      for (const t of model.themes) if (lay.auto.themes.has(t.id)) moves.push({ kind: "theme", id: t.id, auto: true, pos: storedPos("theme", t.id, lay.themes.get(t.id), ctx) });
      for (const c of model.codes) {
        if (!c.onMap || !lay.auto.codes.has(c.id)) continue;
        moves.push({ kind: "code", id: c.id, auto: true, pos: storedPos("code", c.id, lay.codes.get(c.id), ctx) });
      }
      if (moves.length) session()?.ops.editMap({ moves, label: "Fix the map layout", noUndo: true });
    }
    function nudge(id, p, ctx) {
      const pos2 = storedPos("code", id, p, ctx);
      const r = session()?.engine.store.field(`code:${id}`, "pos");
      if (r?.h && r.v && typeof r.v === "object") pos2.over = r.h;
      return { kind: "code", id, auto: true, pos: pos2 };
    }
    const ctxNow = (themePos = lay.themes) => ({
      themePos,
      parentOf: new Map(model.themes.map((t) => [t.id, t.parentId])),
      themesOf: new Map(model.codes.map((c) => [c.id, c.themeIds]))
    });
    function commit(change, { toastText = null, announceText = null, freezeThemes = [], skipCodes = /* @__PURE__ */ new Set() } = {}) {
      const s = session();
      if (!s) return null;
      freshen();
      void freezeThemes;
      void skipCodes;
      freeze();
      const r = s.ops.editMap(change);
      if (!r) return null;
      if (r.dropped.length) {
        const gone = r.dropped.some((d) => d.reason === "gone");
        toast(toasts, gone ? "Some of that couldn’t be done: a teammate has just removed something it used." : r.dropped.some((d) => d.reason === "loop") ? "A theme can’t go inside its own subtheme." : "Some of that couldn’t be done.");
      }
      if (r.rec && toastText) {
        const rec = r.rec;
        toast(toasts, toastText, { action: "Undo", onAction: () => undoIfLatest(rec) });
      }
      if (r.rec) say(announceText || toastText || change.label || "Done");
      return r;
    }
    function undoIfLatest(rec) {
      const h = session()?.history;
      if (!h) return;
      if (h.last !== rec) {
        toast(toasts, "Not undone: you’ve changed something else since. Use Ctrl+Z to step back.");
        return;
      }
      const r = h.undo();
      if (r) say(`Undone: ${r.label}`);
    }
    function hitOf(el2) {
      const tie = el2.closest?.(".tm-string-hit");
      if (tie) return { kind: "string", themeId: tie.dataset.theme, codeId: tie.dataset.code };
      const chip = el2.closest?.(".tm-chip");
      if (chip) return { kind: "chip", id: chip.dataset.codeId };
      const b = el2.closest?.(".tm-bubble");
      if (b && b.dataset.themeId) return { kind: "bubble", id: b.dataset.themeId };
      return { kind: "empty" };
    }
    function beginDrag(hit, startLocal, mods, keyboard = false, pressMods = null) {
      if (readOnly() || !model || pending) return false;
      if (keyboard && (gestures.active || drag && !drag.keyboard || dockDragging)) return false;
      if (drag) cancelDrag();
      const key = keyOfHit(hit);
      if (key && !selected.has(key) && selected.size && (pressMods?.shift || pressMods?.meta)) {
        selected.add(key);
        applySelection();
        syncInspector();
      }
      if (inGroup(key)) return beginGroupDrag(key, startLocal, mods, keyboard);
      const w = keyboard ? null : toWorld(cam, startLocal.x, startLocal.y);
      if (hit.kind === "chip") {
        const c = model.codeById.get(hit.id);
        const cp = disp(`c:${hit.id}`);
        if (!c || !cp) return false;
        drag = {
          kind: "code",
          id: c.id,
          keyboard,
          themesAtPickup: [...c.themeIds],
          from: { ...cp },
          at: { ...cp },
          grab: w ? { x: w.x - cp.x, y: w.y - cp.y } : { x: 0, y: 0 },
          pointer: w || { ...cp },
          mods: { alt: !!mods?.altKey, shift: !!mods?.shiftKey },
          partner: null,
          partnerCand: null,
          partnerSince: 0,
          result: null,
          release: hold(),
          screen: startLocal,
          lastAt: { ...cp },
          tilt: 0
        };
      } else if (hit.kind === "bubble") {
        const t = model.themeById.get(hit.id);
        const tp = disp(`t:${hit.id}`);
        if (!t || !tp) return false;
        drag = {
          kind: "theme",
          id: t.id,
          keyboard,
          from: { ...tp },
          at: { ...tp },
          grab: w ? { x: w.x - tp.x, y: w.y - tp.y } : { x: 0, y: 0 },
          pointer: w || { ...tp },
          family: new Set(familyOf(model, t.id)),
          nestCand: null,
          nestSince: 0,
          nestOn: null,
          mods: { alt: !!mods?.altKey, shift: !!mods?.shiftKey },
          result: null,
          release: hold(),
          screen: startLocal
        };
      } else return false;
      document.body.classList.add("tm-gesture");
      stage.classList.add("tm-dragging");
      const n = renderer.nodes.get(`${drag.kind === "code" ? "c" : "t"}:${drag.id}`);
      n?.el.classList.add("tm-held");
      hoverKey = null;
      applyFocus();
      hintEl.classList.add("hidden");
      loop.wake();
      return true;
    }
    function beginGroupDrag(anchorKey, startLocal, mods, keyboard) {
      const keys = [...selected].filter((k) => renderer.nodes.has(k));
      computeTargets();
      for (const k of keys) {
        springs.settle(k);
        const it = springs.get(k);
        if (it) renderer.move(k, it.x, it.y);
      }
      const store = session()?.engine.store;
      const members = keys.map((k) => {
        const kind = k.startsWith("t:") ? "theme" : "code", id = k.slice(2);
        const item = kind === "theme" ? model.themeById.get(id) : model.codeById.get(id);
        return { key: k, kind, id, from: { ...disp(k) }, posH: store?.field(`${kind}:${id}`, "pos")?.h || null, parent: kind === "theme" ? item?.parentId || null : null, frame: item?.frame };
      }).filter((m) => Number.isFinite(m.from.x));
      const a = members.find((m) => m.key === anchorKey);
      if (!a) return false;
      const w = keyboard ? null : toWorld(cam, startLocal.x, startLocal.y);
      drag = {
        kind: "group",
        id: anchorKey,
        keyboard,
        members,
        from: { ...a.from },
        at: { ...a.from },
        grab: w ? { x: w.x - a.from.x, y: w.y - a.from.y } : { x: 0, y: 0 },
        pointer: w || { ...a.from },
        mods: { alt: !!mods?.altKey, shift: !!mods?.shiftKey },
        result: null,
        release: hold(),
        screen: startLocal
      };
      document.body.classList.add("tm-gesture");
      stage.classList.add("tm-dragging");
      for (const m of members) renderer.nodes.get(m.key)?.el.classList.add("tm-held");
      hoverKey = null;
      applyFocus();
      hintEl.classList.add("hidden");
      loop.wake();
      return true;
    }
    function dragMoveAt(local, mods) {
      if (!drag) return;
      drag.screen = local;
      if (mods) drag.mods = { alt: !!mods.altKey, shift: !!mods.shiftKey };
      const w = toWorld(cam, local.x, local.y);
      drag.pointer = w;
      drag.at = { x: w.x - drag.grab.x, y: w.y - drag.grab.y };
      preview(performance.now());
    }
    function preview(now) {
      const d = drag;
      if (!d) return;
      if (d.kind === "group") {
        previewGroup(d);
        return;
      }
      const key = `${d.kind === "code" ? "c" : "t"}:${d.id}`;
      let shown = d.at;
      const overDock = !d.keyboard && d.client && isOverDock(d.client);
      if (d.kind === "code") {
        const c = model.codeById.get(d.id);
        if (!c) return;
        d.result = codeDrop({ code: c, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), move: d.mods.alt, partner: d.partner, nameOf });
        if (overDock) d.result = { tie: null, untie: [], snapped: [], newThemeWith: null, outcome: "dock", label: c.themeIds.length ? "Right-click it to take it out of its themes first" : "Take it off the map" };
        if (d.result.tie && !reduced()) {
          const tp = disp(`t:${d.result.tie}`);
          if (tp) {
            const k = Math.min(10, dist(tp, d.at) * 0.06) / (dist(tp, d.at) || 1);
            shown = { x: d.at.x + (tp.x - d.at.x) * k, y: d.at.y + (tp.y - d.at.y) * k };
          }
        }
        const inner = renderer.inner(key);
        if (inner && !reduced()) {
          const vx = d.at.x - (d.lastAt?.x ?? d.at.x);
          d.tilt = d.tilt * 0.75 + Math.max(-9, Math.min(9, vx * 0.6)) * 0.25;
          inner.style.rotate = `${d.tilt.toFixed(2)}deg`;
        }
        d.lastAt = { ...d.at };
        for (const t of model.themes) renderer.nodes.get(`t:${t.id}`)?.el.classList.toggle("tm-target", t.id === d.result.tie);
        for (const [k, n] of renderer.nodes) n.el.classList.toggle("tm-merge", k === `c:${d.partnerCand}` && !!d.partnerCand);
        for (const [k, n] of renderer.nodes) n.el.classList.toggle("tm-merge-ready", k === `c:${d.partner}` && !!d.partner);
      } else {
        const t = model.themeById.get(d.id);
        if (!t) return;
        d.result = themeDrop({ theme: t, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), family: d.family, nestOn: d.nestOn, nameOf });
        for (const x3 of model.themes) {
          const el2 = renderer.nodes.get(`t:${x3.id}`)?.el;
          el2?.classList.toggle("tm-nest", x3.id === d.nestCand && !d.family.has(x3.id) && !d.nestOn);
          el2?.classList.toggle("tm-target", x3.id === d.nestOn);
        }
      }
      springs.hold(key, shown.x, shown.y);
      renderer.move(key, shown.x, shown.y);
      const label = d.result?.label || "";
      labelEl.textContent = label;
      labelEl.classList.toggle("hidden", !label);
      labelEl.classList.toggle("tm-label-warn", ["untie", "refused", "dock", "unnest"].includes(d.result?.outcome));
      const sp = d.keyboard ? toScreen(cam, d.at.x, d.at.y) : d.screen;
      labelEl.style.transform = `translate(${Math.round(sp.x + 16)}px, ${Math.round(sp.y + 20)}px)`;
      loop.wake();
    }
    const groupCodes = (d) => d.members.filter((m) => m.kind === "code").map((m) => model.codeById.get(m.id)).filter(Boolean);
    const carriedThemes = (d) => new Set(d.members.filter((m) => m.kind === "theme").flatMap((m) => familyOf(model, m.id)));
    function previewGroup(d) {
      const codes = groupCodes(d), themeCount = d.members.filter((m) => m.kind === "theme").length;
      const overDock = !d.keyboard && d.client && isOverDock(d.client);
      if (overDock) {
        const ok = !themeCount && codes.length && codes.every((c) => !c.themeIds.length);
        d.result = { tie: null, adds: [], unties: [], outcome: ok ? "dock" : "refused", label: ok ? `Take ${codes.length === 1 ? "it" : `the ${codes.length} codes`} off the map` : "Only codes that aren’t in a theme can go back to the list" };
      } else {
        d.result = groupDrop({ codes, themeCount, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), exclude: carriedThemes(d), move: d.mods.alt, nameOf });
      }
      for (const t of model.themes) renderer.nodes.get(`t:${t.id}`)?.el.classList.toggle("tm-target", t.id === d.result.tie);
      const dx = d.at.x - d.from.x, dy = d.at.y - d.from.y;
      for (const m of d.members) {
        const x3 = m.from.x + dx, y = m.from.y + dy;
        springs.hold(m.key, x3, y);
        renderer.move(m.key, x3, y);
      }
      const label = d.result.label || "";
      labelEl.textContent = label;
      labelEl.classList.toggle("hidden", !label);
      labelEl.classList.toggle("tm-label-warn", ["refused", "regroup"].includes(d.result.outcome));
      const sp = d.keyboard ? toScreen(cam, d.at.x, d.at.y) : d.screen;
      labelEl.style.transform = `translate(${Math.round(sp.x + 16)}px, ${Math.round(sp.y + 20)}px)`;
      loop.wake();
    }
    function updateDwell(now) {
      const d = drag;
      if (d.kind === "group") return;
      if (d.kind === "code") {
        const c = model.codeById.get(d.id);
        let cand = null;
        if (c && !c.themeIds.length) {
          for (const o of model.codes) {
            if (o.id === d.id || !o.onMap || o.themeIds.length) continue;
            const p = disp(`c:${o.id}`);
            if (p && Math.abs(p.x - d.pointer.x) <= o.w / 2 + 4 && Math.abs(p.y - d.pointer.y) <= o.h / 2 + 4) {
              cand = o.id;
              break;
            }
          }
        }
        if (cand !== d.partnerCand) {
          d.partnerCand = cand;
          d.partnerSince = now;
          d.partner = null;
          preview(now);
        } else if (cand && !d.partner && now - d.partnerSince >= RULES.mergeDwellMs) {
          d.partner = cand;
          preview(now);
        }
      } else {
        const under = bubbleUnder(themesDisplay(), d.pointer, /* @__PURE__ */ new Set([d.id]));
        const cand = under && !d.family.has(under.id) && under.id !== model.themeById.get(d.id)?.parentId ? under.id : null;
        if (cand !== d.nestCand) {
          d.nestCand = cand;
          d.nestSince = now;
          d.nestOn = null;
          preview(now);
        } else if (cand && !d.nestOn && now - d.nestSince >= RULES.nestDwellMs) {
          d.nestOn = cand;
          preview(now);
        }
      }
    }
    function clearDragLook() {
      document.body.classList.remove("tm-gesture");
      stage.classList.remove("tm-dragging");
      labelEl.classList.add("hidden");
      ghost.style.display = "none";
      for (const n of renderer.nodes.values()) n.el.classList.remove("tm-held", "tm-target", "tm-merge", "tm-merge-ready", "tm-nest");
      dockEl.classList.remove("tm-dock-drop");
    }
    function cancelDrag() {
      const d = drag;
      if (!d) return;
      drag = null;
      clearDragLook();
      const inner = renderer.inner(`${d.kind === "code" ? "c" : "t"}:${d.id}`);
      if (inner) inner.style.rotate = "";
      d.release?.();
      loop.wake();
    }
    function endDrag() {
      const d = drag;
      if (!d) return;
      drag = null;
      lastDrop = performance.now();
      clearDragLook();
      const inner = renderer.inner(`${d.kind === "code" ? "c" : "t"}:${d.id}`);
      if (inner) inner.style.rotate = "";
      try {
        const s = session();
        if (s?.waiting) {
          s.refreshNow();
          rebuildNow();
        }
        if (d.kind === "code") dropCode(d);
        else if (d.kind === "group") dropGroup(d);
        else dropTheme(d);
      } finally {
        d.release?.();
        loop.wake();
      }
    }
    function rebuildNow() {
      queued = false;
      rebuild();
    }
    function freshen() {
      const s = session();
      if (s?.waiting) {
        s.refreshNow();
        rebuildNow();
      }
    }
    function outsideBubbles(p, c, prefer = null) {
      let out = p;
      const order = prefer ? [model.themeById.get(prefer), ...model.themes.filter((t) => t.id !== prefer)] : model.themes;
      for (const t of order) {
        if (!t) continue;
        const tp = lay.themes.get(t.id);
        if (!tp) continue;
        if (dist(tp, out) < t.r + Math.min(c.w, c.h) / 2 + 6) out = restOutside(tp, t.r, out, c.w, c.h);
      }
      return out;
    }
    function dropCode(d) {
      const c = model.codeById.get(d.id);
      if (!c) {
        toast(toasts, "That code was just removed by a teammate.");
        return;
      }
      if (!d.keyboard && d.client && isOverDock(d.client)) {
        if (c.themeIds.length) {
          toast(toasts, `${q2(c.name)} is in ${c.themeIds.length === 1 ? "a theme" : `${c.themeIds.length} themes`}. Right-click it to take it out first.`);
          return;
        }
        commit({ moves: [{ kind: "code", id: c.id, pos: null }], label: `Take ${q2(c.name)} off the map` }, { announceText: `${c.name} taken off the map` });
        return;
      }
      const r = codeDrop({ code: c, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), move: d.mods.alt, partner: d.partner, nameOf });
      const meant = d.result?.tie;
      if (meant && !model.themeById.has(meant)) {
        toast(toasts, "That theme was just removed by a teammate, so the code wasn’t added to it.");
        return;
      }
      if (r.outcome === "new-theme" && r.newThemeWith) {
        startNewTheme({ codes: [c.id, r.newThemeWith], dropAt: { id: c.id, p: d.at } });
        return;
      }
      const kept = r.untie.filter((t) => d.themesAtPickup && !d.themesAtPickup.includes(t));
      if (kept.length) {
        r.untie = r.untie.filter((t) => !kept.includes(t));
        r.label = `Move to ${q2(nameOf(r.tie))}${r.untie.length ? ` · out of ${r.untie.map((t) => q2(nameOf(t))).join(", ")}` : ""}`;
        toast(toasts, `A teammate also put ${q2(c.name)} in ${kept.map((t) => q2(nameOf(t))).join(" and ")} meanwhile; that stays.`);
      }
      const themesAfter = new Set(c.themeIds);
      for (const u of r.untie) themesAfter.delete(u);
      if (r.tie) themesAfter.add(r.tie);
      let final = d.at;
      if (r.tie) final = restOutside(lay.themes.get(r.tie), model.themeById.get(r.tie).r, d.at, c.w, c.h);
      final = outsideBubbles(final, c, r.tie);
      const codes = new Map(lay.codes);
      codes.set(c.id, final);
      const st = settle(model, { themes: lay.themes, codes }, { fixedCodes: /* @__PURE__ */ new Set([c.id]) });
      const ctx = ctxNow();
      ctx.themesOf.set(c.id, [...themesAfter].sort());
      const moves = [{ kind: "code", id: c.id, pos: storedPos("code", c.id, final, ctx) }];
      for (const [id, p] of st.codes) moves.push(nudge(id, p, ctx));
      for (const tid of r.untie) {
        const p = renderer.strings.get(`${tid}|${c.id}`);
        if (p) {
          snap(fxLayer, p.getAttribute("d"), safeColor(model.themeById.get(tid)?.color), reduced());
          p.style.opacity = "0";
        }
        const cp = disp(`c:${c.id}`);
        if (cp) sparks(fxLayer, cp.x, cp.y, safeColor(model.themeById.get(tid)?.color), reduced(), 5);
      }
      pins.set(`c:${c.id}`, final);
      for (const [id, p] of st.codes) pins.set(`c:${id}`, p);
      const changed = !!r.tie || r.untie.length > 0;
      const label = changed ? r.label : `Move ${q2(c.name)}`;
      const res = commit(
        { ties: r.tie ? [{ themeId: r.tie, codeId: c.id }] : [], unties: r.untie.map((t) => ({ themeId: t, codeId: c.id })), moves, label },
        { toastText: changed ? doneText(r, c) : null, freezeThemes: [...c.themeIds, ...r.tie ? [r.tie] : []], skipCodes: /* @__PURE__ */ new Set([c.id, ...st.codes.keys()]) }
      );
      if (res?.rec && r.tie) {
        rebuildNow();
        pop(renderer.inner(`c:${c.id}`), reduced());
        ripple(renderer.inner(`t:${r.tie}`), reduced());
        sparks(fxLayer, final.x, final.y, safeColor(model.themeById.get(r.tie)?.color), reduced());
      }
    }
    const doneText = (r, c) => {
      if (r.outcome === "move") return `Moved ${q2(c.name)} to ${q2(nameOf(r.tie))}`;
      if (r.outcome === "add") return `Added ${q2(c.name)} to ${q2(nameOf(r.tie))}`;
      return r.label;
    };
    function dropTheme(d) {
      const t = model.themeById.get(d.id);
      if (!t) {
        toast(toasts, "That theme was just removed by a teammate.");
        return;
      }
      const r = themeDrop({ theme: t, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), family: d.family, nestOn: d.nestOn, nameOf });
      if (r.outcome === "refused") {
        shake(renderer.inner(`t:${t.id}`), reduced());
        toast(toasts, r.label);
        return;
      }
      let parentAfter = t.parentId;
      if (r.nest) parentAfter = r.nest;
      let final = d.at;
      if (r.nest) {
        const pl = lay.themes.get(r.nest), P = model.themeById.get(r.nest);
        const rr = bubbleRadius(t.name, t.codeIds.length, P.depth + 1);
        let dx2 = d.at.x - pl.x, dy2 = d.at.y - pl.y;
        const dd = Math.sqrt(dx2 * dx2 + dy2 * dy2);
        if (dd < 1) {
          dx2 = 0;
          dy2 = 1;
        } else {
          dx2 /= dd;
          dy2 /= dd;
        }
        const gap = P.r + rr + RULES.branchRest;
        final = { x: pl.x + dx2 * gap, y: pl.y + dy2 * gap };
      }
      const from = lay.themes.get(t.id);
      const dx = final.x - from.x, dy = final.y - from.y;
      const themes = new Map(lay.themes);
      for (const id of d.family) {
        const p = lay.themes.get(id);
        if (p) themes.set(id, { x: p.x + dx, y: p.y + dy });
      }
      const codes = new Map(lay.codes);
      for (const c of model.codes) {
        if (!c.onMap || !c.themeIds.length) continue;
        const inFam = c.themeIds.filter((x3) => d.family.has(x3)).length;
        if (!inFam) continue;
        const p = lay.codes.get(c.id);
        const k = inFam / c.themeIds.length;
        codes.set(c.id, { x: p.x + dx * k, y: p.y + dy * k });
      }
      const st = settle(model, { themes, codes }, { movedThemes: d.family });
      for (const [id, p] of st.themes) themes.set(id, p);
      const finalPos = themes.get(t.id);
      const ctx = ctxNow(themes);
      ctx.parentOf.set(t.id, parentAfter);
      const moves = [{ kind: "theme", id: t.id, pos: storedPos("theme", t.id, finalPos, ctx) }];
      for (const [id, p] of st.codes) moves.push(nudge(id, p, ctx));
      const parents = r.nest ? [{ themeId: t.id, parentId: parentAfter }] : [];
      for (const id of d.family) {
        const p = themes.get(id);
        if (p) pins.set(`t:${id}`, p);
      }
      const label = r.nest ? `Make ${q2(t.name)} a subtheme of ${q2(nameOf(r.nest))}` : r.unnest ? `Move ${q2(t.name)} to the top level` : `Move ${q2(t.name)}`;
      const res = commit({ moves, parents, label }, {
        toastText: r.nest || r.unnest ? label.replace(/^Make/, "Made").replace(/^Move/, "Moved") : null,
        freezeThemes: [...d.family, ...t.parentId ? [t.parentId] : [], ...r.nest ? [r.nest] : []],
        skipCodes: new Set(st.codes.keys())
      });
      if (res?.rec && r.nest) {
        rebuildNow();
        pop(renderer.inner(`t:${t.id}`), reduced());
        ripple(renderer.inner(`t:${r.nest}`), reduced());
      }
    }
    function dropGroup(d) {
      const store = session()?.engine.store;
      const live2 = [], changed = [];
      for (const m of d.members) {
        const item = m.kind === "theme" ? model.themeById.get(m.id) : model.codeById.get(m.id);
        if (!item || !renderer.nodes.has(m.key)) {
          changed.push(m);
          continue;
        }
        const posH = store?.field(`${m.kind}:${m.id}`, "pos")?.h || null;
        if (posH !== m.posH || m.kind === "theme" && (item.parentId || null) !== m.parent || item.frame !== m.frame) {
          changed.push(m);
          continue;
        }
        live2.push(m);
      }
      if (changed.length) toast(toasts, `${changed.length === 1 ? "One thing was" : `${changed.length} things were`} changed by a teammate meanwhile, so ${changed.length === 1 ? "it stays" : "they stay"} where they put ${changed.length === 1 ? "it" : "them"}.`);
      if (!live2.length) return;
      const codesM = live2.filter((m) => m.kind === "code").map((m) => model.codeById.get(m.id));
      const themeCount = live2.length - codesM.length;
      if (!d.keyboard && d.client && isOverDock(d.client)) {
        if (themeCount || codesM.some((c) => c.themeIds.length)) {
          toast(toasts, "Only codes that aren’t in a theme can go back to the list: take them out of their themes first.");
          return;
        }
        takeOffMapMany(codesM.map((c) => c.id));
        return;
      }
      const meant = d.result?.tie;
      if (meant && !model.themeById.has(meant)) {
        toast(toasts, "That theme was just removed by a teammate, so the codes weren’t added to it.");
        return;
      }
      const delta = { x: d.at.x - d.from.x, y: d.at.y - d.from.y };
      const r = groupDrop({ codes: codesM, themeCount, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), exclude: carriedThemes(d), move: d.mods.alt, nameOf });
      const g = groupPlaces(model, lay, live2.map((m) => ({ key: m.key, from: m.from })), delta);
      const tie = r.tie;
      const themesOf = new Map(model.codes.map((c) => [c.id, c.themeIds]));
      if (tie) for (const c of codesM) {
        const after = new Set(c.themeIds);
        for (const u of r.unties) if (u.codeId === c.id) after.delete(u.themeId);
        after.add(tie);
        themesOf.set(c.id, [...after].sort());
      }
      if (tie && codesM.length) {
        const tp = g.themes.get(tie), T = model.themeById.get(tie);
        let cx = 0, cy = 0;
        for (const c of codesM) {
          const p = g.codes.get(c.id);
          cx += p.x;
          cy += p.y;
        }
        cx /= codesM.length;
        cy /= codesM.length;
        let ux = cx - tp.x, uy = cy - tp.y;
        const ud = Math.hypot(ux, uy);
        if (ud < 1) {
          ux = 0;
          uy = 1;
        } else {
          ux /= ud;
          uy /= ud;
        }
        const clear = () => codesM.every((c) => !circleRectPush(tp, T.r, g.codes.get(c.id), c.w, c.h, 24));
        for (let i2 = 0; i2 < 80 && !clear(); i2++) for (const c of codesM) {
          const p = g.codes.get(c.id);
          g.codes.set(c.id, { x: p.x + ux * 12, y: p.y + uy * 12 });
        }
      }
      const nudges = /* @__PURE__ */ new Map();
      const carried = new Set(model.codes.filter((c) => c.themeIds.length && c.themeIds.every((t) => g.moved.has(t))).map((c) => c.id));
      const fixed = /* @__PURE__ */ new Set([...g.selectedCodes, ...carried]);
      for (const top of g.tops) {
        const fam = new Set(familyOf(model, top));
        const st = settle(model, { themes: g.themes, codes: g.codes }, { movedThemes: fam, fixedCodes: fixed, near: 220 });
        const np = st.themes.get(top);
        if (np) {
          const old = g.themes.get(top), v = { x: np.x - old.x, y: np.y - old.y };
          for (const fid of fam) {
            const q22 = g.themes.get(fid);
            if (q22) g.themes.set(fid, { x: q22.x + v.x, y: q22.y + v.y });
          }
          for (const c of model.codes) {
            if (!g.codes.has(c.id) || !c.themeIds.some((t) => fam.has(t))) continue;
            if (g.selectedCodes.has(c.id)) {
              const ts = themesOf.get(c.id) || [];
              if (ts.length && ts.every((t) => fam.has(t))) {
                const q22 = g.codes.get(c.id);
                g.codes.set(c.id, { x: q22.x + v.x, y: q22.y + v.y });
              }
            } else g.codes.set(c.id, frameImplied(c, lay, g.themes));
          }
        }
        for (const [id, q22] of st.codes) {
          nudges.set(id, q22);
          g.codes.set(id, q22);
        }
      }
      if (!g.tops.length) {
        const st = settle(model, { themes: g.themes, codes: g.codes }, { fixedCodes: fixed, near: 220 });
        for (const [id, q22] of st.codes) {
          nudges.set(id, q22);
          g.codes.set(id, q22);
        }
      }
      for (const c of codesM) {
        let p = g.codes.get(c.id);
        for (const t of model.themes) {
          if ((themesOf.get(c.id) || []).includes(t.id)) continue;
          const tp = g.themes.get(t.id);
          if (tp && dist(tp, p) < t.r + Math.min(c.w, c.h) / 2 + 6) p = restOutside(tp, t.r, p, c.w, c.h);
        }
        g.codes.set(c.id, p);
      }
      const ctx = { themePos: g.themes, parentOf: new Map(model.themes.map((t) => [t.id, t.parentId])), themesOf };
      const moves = [];
      for (const id of g.tops) {
        moves.push({ kind: "theme", id, pos: storedPos("theme", id, g.themes.get(id), ctx) });
        pins.set(`t:${id}`, g.themes.get(id));
      }
      for (const c of codesM) {
        const want = g.codes.get(c.id);
        pins.set(`c:${c.id}`, want);
        const same3 = (themesOf.get(c.id) || []).join() === c.themeIds.slice().sort().join();
        if (same3 && c.themeIds.length) {
          const implied = frameImplied(c, lay, g.themes);
          if (implied && Math.abs(implied.x - want.x) < 0.5 && Math.abs(implied.y - want.y) < 0.5) continue;
        }
        moves.push({ kind: "code", id: c.id, pos: storedPos("code", c.id, want, ctx) });
      }
      for (const [id, q22] of nudges) if (!g.selectedCodes.has(id)) {
        moves.push(nudge(id, q22, ctx));
        pins.set(`c:${id}`, q22);
      }
      const ties = tie ? r.adds.map((codeId) => ({ themeId: tie, codeId })) : [];
      const label = tie || r.unties.length ? r.label.replace(/ \(Alt: move\)$/, "") : `Move ${describeSel({ codes: codesM.map((c) => c.id), themes: g.tops })}`;
      const res = commit({ moves, ties, unties: r.unties, label }, {
        toastText: tie ? label.replace(/^Add/, "Added").replace(/^Move/, "Moved") : null,
        // A big move can change where automatically placed codes anywhere would go: fix them all in place first.
        freezeThemes: model.themes.map((t) => t.id),
        skipCodes: /* @__PURE__ */ new Set([...g.selectedCodes, ...nudges.keys()])
      });
      if (res?.rec && tie) {
        rebuildNow();
        ripple(renderer.inner(`t:${tie}`), reduced());
        for (const c of codesM) pop(renderer.inner(`c:${c.id}`), reduced());
      }
    }
    function startNewTheme({ at = null, codes = [], parentId = null, dropAt = null } = {}) {
      if (readOnly()) {
        toast(toasts, "This tab is read-only.");
        return;
      }
      pending?.cancel();
      codes = codes.filter((cid) => model.codeById.get(cid)?.onMap && (disp(`c:${cid}`) || lay.codes.get(cid)));
      const id = uuid();
      const color2 = parentId ? safeColor(model.themeById.get(parentId)?.color, null) || nextThemeColor(state2.get("themes.themes") || []) : nextThemeColor(state2.get("themes.themes") || []);
      let p = at;
      const codePos = new Map(codes.map((cid) => [cid, dropAt?.id === cid ? dropAt.p : disp(`c:${cid}`) || lay.codes.get(cid)]));
      if (!p && codes.length) {
        let x3 = 0, y = 0;
        for (const q22 of codePos.values()) {
          x3 += q22.x;
          y += q22.y;
        }
        p = { x: x3 / codes.length, y: y / codes.length - 90 };
      }
      const others = () => model.themes.map((t) => ({ p: lay.themes.get(t.id), r: t.r })).filter((o) => o.p);
      const aroundOf = (rr) => parentId && lay.themes.get(parentId) ? { p: lay.themes.get(parentId), dist: model.themeById.get(parentId).r + rr + RULES.branchRest } : null;
      const depthOf = () => parentId ? model.themeById.get(parentId).depth + 1 : 0;
      if (!p && parentId) {
        const pp = lay.themes.get(parentId);
        p = { x: pp.x, y: pp.y + 1 };
      }
      if (!p) p = centreWorld();
      const r = bubbleRadius("", codes.length, depthOf());
      p = clearSpot(p, r, others(), { around: aroundOf(r) });
      if (dropAt) pins.set(`c:${dropAt.id}`, dropAt.p);
      const node = document.createElement("div");
      node.className = "tm-node tm-provisional";
      node.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
      node.innerHTML = `<div class="tm-bubble" style="--c:${color2};width:${2 * r}px;height:${2 * r}px;margin:${-r}px 0 0 ${-r}px"><div class="tm-bubble-gloss"></div></div>`;
      layer.appendChild(node);
      pop(node.firstElementChild, reduced(), true);
      const field = document.createElement("div");
      field.className = "tm-name-field tm-ui";
      field.innerHTML = `<input type="text" maxlength="200" placeholder="Name this theme" aria-label="Name for the new theme" /><span>Enter to make it · Esc to cancel</span>`;
      stage.appendChild(field);
      const input = field.querySelector("input");
      const release = hold();
      let finished = false;
      const finish = (save) => {
        if (finished) return;
        finished = true;
        const name = input.value.trim();
        field.remove();
        release();
        pending = null;
        if (dropAt) pins.delete(`c:${dropAt.id}`);
        if (!save || !name) {
          vanish(node, reduced());
          loop.wake();
          return;
        }
        node.remove();
        freshen();
        const live2 = codes.filter((cid) => model.codeById.has(cid));
        if (live2.length < codes.length) toast(toasts, "A teammate has just removed one of its codes, so that one wasn’t added.");
        if (parentId && !model.themeById.has(parentId)) parentId = null;
        const rr = bubbleRadius(name, live2.length, depthOf());
        const at2 = clearSpot(p, rr, others(), { around: aroundOf(rr) });
        const creates = [{ id, name, color: color2, parentId }];
        const themePos = new Map(lay.themes);
        themePos.set(id, at2);
        const parentOf = new Map(model.themes.map((t) => [t.id, t.parentId]));
        parentOf.set(id, parentId);
        const themesOf = new Map(model.codes.map((c) => [c.id, c.themeIds]));
        for (const cid of live2) themesOf.set(cid, [...model.codeById.get(cid)?.themeIds || [], id].sort());
        const ctx = { themePos, parentOf, themesOf };
        const moves = [{ kind: "theme", id, pos: storedPos("theme", id, at2, ctx) }];
        for (const cid of live2) {
          const c = model.codeById.get(cid);
          const cp = outsideBubbles(codePos.get(cid), c);
          const placed = dist(cp, at2) < rr + 30 ? restOutside(at2, rr, cp, c.w, c.h) : cp;
          moves.push({ kind: "code", id: cid, pos: storedPos("code", cid, placed, ctx) });
          pins.set(`c:${cid}`, placed);
        }
        spawn.set(`t:${id}`, p);
        const res = commit(
          { creates, ties: live2.map((cid) => ({ themeId: id, codeId: cid })), moves, label: `Create theme ${q2(name)}` },
          { toastText: `Made the theme ${q2(name)}`, freezeThemes: parentId ? [parentId] : [], skipCodes: new Set(live2) }
        );
        if (!res?.rec) vanish(node, reduced());
        else rebuildNow();
        (renderer.inner(`t:${id}`) || stage).focus({ preventScroll: true });
      };
      pending = {
        cancel: () => finish(false),
        place() {
          const s = toScreen(cam, p.x, p.y);
          field.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y + r * cam.k + 12)}px)`;
        }
      };
      pending.place();
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => setTimeout(() => {
        if (document.hasFocus()) finish(!!input.value.trim());
      }, 0));
      setTimeout(() => input.focus(), 0);
      loop.wake();
    }
    function renameInPlace(themeId) {
      const t = model?.themeById.get(themeId);
      if (!t || readOnly()) return;
      const p = disp(`t:${themeId}`) || lay.themes.get(themeId);
      const field = document.createElement("div");
      field.className = "tm-name-field tm-ui";
      field.innerHTML = '<input type="text" maxlength="200" aria-label="Theme name" /><span>Enter to save · Esc to cancel</span>';
      stage.appendChild(field);
      const input = field.querySelector("input");
      input.value = t.name;
      const s = toScreen(cam, p.x, p.y);
      field.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y - 18)}px)`;
      const release = hold();
      let done2 = false;
      const finish = (save) => {
        if (done2) return;
        done2 = true;
        field.remove();
        release();
        const v = input.value.trim();
        if (save && v && v !== t.name) session()?.ops.updateTheme(themeId, { name: v });
        (renderer.inner(`t:${themeId}`) || stage).focus({ preventScroll: true });
      };
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener("blur", () => setTimeout(() => {
        if (document.hasFocus()) finish(true);
      }, 0));
      setTimeout(() => {
        input.focus();
        input.select();
      }, 0);
    }
    function placeNear(themeId, c, taken) {
      const tp = lay.themes.get(themeId), t = model.themeById.get(themeId);
      const cur = disp(`c:${c.id}`) || (c.onMap ? lay.codes.get(c.id) : null);
      let a = cur && c.onMap ? Math.atan2(cur.y - tp.y, cur.x - tp.x) : 0.5;
      for (let ring = 0; ring < 8; ring++) {
        for (let k = 0; k < 26; k++) {
          const ang = a + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.24;
          const toward = { x: tp.x + Math.cos(ang), y: tp.y + Math.sin(ang) };
          let p = restOutside(tp, t.r, toward, c.w, c.h);
          if (ring) p = { x: p.x + Math.cos(ang) * ring * 40, y: p.y + Math.sin(ang) * ring * 40 };
          if (!taken.some(([q22, o]) => rectPush(q22, o.w, o.h, p, c.w, c.h, 6))) return p;
        }
      }
      return restOutside(tp, t.r, { x: tp.x + Math.cos(a), y: tp.y + Math.sin(a) }, c.w, c.h);
    }
    function tieCodes(themeId, codeIds, { move = false } = {}) {
      if (readOnly()) return;
      freshen();
      const t = model.themeById.get(themeId);
      const list3 = codeIds.map((id) => model.codeById.get(id)).filter(Boolean);
      if (!t || !list3.length) return;
      const ctx = ctxNow();
      const codes = new Map(lay.codes);
      const ties = [], unties = [];
      const batch = new Set(list3.map((c) => c.id));
      const taken = model.codes.filter((o) => o.onMap && !batch.has(o.id) && lay.codes.get(o.id)).map((o) => [lay.codes.get(o.id), o]);
      const changing = [];
      for (const c of list3) {
        const after = new Set(c.themeIds);
        if (move) {
          for (const x3 of c.themeIds) if (x3 !== themeId) {
            unties.push({ themeId: x3, codeId: c.id });
            after.delete(x3);
          }
        }
        if (!c.themeIds.includes(themeId)) {
          ties.push({ themeId, codeId: c.id });
          after.add(themeId);
        }
        ctx.themesOf.set(c.id, [...after].sort());
        if (after.size === c.themeIds.length && c.themeIds.every((x3) => after.has(x3))) {
          if (lay.codes.get(c.id)) taken.push([lay.codes.get(c.id), c]);
          continue;
        }
        changing.push(c);
        const p = outsideBubbles(placeNear(themeId, c, taken), c, themeId);
        codes.set(c.id, p);
        taken.push([p, c]);
      }
      if (!ties.length && !unties.length) {
        toast(toasts, `Already in ${q2(t.name)}`);
        return;
      }
      const fixed = new Set(changing.map((c) => c.id));
      const st = settle(model, { themes: lay.themes, codes }, { fixedCodes: fixed });
      for (const [id, p] of st.codes) codes.set(id, p);
      const moves = [...[...fixed].map((id) => ({ kind: "code", id, pos: storedPos("code", id, codes.get(id), ctx) })), ...[...st.codes.keys()].map((id) => nudge(id, codes.get(id), ctx))];
      for (const id of fixed) if (!model.codeById.get(id).onMap) spawn.set(`c:${id}`, lay.themes.get(themeId));
      const names = list3.length === 1 ? q2(list3[0].name) : `${list3.length} codes`;
      const label = `${move ? "Move" : "Add"} ${names} ${move ? "to" : "to"} ${q2(t.name)}`;
      const res = commit({ ties, unties, moves, label }, { toastText: label.replace(/^Move/, "Moved").replace(/^Add/, "Added"), freezeThemes: [themeId, ...list3.flatMap((c) => c.themeIds)], skipCodes: new Set(moves.map((m) => m.id)) });
      if (res?.rec) {
        rebuildNow();
        ripple(renderer.inner(`t:${themeId}`), reduced());
        for (const c of changing) pop(renderer.inner(`c:${c.id}`), reduced());
      }
    }
    function untieCode(themeId, codeId) {
      if (readOnly()) return;
      freshen();
      const c = model.codeById.get(codeId), t = model.themeById.get(themeId);
      if (!c || !t || !c.themeIds.includes(themeId)) return;
      const ctx = ctxNow();
      const after = c.themeIds.filter((x3) => x3 !== themeId);
      ctx.themesOf.set(codeId, after);
      let p = disp(`c:${codeId}`) || lay.codes.get(codeId);
      if (!after.length) p = { x: p.x + 60, y: p.y + 40 };
      const sp = renderer.strings.get(`${themeId}|${codeId}`);
      if (sp) snap(fxLayer, sp.getAttribute("d"), safeColor(t.color), reduced());
      pins.set(`c:${codeId}`, p);
      commit(
        { unties: [{ themeId, codeId }], moves: [{ kind: "code", id: codeId, pos: storedPos("code", codeId, p, ctx) }], label: `Take ${q2(c.name)} out of ${q2(t.name)}` },
        { toastText: `Took ${q2(c.name)} out of ${q2(t.name)}`, freezeThemes: c.themeIds, skipCodes: /* @__PURE__ */ new Set([codeId]) }
      );
    }
    function untieAll(codeId) {
      freshen();
      const c = model.codeById.get(codeId);
      if (!c || readOnly() || !c.themeIds.length) return;
      const ctx = ctxNow();
      ctx.themesOf.set(codeId, []);
      const p = disp(`c:${codeId}`) || lay.codes.get(codeId);
      pins.set(`c:${codeId}`, p);
      for (const tid of c.themeIds) {
        const sp = renderer.strings.get(`${tid}|${codeId}`);
        if (sp) snap(fxLayer, sp.getAttribute("d"), safeColor(model.themeById.get(tid)?.color), reduced());
      }
      commit(
        { unties: c.themeIds.map((themeId) => ({ themeId, codeId })), moves: [{ kind: "code", id: codeId, pos: storedPos("code", codeId, p, ctx) }], label: `Take ${q2(c.name)} out of all its themes` },
        { toastText: `Took ${q2(c.name)} out of all its themes`, freezeThemes: c.themeIds, skipCodes: /* @__PURE__ */ new Set([codeId]) }
      );
    }
    function takeOffMap(codeId) {
      freshen();
      const c = model.codeById.get(codeId);
      if (!c || readOnly()) return;
      if (c.themeIds.length) {
        toast(toasts, `${q2(c.name)} is in a theme. Take it out of its themes first.`);
        return;
      }
      commit({ moves: [{ kind: "code", id: codeId, pos: null }], label: `Take ${q2(c.name)} off the map` }, { announceText: `${c.name} taken off the map` });
    }
    function setParent(themeId, parentId) {
      freshen();
      const t = model.themeById.get(themeId);
      if (!t || readOnly() || (t.parentId || null) === (parentId || null)) return false;
      if (parentId && !model.themeById.has(parentId)) {
        toast(toasts, "That theme was just removed by a teammate.");
        return false;
      }
      if (parentId && familyOf(model, themeId).includes(parentId)) {
        toast(toasts, "A theme can’t go inside its own subtheme.");
        return false;
      }
      const ctx = ctxNow();
      ctx.parentOf.set(themeId, parentId || null);
      let p = lay.themes.get(themeId);
      if (parentId) {
        const pl = lay.themes.get(parentId), P = model.themeById.get(parentId);
        const fam = new Set(familyOf(model, themeId));
        const others = model.themes.filter((x3) => !fam.has(x3.id)).map((x3) => ({ p: lay.themes.get(x3.id), r: x3.r })).filter((o) => o.p);
        const rr = bubbleRadius(t.name, t.codeIds.length, P.depth + 1);
        p = clearSpot(p && dist(p, pl) > 1 ? p : { x: pl.x, y: pl.y + 1 }, rr, others, { around: { p: pl, dist: P.r + rr + RULES.branchRest } });
      }
      const label = parentId ? `Make ${q2(t.name)} a subtheme of ${q2(nameOf(parentId))}` : `Move ${q2(t.name)} to the top level`;
      const res = commit(
        { parents: [{ themeId, parentId: parentId || null }], moves: [{ kind: "theme", id: themeId, pos: storedPos("theme", themeId, p, ctx) }], label },
        { toastText: label.replace(/^Make/, "Made").replace(/^Move/, "Moved"), freezeThemes: [themeId, ...parentId ? [parentId] : [], ...t.parentId ? [t.parentId] : []] }
      );
      return !!res?.rec && !res.dropped.length;
    }
    async function deleteThemeAsk(themeId) {
      freshen();
      const t = model.themeById.get(themeId);
      if (!t || readOnly()) return;
      const family = familyOf(model, themeId);
      let withSubthemes = false;
      if (family.length > 1) {
        const n = family.length - 1;
        const up = t.parentId ? `move ${n === 1 ? "it" : "them"} up into ${q2(nameOf(t.parentId))}` : `keep ${n === 1 ? "it as a theme" : "them as themes"} of ${n === 1 ? "its" : "their"} own`;
        withSubthemes = confirm(`${q2(t.name)} has ${n === 1 ? "a subtheme" : `${n} subthemes`}. Delete ${n === 1 ? "it" : "them"} too?

OK: delete ${n === 1 ? "it" : "them"} too. Cancel: ${up}.`);
      }
      let moves = null;
      if (!withSubthemes && t.childIds.length) {
        const ctx = ctxNow();
        for (const c of t.childIds) ctx.parentOf.set(c, t.parentId || null);
        moves = t.childIds.filter((c) => lay.themes.get(c)).map((c) => ({ kind: "theme", id: c, pos: storedPos("theme", c, lay.themes.get(c), ctx) }));
      }
      const r = session()?.ops.deleteTheme(themeId, { withSubthemes, moves });
      if (r) {
        const label = `Deleted ${q2(t.name)}${withSubthemes ? " and its subthemes" : ""}`;
        toast(toasts, label, { action: "Undo", onAction: () => undoIfLatest(r) });
        say(label);
      }
    }
    const themeChoices = (exclude = /* @__PURE__ */ new Set()) => model.themesByDepth.slice().sort((a, b) => pathName(model, a.id).localeCompare(pathName(model, b.id))).filter((t) => !exclude.has(t.id)).map((t) => ({ id: t.id, name: t.name, path: pathName(model, t.id), color: t.color, depth: t.depth }));
    async function pickAndTie(codeIds, { move = false, x: x3, y }) {
      const list3 = codeIds.map((id2) => model.codeById.get(id2)).filter(Boolean);
      if (!list3.length || readOnly()) return;
      const exclude = move ? /* @__PURE__ */ new Set() : new Set(list3.length === 1 ? list3[0].themeIds : []);
      const id = await pickTheme({ title: move ? `Move ${list3.length === 1 ? q2(list3[0].name) : `${list3.length} codes`} to…` : `Add ${list3.length === 1 ? q2(list3[0].name) : `${list3.length} codes`} to…`, themes: themeChoices(exclude), x: x3, y, hold });
      if (id) tieCodes(id, codeIds, { move });
    }
    async function pickParent(themeId, { x: x3, y }) {
      if (readOnly()) return;
      const fam = new Set(familyOf(model, themeId));
      const id = await pickTheme({ title: `Make ${q2(nameOf(themeId))} a subtheme of…`, themes: themeChoices(fam), x: x3, y, hold, allowNone: model.themeById.get(themeId)?.parentId ? "Top level (not a subtheme)" : null });
      if (id === null) return;
      setParent(themeId, id || null);
    }
    function menuFor(hit, x3, y) {
      const ro = readOnly();
      if (hit.kind === "chip") {
        const c = model.codeById.get(hit.id);
        if (!c) return;
        const items = [{ label: "Inspect", run: () => inspector.show("code", c.id) }];
        if (!ro) {
          items.push({ sep: true }, { label: "Add to theme…", run: () => pickAndTie([c.id], { x: x3, y }) });
          if (c.themeIds.length) items.push({ label: "Move to theme…", run: () => pickAndTie([c.id], { move: true, x: x3, y }) });
          for (const tid of c.themeIds) items.push({ label: `Remove from ${q2(nameOf(tid))}`, run: () => untieCode(tid, c.id) });
          if (c.themeIds.length > 1) items.push({ label: "Remove from all themes", run: () => untieAll(c.id) });
          if (!c.themeIds.length) items.push({ label: "Take off the map", run: () => takeOffMap(c.id) });
        }
        openMenu(items, x3, y, { returnFocus: renderer.inner(`c:${c.id}`) });
      } else if (hit.kind === "string") {
        const c = model.codeById.get(hit.codeId), t = model.themeById.get(hit.themeId);
        if (!c || !t || !c.themeIds.includes(t.id)) return;
        const items = [];
        if (!ro) items.push({ label: `Remove ${q2(c.name)} from ${q2(t.name)}`, danger: true, run: () => untieCode(t.id, c.id) }, { sep: true });
        items.push({ label: `Inspect ${q2(c.name)}`, run: () => inspector.show("code", c.id) }, { label: `Inspect ${q2(t.name)}`, run: () => inspector.show("theme", t.id) });
        openMenu(items, x3, y, { returnFocus: renderer.inner(`c:${c.id}`) });
      } else if (hit.kind === "bubble") {
        const t = model.themeById.get(hit.id);
        if (!t) return;
        const items = [{ label: "Inspect", run: () => inspector.show("theme", t.id) }];
        if (collapsed.has(t.id)) items.push({ label: "Expand", run: () => setCollapsed([t.id], false) });
        else if (t.codeIds.length || t.childIds.length) items.push({ label: "Collapse", run: () => setCollapsed([t.id], true) });
        if (!ro) {
          items.push(
            { sep: true },
            { label: "Rename", run: () => renameInPlace(t.id) },
            { label: "Add subtheme", run: () => startNewTheme({ parentId: t.id }) },
            { label: "Make subtheme of…", run: () => pickParent(t.id, { x: x3, y }) }
          );
          if (t.parentId) items.push({ label: "Move to top level", run: () => setParent(t.id, null) });
          items.push({ sep: true }, { label: "Delete theme", danger: true, run: () => deleteThemeAsk(t.id) });
        }
        openMenu(items, x3, y, { returnFocus: renderer.inner(`t:${t.id}`) });
      } else {
        const local = { x: x3 - stage.getBoundingClientRect().left, y: y - stage.getBoundingClientRect().top };
        const items = [];
        if (!ro) items.push({ label: "New theme here", run: () => startNewTheme({ at: toWorld(cam, local.x, local.y) }) }, { label: "Arrange the map", run: arrange });
        items.push({ label: "Fit the whole map", run: () => fitAll() });
        if (model.themes.some((t) => !t.parentId && !collapsed.has(t.id) && (t.codeIds.length || t.childIds.length))) items.push({ label: "Collapse all themes", run: () => collapseAll(true) });
        if (collapsed.size) items.push({ label: "Expand all themes", run: () => collapseAll(false) });
        openMenu(items, x3, y, { returnFocus: stage });
      }
    }
    const isOverDock = (client) => {
      const r = dockEl.getBoundingClientRect();
      return client.x >= r.left && client.x <= r.right && client.y >= r.top && client.y <= r.bottom;
    };
    const isOverStage = (client) => {
      const r = stage.getBoundingClientRect();
      return client.x >= r.left && client.x <= r.right && client.y >= r.top && client.y <= r.bottom;
    };
    function dockDrag(ids2, startEvent) {
      if (readOnly()) {
        toast(toasts, "This tab is read-only.");
        return;
      }
      const list3 = ids2.map((id) => model?.codeById.get(id)).filter(Boolean);
      if (!list3.length) return;
      const ghostEl = document.createElement("div");
      ghostEl.className = "tm-dock-ghost";
      ghostEl.innerHTML = list3.slice(0, 3).map((c) => `<div class="tm-chip" style="width:${c.w}px;height:${c.h}px"><span class="tm-chip-dot" style="background:${safeColor(c.color)}"></span><span class="tm-chip-name">${escapeHtml(c.name)}</span></div>`).join("") + (list3.length > 3 ? `<div class="tm-dock-more">+${list3.length - 3}</div>` : "");
      document.body.appendChild(ghostEl);
      const release = hold();
      document.body.classList.add("tm-gesture");
      dockDragging = true;
      document.getElementById("context-menu")?.classList.add("hidden");
      const noMenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
      };
      document.addEventListener("contextmenu", noMenu, true);
      let hover = null;
      const pid = startEvent?.pointerId;
      const mine = (e) => pid == null || e?.pointerId == null || e.pointerId === pid;
      const move = (e) => {
        if (!mine(e)) return;
        ghostEl.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
        const over = isOverStage({ x: e.clientX, y: e.clientY });
        ghostEl.classList.toggle("tm-over-map", over);
        if (!over || !model) {
          labelEl.classList.add("hidden");
          hover = null;
          for (const n of renderer.nodes.values()) n.el.classList.remove("tm-target");
          return;
        }
        const r = stage.getBoundingClientRect();
        const local = { x: e.clientX - r.left, y: e.clientY - r.top };
        const w = toWorld(cam, local.x, local.y);
        hover = themeUnder(themesDisplay(), w);
        for (const t of model.themes) renderer.nodes.get(`t:${t.id}`)?.el.classList.toggle("tm-target", t.id === hover?.id);
        let text;
        if (hover) text = list3.every((c) => c.themeIds.includes(hover.id)) ? `Already in ${q2(nameOf(hover.id))}` : `Add to ${q2(nameOf(hover.id))}`;
        else text = list3.some((c) => !c.onMap) ? "Put on the map" : "Already on the map";
        labelEl.textContent = text;
        labelEl.classList.remove("hidden", "tm-label-warn");
        labelEl.style.transform = `translate(${Math.round(local.x + 16)}px, ${Math.round(local.y + 20)}px)`;
      };
      let ended = false;
      const up = (e) => {
        if (ended || e && !mine(e)) return;
        ended = true;
        document.removeEventListener("pointermove", move, true);
        document.removeEventListener("pointerup", up, true);
        document.removeEventListener("pointercancel", cancel, true);
        document.removeEventListener("keydown", esc2, true);
        window.removeEventListener("blur", cancel);
        document.removeEventListener("visibilitychange", cancel);
        document.removeEventListener("contextmenu", noMenu, true);
        dockDragging = false;
        document.body.classList.remove("tm-gesture");
        ghostEl.remove();
        labelEl.classList.add("hidden");
        for (const n of renderer.nodes.values()) n.el.classList.remove("tm-target");
        try {
          if (!e || !isOverStage({ x: e.clientX, y: e.clientY }) || !model) return;
          const s = session();
          if (s?.waiting) {
            s.refreshNow();
            rebuildNow();
          }
          const r = stage.getBoundingClientRect();
          const w = toWorld(cam, e.clientX - r.left, e.clientY - r.top);
          hover = themeUnder(themesDisplay(), w);
          if (hover) {
            for (const c of list3) spawn.set(`c:${c.id}`, w);
            tieCodes(hover.id, list3.map((c) => c.id));
            return;
          }
          const off = list3.filter((c) => !c.onMap);
          if (!off.length) {
            flyToCode(list3[0].id);
            return;
          }
          const codes = new Map(lay.codes);
          const ctx = ctxNow();
          const moves = [];
          off.forEach((c, i2) => {
            const p = outsideBubbles({ x: w.x + i2 % 2 * (c.w + 14) - (off.length > 1 ? c.w / 2 : 0), y: w.y + Math.floor(i2 / 2) * (CHIP_H + 12) }, c);
            codes.set(c.id, p);
            spawn.set(`c:${c.id}`, w);
          });
          const st = settle(model, { themes: lay.themes, codes }, { fixedCodes: new Set(off.map((c) => c.id)) });
          for (const c of off) moves.push({ kind: "code", id: c.id, pos: storedPos("code", c.id, codes.get(c.id), ctx) });
          for (const [id, p] of st.codes) moves.push(nudge(id, p, ctx));
          const res = commit({ moves, label: off.length === 1 ? `Put ${q2(off[0].name)} on the map` : `Put ${off.length} codes on the map` }, { announceText: `${off.length === 1 ? off[0].name : `${off.length} codes`} on the map`, skipCodes: new Set(moves.map((m) => m.id)) });
          dock.clearSelection();
          if (res?.rec && off.length > 1) {
            rebuildNow();
            setSelection(off.map((c) => `c:${c.id}`));
          }
        } finally {
          release();
        }
      };
      const esc2 = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          up(null);
        }
      };
      const cancel = (e) => {
        if (e?.type !== "pointercancel" || mine(e)) up(null);
      };
      document.addEventListener("pointermove", move, true);
      document.addEventListener("pointerup", up, true);
      document.addEventListener("pointercancel", cancel, true);
      document.addEventListener("keydown", esc2, true);
      window.addEventListener("blur", cancel);
      document.addEventListener("visibilitychange", cancel);
      move(startEvent);
    }
    function flyToCode(codeId, { open: open2 = false } = {}) {
      const c = model?.codeById.get(codeId);
      if (!c?.onMap) return;
      const holder = vis?.holder.get(`c:${codeId}`);
      if (holder && open2) {
        setCollapsed([holder], false);
        if (vis?.hidden.has(`c:${codeId}`)) return flyToCode(codeId, { open: true });
      }
      const key = vis?.hidden.has(`c:${codeId}`) ? `t:${vis.holder.get(`c:${codeId}`)}` : `c:${codeId}`;
      const p = disp(key) || lay.codes.get(codeId);
      const { w, h } = viewSize();
      flyTo(centreOn({ ...cam, k: Math.max(cam.k, 0.8) }, p, w, h));
      if (key.startsWith("t:")) say(`${c.name} is inside the collapsed theme ${q2(nameOf(key.slice(2)))}`);
      setTimeout(() => shake(renderer.inner(key), reduced()), reduced() ? 0 : 480);
    }
    const dock = createDock(dockEl, {
      onDragStart: dockDrag,
      onActivate: (id, { keyboard } = {}) => {
        const c = model?.codeById.get(id);
        if (!c) return;
        if (c.onMap) {
          flyToCode(id, { open: !!keyboard });
          if (keyboard) renderer.inner(`c:${id}`)?.focus({ preventScroll: true });
        } else if (keyboard) pickAndTie([id], { x: dockEl.getBoundingClientRect().right, y: 120 });
      },
      onContext: (id, e) => {
        const c = model?.codeById.get(id);
        if (!c) return;
        const items = [];
        if (!readOnly()) items.push({ label: "Add to theme…", run: () => pickAndTie(dock.selected.includes(id) ? dock.selected : [id], { x: e.clientX, y: e.clientY }) });
        if (c.onMap) items.push({ label: "Show on the map", run: () => flyToCode(id, { open: true }) });
        items.push({ label: "Inspect", run: () => inspector.show("code", id) });
        openMenu(items, e.clientX, e.clientY);
      }
    });
    const movedBy = (kind, id) => {
      const s = session();
      const f = s?.engine.store.field(`${kind}:${id}`, "pos");
      if (!f?.u) return null;
      const v = s.view;
      const who = v.canon(f.u);
      if (who === v.canon(s.engine.user)) return null;
      return (state2.get("coders") || []).find((c) => c.id === who)?.name || "a teammate";
    };
    const inspector = createInspector(root.querySelector(".tm-inspector"), {
      state: state2,
      readOnly,
      hold,
      movedBy,
      actions: {
        rename: (kind, id, name) => kind === "theme" ? session()?.ops.updateTheme(id, { name }) : session()?.ops.updateCode(id, { name }),
        describe: (kind, id, description) => kind === "theme" ? session()?.ops.updateTheme(id, { description }) : session()?.ops.updateCode(id, { description }),
        recolour: (kind, id, color2) => kind === "theme" ? session()?.ops.updateTheme(id, { color: color2 }) : session()?.ops.updateCode(id, { color: color2 }),
        setParent: (id, parentId) => setParent(id, parentId),
        untie: (themeId, codeId) => untieCode(themeId, codeId),
        pickTheme: (codeId, anchor) => {
          const r = anchor.getBoundingClientRect();
          pickAndTie([codeId], { x: r.left, y: r.bottom + 4 });
        },
        openPassage: ({ sourceId, segmentId, codeId }) => openPassage(state2, { sourceId, segmentId, codeId }),
        focusItem: (kind, id) => {
          const key = `${kind === "theme" ? "t" : "c"}:${id}`;
          focusLock = key;
          applyFocus();
          if (!(selected.size === 1 && selected.has(key))) {
            selected.clear();
            if (renderer.nodes.has(key)) selected.add(key);
            applySelection();
          }
        },
        closed: () => {
          focusLock = null;
          applyFocus();
          clearSelection({ announce: false });
        },
        focusBack: (was) => {
          const key = was && was.kind !== "group" ? `${was.kind === "theme" ? "t" : "c"}:${was.id}` : null;
          (key && renderer.inner(key) || stage).focus({ preventScroll: true });
        },
        group: () => {
          const { codes, themes } = selection();
          return {
            codes: codes.map((id) => model.codeById.get(id)).filter(Boolean),
            themes: themes.map((id) => model.themeById.get(id)).filter(Boolean),
            loose: codes.filter((id) => !model.codeById.get(id)?.themeIds.length).length,
            tied: codes.filter((id) => model.codeById.get(id)?.themeIds.length).length,
            summary: describeSel({ codes, themes })
          };
        },
        groupAction: (act, anchor) => groupAction(act, anchor),
        isCollapsed: (id) => collapsed.has(id),
        toggleCollapse: (id) => setCollapsed([id], !collapsed.has(id)),
        collapsedCount: () => selection().themes.filter((id) => collapsed.has(id)).length
      }
    });
    function arrange() {
      if (readOnly() || !model) return;
      freshen();
      const fresh = layout(model, { held: false });
      const ctx = { themePos: fresh.themes, parentOf: new Map(model.themes.map((t) => [t.id, t.parentId])), themesOf: new Map(model.codes.map((c) => [c.id, c.themeIds])) };
      const moves = [];
      for (const t of model.themes) moves.push({ kind: "theme", id: t.id, pos: storedPos("theme", t.id, fresh.themes.get(t.id), ctx) });
      for (const c of model.codes) if (c.onMap && !c.loose) moves.push({ kind: "code", id: c.id, pos: storedPos("code", c.id, fresh.codes.get(c.id), ctx) });
      const r = commit({ moves, label: "Arrange the map" }, { toastText: "Arranged the map" });
      if (r?.rec) setTimeout(() => fitAll(), reduced() ? 0 : 120);
    }
    root.querySelector(".tm-toolbar").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-act]");
      if (!b) return;
      const { w, h } = viewSize();
      switch (b.dataset.act) {
        case "new-theme":
          startNewTheme({ at: centreWorld() });
          break;
        case "zoom-in":
          flyTo(zoomAt(cam, 1.25, w / 2, h / 2), 220);
          break;
        case "zoom-out":
          flyTo(zoomAt(cam, 0.8, w / 2, h / 2), 220);
          break;
        case "fit":
          fitAll();
          break;
        case "arrange":
          arrange();
          break;
        case "select":
          setSelectMode(!selectMode);
          break;
        case "image":
          if (model) {
            const a = toWorld(cam, 0, 0), z = toWorld(cam, w, h);
            exportMapImage({ state: state2, model, lay, project: state2.get("project"), toast: (t) => toast(toasts, t), view: { x0: a.x, y0: a.y, x1: z.x, y1: z.y }, folded: vis, returnFocus: b });
          }
          break;
        case "help":
          hintEl.classList.toggle("hidden");
          placeHint();
          break;
        default:
      }
    });
    hintEl.querySelector(".tm-hint-ok").addEventListener("click", () => {
      hintEl.classList.add("hidden");
      storeSet("koali-themagic-hint", "1");
    });
    function maybeHint() {
      if (!storeGet("koali-themagic-hint")) {
        hintEl.classList.remove("hidden");
        placeHint();
      }
    }
    function placeHint() {
      if (hintEl.classList.contains("hidden")) return;
      const tb = root.querySelector(".tm-toolbar");
      hintEl.style.top = `${tb.offsetTop + tb.offsetHeight + 10}px`;
    }
    function updateReadOnly() {
      const ro = readOnly();
      lockEl.classList.toggle("hidden", !ro);
      root.classList.toggle("tm-readonly", ro);
      for (const act of ["new-theme", "arrange"]) root.querySelector(`[data-act="${act}"]`).disabled = ro;
    }
    const keyOfHit = (hit) => hit?.kind === "chip" ? `c:${hit.id}` : hit?.kind === "bubble" ? `t:${hit.id}` : null;
    const nameOfKey = (k) => k.startsWith("t:") ? nameOf(k.slice(2)) : model?.codeById.get(k.slice(2))?.name || "Code";
    const plural9 = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    function selection() {
      const codes = [], themes = [];
      for (const k of selected) (k.startsWith("c:") ? codes : themes).push(k.slice(2));
      return { codes, themes };
    }
    const describeSel = ({ codes, themes }) => [codes.length ? plural9(codes.length, "code", "codes") : "", themes.length ? plural9(themes.length, "theme", "themes") : ""].filter(Boolean).join(", ") || "nothing";
    function applySelection() {
      stage.classList.toggle("tm-multi", selected.size > 1);
      for (const [k, n] of renderer.nodes) {
        const on = selected.has(k);
        n.el.classList.toggle("tm-selected", on);
        if (on) n.inner.setAttribute("aria-describedby", "tm-sel-desc");
        else n.inner.removeAttribute("aria-describedby");
      }
    }
    function syncInspector() {
      const cur = inspector.current;
      if (selected.size >= 2) {
        inspector.showGroup();
        return;
      }
      if (selected.size === 1) {
        const k = [...selected][0], kind = k.startsWith("t:") ? "theme" : "code", id = k.slice(2);
        if (cur?.kind !== kind || cur?.id !== id) inspector.show(kind, id);
        return;
      }
      if (cur) inspector.close();
    }
    function setSelection(keys, { announce: announce2 = null, details = true } = {}) {
      selected.clear();
      for (const k of keys) if (renderer.nodes.has(k)) selected.add(k);
      applySelection();
      if (details || inspector.current) syncInspector();
      if (announce2) say(announce2);
    }
    function toggleSelect(key) {
      if (!renderer.nodes.has(key)) return;
      if (selected.has(key)) selected.delete(key);
      else selected.add(key);
      applySelection();
      syncInspector();
      say(`${nameOfKey(key)} ${selected.has(key) ? "selected" : "deselected"}; ${selected.size} selected`);
    }
    function clearSelection({ announce: announce2 = true } = {}) {
      if (!selected.size) return false;
      selected.clear();
      applySelection();
      syncInspector();
      if (announce2) say("Selection cleared");
      return true;
    }
    const inGroup = (key) => !!key && selected.has(key) && selected.size > 1;
    function lassoStart(start, mods) {
      hoverKey = null;
      applyFocus();
      lasso = { base: new Set(selected), subtract: !!mods.alt, pts: [toWorld(cam, start.x, start.y)], screen: start, edge: null, raf: 0, inside: 0 };
      document.body.classList.add("tm-gesture");
      stage.classList.add("tm-lassoing");
      lassoEl.classList.remove("hidden");
      lassoCount.classList.remove("hidden");
      hintEl.classList.add("hidden");
      drawLasso();
    }
    function lassoAt(local, client) {
      if (!lasso) return;
      lasso.screen = local;
      if (client) lasso.edge = isOverStage(client) ? edgePan(local) : null;
      const w = toWorld(cam, local.x, local.y), last = lasso.pts[lasso.pts.length - 1];
      if (Math.hypot(w.x - last.x, w.y - last.y) * cam.k >= 4) lasso.pts.push(w);
      if (!lasso.raf) lasso.raf = requestAnimationFrame(() => {
        if (lasso) {
          lasso.raf = 0;
          drawLasso();
        }
      });
      if (lasso.edge) loop.wake();
    }
    function drawLasso() {
      const pts = lasso.pts.map((p) => toScreen(cam, p.x, p.y));
      lassoEl.querySelector("path").setAttribute("d", pts.length ? `M${pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" L")} Z` : "");
      const inside = /* @__PURE__ */ new Set();
      for (const [k] of renderer.nodes) {
        const p = disp(k);
        if (p && pointInPolygon(p, lasso.pts)) inside.add(k);
      }
      selected.clear();
      for (const k of lasso.base) if (renderer.nodes.has(k) && !(lasso.subtract && inside.has(k))) selected.add(k);
      if (!lasso.subtract) for (const k of inside) selected.add(k);
      lasso.inside = inside.size;
      applySelection();
      const s2 = lasso.screen;
      lassoCount.textContent = `${lasso.subtract ? "−" : "+"}${inside.size}`;
      lassoCount.style.transform = `translate(${Math.round(s2.x + 14)}px, ${Math.round(s2.y - 30)}px)`;
    }
    function lassoEnd(cancelled) {
      if (!lasso) return;
      if (lasso.raf) cancelAnimationFrame(lasso.raf);
      if (cancelled) {
        selected.clear();
        for (const k of lasso.base) if (renderer.nodes.has(k)) selected.add(k);
        applySelection();
      } else drawLasso();
      lasso = null;
      document.body.classList.remove("tm-gesture");
      stage.classList.remove("tm-lassoing");
      lassoEl.classList.add("hidden");
      lassoCount.classList.add("hidden");
      syncInspector();
      say(cancelled ? "Lasso cancelled" : selected.size ? `Selected ${describeSel(selection())}` : "Nothing selected");
    }
    function setSelectMode(on) {
      selectMode = !!on;
      const b = root.querySelector('[data-act="select"]');
      b.setAttribute("aria-pressed", String(selectMode));
      root.classList.toggle("tm-select-mode", selectMode);
      say(selectMode ? "Select is on: drag to draw round things, tap to pick them" : "Select is off");
    }
    function groupMenu(x3, y, returnFocus = stage) {
      const { codes, themes } = selection();
      const ro = readOnly();
      const items = [];
      const nC = plural9(codes.length, "code", "codes");
      const loose = codes.filter((id) => !model.codeById.get(id)?.themeIds.length);
      if (!ro && codes.length) {
        items.push({ label: `Add ${nC} to theme…`, run: () => groupAction("add", null, { x: x3, y }) });
        if (codes.some((id) => model.codeById.get(id)?.themeIds.length)) items.push({ label: `Move ${nC} to theme…`, run: () => groupAction("move", null, { x: x3, y }) });
        items.push({ label: `Make a theme from ${codes.length === 1 ? "it" : `these ${codes.length} codes`}`, run: () => groupAction("new-theme") });
        if (loose.length) items.push({ label: `Take ${plural9(loose.length, "loose code", "loose codes")} off the map`, run: () => groupAction("off") });
      }
      if (themes.length) {
        const open2 = themes.filter((id) => !collapsed.has(id));
        if (open2.length) items.push({ label: `Collapse ${plural9(open2.length, "theme", "themes")}`, run: () => setCollapsed(open2, true) });
        else items.push({ label: `Expand ${plural9(themes.length, "theme", "themes")}`, run: () => setCollapsed(themes, false) });
      }
      if (items.length) items.push({ sep: true });
      items.push({ label: "Clear selection", run: () => clearSelection() });
      openMenu(items, x3, y, { returnFocus });
    }
    function groupAction(act, anchor, at = null) {
      const r = at ? { left: at.x, bottom: at.y - 4 } : anchor?.getBoundingClientRect?.() || { left: 200, bottom: 120 };
      const codes = selection().codes.filter((id) => model.codeById.get(id)?.onMap);
      const loose = codes.filter((id) => !model.codeById.get(id)?.themeIds.length);
      if (!codes.length && ["add", "move", "new-theme", "off"].includes(act)) {
        toast(toasts, "Those codes aren’t on the map any more.");
        return;
      }
      if (act === "add") pickAndTie(codes, { x: r.left, y: r.bottom + 4 });
      else if (act === "move") pickAndTie(codes, { move: true, x: r.left, y: r.bottom + 4 });
      else if (act === "new-theme") startNewTheme({ codes });
      else if (act === "off") takeOffMapMany(loose);
      else if (act === "collapse") {
        const { themes } = selection();
        const open2 = themes.filter((id) => !collapsed.has(id));
        setCollapsed(open2.length ? open2 : themes, !!open2.length);
      } else if (act === "clear") clearSelection();
    }
    function takeOffMapMany(ids2) {
      if (readOnly() || !ids2.length) return;
      freshen();
      const list3 = ids2.map((id) => model.codeById.get(id)).filter((c) => c && c.onMap && !c.themeIds.length);
      const skipped = ids2.length - list3.length;
      if (!list3.length) {
        toast(toasts, "Only codes that aren’t in a theme can go back to the list.");
        return;
      }
      const label = list3.length === 1 ? `Take ${q2(list3[0].name)} off the map` : `Take ${list3.length} codes off the map`;
      commit({ moves: list3.map((c) => ({ kind: "code", id: c.id, pos: null })), label }, { toastText: `${label.replace(/^Take/, "Took")}${skipped ? ` (${skipped} in themes stayed)` : ""}` });
    }
    stage.addEventListener("mousedown", (e) => {
      if (e.target.closest(".tm-collapse-btn")) e.preventDefault();
    });
    stage.addEventListener("contextmenu", (e) => {
      if (e.target.closest(".tm-collapse-btn")) e.preventDefault();
    });
    stage.addEventListener("click", (e) => {
      const b = e.target.closest(".tm-collapse-btn");
      if (!b) return;
      e.stopPropagation();
      setCollapsed([b.dataset.themeId], !collapsed.has(b.dataset.themeId));
    });
    function selectAllKey(e) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key !== "a" && e.key !== "A" || drag) return false;
      if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return false;
      e.preventDefault();
      setSelection([...renderer.nodes.keys()]);
      say(`Selected everything: ${describeSel(selection())}`);
      return true;
    }
    root.querySelector(".tm-toolbar").addEventListener("keydown", (e) => {
      if (selectAllKey(e)) e.stopPropagation();
    });
    root.querySelector(".tm-inspector").addEventListener("keydown", (e) => {
      if (selectAllKey(e)) e.stopPropagation();
    });
    const gestures = attachGestures(stage, {
      hit: hitOf,
      dragStart: (hit, start, e, pressMods) => {
        const k = keyOfHit(hit);
        if (k) renderer.inner(k)?.focus({ preventScroll: true });
        return beginDrag(hit, start, e, false, pressMods);
      },
      dragMove: (local, e) => {
        if (drag) {
          drag.client = { x: e.clientX, y: e.clientY };
          drag.edge = isOverStage(drag.client) ? edgePan(local) : null;
          dockEl.classList.toggle("tm-dock-drop", drag.kind === "code" && isOverDock(drag.client));
        }
        dragMoveAt(local, e);
      },
      dragEnd: (local, e, cancelled) => {
        if (!drag) return;
        if (cancelled) {
          cancelDrag();
          return;
        }
        if (e) drag.client = { x: e.clientX, y: e.clientY };
        drag.edge = null;
        dragMoveAt(local, e);
        endDrag();
      },
      dragModifiers: (e) => {
        if (drag) {
          drag.mods = { alt: e.altKey, shift: e.shiftKey };
          preview(performance.now());
        }
      },
      pan: (dx, dy) => {
        flight = null;
        camVel = null;
        cam = panBy(cam, dx, dy);
        applyCamera();
      },
      panEnd: (vx, vy) => {
        if (!reduced() && Math.abs(vx) + Math.abs(vy) > 2) {
          camVel = { x: vx, y: vy };
          loop.wake();
        }
      },
      wheel: (e, sx, sy) => {
        flight = null;
        camVel = null;
        cam = wheel(cam, e, sx, sy);
        applyCamera();
      },
      pinch: (scale, mid, dx, dy) => {
        flight = null;
        camVel = null;
        cam = panBy(zoomAt(cam, scale, mid.x, mid.y), dx, dy);
        applyCamera();
      },
      click: (hit, e) => {
        const key = keyOfHit(hit);
        (key && renderer.inner(key) || stage).focus({ preventScroll: true });
        if (selectMode || e?.shiftKey || e?.metaKey || e?.ctrlKey && !IS_MAC) {
          if (key) toggleSelect(key);
          return;
        }
        if (hit.kind === "chip") inspector.show("code", hit.id);
        else if (hit.kind === "bubble") inspector.show("theme", hit.id);
        else {
          clearSelection({ announce: false });
          inspector.close();
          focusLock = null;
          applyFocus();
        }
      },
      lassoWanted: (hit, mods) => {
        if (!model) return false;
        if (selectMode) {
          const k = keyOfHit(hit);
          return !(k && selected.has(k));
        }
        return !!mods?.shift && (hit.kind === "empty" || hit.kind === "string" || hit.kind === "bubble");
      },
      lassoStart: (start, mods) => lassoStart(start, mods),
      lassoMove: (local, e) => lassoAt(local, { x: e.clientX, y: e.clientY }),
      lassoEnd: (local, cancelled) => lassoEnd(cancelled),
      dblclick: (hit, local) => {
        if (hit.kind === "empty" || hit.kind === "string") startNewTheme({ at: toWorld(cam, local.x, local.y) });
        else if (hit.kind === "bubble") renameInPlace(hit.id);
      },
      context: (hit, e) => {
        const key = keyOfHit(hit);
        (key && renderer.inner(key) || stage).focus({ preventScroll: true });
        if (inGroup(key)) {
          groupMenu(e.clientX, e.clientY, renderer.inner(key));
          return;
        }
        if (key && !(selected.size === 1 && selected.has(key))) setSelection([key], { details: false });
        menuFor(hit, e.clientX, e.clientY);
      },
      armed: (hit, on) => {
        const key = hit.kind === "chip" ? `c:${hit.id}` : hit.kind === "bubble" ? `t:${hit.id}` : null;
        (key ? renderer.nodes.get(key)?.el : stage)?.classList.toggle("tm-menu-armed", on);
      }
    });
    function edgePan(local) {
      const { w, h } = viewSize();
      const m = 36, s = 9;
      const x3 = local.x < m ? s : local.x > w - m ? -s : 0;
      const y = local.y < m ? s : local.y > h - m ? -s : 0;
      return x3 || y ? { x: x3, y } : null;
    }
    let sayTimer = null;
    const focusedKey = () => document.activeElement?.closest?.(".tm-node")?.dataset.key || null;
    function nearestInDirection(fromKey, dx, dy) {
      const from = disp(fromKey);
      if (!from) return null;
      let best = null, bestScore = Infinity;
      for (const [k] of renderer.nodes) {
        if (k === fromKey) continue;
        const p = disp(k);
        if (!p) continue;
        const vx = p.x - from.x, vy = p.y - from.y;
        const along = vx * dx + vy * dy;
        if (along <= 4) continue;
        const across = Math.abs(vx * dy - vy * dx);
        const score = along + 2.5 * across;
        if (score < bestScore) {
          bestScore = score;
          best = k;
        }
      }
      return best;
    }
    function focusKey(key) {
      const inner = renderer.inner(key);
      if (!inner) return;
      inner.focus({ preventScroll: true });
      const p = disp(key);
      const { w, h } = viewSize();
      const s = toScreen(cam, p.x, p.y);
      if (s.x < 60 || s.y < 60 || s.x > w - 60 || s.y > h - 60) flyTo(centreOn(cam, p, w, h), 260);
    }
    stage.addEventListener("focusout", (e) => {
      const to = e.relatedTarget;
      if (drag?.keyboard && !(to === stage || to?.closest?.(".tm-node"))) cancelDrag();
    });
    document.addEventListener("pointerdown", () => {
      if (drag?.keyboard) cancelDrag();
    }, true);
    stage.addEventListener("keydown", (e) => {
      if (e.target.closest(".tm-ui")) return;
      if (selectAllKey(e)) return;
      if (e.metaKey || e.ctrlKey) return;
      if (gestures.active || drag && !drag.keyboard || dockDragging) return;
      const key = focusedKey();
      if (key && !renderer.inner(key)) {
        e.preventDefault();
        return;
      }
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (drag?.keyboard) {
        if (arrows[e.key]) {
          e.preventDefault();
          const [dx, dy] = arrows[e.key];
          const step = e.shiftKey ? 64 : 16;
          drag.at = { x: drag.at.x + dx * step, y: drag.at.y + dy * step };
          drag.pointer = { ...drag.at };
          drag.mods = { alt: e.altKey, shift: false };
          if (drag.kind === "theme") {
            const u = bubbleUnder(themesDisplay(), drag.pointer, /* @__PURE__ */ new Set([drag.id]));
            drag.nestCand = u?.id || null;
            drag.nestOn = u && !drag.family.has(u.id) ? u.id : null;
          } else {
            drag.partner = null;
          }
          preview(performance.now());
          clearTimeout(sayTimer);
          sayTimer = setTimeout(() => {
            if (drag?.keyboard) say(drag.result?.label || "Moving");
          }, 350);
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          endDrag();
          focusKey(key || "");
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          cancelDrag();
          return;
        }
        return;
      }
      if (arrows[e.key]) {
        e.preventDefault();
        const [dx, dy] = arrows[e.key];
        if (!key) {
          const keys = [...renderer.nodes.keys()];
          const first = keys.find((k) => k.startsWith("t:")) || keys[0];
          if (first) focusKey(first);
          return;
        }
        const next = nearestInDirection(key, dx, dy);
        if (next) focusKey(next);
        return;
      }
      if (e.key === "Escape") {
        if (clearSelection()) {
          e.preventDefault();
          return;
        }
        if (inspector.current) {
          inspector.close();
          focusLock = null;
          applyFocus();
          say("Details closed");
        }
        return;
      }
      if (e.key === "C" && e.shiftKey) {
        e.preventDefault();
        collapseAll(model.themes.some((t) => !t.parentId && !collapsed.has(t.id) && (t.codeIds.length || t.childIds.length)));
        return;
      }
      if (!key) {
        if (e.key === "ContextMenu" || e.shiftKey && e.key === "F10") {
          e.preventDefault();
          const r2 = stage.getBoundingClientRect();
          menuFor({ kind: "empty" }, r2.left + r2.width / 2, r2.top + r2.height / 2);
          return;
        }
        if (e.key === "+" || e.key === "=") {
          const { w, h } = viewSize();
          flyTo(zoomAt(cam, 1.25, w / 2, h / 2), 200);
        } else if (e.key === "-") {
          const { w, h } = viewSize();
          flyTo(zoomAt(cam, 0.8, w / 2, h / 2), 200);
        } else if (e.key === "0") fitAll();
        else if (e.key === "/") {
          e.preventDefault();
          dock.focusSearch();
        }
        return;
      }
      const kind = key.startsWith("t:") ? "bubble" : "chip";
      const id = key.slice(2);
      const r = renderer.inner(key).getBoundingClientRect();
      if (e.key === " ") {
        e.preventDefault();
        if (beginDrag({ kind, id }, null, e, true)) {
          say(drag.kind === "group" ? `Picked up ${describeSel(selection())}. Arrow keys move them; Enter puts them down (inside a theme, codes join it); Escape cancels.` : `Picked up ${kind === "chip" ? model.codeById.get(id)?.name : nameOf(id)}. Arrow keys move it; Enter puts it down; Escape cancels.`);
          preview(performance.now());
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (kind === "bubble") renameInPlace(id);
        else inspector.show("code", id);
      } else if (e.key === "F2" && kind === "bubble") {
        e.preventDefault();
        renameInPlace(id);
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        toggleSelect(key);
      } else if (e.key === "c" && (inGroup(key) || kind === "bubble")) {
        e.preventDefault();
        const ids2 = inGroup(key) ? selection().themes : [id];
        if (!ids2.length) {
          say("No themes picked to collapse");
          return;
        }
        const open2 = ids2.filter((x3) => !collapsed.has(x3));
        setCollapsed(open2.length ? open2 : ids2, !!open2.length);
      } else if ((e.key === "a" || e.key === "A") && (inGroup(key) || kind === "chip")) {
        e.preventDefault();
        const ids2 = inGroup(key) ? selection().codes : [id];
        if (ids2.length) pickAndTie(ids2, { x: r.right, y: r.top });
      } else if ((e.key === "m" || e.key === "M") && (inGroup(key) || kind === "chip")) {
        e.preventDefault();
        const ids2 = inGroup(key) ? selection().codes : [id];
        if (ids2.length) pickAndTie(ids2, { move: true, x: r.right, y: r.top });
      } else if ((e.key === "p" || e.key === "P") && kind === "bubble") {
        e.preventDefault();
        pickParent(id, { x: r.right, y: r.top });
      } else if ((e.key === "Delete" || e.key === "Backspace") && inGroup(key)) {
        e.preventDefault();
        takeOffMapMany(selection().codes);
      } else if ((e.key === "Delete" || e.key === "Backspace") && kind === "chip") {
        e.preventDefault();
        takeOffMap(id);
      } else if (e.key === "ContextMenu" || e.shiftKey && e.key === "F10") {
        e.preventDefault();
        if (inGroup(key)) groupMenu(r.right, r.top, renderer.inner(key));
        else menuFor({ kind, id }, r.right, r.top);
      }
    });
    for (const p of ["codebook.codes", "themes", "themeMap", "codings", "sources.manifest"]) state2.subscribe(p, schedule);
    state2.subscribe("ui.activeTab", (t) => {
      if (t === "themagic") {
        schedule();
      } else {
        gestures.cancel();
        if (drag) cancelDrag();
        pending?.cancel();
      }
    });
    state2.subscribe("ui.sync", () => {
      if (model) updateReadOnly();
    });
    state2.subscribe("project", () => {
      const pid = state2.get("project.projectId") || null;
      if (pid !== projectId && visible()) schedule();
    });
    window.addEventListener("resize", () => {
      if (visible()) {
        applyCamera();
        placeHint();
      }
    });
    if (window.ResizeObserver) new ResizeObserver(() => placeHint()).observe(root.querySelector(".tm-toolbar"));
    window.addEventListener("blur", () => {
      gestures.cancel();
      if (drag) cancelDrag();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        gestures.cancel();
        if (drag) cancelDrag();
      }
    });
    const api = {
      /** For tests: finish every animation at once. */
      finishAnimations() {
        flight = null;
        camVel = null;
        if (model) {
          for (let i2 = 0; i2 < 6; i2++) {
            computeTargets();
            for (const k of springs.keys()) springs.settle(k);
          }
          for (const [k] of renderer.nodes) {
            const it = springs.get(k);
            if (it) renderer.move(k, it.x, it.y);
          }
          drawStrings(performance.now());
        }
        plucks.clear();
        for (const el2 of root.querySelectorAll("*")) for (const a of el2.getAnimations?.() || []) {
          try {
            a.finish();
          } catch {
          }
        }
      },
      get model() {
        return model;
      },
      get layout() {
        return lay;
      },
      get camera() {
        return { ...cam };
      },
      setCamera(c) {
        cam = { ...c };
        applyCamera();
      },
      displayOf: (key) => {
        const it = disp(key);
        return it ? { x: it.x, y: it.y } : null;
      },
      screenOf: (key) => {
        const it = disp(key);
        if (!it) return null;
        const s = toScreen(cam, it.x, it.y);
        const r = stage.getBoundingClientRect();
        return { x: r.left + s.x, y: r.top + s.y };
      },
      rebuild: rebuildNow,
      get dragging() {
        return !!drag;
      }
    };
    return api;
  }

  // app/js/app.js
  var state = new KoaliState();
  var storage = new KoaliStorage(state);
  state.subscribe("ui.view", (view) => {
    document.getElementById("home-view").classList.toggle("hidden", view !== "home");
    document.getElementById("workspace-view").classList.toggle("hidden", view !== "workspace");
    if (view === "workspace") {
      if (active.session) storage.dirHandle = active.session.root;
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
  state.subscribe("ui.sync", (sync) => {
    const dot = document.getElementById("sync-status");
    if (!sync || !dot) return;
    let colour = "var(--success)", title = "Saved";
    if (sync.readOnly === "other-tab") {
      colour = "var(--text-muted)";
      title = "Read-only: this project is open in another tab";
    } else if (sync.readOnly) {
      colour = "var(--danger)";
      title = "Read-only: saved by a newer version of Koali. Reload to update.";
    } else if (sync.error) {
      colour = "var(--danger)";
      title = `Couldn’t save (${sync.error}); trying again`;
    } else if (sync.dirty) {
      colour = "var(--warning, #E9C46A)";
      title = "Saving…";
    }
    if (!sync.readOnly && (sync.unreadable || sync.torn || sync.missingTexts?.length)) title += " · some files are still syncing to this computer";
    if (sync.lastPoll) title += ` · checked for changes at ${new Date(sync.lastPoll).toLocaleTimeString()}`;
    dot.style.color = colour;
    dot.title = title;
    const banner = document.getElementById("sync-banner");
    if (banner) {
      let msg = "", danger = false;
      if (sync.readOnly === "other-tab") msg = "This project is open in another tab or window on this computer. This one is read-only: changes made here aren’t saved.";
      else if (sync.readOnly) {
        msg = "Someone saved this project with a newer version of Koali, so it’s read-only here. Reload the page to update Koali.";
        danger = true;
      } else if (sync.saveFailures >= 2) {
        msg = `Koali can’t save to the project folder (${sync.error}). It keeps trying; check the folder is still there and your cloud app is running before you close this tab.`;
        danger = true;
      } else if (sync.pollFailures >= 3) msg = "Koali can’t check the project folder for teammates’ changes. It keeps trying; check the folder is still there.";
      banner.textContent = msg;
      banner.classList.toggle("hidden", !msg);
      banner.classList.toggle("danger", danger);
    }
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
    } else {
      overlay.classList.add("hidden");
      document.getElementById("modal-content").innerHTML = "";
      if (state.get("ui.modalLocked")) state.set("ui.modalLocked", false, { trackDirty: false });
    }
  });
  document.getElementById("modal-overlay").addEventListener("click", (e) => {
    if (e.target === e.currentTarget && !state.get("ui.modalLocked")) {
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
    initCollab(state);
    window.__koali.themagic = initThemagic(state);
    initResizers();
    initKeyboardShortcuts();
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
  var isTyping = (el2) => !!el2 && (el2.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el2.tagName));
  var liveSelection = () => {
    const sel = window.getSelection?.();
    return !!sel && !sel.isCollapsed && !!document.getElementById("document-viewer")?.contains(sel.anchorNode);
  };
  function showHistoryResult(r, verb) {
    if (!r) return;
    const notes = [];
    const skipped = r.skipped.filter((c) => c.field !== "pos" && c.field !== "apos" && c.field !== "parentOff");
    if (skipped.length) notes.push(`${skipped.length === 1 ? "one change was" : `${skipped.length} changes were`} left as they are because a teammate changed ${skipped.length === 1 ? "it" : "them"} since`);
    if (r.refused.length) notes.push(`${r.refused.length === 1 ? "something you created was" : `${r.refused.length} things you created were`} kept because teammates are using ${r.refused.length === 1 ? "it" : "them"}`);
    state.set("ui.status", `${verb}: ${r.label}${notes.length ? ` — ${notes.join("; ")}` : ""}`, { trackDirty: false });
    if (notes.length) state.set("ui.historyNotes", [`${verb} “${r.label}”: ${notes.join("; ")}`, ...state.get("ui.historyNotes") || []].slice(0, 20), { trackDirty: false });
  }
  function initKeyboardShortcuts() {
    document.addEventListener("keydown", (e) => {
      const isMod = e.metaKey || e.ctrlKey;
      const typing = isTyping(e.target);
      const key = e.key.toLowerCase();
      if (isMod && key === "s") {
        e.preventDefault();
        active.session?.flush();
        return;
      }
      if (isMod && !typing && (key === "z" || key === "y")) {
        e.preventDefault();
        if (document.body.classList.contains("tm-gesture")) return;
        const redo = key === "y" || e.shiftKey;
        const h = active.session?.history;
        if (!h) return;
        showHistoryResult(redo ? h.redo() : h.undo(), redo ? "Redone" : "Undone");
        return;
      }
      if (typing) return;
      if (e.key >= "1" && e.key <= "9" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const sel = state.get("ui.selectedText");
        if (sel && liveSelection()) {
          const codes = state.get("codebook.codes") || [];
          const rootCodes = codes.filter((c) => !c.parentId && !c.deleted);
          const idx = parseInt(e.key) - 1;
          if (rootCodes[idx]) {
            e.preventDefault();
            window.dispatchEvent(new CustomEvent("koali-apply-code", { detail: { codeId: rootCodes[idx].id } }));
          }
        }
      }
      if (e.key === "/" && state.get("ui.selectedText") && liveSelection() && !isMod) {
        e.preventDefault();
        const input = document.getElementById("quick-code-search");
        if (input) input.focus();
      }
      if (isMod && e.shiftKey && key === "c") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("koali-new-code"));
      }
      if (isMod && e.shiftKey && key === "m") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("koali-new-note"));
      }
    });
  }
  document.getElementById("btn-settings").addEventListener("click", () => {
    state.set("ui.modal", "settings", { trackDirty: false });
  });
  window.__koali = { state, storage, active };
})();
