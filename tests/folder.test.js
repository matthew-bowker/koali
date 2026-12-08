import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDir, put } from './helpers/mem-fs.js';
import { detectFolder, createProjectFolder, missingFiles, writeProjectFolder } from '../app/js/project/folder.js';
import { readPath, removePath } from '../app/js/sync/fs.js';

const g = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('detectFolder tells new, old, empty and other folders apart', async () => {
  const empty = memDir('e');
  await put(empty, '.DS_Store', 'x');
  assert.equal((await detectFolder(empty)).kind, 'empty');
  const legacy = memDir('l');
  await put(legacy, 'koali.json', '{}');
  assert.equal((await detectFolder(legacy)).kind, 'legacy');
  const other = memDir('o');
  await put(other, 'thesis.docx', 'x');
  assert.equal((await detectFolder(other)).kind, 'other');
  const v2 = memDir('v');
  const format = await createProjectFolder(v2);
  const found = await detectFolder(v2);
  assert.equal(found.kind, 'v2');
  assert.equal(found.format.projectId, format.projectId);
  await put(v2, 'koali/format.json', JSON.stringify({ format: 'koali-folder', version: 99, projectId: 'p' }));
  assert.equal((await detectFolder(v2)).kind, 'newer');
});

test('a project whose files haven’t all arrived is reported as still syncing', async () => {
  const root = memDir('r');
  const docs = [
    { entry: { id: g(1), textFile: `${g(1)}.txt`, title: 'One' }, text: 'Hello world', render: null, original: null },
    { entry: { id: g(2), textFile: `${g(2)}.txt`, title: 'Two', renderFile: `${g(2)}.render.json` }, text: 'Second', render: { v: 1, kind: 'plain' }, original: { file: `${g(2)}.original.docx`, bytes: new Uint8Array([1, 2, 3]) } },
  ];
  const shape = { project: { name: 'P', lead: g(9) }, users: [], codes: [{ id: g(10), name: 'C' }], segments: [{ id: g(20), sourceId: g(1), codeId: g(10), start: { offset: 0 }, end: { offset: 5 } }], notes: [], themes: [], groups: [], queries: [] };
  const { format } = await writeProjectFolder(root, { projectId: g(100), docs, shape });
  assert.deepEqual(await missingFiles(root, format), []);
  assert.equal(format.files.length, 2);
  assert.ok(format.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256)));
  // A text file still downloading (shorter than listed) or not there yet.
  await put(root, `sources/${g(1)}.txt`, 'Hello');
  await removePath(root, `koali/baseline/import.json`);
  const missing = await missingFiles(root, format);
  assert.deepEqual(missing.sort(), [`koali/baseline/import.json`, `sources/${g(1)}.txt`].sort());
  // format.json is the last thing written.
  assert.ok((await readPath(root, 'koali/format.json')).text.includes('"baseline"'));
});
