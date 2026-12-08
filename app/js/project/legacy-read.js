/**
 * Reading an old-format Koali project (the JSON files Koali used before
 * version 2), from the exact bytes that also go into the backup, so what is
 * converted and what is backed up can never differ.
 */
import { getDir, list } from '../sync/fs.js';

/** Paths of every old-format data file in the folder (originals in sources/ excluded). */
export async function listLegacyFiles(root) {
  const out = [];
  for (const name of ['koali.json', 'codebook.json', 'themes.json', 'settings.json']) {
    try { await root.getFileHandle(name); out.push(name); } catch { /* not there */ }
  }
  const sources = await getDir(root, 'sources');
  if (sources) { try { await sources.getFileHandle('manifest.json'); out.push('sources/manifest.json'); } catch { /* none */ } }
  for (const dirName of ['coding', 'notes', 'queries', '.koali']) {
    const dir = await getDir(root, dirName);
    for (const [name, h] of await list(dir)) if (h.kind === 'file') out.push(`${dirName}/${name}`);
  }
  return out;
}

/** { path: Uint8Array } for the given files (those that can't be read are left out and listed). */
export async function readFiles(root, paths) {
  const files = {};
  const unreadable = [];
  for (const path of paths) {
    const parts = path.split('/');
    try {
      const dir = await getDir(root, parts.slice(0, -1).join('/'));
      const file = await (await dir.getFileHandle(parts[parts.length - 1])).getFile();
      files[path] = new Uint8Array(await file.arrayBuffer());
    } catch { unreadable.push(path); }
  }
  return { files, unreadable };
}

/**
 * The old project's data, shaped like Koali's state, from file bytes.
 * `torn` lists files that are there but aren't readable JSON (half-synced, or
 * damaged): the caller must not convert them as if they were empty.
 * `missingNotes` lists notes the notes list names but whose file isn't there.
 */
export function parseLegacy(files) {
  const torn = [];
  const json = (path, fallback) => {
    const bytes = files[path];
    if (!bytes) return fallback;
    try {
      const v = JSON.parse(new TextDecoder().decode(bytes));
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch { /* below */ }
    torn.push(path);
    return fallback;
  };
  const project = json('koali.json', null);
  if (!project || typeof project !== 'object') throw new Error('This folder\u2019s koali.json can\u2019t be read.');
  const codebook = json('codebook.json', { version: 1, codes: [] });
  const sourcesManifest = json('sources/manifest.json', { sources: [] });
  const notesManifest = json('notes/manifest.json', { notes: [] });
  const queries = json('queries/saved-queries.json', { queries: [] });
  const themes = json('themes.json', { version: 1, themes: [] });
  const sources = Array.isArray(sourcesManifest.sources) ? sourcesManifest.sources : [];
  const codings = {};
  for (const s of sources) {
    const c = json(`coding/${s?.id}.coding.json`, null);
    codings[s?.id] = c && Array.isArray(c.segments) ? c : { sourceId: s?.id, version: 0, segments: [] };
  }
  const items = {};
  const missingNotes = [];
  const noteRefs = Array.isArray(notesManifest.notes) ? notesManifest.notes : [];
  for (const ref of noteRefs) {
    const path = `notes/${ref?.id}.json`;
    const n = json(path, null);
    if (n) items[ref.id] = n;
    else if (!files[path]) missingNotes.push(ref?.title || ref?.id || '?');
  }
  // Other JSON files of the project that are there but unreadable (not read above).
  for (const path of Object.keys(files)) {
    if (!/\.json$/i.test(path) || torn.includes(path) || path.startsWith('.koali/')) continue;
    try { JSON.parse(new TextDecoder().decode(files[path])); } catch { torn.push(path); }
  }
  return {
    torn, missingNotes,
    project,
    codebook: { codes: Array.isArray(codebook.codes) ? codebook.codes : [] },
    sources: { manifest: sources, groups: Array.isArray(sourcesManifest.groups) ? sourcesManifest.groups : [] },
    codings,
    notes: { manifest: noteRefs, items },
    themes: { themes: Array.isArray(themes.themes) ? themes.themes : [] },
    queries: { saved: Array.isArray(queries.queries) ? queries.queries : [] },
  };
}

/** A read-only stand-in for the app state over old-format data (what convertLegacyProject reads). */
export function legacyStateView(data, user) {
  const paths = {
    project: data.project,
    user,
    'sources.manifest': data.sources.manifest,
    'sources.groups': data.sources.groups,
    codings: data.codings,
    'codebook.codes': data.codebook.codes,
    'notes.manifest': data.notes.manifest,
    'notes.items': data.notes.items,
    'themes.themes': data.themes.themes,
    'queries.saved': data.queries.saved,
    'project.users': Array.isArray(data.project.users) ? data.project.users : [],
  };
  return { get: (p) => paths[p] };
}
