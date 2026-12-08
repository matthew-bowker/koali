/**
 * .qdpx packaging (REFI-QDA §8): a zip holding project.qde at the root and a
 * flat, lowercase "sources/" folder. Koali also adds koali/extras.json and
 * koali/render/*.json, which other tools ignore.
 *
 * Archives come from other tools and other people, so unpacking is defensive:
 * size limits against zip bombs, no trust in entry names, tolerant name
 * decoding (UTF-8 names without the UTF-8 flag, backslash separators).
 */
import { zipSync, unzipSync } from 'fflate';

// Formats that are already compressed; deflating them again only costs time.
const STORE_EXT = /\.(pdf|docx|xlsx|pptx|odt|jpe?g|png|gif|webp|mp3|m4a|aac|ogg|wav|mp4|mov|m4v|webm|zip)$/i;
// Media Koali can't use. Skipped on import unless asked for, so large recordings don't fill memory.
const MEDIA_EXT = /\.(mp3|m4a|aac|ogg|oga|wav|flac|wma|mp4|mov|m4v|webm|avi|mkv|wmv|mpg|mpeg)$/i;

export const DEFAULT_LIMITS = {
  // Generous for documents (media is skipped by default) but safe for a browser tab's memory.
  maxTotalBytes: 512 * 1024 * 1024, // all extracted entries together
  maxEntryBytes: 256 * 1024 * 1024, // any single entry
  // Real documents compress roughly 1–10:1. A large entry that claims a far higher
  // ratio is the signature of a zip bomb.
  maxRatio: 200,
  ratioCheckAbove: 16 * 1024 * 1024,
};

const encoder = new TextEncoder();

function toBytes(data, path) {
  if (typeof data === 'string') return encoder.encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError(`Package file ${path} must be text or bytes, got ${Object.prototype.toString.call(data)}`);
}

/**
 * @param {{ qde: string, files: Array<{ path: string, data: string|Uint8Array|ArrayBuffer }> }} input
 * @returns {Uint8Array} zip bytes
 */
export function packQdpx({ qde, files = [] }) {
  // A prototype-free map, so a file called "__proto__" is just a file.
  const entries = Object.create(null);
  entries['project.qde'] = [encoder.encode(qde), { level: 6 }];
  for (const f of files) {
    const path = f.path.replace(/^\/+/, '');
    if (path.split('/').includes('__proto__')) throw new Error(`Invalid file name in package: ${path}`);
    if (entries[path]) throw new Error(`Duplicate file in package: ${path}`);
    entries[path] = [toBytes(f.data, path), { level: STORE_EXT.test(path) ? 0 : 6 }];
  }
  return zipSync(entries, { mtime: new Date() });
}

/**
 * Zip entry names without the UTF-8 flag are decoded as CP437/Latin-1, but
 * macOS and many tools write UTF-8 anyway. If the name's code units form valid
 * UTF-8 bytes, use that reading (lossless when it isn't UTF-8: decoding fails).
 */
function repairName(name) {
  let n = name.replace(/\\/g, '/');
  if (/[\u0080-\u00FF]/.test(n) && !/[^\u0000-\u00FF]/.test(n)) {
    try {
      const bytes = Uint8Array.from(n, ch => ch.charCodeAt(0));
      n = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch { /* genuinely Latin-1; keep */ }
  }
  return n;
}

// ── Zip central directory: checksums, encryption and compression method ──

let crcTable = null;
/** CRC-32 (IEEE), as zip uses. */
export function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function findEndOfCentralDirectory(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // A real end record's comment reaches exactly to the end of the file and its
  // directory starts with a directory-entry signature, so signatures that merely
  // appear inside a comment (or forged empty records) aren't mistaken for it.
  let fallback = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) !== 0x06054b50) continue;
    const commentLen = dv.getUint16(i + 20, true);
    const count = dv.getUint16(i + 10, true), cdSize = dv.getUint32(i + 12, true), cdOffset = dv.getUint32(i + 16, true);
    const cdStart = i - cdSize; // where the directory must be, whatever the stored offset says
    const hasDirectory = count > 0 && cdStart >= 0 && cdStart + 4 <= data.length && dv.getUint32(cdStart, true) === 0x02014b50;
    const zip64 = cdOffset === 0xFFFFFFFF || cdSize === 0xFFFFFFFF || count === 0xFFFF;
    if (i + 22 + commentLen === data.length && (hasDirectory || zip64)) return i;
    if (fallback < 0 && (i + 22 + commentLen === data.length || hasDirectory)) fallback = i;
  }
  return fallback;
}

/**
 * Archives with a comment (which may contain a fake end-of-directory signature)
 * or with data in front (self-extracting archives) confuse readers that scan for
 * the signature. Return a clean copy: prefix removed, comment dropped.
 */
function normalizeArchive(data) {
  const eocd = findEndOfCentralDirectory(data);
  if (eocd < 0) return data;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const cdSize = dv.getUint32(eocd + 12, true), cdOffset = dv.getUint32(eocd + 16, true);
  const commentLen = dv.getUint16(eocd + 20, true);
  const isZip64 = cdOffset === 0xFFFFFFFF || cdSize === 0xFFFFFFFF;
  const prefix = isZip64 ? 0 : eocd - cdSize - cdOffset;
  if (commentLen === 0 && prefix <= 0) return data;
  const start = prefix > 0 && dv.getUint32(prefix, true) === 0x04034b50 ? prefix : 0;
  const copy = data.slice(start, eocd + 22);
  new DataView(copy.buffer).setUint16(copy.length - 2, 0, true); // no comment
  return copy;
}

/**
 * Read the central directory: name → { crc, method, encrypted }. Returns null if
 * the directory can't be located (fflate then decides whether the file is usable).
 */
function readCentralDirectory(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true);
  const eocd = findEndOfCentralDirectory(data);
  if (eocd < 0) return null;
  let count = u16(eocd + 10), offset = u32(eocd + 16);
  if ((offset === 0xFFFFFFFF || count === 0xFFFF) && eocd >= 20 && u32(eocd - 20) === 0x07064b50) {
    const z64 = Number(dv.getBigUint64(eocd - 12, true));
    if (z64 + 56 <= data.length && u32(z64) === 0x06064b50) {
      count = Number(dv.getBigUint64(z64 + 32, true));
      offset = Number(dv.getBigUint64(z64 + 48, true));
    }
  }
  const entries = new Map();
  let p = offset;
  for (let n = 0; n < count && p + 46 <= data.length && u32(p) === 0x02014b50; n++) {
    const flags = u16(p + 8), method = u16(p + 10), crc = u32(p + 16);
    const nameLen = u16(p + 28), extraLen = u16(p + 30), commentLen = u16(p + 32);
    const nameBytes = data.subarray(p + 46, p + 46 + nameLen);
    const name = flags & 0x800 ? new TextDecoder().decode(nameBytes) : String.fromCharCode(...nameBytes);
    entries.set(repairName(name), { crc, method, encrypted: !!(flags & 1) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
const isJunk = (p) => p.startsWith('__MACOSX/') || basename(p).startsWith('._') || basename(p) === '.DS_Store'
  || p.split('/').includes('__proto__');

/**
 * Open a .qdpx. Finds project.qde even if the tool zipped it inside a folder,
 * and resolves internal:// names case-insensitively against sources/.
 *
 * @param {Uint8Array|ArrayBuffer} bytes
 * @param {{ includeMedia?: boolean, limits?: object }} [opts]
 */
export function unpackQdpx(bytes, { includeMedia = false, limits = DEFAULT_LIMITS } = {}) {
  const data = normalizeArchive(toBytes(bytes, 'archive'));
  const directory = readCentralDirectory(data);
  const skipped = [];
  let total = 0;
  let entries;
  try {
    entries = unzipSync(data, {
      filter: (f) => {
        const name = repairName(f.name);
        if (name.endsWith('/') || isJunk(name)) return false;
        if (!includeMedia && MEDIA_EXT.test(name)) { skipped.push(name); return false; }
        const info = directory?.get(name);
        if (info?.encrypted) throw new RangeError('This .qdpx is password-protected, so Koali can\u2019t open it. Export it again without a password.');
        if (info && info.method !== 0 && info.method !== 8) {
          throw new RangeError(`This .qdpx uses a compression method Koali can\u2019t read (method ${info.method}). Export it again with standard zip compression.`);
        }
        const ratioLimit = limits.maxRatio ?? DEFAULT_LIMITS.maxRatio;
        if (f.originalSize > (limits.ratioCheckAbove ?? DEFAULT_LIMITS.ratioCheckAbove) && f.originalSize > ratioLimit * Math.max(1, f.size)) {
          throw new RangeError(`"${name}" expands to an implausible size (${Math.round(f.originalSize / 1048576)} MB from ${Math.round(f.size / 1024)} KB), so this file wasn\u2019t opened.`);
        }
        if (f.originalSize > limits.maxEntryBytes) {
          throw new RangeError(`"${name}" is too large to open (${Math.round(f.originalSize / 1048576)} MB).`);
        }
        total += f.originalSize;
        if (total > limits.maxTotalBytes) {
          throw new RangeError(`This project is too large to open in the browser (over ${Math.round(limits.maxTotalBytes / 1048576)} MB once unpacked).`);
        }
        return true;
      },
    });
  } catch (e) {
    if (e instanceof RangeError) throw e;
    throw new Error(`This file is not a readable .qdpx (zip) archive: ${e.message}`);
  }

  // Map repaired names → original entry keys, verifying each file's checksum.
  const byName = new Map();
  for (const raw of Object.keys(entries)) {
    const name = repairName(raw);
    const info = directory?.get(name);
    if (info && crc32(entries[raw]) !== info.crc) {
      throw new RangeError(`This .qdpx is damaged: \u201C${name}\u201D doesn\u2019t match its checksum. Try downloading or exporting it again.`);
    }
    if (!byName.has(name)) byName.set(name, raw);
  }
  const candidates = [...byName.keys()].filter(n => /\.qde$/i.test(n) && !isJunk(n));
  if (!candidates.length) throw new Error('This .qdpx has no project.qde file.');
  const depth = (n) => n.split('/').length;
  candidates.sort((a, b) =>
    depth(a) - depth(b) ||
    (basename(b).toLowerCase() === 'project.qde') - (basename(a).toLowerCase() === 'project.qde') ||
    a.localeCompare(b));
  const qdeName = candidates[0];
  const prefix = qdeName.slice(0, qdeName.lastIndexOf('/') + 1);

  const byLower = new Map();
  const duplicates = [];
  for (const [name, raw] of byName) {
    if (!name.startsWith(prefix)) continue;
    const key = name.slice(prefix.length).toLowerCase();
    if (byLower.has(key)) duplicates.push(name);
    else byLower.set(key, raw);
  }

  const findEntry = (ref) => {
    if (!ref) return null;
    let name = String(ref).replace(/^internal:\/\//i, '').replace(/\\/g, '/');
    // Never follow references out of the package or into subfolders' parents.
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').includes('..')) return null;
    const tries = [name];
    try { const decoded = decodeURIComponent(name); if (decoded !== name) tries.push(decoded); } catch { /* not URL-encoded */ }
    for (const t of tries) {
      const hit = byLower.get(`sources/${t.toLowerCase()}`) || byLower.get(t.toLowerCase());
      if (hit) return { name: hit, data: entries[hit] };
    }
    return null;
  };

  const qde = decodeText(entries[byName.get(qdeName)]);
  return {
    qde: qde.text,
    qdeLossy: qde.lossy,
    skipped,       // media entries not extracted
    duplicates,    // entries shadowed by another with the same name (ignoring case)
    has: (ref) => !!findEntry(ref),
    readBytes: (ref) => findEntry(ref)?.data || null,
    /** Returns { text, lossy } or null. UTF-8 expected; UTF-16 with a BOM is accepted. */
    readText: (ref) => { const e = findEntry(ref); return e ? decodeText(e.data) : null; },
    /** Koali's own extras (paths relative to the package root). */
    readKoali: (path) => { const raw = byLower.get(path.toLowerCase()); return raw ? decodeText(entries[raw]).text : null; },
    list: () => [...byLower.keys()],
  };
}

/** Decode text: UTF-16 if it has a UTF-16 BOM, otherwise UTF-8 (BOM dropped). `lossy` if bytes were replaced. */
export function decodeText(bytes) {
  if (!bytes || !bytes.length) return { text: '', lossy: false };
  let encoding = 'utf-8', start = 0;
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) { encoding = 'utf-16le'; start = 2; }
  else if (bytes[0] === 0xFE && bytes[1] === 0xFF) { encoding = 'utf-16be'; start = 2; }
  const body = bytes.subarray(start);
  let text, lossy = false;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(body);
  } catch {
    text = new TextDecoder(encoding).decode(body);
    lossy = true;
  }
  return { text: text.replace(/^\uFEFF/, ''), lossy };
}
