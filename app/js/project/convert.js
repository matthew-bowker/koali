/**
 * Updating an old-format project (Koali's JSON files) to the current format.
 *
 * Order matters, so an interruption at any point leaves either the old
 * project, untouched, or the new one, complete:
 *  1. read every old data file once, as bytes;
 *  2. dry run: build each document's canonical text and place every coded
 *     passage on it (convertLegacyProject), so the person sees what will happen;
 *  3. claim the conversion (so two people can't do it at once), then back up
 *     the old files, byte for byte, in legacy-backup/<time>.zip, and check the zip;
 *  4. write the documents' texts and the baseline; verify them;
 *  5. check nobody saved the old files meanwhile (an old Koali tab still open);
 *  6. write koali/migrated.json, then koali/format.json (the commit point),
 *     then remove the old files (koali.json first, so old Koali can't open the folder).
 * Original documents in sources/ are never touched.
 */
import { zipSync, unzipSync } from 'fflate';
import { listLegacyFiles, readFiles, parseLegacy, legacyStateView } from './legacy-read.js';
import { convertLegacyProject } from '../components/refi-export.js';
import { writeProjectFolder } from './folder.js';
import { getDir, list, readPath, readText, writePath, removePath, sha256 } from '../sync/fs.js';
import { parseBaseline } from '../sync/schema.js';
import { createStore } from '../sync/store.js';
import { createProjector } from '../sync/projection.js';
import { uuid } from '../utils/uuid.js';

export const CLAIM_FRESH_MS = 10 * 60 * 1000;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i]);

export class ConversionStopped extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}

/**
 * Claims by people converting this project. `fresh`: made in the last 10
 * minutes (either way: a teammate's clock may be ahead). `done`: that
 * conversion finished, so nobody else should start one.
 */
export async function readClaims(root, { now = Date.now() } = {}) {
  const out = [];
  for (const [name, h] of await list(await getDir(root, 'koali/converting'))) {
    if (h.kind !== 'file' || !name.endsWith('.json')) continue;
    try {
      const c = JSON.parse(await (await h.getFile()).text());
      const age = now - Date.parse(c.at);
      out.push({ ...c, done: c.done === true, fresh: Math.abs(age) < CLAIM_FRESH_MS });
    } catch { /* half-synced claim */ }
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.device).localeCompare(String(b.device)));
}

/**
 * Read the old project and work out the conversion, without writing anything.
 * `storage` reads originals and this browser's cache of what the old viewer showed.
 */
export async function prepareConversion(root, { storage, user, onProgress = () => {} }) {
  const paths = await listLegacyFiles(root);
  const { files, unreadable } = await readFiles(root, paths);
  if (unreadable.length) {
    throw new ConversionStopped('unreadable', `${unreadable.length === 1 ? 'One of this project\u2019s files' : `${unreadable.length} of this project\u2019s files`} couldn\u2019t be read. If the project is in OneDrive, Dropbox or Google Drive, they may still be downloading; try again in a moment.`);
  }
  const data = parseLegacy(files);
  if (data.torn.length) {
    throw new ConversionStopped('torn', `${data.torn.length === 1 ? `This project\u2019s file ${data.torn[0]} is` : `${data.torn.length} of this project\u2019s files are`} incomplete or damaged, so Koali can\u2019t update it safely. If the project is in OneDrive, Dropbox or Google Drive, ${data.torn.length === 1 ? 'it' : 'they'} may still be downloading; try again in a moment. Nothing was changed.`);
  }
  const conversion = await convertLegacyProject(legacyStateView(data, user), storage, onProgress, { pdfAsText: true, includeDocx: false });
  // A document that's there but can't be read right now (still downloading) must not become an empty one.
  const busyDocs = conversion.missingDocs.filter(d => d.problem === 'unreadable');
  if (busyDocs.length) {
    throw new ConversionStopped('unreadable', `${busyDocs.length === 1 ? `\u201C${busyDocs[0].title}\u201D` : `${busyDocs.length} documents`} couldn\u2019t be read just now. If the project is in OneDrive, Dropbox or Google Drive, ${busyDocs.length === 1 ? 'it' : 'they'} may still be downloading; try again in a moment. Nothing was changed.`);
  }

  const docs = [];
  const segments = [];
  for (const src of conversion.input.sources) {
    const text = typeof src.text === 'string' ? src.text : '';
    const render = typeof src.text === 'string' ? src.render || null : null;
    docs.push({
      entry: {
        ...(typeof src.text === 'string' ? {} : { textMissing: true }),
        id: src.id, title: src.title || src.originalName || 'Untitled document', type: src.type || 'text',
        textFile: `${src.id}.txt`, renderFile: render ? `${src.id}.render.json` : null,
        originalFile: src.filename || null, originalName: src.originalName || src.title || null,
        imported: src.imported || null, importedBy: src.importedBy || null, size: src.size || 0,
        pageCount: src.pageCount ?? null, speakers: Array.isArray(src.speakers) ? src.speakers : [],
        description: src.description || '', attributes: src.attributes || {},
      },
      text, render, original: null,
    });
    const unreadableDoc = typeof src.text !== 'string';
    for (const seg of conversion.input.codings[src.id]?.segments || []) {
      // Passages of a document that couldn't be read, or that couldn't be found in it, are kept as "unplaced".
      if (unreadableDoc || seg.unplaced) segments.push({ ...seg, sourceId: src.id, unplaced: true, legacyText: seg.legacyText ?? seg.text ?? '' });
      else segments.push({ ...seg, sourceId: src.id });
    }
  }

  const me = user?.id || null;
  const creators = new Set([...(Array.isArray(data.project.creators) ? data.project.creators : []), ...segments.map(s => s.createdBy), ...data.codebook.codes.map(c => c?.createdBy), ...Object.values(data.notes.items).map(n => n?.createdBy)].filter(Boolean));
  const named = new Map((Array.isArray(data.project.users) ? data.project.users : []).filter(u => u?.id).map(u => [u.id, u.name || null]));
  if (me) named.set(me, user.displayName || named.get(me) || null);
  const users = [...new Set([...creators, ...named.keys()])].map(id => ({ id, name: named.get(id) || null }));
  const noteIds = new Set(data.notes.manifest.map(r => r?.id));
  const shape = {
    project: {
      name: data.project.name || 'Untitled Project', description: data.project.description || '', settings: data.project.settings || {},
      lead: me, independentCoding: false, created: data.project.created || null,
    },
    users,
    codes: data.codebook.codes,
    segments,
    notes: Object.values(data.notes.items).filter(n => noteIds.has(n?.id)),
    themes: data.themes.themes,
    groups: data.sources.groups,
    queries: data.queries.saved,
  };

  const t = conversion.totals;
  const unplaced = segments.filter(s => s.unplaced).length;
  const summary = {
    projectName: shape.project.name,
    documents: docs.length,
    passages: segments.length,
    placed: segments.length - unplaced,
    check: t.ambiguous || 0,
    unplaced,
    missingDocs: conversion.missingDocs.map(d => ({ title: d.title, problem: d.problem })),
    missingNotes: data.missingNotes,
    codes: data.codebook.codes.filter(c => c && !c.deleted).length,
    notes: shape.notes.length,
  };
  return { projectId: data.project.projectId || null, created: data.project.created || null, paths, files, docs, shape, summary, conversion };
}

const ALREADY = 'Someone else has already updated this project. Close it and open it again in a minute (once your cloud app has caught up).';

/** Has this project been converted already (by anyone whose files have arrived)? */
async function alreadyConverted(root) {
  if (await readPath(root, 'koali/format.json').catch(() => 'unreadable')) return true;
  return (await readClaims(root)).some(c => c.done);
}

/** Claim the conversion; resolves if this device may go ahead. */
async function claim(root, { device, user, wait }) {
  if (await alreadyConverted(root)) throw new ConversionStopped('done', ALREADY);
  // Someone already converting stops us, whatever their clock says.
  const earlier = (await readClaims(root)).find(c => c.fresh && !c.done && c.device !== device);
  if (earlier) throw new ConversionStopped('claimed', `${earlier.name || 'Someone else'} is updating this project right now. Wait for them to finish, then open it again.`);
  const now = new Date().toISOString();
  await writePath(root, `koali/converting/${device}.json`, JSON.stringify({ device, user: user?.id || null, name: user?.displayName || null, at: now }));
  await wait();
  const claims = await readClaims(root);
  const done = claims.find(c => c.done);
  const first = claims.filter(c => c.fresh && !c.done)[0];
  if (done || (first && first.device !== device)) {
    await removePath(root, `koali/converting/${device}.json`);
    if (done) throw new ConversionStopped('done', ALREADY);
    throw new ConversionStopped('claimed', `${first.name || 'Someone else'} is updating this project right now. Wait for them to finish, then open it again.`);
  }
}

/** Back up the old files as a zip, and read it back to check every byte. */
async function backup(root, files, zipName) {
  const bytes = zipSync(files, { level: 6 });
  await writePath(root, zipName, bytes);
  const back = await readPath(root, zipName);
  const unzipped = unzipSync(new Uint8Array(await back.file.arrayBuffer()));
  for (const [path, b] of Object.entries(files)) {
    if (!same(unzipped[path], b)) throw new ConversionStopped('backup', 'Koali couldn\u2019t check the backup of the old files, so nothing was changed. Try again.');
  }
}

/** Re-read what was written and check it says exactly what the dry run worked out. */
async function verify(root, prepared, written) {
  const b = await readPath(root, `koali/baseline/${written.format.baseline.name}`);
  const parsed = b && parseBaseline(b.text);
  if (!parsed?.ok) throw new ConversionStopped('verify', 'The updated project couldn\u2019t be read back, so the old project was left as it was.');
  // Every entity and field, exactly as meant, with nothing set aside as invalid.
  const meant = JSON.parse(written.baselineText).entities;
  if (b.text !== written.baselineText || parsed.dropped || Object.keys(parsed.baseline.entities).length !== Object.keys(meant).length
    || Object.keys(meant).some(k => JSON.stringify(parsed.baseline.entities[k]) !== JSON.stringify(meant[k]))) {
    throw new ConversionStopped('verify', 'Some of the project didn\u2019t save correctly, so the old project was left as it was.');
  }
  const texts = new Map();
  for (const d of prepared.docs) {
    const r = await readPath(root, `sources/${d.entry.textFile}`);
    if (!r || r.text !== d.text) throw new ConversionStopped('verify', `The text of \u201C${d.entry.title}\u201D didn\u2019t save correctly, so the old project was left as it was.`);
    const entry = written.entries.find(e => e.id === d.entry.id);
    if (!d.entry.textMissing && entry.textSha !== await sha256(r.text)) throw new ConversionStopped('verify', 'A document\u2019s text didn\u2019t check out, so the old project was left as it was.');
    texts.set(d.entry.id, r.text);
  }
  const store = createStore();
  store.mergeEntities(parsed.baseline.entities, { device: 'baseline' });
  const v = createProjector().project(store, { texts, me: prepared.shape.project.lead });
  const expected = new Map(prepared.shape.segments.filter(s => !s.unplaced && !s.deleted).map(s => [s.id, s.text]));
  const got = Object.values(v.codingsAll).flatMap(c => c.segments);
  for (const seg of got) {
    if (expected.has(seg.id) && expected.get(seg.id) !== seg.text) throw new ConversionStopped('verify', 'A coded passage didn\u2019t land on the same words after updating, so the old project was left as it was.');
  }
  if (v.pending.skipped) throw new ConversionStopped('verify', 'Part of the updated project couldn\u2019t be shown, so the old project was left as it was.');
  if (v.sources.manifest.length !== prepared.docs.length) throw new ConversionStopped('verify', 'Not every document made it into the updated project, so the old project was left as it was.');
}

/** Has anyone saved the old project since it was read? */
async function unchangedSince(root, prepared) {
  const now = await listLegacyFiles(root);
  if (now.length !== prepared.paths.length || now.some(p => !prepared.files[p])) return false;
  const { files, unreadable } = await readFiles(root, now);
  if (unreadable.length) return false;
  return now.every(p => same(files[p], prepared.files[p]));
}

async function removeAll(root, paths) {
  // koali.json first, so an old Koali can't open a half-removed project.
  const order = [...paths.filter(p => p === 'koali.json'), ...paths.filter(p => p !== 'koali.json')];
  for (const p of order) await removePath(root, p);
  for (const dir of ['coding', 'notes', 'queries', '.koali']) {
    const d = await getDir(root, dir);
    if (d && !(await list(d)).length) await removePath(root, dir);
  }
}

/**
 * Do the conversion prepared by prepareConversion. Throws ConversionStopped
 * (with a plain-language message) if it can't finish; the old project is then
 * left as it was.
 */
export async function commitConversion(root, prepared, { device, user, wait = () => sleep(5000), onProgress = () => {} }) {
  const projectId = prepared.projectId || uuid();
  onProgress('Checking nobody else is updating this project\u2026');
  await claim(root, { device, user, wait });
  let committed = false;
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const zipName = `legacy-backup/${stamp}.zip`;
    onProgress('Backing up the old files\u2026');
    await backup(root, prepared.files, zipName);
    onProgress('Saving the updated project\u2026');
    // Each conversion writes its own baseline file, so two that raced (cloud lag
    // beat the claim) never overwrite each other's; their contents merge.
    const written = await writeProjectFolder(root, {
      projectId, created: prepared.created, docs: prepared.docs, shape: prepared.shape,
      baselineName: `conversion-${device}.json`, skipOriginals: true, writeFormat: false,
    });
    onProgress('Checking the updated project\u2026');
    await verify(root, prepared, written);
    if (!(await unchangedSince(root, prepared))) {
      throw new ConversionStopped('changed', 'Someone saved changes to this project while it was being updated, so it wasn\u2019t finished. Ask everyone to close the project, then try again.');
    }
    if (await alreadyConverted(root)) throw new ConversionStopped('done', ALREADY);
    await writePath(root, 'koali/migrated.json', JSON.stringify({
      from: 'koali-json', at: new Date().toISOString(), by: user?.id || null, backup: zipName,
      files: prepared.paths, summary: prepared.summary,
    }, null, 2));
    if (await readPath(root, 'koali/format.json').catch(() => 'unreadable')) throw new ConversionStopped('done', ALREADY);
    await writePath(root, 'koali/format.json', written.formatText); // the commit point
    committed = true;
    // Tell anyone about to start that it's done (kept, unlike a claim).
    await writePath(root, `koali/converting/${device}.json`, JSON.stringify({ device, user: user?.id || null, name: user?.displayName || null, at: new Date().toISOString(), done: true }));
    // Remove the old files, keeping (in a "-late" backup) any an old tab saved since the check.
    const { late } = await tidyLeftovers(root);
    return { format: written.format, backup: zipName, report: written.report, late };
  } finally {
    if (!committed) await removePath(root, `koali/converting/${device}.json`);
  }
}

/**
 * After a conversion: old files still in the folder (an interrupted clean-up,
 * or an old Koali tab that kept saving) are removed if they match the backup,
 * or moved into a "-late" backup if they don't. Returns how many were changed
 * after the update (they are kept, not merged).
 */
export async function tidyLeftovers(root) {
  const migrated = await readPath(root, 'koali/migrated.json').catch(() => null);
  if (!migrated) return { late: 0 };
  const paths = await listLegacyFiles(root);
  if (!paths.length) return { late: 0 };
  let info;
  try { info = JSON.parse(migrated.text); } catch { return { late: 0 }; }
  let backupFiles = {};
  try {
    const zip = await readPath(root, info.backup);
    backupFiles = unzipSync(new Uint8Array(await zip.file.arrayBuffer()));
  } catch { /* backup unreadable: treat everything as late */ }
  const { files, unreadable } = await readFiles(root, paths);
  const late = {};
  for (const p of paths) if (files[p] && !same(files[p], backupFiles[p])) late[p] = files[p];
  if (Object.keys(late).length) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const zipName = `legacy-backup/${stamp}-late.zip`;
    await writePath(root, zipName, zipSync(late, { level: 6 }));
    // Only delete them once the zip has been read back.
    const back = await readPath(root, zipName).catch(() => null);
    const unzipped = back ? unzipSync(new Uint8Array(await back.file.arrayBuffer())) : {};
    if (Object.keys(late).some(p => !same(unzipped[p], late[p]))) return { late: 0 };
  }
  // A file that can't be read right now (still downloading) is left for next time.
  await removeAll(root, paths.filter(p => !unreadable.includes(p)));
  return { late: Object.keys(late).length };
}

/**
 * Rebuild a document's text from its original file, if that gives back exactly
 * the text its coding was made on. A document whose original was missing when
 * the project was updated has nothing to check against: any text from its
 * original is accepted (its passages stay under Needs checking).
 */
export async function repairText(root, source, { buildFromOriginal }) {
  if (!source.originalFile || (!source.textSha && !source.textMissing)) return false;
  const dir = await getDir(root, 'sources');
  const r = dir ? await readText(dir, source.originalFile).catch(() => null) : null;
  if (!r) return false;
  const text = await buildFromOriginal(r.file, source.type);
  if (typeof text !== 'string' || (source.textSha && (await sha256(text)) !== source.textSha)) return false;
  if (!source.textSha && !text.length) return false;
  await writePath(root, `sources/${source.textFile}`, text);
  return true;
}
