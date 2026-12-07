// Regression tests from the adversarial review of updating old projects.
// Each started as a reproduction of a way the update could lose or mix up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { memDir, put, snapshot } from './helpers/mem-fs.js';
import { prepareConversion, commitConversion, repairText, readClaims } from '../app/js/project/convert.js';
import { detectFolder, missingFiles } from '../app/js/project/folder.js';
import { createEngine } from '../app/js/sync/engine.js';
import { createJournalIO } from '../app/js/sync/journal-io.js';
import { createProjector } from '../app/js/sync/projection.js';
import { readPath, writePath } from '../app/js/sync/fs.js';

const g = (n) => `ffffffff-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = { id: g(900), displayName: 'Matt' };
const OTHER = { id: g(901), displayName: 'Roberta' };
const PLAIN = 'Alpha beta gamma delta. Second sentence here.';
const noWait = async () => {};

async function legacyProject(opts) {
  const root = memDir('old', opts);
  const at = (text, sub) => [text.indexOf(sub), text.indexOf(sub) + sub.length];
  const [a1, a2] = at(PLAIN, 'beta gamma');
  await put(root, 'koali.json', JSON.stringify({ koaliVersion: '1.0', projectId: g(1), name: 'Old study', creators: [ME.id] }));
  await put(root, 'codebook.json', JSON.stringify({ codes: [{ id: g(10), name: 'Work', parentId: null }] }));
  await put(root, 'sources/manifest.json', JSON.stringify({ sources: [{ id: g(20), filename: 'plain.txt', title: 'Plain', type: 'text', size: PLAIN.length }] }));
  await put(root, 'sources/plain.txt', PLAIN);
  await put(root, `coding/${g(20)}.coding.json`, JSON.stringify({ segments: [{ id: g(30), codeId: g(10), start: { offset: a1 }, end: { offset: a2 }, text: 'beta gamma', createdBy: ME.id }] }));
  return root;
}
const storageFor = (root, { unreadable = new Set() } = {}) => ({
  getCached: async () => null,
  readFile: async (path) => {
    if (unreadable.has(path)) throw Object.assign(new Error('cloud file not downloaded'), { name: 'NotReadableError' });
    const r = await readPath(root, path);
    if (!r) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
    return r.file;
  },
});
async function openConverted(root, me = ME.id) {
  const fmt = JSON.parse((await readPath(root, 'koali/format.json')).text);
  const engine = createEngine({ projectId: fmt.projectId, device: 'reader', user: me, writer: 'w' });
  const io = createJournalIO({ root, engine });
  await io.readBaselines(); await io.poll({ full: true });
  const texts = new Map();
  for (const key of engine.store.keys('source')) {
    const r = await readPath(root, `sources/${engine.store.get(key).i.textFile}`);
    if (r) texts.set(key.slice(7), r.text);
  }
  return createProjector().project(engine.store, { texts, me });
}

test('a half-synced old file stops the update instead of being read as empty', async () => {
  const root = await legacyProject();
  await put(root, 'codebook.json', '{"codes":[{"id":"' + g(10) + '","name":"Wo');
  const before = await snapshot(root);
  await assert.rejects(prepareConversion(root, { storage: storageFor(root), user: ME }), (e) => e.reason === 'torn' && /codebook\.json/.test(e.message));
  assert.deepEqual(Object.keys(await snapshot(root)).sort(), Object.keys(before).sort(), 'nothing written');
});

test('a document that can’t be read right now (still downloading) stops the update', async () => {
  const root = await legacyProject();
  await assert.rejects(
    prepareConversion(root, { storage: storageFor(root, { unreadable: new Set(['sources/plain.txt']) }), user: ME }),
    (e) => e.reason === 'unreadable' && /Plain/.test(e.message),
  );
});

test('a document whose original is truly missing has no text to check, and can be rebuilt later', async () => {
  const root = await legacyProject();
  const original = (await snapshot(root))['sources/plain.txt'];
  await (await root.getDirectoryHandle('sources')).removeEntry('plain.txt');
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  assert.deepEqual(prepared.summary.missingDocs, [{ title: 'Plain', problem: 'missing' }]);
  await commitConversion(root, prepared, { device: 'a', user: ME, wait: noWait });
  const fmt = JSON.parse((await readPath(root, 'koali/format.json')).text);
  assert.ok(!fmt.files.some(f => f.path === `sources/${g(20)}.txt`), 'not waited for as "still syncing"');
  let v = await openConverted(root);
  const src = v.sources.manifest[0];
  assert.equal(src.textMissing, true);
  assert.equal(src.textSha, null);
  assert.deepEqual(v.review.unplaced.map(r => r.segment.text), ['beta gamma'], 'its passage is kept');
  // The file is put back: the text can now be rebuilt from it.
  await put(root, 'sources/plain.txt', original);
  const ok = await repairText(root, src, { buildFromOriginal: async (file) => file.text() });
  assert.equal(ok, true);
  assert.equal((await readPath(root, `sources/${src.textFile}`)).text, PLAIN);
  assert.deepEqual(await missingFiles(root, (await detectFolder(root)).format), [], 'the rebuilt text never counts as "still syncing"');
  v = await openConverted(root);
  assert.equal(v.sources.manifest[0].textAvailable, true);
});

test('a second update, started from old files that hadn’t been removed yet, is refused', async () => {
  const root = await legacyProject();
  const prepB = await prepareConversion(root, { storage: storageFor(root), user: OTHER });
  const prepA = await prepareConversion(root, { storage: storageFor(root), user: ME });
  const before = await snapshot(root);
  await commitConversion(root, prepA, { device: 'a', user: ME, wait: noWait });
  const after = await snapshot(root);
  for (const p of prepA.paths) await put(root, p, before[p]); // B's copy: A's deletions not synced yet
  await assert.rejects(commitConversion(root, prepB, { device: 'b', user: OTHER, wait: noWait }), (e) => e.reason === 'done');
  const now = await snapshot(root);
  assert.deepEqual([...now['koali/format.json']], [...after['koali/format.json']], 'format.json untouched');
  assert.ok(!Object.keys(now).some(p => p.startsWith('koali/baseline/') && !after[p]), 'no second baseline written');
  assert.equal((await openConverted(root)).project.lead, ME.id);
});

test('a "done" mark from a finished update stops anyone else starting one, even if format.json hasn’t arrived', async () => {
  const root = await legacyProject();
  await writePath(root, 'koali/converting/a.json', JSON.stringify({ device: 'a', name: 'Matt', at: new Date(Date.now() - 3 * 3600e3).toISOString(), done: true }));
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: OTHER });
  await assert.rejects(commitConversion(root, prepared, { device: 'b', user: OTHER, wait: noWait }), (e) => e.reason === 'done');
  assert.equal(await readPath(root, 'koali/format.json'), null);
});

test('two updates that raced anyway write separate baselines, which merge', async () => {
  const root = await legacyProject();
  const prepA = await prepareConversion(root, { storage: storageFor(root), user: ME });
  // B's files never see A's (a cloud app that's offline): simulate by committing B in a copy.
  const rootB = await legacyProject();
  const prepB = await prepareConversion(rootB, { storage: storageFor(rootB), user: OTHER });
  await commitConversion(root, prepA, { device: 'a', user: ME, wait: noWait });
  await commitConversion(rootB, prepB, { device: 'b', user: OTHER, wait: noWait });
  // The cloud then brings B's baseline into A's folder.
  const fromB = await snapshot(rootB);
  for (const p of Object.keys(fromB).filter(p => p.startsWith('koali/baseline/'))) await put(root, p, fromB[p]);
  const files = Object.keys(await snapshot(root)).filter(p => p.startsWith('koali/baseline/')).sort();
  assert.deepEqual(files, ['koali/baseline/conversion-a.json', 'koali/baseline/conversion-b.json']);
  const v = await openConverted(root);
  assert.equal(v.codebook.codes.length, 1);
  assert.deepEqual(Object.values(v.codings).flatMap(c => c.segments).map(s => s.text), ['beta gamma']);
});

test('an old tab saving during clean-up: its save is kept in a "-late" backup', async () => {
  let armed = false, root;
  root = await legacyProject({ onWrite: (name) => { if (armed && name === 'format.json') { armed = false; put(root, 'codebook.json', JSON.stringify({ codes: [{ id: g(10), name: 'Saved by old tab at the last moment' }] })); } } });
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  armed = true;
  const done = await commitConversion(root, prepared, { device: 'a', user: ME, wait: noWait });
  assert.equal(done.late, 1);
  const snap = await snapshot(root);
  const late = Object.keys(snap).filter(p => /^legacy-backup\/.*-late\.zip$/.test(p));
  assert.equal(late.length, 1);
  assert.match(new TextDecoder().decode(unzipSync(snap[late[0]])['codebook.json']), /last moment/);
  assert.ok(!('codebook.json' in snap) && !('koali.json' in snap), 'old files removed once kept');
});

test('a project whose format.json is still arriving is "syncing", never "legacy"', async () => {
  const root = await legacyProject();
  await put(root, 'koali/format.json', '{"format":"koali-folder","vers');
  assert.equal((await detectFolder(root)).kind, 'syncing');
});

test('old files plus a fresh migrated.json (format.json on its way) count as syncing; a stale one doesn’t', async () => {
  const root = await legacyProject();
  await put(root, 'koali/migrated.json', JSON.stringify({ at: new Date().toISOString() }));
  assert.deepEqual(await detectFolder(root), { kind: 'syncing', converting: true });
  await put(root, 'koali/migrated.json', JSON.stringify({ at: new Date(Date.now() - 3600e3).toISOString() }));
  assert.equal((await detectFolder(root)).kind, 'legacy');
});

test('a claim from a computer whose clock is ahead still counts as someone converting now', async () => {
  const root = await legacyProject();
  await writePath(root, 'koali/converting/b.json', JSON.stringify({ device: 'b', name: 'Roberta', at: new Date(Date.now() + 5 * 60e3).toISOString() }));
  const claims = await readClaims(root);
  assert.equal(claims[0].fresh, true);
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  await assert.rejects(commitConversion(root, prepared, { device: 'a', user: ME, wait: noWait }), (e) => e.reason === 'claimed');
});

test('a baseline that’s there but incomplete means "still syncing"', async () => {
  const root = await legacyProject();
  const prepared = await prepareConversion(root, { storage: storageFor(root), user: ME });
  await commitConversion(root, prepared, { device: 'a', user: ME, wait: noWait });
  const { format } = await detectFolder(root);
  assert.deepEqual(await missingFiles(root, format), []);
  // Another baseline (a raced update) only partly downloaded.
  await put(root, 'koali/baseline/conversion-b.json', '{"format":"koali-baseline","schema":1,"entit');
  assert.deepEqual(await missingFiles(root, format), ['koali/baseline/conversion-b.json']);
});
