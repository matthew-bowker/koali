import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { uuidv5, normalizeGuid, isUuid } from '../app/js/utils/uuid.js';

test('uuidv5 matches Python reference implementation', () => {
  const ns = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'; // RFC 4122 DNS namespace
  for (const name of ['example.org', '', 'ünïcødé 😀', 'x'.repeat(200)]) {
    const ref = execFileSync('python3', ['-I', '-c',
      'import uuid,sys; print(uuid.uuid5(uuid.UUID(sys.argv[1]), sys.argv[2]))', ns, name]).toString().trim();
    assert.equal(uuidv5(name, ns), ref, `name=${JSON.stringify(name)}`);
  }
});

test('normalizeGuid', () => {
  assert.equal(normalizeGuid('{AABBCCDD-0000-4000-8000-0000000000FF}'), 'aabbccdd-0000-4000-8000-0000000000ff');
  const c15 = normalizeGuid('c15');
  assert.ok(isUuid(c15));
  assert.equal(normalizeGuid('c15'), c15, 'stable');
  assert.notEqual(normalizeGuid('c16'), c15);
});
