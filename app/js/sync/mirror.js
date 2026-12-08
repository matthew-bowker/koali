/**
 * A copy of this device's own journal in the browser (IndexedDB), with the
 * folder it belongs to. If the folder's copy goes missing or older (a cloud
 * mishap), Koali can offer to put your work back. It never does so silently:
 * the folder may have been restored to an earlier version on purpose.
 */
import { namespace } from './identity.js';

const DB = 'koali-sync';
const STORE = 'mirrors';

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no IndexedDB')); return; }
    const req = indexedDB.open(namespace() + DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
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
  } finally { db.close(); }
}

export async function saveMirror(projectId, device, root, text, seq) {
  try { await tx('readwrite', (s) => s.put({ handle: root, text, seq, savedAt: new Date().toISOString() }, `${projectId}:${device}`)); } catch { /* best effort */ }
}

export async function loadMirror(projectId, device) {
  try { return await tx('readonly', (s) => s.get(`${projectId}:${device}`)); } catch { return null; }
}

/** Is this mirror for this very folder (not a copy of the project elsewhere)? */
export async function sameFolder(mirror, root) {
  try { return !!mirror?.handle && typeof mirror.handle.isSameEntry === 'function' && await mirror.handle.isSameEntry(root); } catch { return false; }
}
