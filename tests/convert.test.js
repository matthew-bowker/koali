// Updating old-format projects: a full conversion, and every way it must stop
// safely (someone else converting, someone still saving, missing files).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { memDir, put, snapshot } from './helpers/mem-fs.js';
import { prepareConversion, commitConversion, tidyLeftovers, readClaims, ConversionStopped } from '../app/js/project/convert.js';
import { detectFolder } from '../app/js/project/folder.js';
import { buildLegacyMapping } from '../app/js/project/legacy-remap.js';
import { parseVTT } from '../app/js/parsers/vtt.js';
import { createEngine } from '../app/js/sync/engine.js';
import { createJournalIO } from '../app/js/sync/journal-io.js';
import { createProjector } from '../app/js/sync/projection.js';
import { readPath } from '../app/js/sync/fs.js';
import { passagesPoint } from '../app/js/components/convert-dialog.js';

const g = (n) => `ffffffff-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = { id: g(900), displayName: 'Matt' };
const enc = (s) => new TextEncoder().encode(s);
const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Ann>I like my job a lot\n\n00:00:04.000 --> 00:00:06.000\n<v Bob>Marking is the worst\n';
const PLAIN = 'Alpha beta gamma delta. Second sentence here.';

/** A project as old Koali saved it, with passages at the offsets the old viewer used. */
async function legacyProject({ withMissingDoc = false } = {}) {
  const root = memDir('old');
  const vttOld = buildLegacyMapping('transcript-vtt', await parseVTT(VTT)).oldText;
  const at = (text, sub) => [text.indexOf(sub), text.indexOf(sub) + sub.length];
  const [a1, a2] = at(PLAIN, 'beta gamma');
  const [b1, b2] = at(vttOld, 'like my job');
  const [c1, c2] = at(vttOld, 'the worst');
  const sources = [
    { id: g(20), filename: 'plain.txt', title: 'Plain', type: 'text', size: PLAIN.length },
    { id: g(21), filename: 'talk.vtt', title: 'Talk', type: 'transcript-vtt', size: VTT.length },
    ...(withMissingDoc ? [{ id: g(22), filename: 'gone.txt', title: 'Gone', type: 'text', size: 10 }] : []),
  ];
  await put(root, 'koali.json', JSON.stringify({ koaliVersion: '1.0', projectId: g(1), name: 'Old study', creators: [ME.id], created: '2026-01-01T00:00:00.000Z' }));
  await put(root, 'codebook.json', JSON.stringify({ codes: [
    { id: g(10), name: 'Work', parentId: null }, { id: g(11), name: 'Joy', parentId: g(10) },
    { id: g(12), name: 'Gone', deleted: true }, { id: g(13), name: 'Orphan', parentId: g(12) },
  ] }));
  await put(root, 'sources/manifest.json', JSON.stringify({ sources, groups: [{ id: g(70), name: 'Wave 1', sourceIds: [g(20)] }] }));
  await put(root, 'sources/plain.txt', PLAIN);
  await put(root, 'sources/talk.vtt', VTT);
  await put(root, `coding/${g(20)}.coding.json`, JSON.stringify({ segments: [{ id: g(30), codeId: g(10), start: { offset: a1 }, end: { offset: a2 }, text: 'beta gamma', createdBy: ME.id, noteId: g(50) }] }));
  await put(root, `coding/${g(21)}.coding.json`, JSON.stringify({ segments: [
    { id: g(31), codeId: g(11), start: { offset: b1 }, end: { offset: b2 }, text: 'like my job', createdBy: g(901) },
    { id: g(32), codeId: g(13), start: { offset: c1 }, end: { offset: c2 }, text: 'the worst', createdBy: g(901) },
  ] }));
  if (withMissingDoc) await put(root, `coding/${g(22)}.coding.json`, JSON.stringify({ segments: [{ id: g(33), codeId: g(10), start: { offset: 0 }, end: { offset: 4 }, text: 'lost', createdBy: ME.id }] }));
  await put(root, 'notes/manifest.json', JSON.stringify({ notes: [{ id: g(50) }] }));
  await put(root, `notes/${g(50)}.json`, JSON.stringify({ id: g(50), title: 'On beta', content: '<p>n</p>', linkedTo: null, createdBy: ME.id }));
  await put(root, 'themes.json', JSON.stringify({ themes: [{ id: g(60), name: 'Feelings', color: '#8B5CF6', codeIds: [g(11)] }] }));
  await put(root, 'queries/saved-queries.json', JSON.stringify({ queries: [{ id: g(80), name: 'Q', query: { codes: [g(10)] } }] }));
  await put(root, 'settings.json', JSON.stringify({ users: {} }));
  await put(root, '.koali/sync-log.json', JSON.stringify({ pendingConflicts: [] }));
  return root;
}

/** A storage stand-in for the conversion: no browser cache, originals read from the folder. */
const storageFor = (root) => ({
  getCached: async () => null,
  readFile: async (path) => {
    const r = await readPath(root, path);
    if (!r) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
    return r.file;
  },
});

async function openConverted(root) {
  const fmt = JSON.parse((await readPath(root, 'koali/format.json')).text);
  const engine = createEngine({ projectId: fmt.projectId, device: 'reader', user: ME.id, writer: 'w' });
  const io = createJournalIO({ root, engine });
  await io.readBaselines();
  await io.poll({ full: true });
  const texts = new Map();
  for (const key of engine.store.keys('source')) {
    const id = key.slice(7);
    const r = await readPath(root, `sources/${engine.store.get(key).i.textFile}`);
    if (r) texts.set(id, r.text);
  }
  return createProjector().project(engine.store, { texts, me: ME.id });
}

test('converting an old project: everything placed, backed up, old files gone, originals kept', async () => {
  const root = await legacyProject();
  const before = await snapshot(root);
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  assert.equal(prepared.summary.passages, 3);
  assert.equal(prepared.summary.placed, 3);
  assert.equal(prepared.summary.unplaced, 0);
  const { backup } = await commitConversion(root, prepared, { device: 'dev-a', user: ME, wait: async () => {} });

  assert.equal((await detectFolder(root)).kind, 'v2');
  const after = await snapshot(root);
  for (const p of ['koali.json', 'codebook.json', 'themes.json', 'settings.json', 'sources/manifest.json', `coding/${g(20)}.coding.json`, '.koali/sync-log.json']) assert.ok(!(p in after), `${p} removed`);
  assert.deepEqual([...after['sources/plain.txt']], [...before['sources/plain.txt']], 'originals untouched');
  assert.deepEqual([...after['sources/talk.vtt']], [...before['sources/talk.vtt']]);
  const zip = unzipSync(after[backup]);
  for (const p of prepared.paths) assert.deepEqual([...zip[p]], [...before[p]], `${p} backed up byte for byte`);
  const claims = Object.keys(after).filter(p => p.startsWith('koali/converting/'));
  assert.deepEqual(claims, ['koali/converting/dev-a.json'], 'only our claim, now marked done');
  assert.equal(JSON.parse(new TextDecoder().decode(after[claims[0]])).done, true);

  const v = await openConverted(root);
  const texts = Object.values(v.codings).flatMap(c => c.segments).map(s => s.text).sort();
  assert.deepEqual(texts, ['beta gamma', 'like my job', 'the worst']);
  assert.equal(v.codebook.codes.find(c => c.name === 'Orphan').parentId, null, 'a code whose parent was deleted moves to the top');
  assert.equal(Object.values(v.codings).flatMap(c => c.segments).find(s => s.id === g(30)).noteId, g(50), 'the passage’s note became a note link');
  assert.equal(v.project.lead, ME.id);
  assert.deepEqual(v.sources.groups.map(x => x.name), ['Wave 1']);
  assert.deepEqual(v.themes.themes.map(t => t.codeIds), [[g(11)]]);
  assert.equal(v.queries.saved[0].name, 'Q');
  assert.ok(v.project.users.some(u => u.id === ME.id && u.name === 'Matt'));
  assert.ok(v.project.users.some(u => u.id === g(901)), 'other coders are kept (unnamed for now)');
  assert.equal(v.sources.manifest.find(s => s.title === 'Talk').originalFile, 'talk.vtt');
});

test('someone saving the old project during the update stops it, and nothing is lost', async () => {
  const root = await legacyProject();
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  await assert.rejects(
    commitConversion(root, prepared, { device: 'dev-a', user: ME, wait: async () => { await put(root, 'codebook.json', JSON.stringify({ codes: [{ id: g(10), name: 'Edited meanwhile' }] })); } }),
    (e) => e instanceof ConversionStopped && e.reason === 'changed',
  );
  const found = await detectFolder(root);
  assert.equal(found.kind, 'legacy', 'still the old project');
  assert.match((await readPath(root, 'codebook.json')).text, /Edited meanwhile/, 'the old tab’s change is still there');
});

test('a second person converting at the same time stops instead of racing', async () => {
  const root = await legacyProject();
  await put(root, 'koali/converting/other-device.json', JSON.stringify({ device: 'other-device', name: 'Sam', at: new Date(Date.now() - 1000).toISOString() }));
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  await assert.rejects(commitConversion(root, prepared, { device: 'dev-a', user: ME, wait: async () => {} }),
    (e) => e.reason === 'claimed' && /Sam is updating/.test(e.message));
  assert.equal((await detectFolder(root)).kind, 'legacy');
  assert.deepEqual((await readClaims(root)).map(c => c.device), ['other-device'], 'our claim was withdrawn');
});

test('a document whose file is missing keeps its passages as "couldn’t be placed"', async () => {
  const root = await legacyProject({ withMissingDoc: true });
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  assert.deepEqual(prepared.summary.missingDocs, [{ title: 'Gone', problem: 'missing' }]);
  assert.equal(prepared.summary.unplaced, 1);
  await commitConversion(root, prepared, { device: 'dev-a', user: ME, wait: async () => {} });
  const v = await openConverted(root);
  const gone = v.sources.manifest.find(s => s.title === 'Gone');
  assert.ok(gone && gone.textMissing && gone.textSha === null, 'marked as having no text yet (nothing to check it against)');
  assert.deepEqual(v.review.unplaced.map(r => r.segment.text), ['lost']);
});

test('old files reappearing after the update are removed if unchanged, kept in a late backup if not', async () => {
  const root = await legacyProject();
  const before = await snapshot(root);
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  await commitConversion(root, prepared, { device: 'dev-a', user: ME, wait: async () => {} });
  await put(root, 'koali.json', before['koali.json']);                // an interrupted clean-up
  await put(root, 'codebook.json', JSON.stringify({ codes: [] }));    // an old tab saved afterwards
  const { late } = await tidyLeftovers(root);
  assert.equal(late, 1);
  const after = await snapshot(root);
  assert.ok(!('koali.json' in after) && !('codebook.json' in after));
  const lateZip = Object.keys(after).find(p => /legacy-backup\/.*-late\.zip$/.test(p));
  assert.ok(lateZip);
  assert.deepEqual(Object.keys(unzipSync(after[lateZip])), ['codebook.json']);
});

test('a conversion interrupted before the commit point runs again cleanly', async () => {
  const root = await legacyProject();
  const before = await snapshot(root);
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  await commitConversion(root, prepared, { device: 'dev-a', user: ME, wait: async () => {} });
  // Rewind to "everything written except the commit": old files back, no format.json, a stale claim of ours.
  const { removePath } = await import('../app/js/sync/fs.js');
  await removePath(root, 'koali/format.json');
  await removePath(root, 'koali/migrated.json');
  for (const p of prepared.paths) await put(root, p, before[p]);
  await put(root, 'koali/converting/dev-a.json', JSON.stringify({ device: 'dev-a', at: new Date().toISOString() }));
  assert.equal((await detectFolder(root)).kind, 'legacy', 'without format.json it is still the old project');
  const again = await prepareConversion(root, { storage: storageFor(root), user: ME });
  await commitConversion(root, again, { device: 'dev-a', user: ME, wait: async () => {} });
  assert.equal((await detectFolder(root)).kind, 'v2');
  const v = await openConverted(root);
  assert.equal(Object.values(v.codings).flatMap(c => c.segments).length, 3);
});

test('the update dialog says plainly whether highlights stay on the same words', () => {
  assert.equal(passagesPoint({ passages: 0, placed: 0, check: 0 }), 'There are no coded passages yet.');
  assert.equal(passagesPoint({ passages: 1, placed: 1, check: 0 }), 'Your coded passage will stay highlighted on the same words as before.');
  assert.equal(passagesPoint({ passages: 8, placed: 8, check: 0 }), 'All 8 coded passages will stay highlighted on the same words as before.');
  // A passage whose text appears more than once is a guess, so it isn't counted as staying put.
  assert.equal(passagesPoint({ passages: 8, placed: 8, check: 1 }), '7 of 8 coded passages will stay highlighted on the same words as before. The other one needs a check:');
  assert.equal(passagesPoint({ passages: 8, placed: 6, check: 1 }), '5 of 8 coded passages will stay highlighted on the same words as before. The other 3 need a check:');
  assert.equal(passagesPoint({ passages: 1, placed: 0, check: 0 }), 'Your coded passage needs a check after the update:');
});
