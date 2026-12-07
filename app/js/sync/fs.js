/**
 * Small helpers over File System Access directory handles. Everything in
 * sync/ goes through these, so the same code runs against a real folder in the
 * browser and an in-memory folder in Node tests.
 */

/** The directory at `path` ("a/b"), or null if it doesn't exist (create: make it). */
export async function getDir(root, path, { create = false } = {}) {
  let dir = root;
  for (const part of String(path).split('/').filter(Boolean)) {
    try { dir = await dir.getDirectoryHandle(part, { create }); }
    catch (e) { if (!create && (e?.name === 'NotFoundError' || e?.name === 'TypeMismatchError')) return null; throw e; }
  }
  return dir;
}

/** [name, handle] pairs, or [] if the directory can't be listed. */
export async function list(dir) {
  const out = [];
  if (!dir) return out;
  try { for await (const entry of dir.entries()) out.push(entry); } catch { /* unavailable */ }
  return out;
}

/** { file, text } for a file in `dir`, or null if it isn't there. Throws if it exists but can't be read. */
export async function readText(dir, name) {
  let handle;
  try { handle = await dir.getFileHandle(name); } catch (e) { if (e?.name === 'NotFoundError' || e?.name === 'TypeMismatchError') return null; throw e; }
  const file = await handle.getFile();
  return { file, text: await file.text() };
}

/** File metadata without reading it: { lastModified, size } or null. */
export async function stat(handle) {
  try { const f = await handle.getFile(); return { lastModified: f.lastModified, size: f.size, file: f }; } catch { return null; }
}

/** Write a whole file (text or bytes); a failed write is aborted so it never leaves half a file. */
export async function writeFile(dir, name, data) {
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  try {
    await w.write(data);
    await w.close();
  } catch (e) {
    try { await w.abort(); } catch { /* already closed */ }
    throw e;
  }
}

export async function writePath(root, path, data) {
  const parts = path.split('/');
  const dir = await getDir(root, parts.slice(0, -1).join('/'), { create: true });
  await writeFile(dir, parts[parts.length - 1], data);
}

export async function readPath(root, path) {
  const parts = path.split('/');
  const dir = await getDir(root, parts.slice(0, -1).join('/'));
  return dir ? readText(dir, parts[parts.length - 1]) : null;
}

export async function removePath(root, path) {
  const parts = path.split('/');
  const dir = await getDir(root, parts.slice(0, -1).join('/'));
  if (!dir) return false;
  try { await dir.removeEntry(parts[parts.length - 1]); return true; } catch { return false; }
}

/** sha-256 of text or bytes, as hex (WebCrypto in both the browser and Node). */
export async function sha256(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
