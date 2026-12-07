/**
 * The project folder (format v2): what kind of folder this is, making a new
 * one, and writing an imported project into one.
 *
 *   koali/format.json is the commit marker and is always written last. It lists
 *   the files the project can't open without (the baseline, document texts),
 *   so a teammate whose cloud app hasn't delivered them yet sees "still
 *   syncing" instead of a half-empty project.
 */
import { getDir, list, readPath, writePath, sha256 } from '../sync/fs.js';
import { parseFormat, parseBaseline, FOLDER_FORMAT, FOLDER_VERSION, serializeBaseline } from '../sync/schema.js';
import { shapeToBaseline } from '../sync/baseline.js';
import { uuid } from '../utils/uuid.js';

const SYSTEM_FILES = /^(\.DS_Store|\.localized|Thumbs\.db|desktop\.ini|\._.*)$/i;

/** How long a finished conversion's format.json may take to arrive before the old files count as not converted. */
export const CONVERT_ARRIVAL_MS = 10 * 60 * 1000;

/**
 * 'v2' | 'newer' | 'legacy' | 'syncing' | 'empty' | 'other', plus the parsed
 * format for v2. 'syncing': a format.json (or a conversion) that's still
 * arriving from the cloud. Never 'legacy' then: converting again would clash.
 */
export async function detectFolder(root, { now = Date.now() } = {}) {
  let f;
  try { f = await readPath(root, 'koali/format.json'); } catch { return { kind: 'syncing' }; }
  if (f) {
    const format = parseFormat(f.text);
    if (format) return { kind: format.newer ? 'newer' : 'v2', format };
    return { kind: 'syncing' }; // there, but not all of it yet
  }
  const legacy = await readPath(root, 'koali.json').catch(() => null);
  if (legacy) {
    // Someone finished updating it, but their format.json hasn't arrived here yet.
    const migrated = await readPath(root, 'koali/migrated.json').catch(() => null);
    if (migrated) {
      let at = NaN;
      try { at = Date.parse(JSON.parse(migrated.text).at); } catch { /* half-arrived */ }
      if (!(Math.abs(now - at) > CONVERT_ARRIVAL_MS)) return { kind: 'syncing', converting: true };
    }
    return { kind: 'legacy' };
  }
  const names = (await list(root)).map(([n]) => n).filter(n => !SYSTEM_FILES.test(n));
  return { kind: names.length ? 'other' : 'empty' };
}

export async function isEmptyFolder(dir) {
  for (const [name] of await list(dir)) if (!SYSTEM_FILES.test(name)) return false;
  return true;
}

function formatText({ projectId, created, baseline = null, files = [] }) {
  return JSON.stringify({ format: FOLDER_FORMAT, version: FOLDER_VERSION, projectId, created, baseline, files }, null, 2);
}

/** A new, empty project. Returns its format. */
export async function createProjectFolder(root) {
  const format = { projectId: uuid(), created: new Date().toISOString(), baseline: null, files: [] };
  await getDir(root, 'sources', { create: true });
  await getDir(root, 'koali/coders', { create: true });
  await writePath(root, 'koali/format.json', formatText(format));
  return parseFormat(formatText(format));
}

/** Files listed in format.json that aren't here yet (or are still arriving). */
export async function missingFiles(root, format) {
  const needed = [...(format.baseline ? [{ path: `koali/baseline/${format.baseline.name}`, size: format.baseline.size, baseline: true }] : []), ...format.files];
  const missing = [];
  for (const f of needed) {
    const parts = f.path.split('/');
    const dir = await getDir(root, parts.slice(0, -1).join('/'));
    let ok = false;
    if (dir) {
      try {
        const file = await (await dir.getFileHandle(parts[parts.length - 1])).getFile();
        ok = f.size == null || file.size === f.size;
        // The baseline must also be complete (a newer one is the session's to report).
        if (ok && f.baseline) { const p = parseBaseline(await file.text()); ok = p.ok || p.reason === 'newer'; }
      } catch { ok = false; }
    }
    if (!ok) missing.push(f.path);
  }
  // Any other baseline here (e.g. from two updates that raced) must be complete too:
  // the project is read from all of them.
  const dir = await getDir(root, 'koali/baseline');
  for (const [name, h] of await list(dir)) {
    const path = `koali/baseline/${name}`;
    if (h.kind !== 'file' || !name.endsWith('.json') || needed.some(f => f.path === path)) continue;
    let ok = false;
    try { const p = parseBaseline(await (await h.getFile()).text()); ok = p.ok || p.reason === 'newer'; } catch { ok = false; }
    if (!ok) missing.push(path);
  }
  return missing;
}

/**
 * Write a project converted in memory (REFI import or old-format conversion):
 * documents first, then the baseline, then format.json last.
 *
 * `docs`: [{ entry, text, render, original:{file, bytes}|null }]
 * `shape`: the rest, as shapeToBaseline takes it (sources come from `docs`).
 */
export async function writeProjectFolder(root, { projectId, created, docs, shape, baselineName = 'import.json', onProgress = () => {}, skipOriginals = false, writeFormat = true }) {
  const files = [];
  const entries = [];
  let n = 0;
  const total = docs.length + 2;
  for (const d of docs) {
    onProgress(n++, total);
    // A document whose text couldn't be made (its original is missing) has no
    // text to check against yet: its .txt is empty until it's rebuilt.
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
  await getDir(root, 'koali/coders', { create: true });
  const baseline = { name: baselineName, size: new TextEncoder().encode(baselineText).length, sha256: await sha256(baselineText) };
  onProgress(n++, total);
  const text = formatText({ projectId, created: created || new Date().toISOString(), baseline, files });
  // The commit point: written last (or left to the caller, who has more checks to make first).
  if (writeFormat) await writePath(root, 'koali/format.json', text);
  onProgress(total, total);
  return { format: parseFormat(text), formatText: text, report, entries, baselineText };
}

/** A REFI import result (refiToKoali) as the shape a baseline is made from. */
export function importResultToShape(result, { lead }) {
  const p = result.project || {};
  return {
    project: { name: p.name, description: p.description, settings: p.settings, lead: lead || null, independentCoding: false, created: p.created },
    users: Array.isArray(p.users) ? p.users : [],
    codes: result.codebook.codes,
    segments: Object.entries(result.codings).flatMap(([sourceId, c]) => c.segments.map(s => ({ ...s, sourceId }))),
    notes: Object.values(result.notes.items),
    themes: result.themes.themes,
    groups: result.groups,
    queries: result.queries.saved,
  };
}
