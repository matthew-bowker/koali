/**
 * Display for documents stored in the canonical text model (imported from
 * REFI-QDA): the page's text is exactly the document's .txt, character for
 * character, so a position in the text and a position on screen are the same
 * number. Structure (transcript lines, PDF pages, DOCX formatting) comes from
 * render hints and is added only as elements and CSS, never as extra text.
 * If the rendered text ever differs from the .txt, plain text is shown instead.
 */
import { sanitizeHtmlForDisplay, detectTranscript } from '../text/canonical.js';

/** Render `text` into `container`. Returns the layout used: 'html' | 'transcript' | 'pdf' | 'plain'. */
export function renderCanonical(container, text, render) {
  const body = document.createElement('div');
  body.className = 'doc-canonical';
  let mode = 'plain';
  try {
    if (render?.kind === 'html' && typeof render.html === 'string') {
      body.classList.add('doc-html-content');
      body.appendChild(inertFragment(sanitizeHtmlForDisplay(render.html)));
      mode = 'html';
    } else if (render?.kind === 'pdf' && Array.isArray(render.pages) && render.pages.length > 1) {
      renderPages(body, text, render.pages);
      mode = 'pdf';
    } else {
      const cues = render?.kind === 'transcript' ? render.cues : detectTranscript(text)?.cues;
      if (Array.isArray(cues) && cues.length) {
        renderTranscript(body, text, cues);
        mode = 'transcript';
      }
    }
  } catch {
    mode = 'plain';
  }
  if (mode === 'plain' || body.textContent !== text) {
    body.className = 'doc-canonical doc-plain-text';
    body.textContent = text;
    mode = 'plain';
  }
  container.appendChild(body);
  return mode;
}

// What a Word document's HTML may contain once displayed. Anything else becomes a
// plain <span> (its text kept), and only these attributes survive.
const SAFE_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'caption', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'br', 'hr', 'a', 'img', 'span', 'div', 'blockquote', 'pre', 'code', 'dl', 'dt', 'dd']);
const SAFE_ATTRS = { img: ['alt'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] };

/**
 * Document HTML (from a .qdpx, so untrusted) as nodes for this page: parsed in an
 * inert document (nothing runs or loads there), then rebuilt from allowed
 * elements and attributes only. The text is unchanged.
 */
function inertFragment(html) {
  const parsed = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html');
  const frag = document.createDocumentFragment();
  const copy = (from, to) => {
    for (const child of from.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) { to.appendChild(document.createTextNode(child.data)); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.localName;
      const el = document.createElement(SAFE_TAGS.has(tag) ? tag : 'span');
      for (const name of SAFE_ATTRS[tag] || []) {
        const v = child.getAttribute(name);
        if (v != null) el.setAttribute(name, v);
      }
      if (tag === 'img' && /^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(child.getAttribute('src') || '')) el.setAttribute('src', child.getAttribute('src'));
      if (child.hasAttribute('hidden')) el.hidden = true;
      copy(child, el);
      to.appendChild(el);
    }
  };
  copy(parsed.body, frag);
  return frag;
}

/** Transcript lines: "[time] Speaker: text", with the time and speaker styled, all as the original characters. */
function renderTranscript(body, text, cues) {
  body.classList.add('doc-canonical-transcript');
  let pos = 0;
  cues.forEach((cue, i) => {
    if (cue.start > pos) body.appendChild(document.createTextNode(text.slice(pos, cue.start)));
    const line = document.createElement('span');
    line.className = 'canonical-cue';
    line.dataset.cueIndex = i;
    const time = document.createElement('span');
    time.className = 'cue-time';
    time.textContent = text.slice(cue.start, cue.speakerStart);
    line.appendChild(time);
    if (cue.textStart > cue.speakerStart) {
      const speaker = document.createElement('span');
      speaker.className = 'cue-speaker';
      speaker.textContent = text.slice(cue.speakerStart, cue.textStart);
      line.appendChild(speaker);
    }
    line.appendChild(document.createTextNode(text.slice(cue.textStart, cue.end)));
    body.appendChild(line);
    pos = cue.end;
  });
  if (pos < text.length) body.appendChild(document.createTextNode(text.slice(pos)));
}

/** PDF pages separated by their blank line, each labelled "Page N" by CSS (the label is not text). */
function renderPages(body, text, pages) {
  let pos = 0;
  for (const page of pages) {
    if (page.start > pos) body.appendChild(document.createTextNode(text.slice(pos, page.start)));
    const el = document.createElement('span');
    el.className = 'canonical-page';
    el.dataset.page = page.pageNum;
    el.dataset.label = `Page ${page.pageNum}`;
    el.textContent = text.slice(page.start, page.end);
    body.appendChild(el);
    pos = page.end;
  }
  if (pos < text.length) body.appendChild(document.createTextNode(text.slice(pos)));
}

/**
 * Offset in the document text of a DOM position inside `root`. Counting the
 * text of a range from the start works for any container (text node or element)
 * and skips CSS-only content such as note markers and page labels.
 */
export function canonicalOffset(root, node, offset) {
  if (!root.contains(node)) return -1;
  const range = document.createRange();
  range.setStart(root, 0);
  try {
    range.setEnd(node, offset);
  } catch {
    return -1;
  }
  return range.toString().length;
}

/** A DOM Range covering [start, end) of the document text, or null. */
export function canonicalRange(root, start, end) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let count = 0, startNode = null, startOff = 0, endNode = null, endOff = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const len = node.data.length;
    if (!startNode && count + len > start) { startNode = node; startOff = start - count; }
    if (startNode && count + len >= end) { endNode = node; endOff = end - count; break; }
    count += len;
  }
  if (!startNode || !endNode) return null;
  const range = document.createRange();
  range.setStart(startNode, startOff);
  range.setEnd(endNode, endOff);
  return range;
}

/** Index of the cue or page containing `offset`, from render hints. */
export function locateInRender(render, offset) {
  const list = render?.kind === 'transcript' ? render.cues : render?.kind === 'pdf' ? render.pages : null;
  if (!Array.isArray(list)) return -1;
  for (let i = list.length - 1; i >= 0; i--) if (list[i].start <= offset) return offset <= list[i].end ? i : -1;
  return -1;
}
