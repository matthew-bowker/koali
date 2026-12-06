/**
 * HTML safety helpers.
 *
 * Project data can now come from other people (teammates' journals in a shared
 * folder) and other tools (imported REFI-QDA files), so every name, title or
 * note body must be treated as untrusted before it reaches innerHTML.
 */

function toText(value) {
  try { return String(value ?? ''); } catch { return ''; } // e.g. objects with no prototype
}

export function escapeHtml(text) {
  return toText(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const escapeAttr = escapeHtml;

const HEX_COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

/**
 * Return a colour that is safe to interpolate into a style attribute,
 * normalised to #RRGGBB (uppercase). Anything else becomes the fallback.
 */
export function safeColor(color, fallback = '#999999') {
  if (typeof color !== 'string' || !HEX_COLOR.test(color.trim())) return fallback;
  let c = color.trim().slice(1);
  if (c.length === 3) c = c.split('').map(ch => ch + ch).join('');
  return '#' + c.toUpperCase();
}

// Every element Quill 2 can produce (its default formats stay registered even
// though Koali's toolbar shows only a few), plus harmless structure that imported
// notes may contain. Anything Quill can write must survive a reopen-and-save,
// or the note silently loses content.
const LIST_TYPES = new Set(['bullet', 'ordered', 'checked', 'unchecked']);

const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'code', 'pre',
  'ol', 'ul', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'div', 'a', 'img',
]);

// Browsers ignore control characters and whitespace inside URL schemes ("java\nscript:").
const compactUrl = (u) => String(u ?? '').replace(/[\u0000-\u0020\u007F]/g, '');
const SAFE_LINK = /^(https?:|mailto:)/i;
const SAFE_IMAGE = /^(data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=]*$|https?:)/i;
// Quill writes text colour and highlight as inline styles; accept only plain colour values.
const COLOUR_VALUE = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(,\s*(0|1|0?\.\d+)\s*)?\)|[a-z]{3,20})$/i;

function safeStyle(style) {
  const kept = [];
  for (const decl of String(style ?? '').split(';')) {
    const m = decl.match(/^\s*(color|background-color)\s*:\s*(.+?)\s*$/i);
    if (m && COLOUR_VALUE.test(m[2])) kept.push(`${m[1].toLowerCase()}: ${m[2]}`);
  }
  return kept.join('; ');
}

function parseInert(html) {
  // DOMParser documents are inert: no scripts run and no images load,
  // unlike assigning innerHTML on a detached element.
  return new DOMParser().parseFromString(String(html ?? ''), 'text/html');
}

/** Copy only the attributes that are safe for this element. */
function copySafeAttributes(from, to, tag) {
  const cls = (from.getAttribute('class') || '').split(/\s+/).filter(c => /^ql-[\w-]+$/.test(c)).join(' ');
  if (cls) to.setAttribute('class', cls);
  const style = safeStyle(from.getAttribute('style'));
  if (style) to.setAttribute('style', style);
  // Quill 2 stores list type on each <li>; without it lists reopen as plain paragraphs.
  if (tag === 'li' && LIST_TYPES.has(from.getAttribute('data-list'))) to.setAttribute('data-list', from.getAttribute('data-list'));
  if (tag === 'div' && /^[\w+#-]{1,30}$/.test(from.getAttribute('data-language') || '')) to.setAttribute('data-language', from.getAttribute('data-language'));
  if (tag === 'span' && from.hasAttribute('data-value')) to.setAttribute('data-value', from.getAttribute('data-value')); // formulas
  if (tag === 'a') {
    const href = compactUrl(from.getAttribute('href'));
    if (SAFE_LINK.test(href)) { to.setAttribute('href', href); to.setAttribute('rel', 'noopener noreferrer'); to.setAttribute('target', '_blank'); }
  }
  if (tag === 'img') {
    const src = compactUrl(from.getAttribute('src'));
    if (SAFE_IMAGE.test(src)) to.setAttribute('src', src);
    if (from.hasAttribute('alt')) to.setAttribute('alt', from.getAttribute('alt'));
    for (const k of ['width', 'height']) if (/^\d{1,5}$/.test(from.getAttribute(k) || '')) to.setAttribute(k, from.getAttribute(k));
  }
}

/**
 * Reduce note HTML to the formats Quill writes, with safe attribute values only:
 * no event handlers, scripts, frames or unsafe URLs survive, but nothing a user
 * could have written in the editor is lost.
 */
export function sanitizeNoteHtml(html) {
  const doc = parseInert(html);
  const out = document.createElement('div');

  function copy(node, target) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        target.appendChild(document.createTextNode(child.textContent));
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'template') continue;
        if (tag === 'iframe') {
          // Quill's video embed: keep the address as a link rather than lose it.
          const src = compactUrl(child.getAttribute('src'));
          if (SAFE_LINK.test(src)) {
            const a = document.createElement('a');
            a.setAttribute('href', src); a.setAttribute('rel', 'noopener noreferrer'); a.setAttribute('target', '_blank');
            a.textContent = src;
            target.appendChild(a);
          }
          continue;
        }
        if (ALLOWED_TAGS.has(tag)) {
          const el = document.createElement(tag);
          copySafeAttributes(child, el, tag);
          copy(child, el);
          target.appendChild(el);
        } else {
          // Unknown element: keep its text content, drop the element.
          copy(child, target);
        }
      }
    }
  }

  copy(doc.body, out);
  return out.innerHTML;
}

const BLOCK_TAGS = new Set(['p', 'div', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'tr']);
const CELL_TAGS = new Set(['td', 'th']);

/** Plain text of an HTML fragment, with line breaks at block boundaries. */
export function htmlToPlainText(html) {
  const doc = parseInert(html);
  let text = '';
  function walk(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += child.textContent;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style') continue;
        if (tag === 'br') { text += '\n'; continue; }
        walk(child);
        if (BLOCK_TAGS.has(tag) && !text.endsWith('\n')) text += '\n';
        else if (CELL_TAGS.has(tag) && text && !/[\t\n]$/.test(text)) text += '\t';
      }
    }
  }
  walk(doc.body);
  return text.replace(/\n+$/, '');
}

/** Escape plain text into paragraph HTML (for notes imported as plain text). */
export function plainTextToHtml(text) {
  return String(text ?? '')
    .split(/\n/)
    .map(line => `<p>${line ? escapeHtml(line) : '<br>'}</p>`)
    .join('');
}
