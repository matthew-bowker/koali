import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveCode, mergeCodes, codesToTree, isSelfOrDescendant } from '../app/js/models/codebook.js';

const code = (id, parentId = null) => ({ id, name: id, parentId, children: [], deleted: false });
const names = (tree) => tree.map(n => [n.id, names(n.childNodes)]);

test('moving a code under itself or a descendant is refused', () => {
  const codes = [code('A'), code('B', 'A'), code('C', 'B')];
  assert.equal(moveCode(codes, 'A', 'C'), codes);
  assert.equal(moveCode(codes, 'A', 'A'), codes);
  const moved = moveCode(codes, 'C', null);
  assert.deepEqual(names(codesToTree(moved)), [['A', [['B', []]]], ['C', []]]);
  assert.deepEqual(moved.find(c => c.id === 'B').children, []);
});

test('merging a parent into its own child keeps everything in the tree', () => {
  const codes = [code('Root'), code('P', 'Root'), code('C1', 'P'), code('C2', 'P'), code('G', 'C1')];
  const { codes: out } = mergeCodes(codes, 'P', 'G');
  // C1 is on the path to G, so it moves up to P's parent; C2 moves under G.
  assert.deepEqual(names(codesToTree(out)), [['Root', [['C1', [['G', [['C2', []]]]]]]]]);
  for (const c of out.filter(c => !c.deleted)) assert.ok(!isSelfOrDescendant(out, c.id, out.find(x => x.id === c.id).parentId) || c.parentId == null, `${c.id} in a loop`);
});

test('ordinary merge moves sub-codes to the target', () => {
  const codes = [code('A'), code('A1', 'A'), code('B')];
  const { codes: out } = mergeCodes(codes, 'A', 'B');
  assert.deepEqual(names(codesToTree(out)), [['B', [['A1', []]]]]);
  assert.deepEqual(out.find(c => c.id === 'B').children, ['A1']);
});

test('codes caught in a loop or under a missing parent still appear in the tree', () => {
  const codes = [code('X', 'Y'), code('Y', 'X'), code('Z', 'missing'), code('K', 'X')];
  const tree = codesToTree(codes);
  const all = []; (function walk(ns) { for (const n of ns) { all.push(n.id); walk(n.childNodes); } })(tree);
  assert.deepEqual(all.sort(), ['K', 'X', 'Y', 'Z']);
  assert.deepEqual(tree.find(n => n.id === 'X').childNodes.map(n => n.id), ['K'], 'K stays under X');
});

test('new codes and themes get the least-used colour, not the same one after every reload', async () => {
  const { nextColor, CODE_COLORS, leastUsedColor } = await import('../app/js/models/codebook.js');
  const { nextThemeColor, THEME_COLORS } = await import('../app/js/models/theme.js');
  // Each call looks at what's already there (a reload changes nothing).
  const made = [];
  for (let i = 0; i < CODE_COLORS.length; i++) made.push({ color: nextColor(made) });
  assert.equal(new Set(made.map(c => c.color)).size, CODE_COLORS.length, 'every palette colour once before any repeats');
  assert.equal(nextColor([{ color: CODE_COLORS[0] }]), CODE_COLORS[1]);
  assert.equal(nextColor([{ color: CODE_COLORS[0].toLowerCase() }]), CODE_COLORS[1], 'case doesn’t matter');
  assert.equal(nextColor([{ color: '#123456' }, { color: null }]), CODE_COLORS[0], 'colours outside the palette are ignored');
  assert.equal(leastUsedColor(['#A00000', '#00A000'], ['#A00000', '#A00000', '#00A000']), '#00A000');
  assert.equal(nextThemeColor([{ color: THEME_COLORS[0] }, { color: THEME_COLORS[1] }]), THEME_COLORS[2]);
});

test('a code or theme created without a colour gets a varied one', async () => {
  const { createEngine } = await import('../app/js/sync/engine.js');
  const { createProjector } = await import('../app/js/sync/projection.js');
  const { createOps } = await import('../app/js/sync/ops.js');
  const engine = createEngine({ projectId: 'p', device: 'd', user: 'u', writer: 'w' });
  const projector = createProjector();
  let cached = null;
  engine.onChange(() => { cached = null; });
  const view = () => cached || (cached = projector.project(engine.store, { me: 'u' }));
  const ops = createOps(engine, { view });
  for (let i = 0; i < 5; i++) ops.createCode({ name: `C${i}` });
  assert.equal(new Set(view().codebook.codes.map(c => c.color)).size, 5);
  ops.createTheme({ name: 'T1' }); ops.createTheme({ name: 'T2' });
  assert.equal(new Set(view().themes.themes.map(t => t.color)).size, 2);
});
