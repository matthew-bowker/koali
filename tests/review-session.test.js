// Regression tests from the adversarial review of working together (sync core).
// Each was a reproduction of a data-loss or divergence bug; they now check the fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const R = new URL('..', import.meta.url).href.replace(/\/$/, '');
const { memDir, put } = await import(`${R}/tests/helpers/mem-fs.js`);
const { openSession } = await import(`${R}/app/js/sync/session.js`);
const { shapeToBaseline } = await import(`${R}/app/js/sync/baseline.js`);
const { serializeBaseline } = await import(`${R}/app/js/sync/schema.js`);

const g = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;
const shape = () => ({
  project: { name: 'S', lead: g(901) }, users: [{ id: g(901), name: 'Ann' }],
  codes: [{ id: g(10), name: 'A' }], sources: [], segments: [], notes: [], themes: [], groups: [], queries: [],
});

function fakeState() {
  const data = {};
  return {
    get: (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data),
    set: (p, v) => { const ks = p.split('.'); let o = data; for (const k of ks.slice(0, -1)) o = (o[k] ||= {}); o[ks.at(-1)] = v; },
    batch: (fn) => fn(),
  };
}

test('closing while a save is in flight still saves the newest edit', async () => {
  const root = memDir('d');
  const btext = serializeBaseline({ projectId: g(1), entities: shapeToBaseline(shape()).entities });
  await put(root, 'koali/baseline/conversion.json', btext);
  const format = { projectId: g(1), created: null, baseline: null, files: [] };
  const s1 = await openSession({ root, state: fakeState(), format, user: { id: g(901) } });
  // Gate head.json writes.
  const dir = await (await (await root.getDirectoryHandle('koali')).getDirectoryHandle('coders', { create: true })).getDirectoryHandle(s1.engine.device, { create: true });
  const orig = dir.getFileHandle.bind(dir);
  let release; const gate = new Promise(r => { release = r; });
  dir.getFileHandle = async (n, o) => {
    const h = await orig(n, o);
    if (n === 'head.json' && o?.create) {
      const cw = h.createWritable.bind(h);
      return { kind: 'file', name: n, getFile: h.getFile.bind(h), createWritable: async () => { const w = await cw(); return { write: w.write, abort: w.abort, close: async () => { await gate; return w.close(); } }; } };
    }
    return h;
  };
  s1.ops.updateCode(g(10), { name: 'first edit' });
  const inflight = s1.flush();
  await new Promise(r => setTimeout(r, 5));
  s1.ops.updateCode(g(10), { name: 'last edit before closing' });
  const closing = s1.close();
  release();
  await closing; await inflight;
  dir.getFileHandle = orig;
  const s2 = await openSession({ root, state: fakeState(), format, user: { id: g(901) } });
  const name = s2.view.codebook.codes.find(c => c.id === g(10)).name;
  await s2.close();
  assert.equal(name, 'last edit before closing');
});
