// Regression tests from the adversarial review of working together (sync core).
// Each was a reproduction of a data-loss or divergence bug; they now check the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const R = new URL('..', import.meta.url).href.replace(/\/$/, '');
const { memDir, snapshot, put } = await import(`${R}/tests/helpers/mem-fs.js`);
const { createEngine } = await import(`${R}/app/js/sync/engine.js`);
const { createProjector } = await import(`${R}/app/js/sync/projection.js`);
const { createOps } = await import(`${R}/app/js/sync/ops.js`);
const { createJournalIO } = await import(`${R}/app/js/sync/journal-io.js`);
const { shapeToBaseline } = await import(`${R}/app/js/sync/baseline.js`);
const { serializeBaseline } = await import(`${R}/app/js/sync/schema.js`);
const g = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const baselineText = serializeBaseline({ projectId: g(1), entities: shapeToBaseline({ project: { name: 'P' }, users: [], codes: [{ id: g(10), name: 'A' }, { id: g(11), name: 'B' }], sources: [], segments: [], notes: [], themes: [], groups: [], queries: [] }).entities });
let t = 1_750_000_000_000;
async function mk(root, writer, user) {
  const engine = createEngine({ projectId: g(1), device: 'same', user, writer, now: () => ++t });
  const projector = createProjector();
  const view = () => projector.project(engine.store, { texts: new Map(), me: user });
  const io = createJournalIO({ root, engine, now: () => t });
  await io.readBaselines(); await io.openOwn(); await io.poll({ full: true });
  return { engine, view, ops: createOps(engine, { view }), io };
}
const copy = async (from, to, path) => put(to, path, (await snapshot(from))[path]);
test('two machines sharing a device id with equal sequence numbers: the second forks, nothing is overwritten', async () => {
  const r1 = memDir('m1'), r2 = memDir('m2');
  for (const r of [r1, r2]) await put(r, 'koali/baseline/b.json', baselineText);
  const A = await mk(r1, 'wA', g(901));
  A.ops.updateCode(g(10), { name: 'A1' }); await A.io.flush();          // seq 1 on m1
  await copy(r1, r2, 'koali/coders/same/head.json');
  const B = await mk(r2, 'wB', g(902));                                  // adopts seq 1
  A.ops.updateCode(g(10), { name: 'A2' }); await A.io.flush();           // seq 2 on m1
  B.ops.updateCode(g(11), { name: 'B work' }); await B.io.flush();       // seq 2 on m2 (B hasn't seen A's seq 2)
  await copy(r2, r1, 'koali/coders/same/head.json');                     // cloud: B's copy wins on m1
  A.ops.updateCode(g(10), { name: 'A3' }); await A.io.flush();           // A: head seq 2 by wB, ownHeadSeq 2 -> no fork
  await copy(r1, r2, 'koali/coders/same/head.json');
  const reader = await mk(r1, 'reader', g(903));
  reader.engine.journal.fork('reader-dev', 'reader'); await reader.io.poll({ full: true });
  const names = Object.fromEntries(reader.view().codebook.codes.map(c => [c.id, c.name]));
  assert.equal(A.engine.device === 'same', false, 'A should have forked');
  assert.equal(names[g(11)], 'B work', 'B\'s work survives');
});
