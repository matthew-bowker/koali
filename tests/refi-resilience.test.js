// Regression tests from the independent edge-case review of REFI-QDA export/import (December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOMParser } from '@xmldom/xmldom';
import { zipSync, strToU8 } from 'fflate';
import { toQde, toQdc } from '../app/js/refi/serialize.js';
import { fromQde, fromQdc } from '../app/js/refi/parse.js';
import { packQdpx, unpackQdpx } from '../app/js/refi/qdpx.js';
import { koaliToRefi } from '../app/js/refi/koali-mapping.js';
import { xmlDateTime } from '../app/js/refi/xml-writer.js';
import { positionMapper, fromRefiRange } from '../app/js/text/positions.js';

const XSD = join(dirname(fileURLToPath(import.meta.url)), '../spec/refi-qda');
const g = (n) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;

function assertValid(xml, xsd = 'Project.xsd') {
  const dir = mkdtempSync(join(tmpdir(), 'res-'));
  try {
    writeFileSync(join(dir, 'f.xml'), xml);
    execFileSync('xmllint', ['--noout', '--schema', join(XSD, xsd), join(dir, 'f.xml')], { stdio: 'pipe' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const project = (over = {}) => ({
  project: { projectId: g(1), name: 'P', created: '2026-01-01T00:00:00Z' },
  users: [{ id: g(2), name: 'Ann' }],
  codes: [{ id: g(3), name: 'Code', color: '#E63946' }],
  sources: [{ id: g(4), title: 'Doc', type: 'text', text: 'Hello world, hello again.' }],
  codings: { [g(4)]: { segments: [{ id: g(5), codeId: g(3), start: { offset: 0 }, end: { offset: 5 }, createdBy: g(2) }] } },
  notes: [], themes: [], groups: [],
  ...over,
});

test('dates outside years 1–9999, numbers and junk are omitted, not written invalid', () => {
  for (const v of ['12345', '+012345-01-01', '0000-01-01T00:00:00Z', 1.7e15, 'nonsense', '']) assert.equal(xmlDateTime(v), undefined, String(v));
  assert.equal(xmlDateTime('2026-03-04T05:06:07'), '2026-03-04T05:06:07Z', 'zone-less is read as UTC on every machine');
  const p = project();
  p.project.created = '12345';
  p.codings[g(4)].segments[0].created = 1.7e15;
  assertValid(toQde(koaliToRefi(p).model));
});

test('package data given as ArrayBuffer or a typed-array view is written, not dropped', () => {
  const buf = new Uint8Array([80, 75, 3, 4]).buffer;
  const zip = packQdpx({ qde: '<Project/>', files: [{ path: 'sources/a.docx', data: buf }, { path: 'sources/b.bin', data: new DataView(buf) }] });
  const pkg = unpackQdpx(zip);
  assert.deepEqual([...pkg.readBytes('internal://a.docx')], [80, 75, 3, 4]);
  assert.deepEqual([...pkg.readBytes('internal://b.bin')], [80, 75, 3, 4]);
  assert.throws(() => packQdpx({ qde: '', files: [{ path: 'x', data: { not: 'bytes' } }] }), /must be text or bytes/);
});

test('duplicate ids never abort the export or drop the live copy', () => {
  const p = project({
    codes: [{ id: g(3), name: 'Old copy', deleted: true }, { id: g(3), name: 'Live copy', color: '#457B9D' }],
    notes: [{ id: g(6), title: 'N', content: 'x', linkedNotes: [g(7), g(7)] }, { id: g(7), title: 'M', content: 'y' }, { id: g(7), title: 'M dup', content: 'z' }],
  });
  p.codings[g(4)].segments.push({ ...p.codings[g(4)].segments[0] }); // same segment id twice
  const { model, report } = koaliToRefi(p);
  assert.equal(model.codes[0].name, 'Live copy');
  assert.equal(model.sources[0].selections.length, 1);
  assert.equal(model.links.length, 1);
  assert.ok(report.some(r => /sharing an ID/.test(r.message)));
  assertValid(toQde(model));
});

test('invalid optional values are omitted so output stays valid (colours, link direction, typed variables)', () => {
  const qdc = toQdc({ origin: 'x', codes: [{ guid: g(1), name: '', color: 'red', children: [] }], sets: [] });
  assertValid(qdc, 'Codebook.xsd');
  assert.ok(!qdc.includes('color='));
  const model = koaliToRefi(project()).model;
  model.codes[0].color = '#FF112233';
  model.links = [];
  model.variables = [{ guid: g(20), name: 'Age', type: 'Integer' }];
  model.sources[0].variableValues = [{ variableGuid: g(20), type: 'Integer', value: 'abc' }];
  assertValid(toQde(model));
});

test('codes without a colour are exported without one (no invented grey)', () => {
  const p = project({ codes: [{ id: g(3), name: 'Code' }] });
  assert.equal(koaliToRefi(p).model.codes[0].color, undefined);
});

test('export time stays linear with many segment notes', () => {
  const segs = [], notes = [];
  for (let i = 0; i < 10000; i++) segs.push({ id: `seg-${i}`, codeId: g(3), start: { offset: 0 }, end: { offset: 5 } });
  for (let i = 0; i < 500; i++) notes.push({ id: `note-${i}`, title: 'n', content: 'c', linkedTo: { type: 'segment', id: `seg-${i * 7}` } });
  const p = project({ notes, codings: { [g(4)]: { segments: segs } } });
  const t0 = Date.now();
  koaliToRefi(p);
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
});

test('malformed collections are treated as empty instead of crashing', () => {
  assert.doesNotThrow(() => koaliToRefi(project({ codings: { [g(4)]: { segments: 'oops' } }, notes: null, themes: {}, codes: undefined })));
});

test('zero-length and reversed ranges are not exported as selections', () => {
  const p = project();
  p.codings[g(4)].segments = [
    { id: g(10), codeId: g(3), start: { offset: 3 }, end: { offset: 3 } },
    { id: g(11), codeId: g(3), start: { offset: 5 }, end: { offset: 2 } },
  ];
  const { model, report } = koaliToRefi(p);
  assert.equal(model.sources[0].selections.length, 0);
  assert.ok(report.some(r => /positions in the document aren.t valid/.test(r.message)));
});

test('a leading U+FEFF in a text never shifts positions after a .txt round trip', () => {
  const p = project({ sources: [{ id: g(4), title: 'Doc', type: 'text', text: '﻿Hello world' }] });
  p.codings[g(4)].segments[0] = { id: g(5), codeId: g(3), start: { offset: 1 }, end: { offset: 6 } };
  const { model, files } = koaliToRefi(p);
  const pkg = unpackQdpx(packQdpx({ qde: toQde(model), files }));
  const back = fromQde(pkg.qde, { DOMParser }).model;
  const text = pkg.readText(back.sources[0].plainTextPath).text;
  const sel = back.sources[0].selections[0];
  const { start, end } = fromRefiRange(positionMapper(text), sel.start, sel.end);
  assert.equal(text.slice(start, end), 'Hello');
});

test('unpack ignores macOS ._ sidecar files and prefers project.qde', () => {
  const zip = zipSync({ '._project.qde': new Uint8Array([0, 5, 22, 7]), 'project.qde': strToU8('<Project/>') });
  assert.equal(unpackQdpx(zip).qde, '<Project/>');
});

test('unpack enforces size limits (zip bombs) and skips media by default', () => {
  const zip = zipSync({ 'project.qde': strToU8('<Project/>'), 'sources/big.txt': new Uint8Array(5000), 'sources/rec.mp4': new Uint8Array(10) });
  assert.throws(() => unpackQdpx(zip, { limits: { maxTotalBytes: 1000, maxEntryBytes: 100000 } }), /too large to open/);
  assert.throws(() => unpackQdpx(zip, { limits: { maxTotalBytes: 1e6, maxEntryBytes: 1000 } }), /too large to open/);
  const pkg = unpackQdpx(zip);
  assert.deepEqual(pkg.skipped, ['sources/rec.mp4']);
});

test('entry names: UTF-8 without the flag, backslashes, URL-encoding; no path traversal', () => {
  const latin1 = (s) => String.fromCharCode(...new TextEncoder().encode(s)); // how a flagless UTF-8 name decodes
  const zip = zipSync({ 'project.qde': strToU8('<Project/>'), [latin1('sources/Café.txt')]: strToU8('c'), 'sources\\back.txt': strToU8('b'), 'sources/My File.txt': strToU8('m'), 'secret.txt': strToU8('s') });
  const pkg = unpackQdpx(zip);
  assert.equal(pkg.readText('internal://Café.txt')?.text, 'c');
  assert.equal(pkg.readText('internal://back.txt')?.text, 'b');
  assert.equal(pkg.readText('internal://My%20File.txt')?.text, 'm');
  assert.equal(pkg.readText('internal://../secret.txt'), null);
});

test('UTF-16 text files with a BOM are decoded', () => {
  const utf16 = new Uint8Array([0xFF, 0xFE, 0x68, 0, 0x69, 0]);
  const pkg = unpackQdpx(zipSync({ 'project.qde': strToU8('<Project/>'), 'sources/u.txt': utf16 }));
  assert.deepEqual(pkg.readText('internal://u.txt'), { text: 'hi', lossy: false });
});

test('parser refuses DOCTYPE/entity declarations', () => {
  const xxe = '<?xml version="1.0"?><!DOCTYPE p [<!ENTITY x SYSTEM "file:///etc/passwd">]><Project xmlns="urn:QDA-XML:project:1.0" name="&x;"/>';
  assert.throws(() => fromQde(xxe, { DOMParser }), /DOCTYPE or entity/);
});

test('parser leniency: isCodable 0, + positions, empty guids stay distinct, empty member attributes ignored', () => {
  const xml = `<Project xmlns="urn:QDA-XML:project:1.0" name="X">
    <CodeBook><Codes><Code guid="" name="A" isCodable=" 0 "/><Code guid="" name="B" isCodable="true"/></Codes></CodeBook>
    <Sources><TextSource guid="${g(1)}" name="S" plainTextPath="internal://s.txt">
      <PlainTextSelection guid="${g(2)}" startPosition="+1" endPosition="+3"/></TextSource></Sources>
    <Sets><Set guid="${g(3)}" name="T"><MemberSource targetGUID="" guid="${g(1)}"/></Set></Sets>
  </Project>`;
  const { model } = fromQde(xml, { DOMParser });
  assert.equal(model.codes[0].isCodable, false);
  assert.notEqual(model.codes[0].guid, model.codes[1].guid);
  assert.deepEqual([model.sources[0].selections[0].start, model.sources[0].selections[0].end], [1, 3]);
  assert.deepEqual(model.sets[0].memberSources, [g(1)]);
});

test('U+0085, U+2028 and U+2029 survive a round trip in names and text', () => {
  const m = koaliToRefi(project({ codes: [{ id: g(3), name: 'a\u0085b c d' }] })).model;
  m.description = 'x y';
  const back = fromQde(toQde(m), { DOMParser }).model;
  assert.equal(back.codes[0].name, 'a\u0085b c d');
  assert.equal(back.description, 'x y');
});

test('very deep code trees export, validate and parse without stack overflows', () => {
  const codes = [];
  for (let i = 0; i < 5000; i++) codes.push({ id: `d${i}`, name: `Level ${i}`, parentId: i ? `d${i - 1}` : null });
  const p = project({ codes, codings: {} });
  const { model, report } = koaliToRefi(p);
  assert.ok(report.some(r => /nested more than 100 levels/.test(r.message)));
  let depth = 0;
  for (let c = model.codes[0]; c; c = c.children[0]) depth++;
  assert.equal(depth, 100);
  let count = 0; const stack = [...model.codes]; while (stack.length) { const c = stack.pop(); count++; stack.push(...c.children); }
  assert.equal(count, 5000, 'no code lost');
  const xml = toQde(model);
  assertValid(xml);
  assert.equal(fromQde(xml, { DOMParser }).model.codes.length, 1);
  // The serialiser and parser themselves don't recurse: a 3000-deep model round-trips.
  let deep = { guid: g(9000), name: 'x', children: [] }; const top = deep;
  for (let i = 1; i < 3000; i++) { const n = { guid: `cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}`, name: 'x', children: [] }; deep.children.push(n); deep = n; }
  assert.doesNotThrow(() => toQdc({ origin: 'x', codes: [top], sets: [] }));
});

test('implausible compression ratios (zip bombs) are refused before inflating', () => {
  const zip = zipSync({ 'project.qde': strToU8('<Project/>'), 'sources/zeros.txt': new Uint8Array(20 * 1024 * 1024) });
  assert.ok(zip.length < 100 * 1024, 'archive is tiny');
  assert.throws(() => unpackQdpx(zip), /implausible size/);
  // An ordinary, compressible text file is fine.
  const text = strToU8('The quick brown fox jumps over the lazy dog. '.repeat(50000));
  assert.doesNotThrow(() => unpackQdpx(zipSync({ 'project.qde': strToU8('<Project/>'), 'sources/t.txt': text })));
});
