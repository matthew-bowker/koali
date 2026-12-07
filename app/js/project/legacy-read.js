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

const json = (files, path, fallback) => {
  const bytes = files[path];
  if (!bytes) return fallback;
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return fallback; }
};

/** The old project's data, shaped like Koali's state, from file bytes. */
export function parseLegacy(files) {
  const project = json(files, 'koali.json', null);
  if (!project || typeof project !== 'object') throw new Error('This folder\u2019s koali.json can\u2019t be read.');
  const codebook = json(files, 'codebook.json', { version: 1, codes: [] });
  const sourcesManifest = json(files, 'sources/manifest.json', { sources: [] });
  const notesManifest = json(files, 'notes/manifest.json', { notes: [] });
  const queries = json(files, 'queries/saved-queries.json', { queries: [] });
  const themes = json(files, 'themes.json', { version: 1, themes: [] });
  const sources = Array.isArray(sourcesManifest.sources) ? sourcesManifest.sources : [];
  const codings = {};
  for (const s of sources) {
    const c = json(files, `coding/${s?.id}.coding.json`, null);
    codings[s?.id] = c && Array.isArray(c.segments) ? c : { sourceId: s?.id, version: 0, segments: [] };
  }
  const items = {};
  const noteRefs = Array.isArray(notesManifest.notes) ? notesManifest.notes : [];
  for (const ref of noteRefs) {
    const n = json(files, `notes/${ref?.id}.json`, null);
    if (n) items[ref.id] = n;
  }
  return {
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
