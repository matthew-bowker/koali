/**
 * Minimal XML string builder for REFI-QDA output.
 *
 * Elements are plain objects: { name, attrs, children, text }. Attributes whose
 * value is null/undefined/'' are omitted. Elements with no children and no text
 * are self-closed. Indentation is added only between element children, never
 * inside text content, so whitespace in descriptions and notes is preserved.
 */
import { replaceIllegalChars } from '../text/canonical.js';

export function el(name, attrs = {}, children = []) {
  return { name, attrs, children: children.filter(Boolean) };
}

export function textEl(name, text, attrs = {}, { allowEmpty = false } = {}) {
  if (text == null || (text === '' && !allowEmpty)) return null;
  return { name, attrs, children: [], text: String(text) };
}

// U+0085, U+2028 and U+2029 are line ends under XML 1.1 rules, which some
// parsers apply; writing them as references keeps them intact everywhere.
const escapeLineSeparators = (s) => s.replace(/\u0085/g, '&#x85;').replace(/\u2028/g, '&#x2028;').replace(/\u2029/g, '&#x2029;');

export function escapeXmlText(s) {
  return escapeLineSeparators(replaceIllegalChars(String(s))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '&#13;'));
}

export function escapeXmlAttr(s) {
  return replaceIllegalChars(String(s))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Attribute value normalisation would turn these into spaces otherwise.
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
    .replace(/[\u0085\u2028\u2029]/g, (c) => `&#x${c.charCodeAt(0).toString(16)};`);
}

function attrsToString(attrs) {
  let out = '';
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === '') continue;
    out += ` ${k}="${escapeXmlAttr(typeof v === 'boolean' ? String(v) : v)}"`;
  }
  return out;
}

/**
 * Serialise an element tree without recursion, so very deep trees can't
 * overflow the stack. Indentation stops growing after 40 levels.
 */
export function serializeElement(root, baseIndent = '') {
  const out = [];
  const stack = [{ node: root, indent: baseIndent, i: -1 }];
  while (stack.length) {
    const f = stack[stack.length - 1];
    const { node, indent } = f;
    if (f.i === -1) {
      const open = `<${node.name}${attrsToString(node.attrs)}`;
      if (node.text != null) { out.push(`${indent}${open}>${escapeXmlText(node.text)}</${node.name}>`); stack.pop(); continue; }
      if (!node.children.length) { out.push(`${indent}${open}/>`); stack.pop(); continue; }
      out.push(`${indent}${open}>`);
      f.i = 0;
    }
    if (f.i < node.children.length) {
      stack.push({ node: node.children[f.i++], indent: indent.length < 80 ? `${indent}  ` : indent, i: -1 });
    } else {
      out.push(`${indent}</${node.name}>`);
      stack.pop();
    }
  }
  return out.join('\n');
}

export function serializeDocument(root) {
  return `<?xml version="1.0" encoding="utf-8"?>\n${serializeElement(root)}\n`;
}

/**
 * xsd:dateTime in UTC without milliseconds (the most widely accepted form).
 * Returns undefined for anything that isn't a usable date, so callers simply
 * omit the attribute: dates are optional everywhere in REFI-QDA.
 */
export function xmlDateTime(value) {
  if (value == null || value === '') return undefined;
  let d;
  if (value instanceof Date) d = value;
  else if (typeof value === 'string') {
    // A date-time without a zone is read as UTC, so every machine exports the same value.
    const s = value.trim();
    d = new Date(/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s}Z` : s);
  } else return undefined; // numbers are ambiguous (ms? s? µs?), so don't guess
  if (Number.isNaN(d.getTime())) return undefined;
  const year = d.getUTCFullYear();
  if (year < 1 || year > 9999) return undefined; // outside xsd:dateTime's four-digit years
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
