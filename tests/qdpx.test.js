import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { packQdpx, unpackQdpx } from '../app/js/refi/qdpx.js';

test('pack/unpack round trip with spec layout', () => {
  const zip = packQdpx({
    qde: '<Project/>',
    files: [
      { path: 'sources/abc.txt', data: 'héllo 😀' },
      { path: 'sources/abc.pdf', data: new Uint8Array([37, 80, 68, 70]) },
      { path: 'koali/extras.json', data: '{"v":1}' },
    ],
  });
  const pkg = unpackQdpx(zip);
  assert.equal(pkg.qde, '<Project/>');
  assert.equal(pkg.readText('internal://abc.txt').text, 'héllo 😀');
  assert.deepEqual([...pkg.readBytes('internal://ABC.PDF')], [37, 80, 68, 70], 'case-insensitive');
  assert.equal(pkg.readKoali('koali/extras.json'), '{"v":1}');

  // The archive is a normal zip with project.qde at the root and lowercase sources/.
  const dir = mkdtempSync(join(tmpdir(), 'qdpx-'));
  try {
    writeFileSync(join(dir, 'x.qdpx'), zip);
    const listing = execFileSync('unzip', ['-l', join(dir, 'x.qdpx')]).toString();
    assert.match(listing, /\sproject\.qde\n/);
    assert.match(listing, /\ssources\/abc\.txt\n/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('finds project.qde inside a top-level folder and Sources/ capitalised', () => {
  const zip = zipSync({
    'My Project/project.qde': strToU8('﻿<Project/>'),
    'My Project/Sources/x.txt': strToU8('﻿text'),
    '__MACOSX/My Project/._project.qde': strToU8('junk'),
  });
  const pkg = unpackQdpx(zip);
  assert.equal(pkg.qde, '<Project/>', 'BOM stripped');
  assert.deepEqual(pkg.readText('internal://x.txt'), { text: 'text', lossy: false });
});

test('invalid UTF-8 is decoded lossily and flagged', () => {
  const zip = zipSync({ 'project.qde': strToU8('<P/>'), 'sources/b.txt': new Uint8Array([0x61, 0xff, 0x62]) });
  assert.deepEqual(unpackQdpx(zip).readText('internal://b.txt'), { text: 'a�b', lossy: true });
});

test('clear errors for non-zip and zip without project', () => {
  assert.throws(() => unpackQdpx(new Uint8Array([1, 2, 3])), /not a readable \.qdpx/);
  assert.throws(() => unpackQdpx(zipSync({ 'a.txt': strToU8('x') })), /no project\.qde/);
});

test('checksums are verified: a corrupted entry is reported as damaged', async () => {
  const { crc32 } = await import('../app/js/refi/qdpx.js');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926, 'standard CRC-32 check value');
  const zip = zipSync({ 'project.qde': [strToU8('<Project>' + 'x'.repeat(50) + '</Project>'), { level: 0 }] });
  const at = Buffer.from(zip).indexOf('xxxx');
  const bad = zip.slice(); bad[at] = 'y'.charCodeAt(0);
  assert.throws(() => unpackQdpx(bad), /damaged/);
  assert.doesNotThrow(() => unpackQdpx(zip));
});

test('password-protected and unsupported-compression archives get clear messages', () => {
  const zip = zipSync({ 'project.qde': strToU8('<Project/>') });
  const withFlag = (mutate) => {
    const b = zip.slice(); const dv = new DataView(b.buffer);
    for (let i = 0; i < b.length - 4; i++) if (dv.getUint32(i, true) === 0x02014b50) { mutate(dv, i); }
    return b;
  };
  assert.throws(() => unpackQdpx(withFlag((dv, i) => dv.setUint16(i + 8, dv.getUint16(i + 8, true) | 1, true))), /password-protected/);
  assert.throws(() => unpackQdpx(withFlag((dv, i) => dv.setUint16(i + 10, 12, true))), /compression method Koali can.t read \(method 12\)/);
});

test('archives with a comment containing a fake end marker, or with data in front, still open', () => {
  const zip = zipSync({ 'project.qde': strToU8('<Project/>') });
  // Comment that contains an end-of-directory signature.
  const fake = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
  const withComment = new Uint8Array(zip.length + fake.length);
  withComment.set(zip); withComment.set(fake, zip.length);
  new DataView(withComment.buffer).setUint16(zip.length - 2, fake.length, true);
  assert.equal(unpackQdpx(withComment).qde, '<Project/>');
  // Self-extractor style: arbitrary bytes before the zip.
  const prefixed = new Uint8Array(1000 + zip.length);
  prefixed.fill(7, 0, 1000); prefixed.set(zip, 1000);
  assert.equal(unpackQdpx(prefixed).qde, '<Project/>');
});

test('an entry called __proto__ is refused when packing and skipped when unpacking', () => {
  assert.throws(() => packQdpx({ qde: '<P/>', files: [{ path: '__proto__', data: 'x' }] }), /Invalid file name/);
  // Hand-build an archive containing such an entry: it must not break unpacking.
  const zip = zipSync({ 'project.qde': strToU8('<Project/>'), 'sources/x__proto__': strToU8('x') });
  const b = zip.slice();
  const at = Buffer.from(b).lastIndexOf('sources/x__proto__');
  b.set(strToU8('sources/__proto__/'), at); // same length, now a path segment named __proto__ (central directory copy)
  assert.equal(unpackQdpx(b).qde, '<Project/>');
});
