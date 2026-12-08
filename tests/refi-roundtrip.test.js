import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { toQde, toQdc, checkIntegrity } from '../app/js/refi/serialize.js';
import { fromQde, fromQdc } from '../app/js/refi/parse.js';
import { richModel, codebookModel } from './fixtures/refi-models.js';

// Normalise what serialisation is allowed to change: dates lose milliseconds,
// XML-illegal characters become U+FFFD, empty optional fields disappear.
function norm(v) {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (val == null || val === '' || (Array.isArray(val) && !val.length)) continue;
      if (['textLength', 'isCodable', 'graphCount', 'type'].includes(k)) continue;
      out[k] = /DateTime$/.test(k) ? String(val).replace(/\.\d{3}Z$/, 'Z') : norm(val);
    }
    return out;
  }
  return typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '�') : v;
}

test('project round trip: toQde → fromQde preserves the model', () => {
  const original = richModel();
  const { model, report } = fromQde(toQde(original), { DOMParser });
  assert.deepEqual(report, []);
  for (const key of ['users', 'codes', 'variables', 'notes', 'links', 'sets']) {
    assert.deepEqual(norm(model[key]), norm(original[key]), key);
  }
  assert.deepEqual(norm(model.sources), norm(original.sources));
  assert.equal(model.name, original.name);
  assert.equal(model.description, original.description, 'whitespace in description preserved');
});

test('codebook round trip', () => {
  const original = codebookModel();
  const { model } = fromQdc(toQdc(original), { DOMParser });
  assert.deepEqual(norm(model.codes.map(c => ({ ...c, noteGuids: [] }))), norm(original.codes.map(c => ({ ...c, noteGuids: [] }))));
  assert.deepEqual(model.sets.map(s => s.memberCodes), [original.sets[0].memberCodes]);
});

test('integrity check catches dangling references, bad positions and duplicates', () => {
  const m = richModel();
  m.sources[0].selections[0].codings[0].codeGuid = '99999999-9999-4999-8999-999999999999';
  m.sources[0].selections[1].end = 9999;
  m.notes.push({ ...m.notes[0] });
  m.sets[0].memberCodes.push('88888888-8888-4888-8888-888888888888');
  const problems = checkIntegrity(m);
  assert.ok(problems.some(p => p.includes("refers to a code that doesn't exist (99999999")));
  assert.ok(problems.some(p => p.includes('beyond the text length')));
  assert.ok(problems.some(p => p.startsWith('duplicate GUID')));
  assert.ok(problems.some(p => p.includes('set "Theme A" refers to a code that doesn\'t exist (8888')));
  assert.throws(() => toQde(m), /integrity check/);
});

test('parser tolerates braces, uppercase and non-UUID ids consistently', () => {
  const xml = `<?xml version="1.0"?>
  <Project xmlns="urn:QDA-XML:project:1.0" name="X">
    <CodeBook><Codes><Code guid="c15" name="A" isCodable="true"/></Codes></CodeBook>
    <Sources><TextSource guid="{AABBCCDD-0000-4000-8000-0000000000FF}" name="S" plainTextPath="internal://s.txt">
      <PlainTextSelection guid="sel1" startPosition="0" endPosition="3"><Coding guid="cod1"><CodeRef targetGUID="c15"/></Coding></PlainTextSelection>
    </TextSource></Sources>
  </Project>`;
  const { model } = fromQde(xml, { DOMParser });
  const code = model.codes[0];
  assert.equal(model.sources[0].guid, 'aabbccdd-0000-4000-8000-0000000000ff');
  assert.equal(model.sources[0].selections[0].codings[0].codeGuid, code.guid, 'reference resolves to the same mapped id');
});

test('rejects non-REFI XML with a clear message', () => {
  assert.throws(() => fromQde('<foo/>', { DOMParser }), /not a REFI-QDA project/);
  assert.throws(() => fromQde('<Project', { DOMParser }), /not valid XML/);
});

const SAMPLE = '/private/tmp/claude-501/s/734368331217/scratchpad/refi-tools/tools/python/qdc_converter/example_codebook.qdc';
test('parses a third-party codebook with non-UUID ids', { skip: !existsSync(SAMPLE) && 'sample not downloaded' }, () => {
  const { model } = fromQdc(readFileSync(SAMPLE, 'utf8'), { DOMParser });
  assert.ok(model.codes.length > 0);
  // Re-serialising what we parsed must produce a schema-valid codebook.
  assert.doesNotThrow(() => toQdc({ origin: 'Koali', codes: model.codes, sets: model.sets }));
});
