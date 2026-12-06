export function uuid() {
  return crypto.randomUUID();
}

export function shortId() {
  return uuid().split('-')[0];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(s) {
  return typeof s === 'string' && UUID_RE.test(s);
}

/**
 * Namespace for Koali's deterministic IDs: uuid5(NAMESPACE_URL, "https://getkoali.com/ns/ids").
 * Never change it — deterministic IDs written to projects depend on it.
 */
export const KOALI_NAMESPACE = 'a0e5662d-caed-52f3-8aae-5cd0fb695f22';

/**
 * RFC 4122 version-5 UUID (SHA-1 of namespace + name). Synchronous so it can be
 * used while mapping data; used wherever an ID must be the same on every device
 * (migrated selection IDs, attribute variables, imported non-UUID GUIDs).
 */
export function uuidv5(name, namespace = KOALI_NAMESPACE) {
  const ns = String(namespace).replace(/[{}-]/g, '');
  const bytes = [];
  for (let i = 0; i < 32; i += 2) bytes.push(parseInt(ns.slice(i, i + 2), 16));
  bytes.push(...new TextEncoder().encode(String(name)));
  const hash = sha1(bytes);
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** SHA-1 over a byte array, returning 20 bytes. */
function sha1(bytes) {
  const ml = bytes.length * 8;
  const msg = bytes.slice();
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  for (let i = 7; i >= 0; i--) msg.push(i >= 4 ? 0 : (ml >>> (i * 8)) & 0xff);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Array(80);
  for (let off = 0; off < msg.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = (msg[off + i * 4] << 24) | (msg[off + i * 4 + 1] << 16) | (msg[off + i * 4 + 2] << 8) | msg[off + i * 4 + 3];
    }
    for (let i = 16; i < 80; i++) { const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = (x << 1) | (x >>> 31); }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  const out = [];
  for (const h of [h0, h1, h2, h3, h4]) out.push((h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff);
  return out;
}

/**
 * Normalise a GUID from another tool: braces stripped, lowercased. Anything that
 * still isn't a UUID (some tools write ids like "c15") is mapped to a stable v5
 * UUID so every reference to it resolves to the same value.
 */
export function normalizeGuid(raw) {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null; // blank ids mean "no id", not one shared id
  let s = trimmed.replace(/^urn:uuid:/i, '').replace(/^\{|\}$/g, '').toLowerCase();
  if (/^[0-9a-f]{32}$/.test(s)) s = `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
  return isUuid(s) ? s : uuidv5(`refi-guid:${trimmed}`);
}
