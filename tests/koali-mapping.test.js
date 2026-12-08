import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOMParser } from '@xmldom/xmldom';
import { koaliToRefi, koaliToQdcModel } from '../app/js/refi/koali-mapping.js';
import { toQde, toQdc } from '../app/js/refi/serialize.js';
import { fromQde } from '../app/js/refi/parse.js';
import { buildTranscript } from '../app/js/text/canonical.js';

const XSD = join(dirname(fileURLToPath(import.meta.url)), '../spec/refi-qda');
const g = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ANN = g(900), BOB = g(901);

function project() {
  const tx = buildTranscript([
    { startTime: '00:00:01.000', speaker: 'Ann', text: 'I love 😀 my job' },
    { startTime: '00:00:04.000', speaker: 'Bob', text: 'Same here' },
  ]);
  const at = (s, sub) => s.indexOf(sub);
  return {
    project: { projectId: g(1), name: 'Study', created: '2026-01-01T10:00:00.123Z', creators: [ANN] },
    users: [{ id: ANN, name: 'Ann' }, { id: BOB, name: 'Bob' }],
    codes: [
      { id: g(10), name: 'Feelings', color: '#e63946' },
      { id: g(11), name: 'Joy', parentId: g(10), color: '#abc' },
      { id: g(12), name: 'Old', color: '#000000', mergedInto: g(11) },
      { id: g(13), name: 'Gone', color: '#111111', deleted: true },
      { id: g(14), name: 'Child of gone', parentId: g(13) },
    ],
    sources: [{
      id: g(20), title: 'Interview', type: 'transcript-vtt', text: tx.text, render: tx.render,
      attributes: { Age: '34', Site: 'North' }, importedBy: ANN, imported: '2026-01-01T10:00:00Z',
    }],
    codings: { [g(20)]: { segments: [
      { id: g(30), codeId: g(11), selectionId: g(40), start: { offset: at(tx.text, 'love') }, end: { offset: at(tx.text, ' job') }, createdBy: ANN, created: '2026-01-02T00:00:00Z' },
      { id: g(31), codeId: g(10), selectionId: g(40), start: { offset: at(tx.text, 'love') }, end: { offset: at(tx.text, ' job') }, createdBy: BOB },
      { id: g(32), codeId: g(12), start: { offset: at(tx.text, 'Same') }, end: { offset: at(tx.text, 'Same') + 4 }, createdBy: BOB },
      { id: g(33), codeId: g(13), start: { offset: 0 }, end: { offset: 3 }, createdBy: ANN },
      { id: g(34), codeId: g(10), start: { offset: 0 }, end: { offset: 3 }, unplaced: true },
    ] } },
    notes: [
      { id: g(50), title: 'Seg note', content: '<p>About <b>joy</b></p>', linkedTo: { type: 'segment', id: g(30) }, createdBy: ANN },
      { id: g(51), title: 'Code memo', content: 'memo', linkedTo: { type: 'code', id: g(10) }, linkedNotes: [g(50)] },
      { id: g(52), title: 'Deleted', deleted: true },
    ],
    themes: [{ id: g(60), name: 'Wellbeing', color: '#8B5CF6', codeIds: [g(11), g(12), g(13)] }],
    groups: [{ id: g(70), name: 'Wave 1', sourceIds: [g(20)] }],
  };
}

test('maps Koali data to a schema-valid REFI project', () => {
  const { model, files, extras, report, exportedSegmentIds, deletedCodeSegmentIds, unplacedSegmentIds } = koaliToRefi(project(), { origin: 'Koali test' });
  assert.deepEqual([...exportedSegmentIds].sort(), [g(30), g(31), g(32)]);
  assert.deepEqual([...deletedCodeSegmentIds], [g(33)]);
  const xml = toQde(model);
  const dir = mkdtempSync(join(tmpdir(), 'km-'));
  try {
    writeFileSync(join(dir, 'p.qde'), xml);
    execFileSync('xmllint', ['--noout', '--schema', join(XSD, 'Project.xsd'), join(dir, 'p.qde')], { stdio: 'pipe' });
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // Codes: deleted code and its child gone, merged code gone, tree kept.
  assert.deepEqual(model.codes.map(c => [c.name, c.children.map(k => k.name)]), [['Feelings', ['Joy']]]);
  assert.equal(model.codes[0].color, '#E63946');
  assert.equal(model.codes[0].children[0].color, '#AABBCC');
  // Selections: two codings share one selection; merged code redirected; deleted/unplaced dropped.
  const sels = model.sources[0].selections;
  assert.equal(sels.length, 2);
  assert.equal(sels[0].codings.length, 2);
  assert.equal(sels[1].codings[0].codeGuid, g(11), 'merged code redirected to its target');
  // Code-point positions: the emoji before "my job" counts as one.
  const text = project().sources[0].text;
  assert.equal([...text].slice(sels[0].start, sels[0].end).join(''), 'love 😀 my');
  assert.deepEqual(sels[0].noteGuids, [g(50)]);
  // Notes, links, sets, variables.
  assert.equal(model.notes.length, 2);
  assert.equal(model.notes.find(n => n.guid === g(50)).plainTextContent, 'About joy');
  assert.deepEqual(model.links.map(l => [l.originGUID, l.targetGUID, l.direction]), [[g(51), g(50), 'OneWay']]);
  assert.deepEqual(model.sets.find(s => s.guid === g(60)).memberCodes, [g(11)]);
  assert.deepEqual(model.sets.find(s => s.guid === g(70)).memberSources, [g(20)]);
  assert.deepEqual(model.variables.map(v => v.name), ['Age', 'Site']);
  // Files: canonical text, render hints, extras.
  assert.ok(files.some(f => f.path === `sources/${g(20)}.txt` && f.data === text));
  assert.ok(files.some(f => f.path === `koali/render/${g(20)}.json`));
  assert.equal(extras.sets[g(60)].color, '#8B5CF6');
  assert.equal(extras.notes[g(50)].html, '<p>About <b>joy</b></p>');
  assert.deepEqual([...unplacedSegmentIds], [g(34)], 'unplaced segments are returned for the report, not repeated as a notice');
  assert.ok(report.some(r => /1 coded segment uses a code you.ve deleted, so it wasn.t exported/.test(r.message)));

  // And it parses back.
  const back = fromQde(xml, { DOMParser }).model;
  assert.equal(back.sources[0].selections[0].codings.length, 2);
});

test('export is deterministic', () => {
  const a = toQde(koaliToRefi(project()).model);
  const b = toQde(koaliToRefi(project()).model);
  assert.equal(a, b);
});

test('PDF as PDFSource + Representation when compatibility mode is off', () => {
  const p = project();
  p.sources[0].type = 'pdf';
  p.sources[0].originalBytes = new Uint8Array([1, 2, 3]);
  const { model, files } = koaliToRefi(p, { pdfAsText: false });
  assert.equal(model.sources[0].type, 'pdf');
  assert.equal(model.sources[0].representation.selections.length, 2);
  assert.ok(files.some(f => f.path.endsWith('.pdf')));
  assert.doesNotThrow(() => toQde(model));
});

test('codebook model is schema-valid', () => {
  const qdc = toQdc(koaliToQdcModel(project()));
  const dir = mkdtempSync(join(tmpdir(), 'km-'));
  try {
    writeFileSync(join(dir, 'c.qdc'), qdc);
    execFileSync('xmllint', ['--noout', '--schema', join(XSD, 'Codebook.xsd'), join(dir, 'c.qdc')], { stdio: 'pipe' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.match(qdc, /<MemberCode guid=/);
});
