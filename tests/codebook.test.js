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
