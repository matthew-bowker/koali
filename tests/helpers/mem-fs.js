// An in-memory folder implementing the File System Access calls Koali uses,
// with real modification times, for Node tests. Names are compared like a
// Mac/Windows disk (ignoring case and accent encoding).
const key = (n) => n.normalize('NFC').toLowerCase();
let clock = 1_700_000_000_000;
export const tick = () => ++clock;

export function memFile(name, { onWrite } = {}) {
  let data = new Uint8Array(0);
  let lastModified = tick();
  return {
    kind: 'file', name,
    async getFile() { return new File([data], name, { lastModified }); },
    async createWritable() {
      const parts = [];
      return {
        async write(d) { parts.push(typeof d === 'string' ? new TextEncoder().encode(d) : d instanceof Uint8Array ? d : new Uint8Array(await new Blob([d]).arrayBuffer())); },
        async close() {
          const total = parts.reduce((n, p) => n + p.length, 0);
          const out = new Uint8Array(total);
          let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
          data = out; lastModified = tick();
          onWrite?.(name, out);
        },
        async abort() {},
      };
    },
    _set(bytes) { data = bytes; lastModified = tick(); },
    _get() { return data; },
  };
}

export function memDir(name = 'root', opts = {}) {
  const entries = new Map();
  const notFound = () => Object.assign(new Error(`${name}: not found`), { name: 'NotFoundError' });
  const dir = {
    kind: 'directory', name,
    async getDirectoryHandle(n, { create } = {}) {
      let e = entries.get(key(n));
      if (!e) { if (!create) throw notFound(); e = { name: n, handle: memDir(n, opts) }; entries.set(key(n), e); }
      if (e.handle.kind !== 'directory') throw Object.assign(new Error('not a folder'), { name: 'TypeMismatchError' });
      return e.handle;
    },
    async getFileHandle(n, { create } = {}) {
      let e = entries.get(key(n));
      if (!e) { if (!create) throw notFound(); e = { name: n, handle: memFile(n, opts) }; entries.set(key(n), e); }
      if (e.handle.kind !== 'file') throw Object.assign(new Error('not a file'), { name: 'TypeMismatchError' });
      return e.handle;
    },
    async removeEntry(n) { if (!entries.delete(key(n))) throw notFound(); },
    async *entries() { for (const e of [...entries.values()]) yield [e.name, e.handle]; },
    [Symbol.asyncIterator]() { return this.entries(); },
    async isSameEntry(other) { return other === dir; },
  };
  return dir;
}

/** Every file under `dir` as { path: Uint8Array }. */
export async function snapshot(dir, prefix = '') {
  const out = {};
  for await (const [n, h] of dir.entries()) {
    const path = prefix ? `${prefix}/${n}` : n;
    if (h.kind === 'directory') Object.assign(out, await snapshot(h, path));
    else out[path] = h._get();
  }
  return out;
}

/** Write bytes at `path` (creating folders). */
export async function put(root, path, bytes) {
  const parts = path.split('/');
  let d = root;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
  const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
  fh._set(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes);
}
