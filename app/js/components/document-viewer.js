import { detectSourceType, isTranscriptType } from '../models/source.js';
import { safeColor, htmlToPlainText, escapeHtml, escapeAttr } from '../utils/html-safety.js';
import { sanitizeHtmlForDisplay } from '../text/canonical.js';
import { renderCanonical, canonicalOffset, canonicalRange, locateInRender } from './canonical-view.js';
import { parseText } from '../parsers/text.js';
import { parseVTT } from '../parsers/vtt.js';
import { parseSRT } from '../parsers/srt.js';
import { parseZoomJSON } from '../parsers/zoom-json.js';
import { parseDOCX } from '../parsers/docx.js';
import { parsePDF } from '../parsers/pdf.js';

const parserMap = {
  'text': parseText,
  'transcript-vtt': parseVTT,
  'transcript-srt': parseSRT,
  'transcript-zoom-json': parseZoomJSON,
  'docx': parseDOCX,
  // parseDOCX detects Teams transcripts and returns this type, so the
  // stored source type must map back to the same parser.
  'transcript-teams-docx': parseDOCX,
  'pdf': parsePDF,
};

export function initDocumentViewer(state, storage) {
  const viewer = document.getElementById('document-viewer');
  const toolbar = document.getElementById('document-toolbar');
  const titleEl = document.getElementById('doc-title');
  const searchEl = document.getElementById('doc-search');
  let currentParsed = null;
  let currentSourceId = null;
  let contentRoot = null;
  // Imported documents (canonical text model): { text, render }. Null for older documents.
  let canonical = null;

  // One listener for the life of the viewer (it used to be added again for every document opened).
  viewer.addEventListener('mouseup', handleSelection);

  state.subscribe('sources.activeSourceId', async (sourceId) => {
    if (!sourceId) {
      viewer.innerHTML = '<div class="empty-state">Select a document from the left panel to begin coding.</div>';
      toolbar.classList.add('hidden');
      currentParsed = null;
      currentSourceId = null;
      canonical = null;
      contentRoot = null;
      return;
    }

    const sources = state.get('sources.manifest') || [];
    const source = sources.find(s => s.id === sourceId);
    if (!source) return;

    currentSourceId = sourceId;
    toolbar.classList.remove('hidden');
    titleEl.textContent = source.title;
    viewer.innerHTML = '<div class="empty-state">Loading...</div>';
    contentRoot = null;
    canonical = null;
    // A slower load must not replace a document opened after it.
    const stillCurrent = () => currentSourceId === sourceId;

    if (source.textModel === 'canonical') {
      try {
        const loaded = await loadCanonical(source);
        if (!stillCurrent()) return;
        canonical = loaded;
        currentParsed = null;
        renderCanonicalDocument();
      } catch (e) {
        if (!stillCurrent()) return;
        console.error('Failed to load document:', e);
        const why = e?.name === 'NotFoundError' ? 'its text file is missing from the project folder' : e.message;
        viewer.innerHTML = `<div class="empty-state">Failed to load document: ${escapeHtml(why)}</div>`;
      }
      return;
    }

    // Try cache first
    let parsed = await storage.getCached(`parsed-${sourceId}`);
    if (!parsed) {
      // Re-parse from file
      try {
        const file = await storage.readFile(`sources/${source.filename}`);
        const parser = parserMap[source.type];
        if (!parser) {
          viewer.innerHTML = `<div class="empty-state">Unsupported file type: ${escapeHtml(source.type)}</div>`;
          return;
        }
        parsed = await parser(file);
        await storage.setCached(`parsed-${sourceId}`, parsed);
      } catch (e) {
        if (!stillCurrent()) return;
        console.error('Failed to load document:', e);
        viewer.innerHTML = `<div class="empty-state">Failed to load document: ${escapeHtml(e.message)}</div>`;
        return;
      }
    }
    if (!stillCurrent()) return;

    currentParsed = parsed;
    renderDocument(parsed, source);
  });

  async function loadCanonical(source) {
    const file = await storage.readFile(`sources/${source.textFile}`);
    const text = await file.text();
    let render = null;
    if (source.renderFile) {
      try { render = JSON.parse(await (await storage.readFile(`sources/${source.renderFile}`)).text()); } catch { /* shown as plain text */ }
    }
    return { text, render };
  }

  function renderCanonicalDocument() {
    viewer.innerHTML = '';
    const container = document.createElement('div');
    container.className = 'doc-content';
    contentRoot = container;
    renderCanonical(container, canonical.text, canonical.render);
    viewer.appendChild(container);
    setupSelectionHandler();
    renderHighlights();
  }

  // Re-render highlights when codings change
  state.subscribe('codings', () => {
    if (currentSourceId && contentRoot) {
      renderHighlights();
    }
  });

  function renderDocument(parsed, source) {
    viewer.innerHTML = '';
    const container = document.createElement('div');
    container.className = 'doc-content';
    contentRoot = container;

    if (isTranscriptType(source.type) || parsed.cues) {
      renderTranscript(container, parsed);
    } else if (parsed.html) {
      renderHTML(container, parsed);
    } else if (parsed.pages && parsed.pages.length > 1) {
      renderPages(container, parsed);
    } else {
      renderPlainText(container, parsed);
    }

    viewer.appendChild(container);
    setupSelectionHandler();
    renderHighlights();
  }

  function renderTranscript(container, parsed) {
    const cues = parsed.cues || [];
    for (const cue of cues) {
      const row = document.createElement('div');
      row.className = 'transcript-cue';
      row.dataset.cueIndex = cue.index;

      const timeEl = document.createElement('span');
      timeEl.className = 'cue-time';
      timeEl.textContent = cue.startTime || '';

      const speakerEl = document.createElement('span');
      speakerEl.className = 'cue-speaker';
      speakerEl.textContent = cue.speaker || '';

      const textEl = document.createElement('span');
      textEl.className = 'cue-text';
      textEl.textContent = cue.text;

      row.appendChild(timeEl);
      row.appendChild(speakerEl);
      row.appendChild(textEl);
      container.appendChild(row);
    }
  }

  function renderHTML(container, parsed) {
    const div = document.createElement('div');
    div.className = 'doc-html-content';
    // Same text, safe markup: links, handlers and active elements are neutralised.
    div.innerHTML = sanitizeHtmlForDisplay(parsed.html);
    container.appendChild(div);
  }

  function renderPages(container, parsed) {
    for (const page of parsed.pages) {
      const pageDiv = document.createElement('div');
      pageDiv.className = 'doc-page';
      pageDiv.dataset.page = page.pageNum;

      const numEl = document.createElement('div');
      numEl.className = 'doc-page-num';
      numEl.textContent = `Page ${page.pageNum}`;

      const textEl = document.createElement('div');
      textEl.className = 'doc-page-text';
      textEl.textContent = page.text;

      pageDiv.appendChild(numEl);
      pageDiv.appendChild(textEl);
      container.appendChild(pageDiv);
    }
  }

  function renderPlainText(container, parsed) {
    const pre = document.createElement('div');
    pre.className = 'doc-plain-text';
    pre.style.whiteSpace = 'pre-wrap';
    pre.textContent = parsed.text || '';
    container.appendChild(pre);
  }

  // ── Text Selection ──
  function setupSelectionHandler() {
    // Delegated click handler for code highlights (works on cloned marks too)
    contentRoot.addEventListener('click', (e) => {
      const mark = e.target.closest('.code-highlight');
      if (!mark) return;
      e.stopPropagation();
      const codeId = mark.dataset.codeId;
      if (codeId) {
        state.set('ui.activeCodeId', codeId, { trackDirty: false });
      }
    });

    // Delegated contextmenu handler for code highlights
    contentRoot.addEventListener('contextmenu', (e) => {
      const mark = e.target.closest('.code-highlight');
      if (!mark) return;
      e.preventDefault();
      e.stopPropagation();

      const segmentId = mark.dataset.segmentId;
      const codeId = mark.dataset.codeId;
      if (!segmentId || !codeId) return;

      const codings = state.get(`codings.${currentSourceId}`);
      const segment = codings?.segments?.find(s => s.id === segmentId);
      const codes = state.get('codebook.codes') || [];
      const code = codes.find(c => c.id === codeId);
      if (segment && code) {
        showSegmentPopover(e, segment, code);
      }
    });
  }

  function handleSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !contentRoot) {
      return;
    }

    // Ensure selection is within our content
    if (!contentRoot.contains(sel.anchorNode) || !contentRoot.contains(sel.focusNode)) {
      return;
    }

    const range = sel.getRangeAt(0);
    if (canonical) return handleCanonicalSelection(range);
    const text = sel.toString().trim();
    if (!text) return;

    const startOffset = computeOffset(contentRoot, range.startContainer, range.startOffset);
    const endOffset = computeOffset(contentRoot, range.endContainer, range.endOffset);

    // Reject if offset computation failed (node not found in document tree)
    if (startOffset < 0 || endOffset < 0 || endOffset <= startOffset) return;

    // Resolve container nodes to nearest element for closest() lookups
    const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer : range.startContainer.parentElement;
    const endEl = range.endContainer.nodeType === Node.ELEMENT_NODE
      ? range.endContainer : range.endContainer.parentElement;

    // For transcripts, also capture cue info
    let cueInfo = null;
    const startCue = startEl?.closest('.transcript-cue');
    const endCue = endEl?.closest('.transcript-cue');
    if (startCue) {
      cueInfo = {
        startCueIndex: parseInt(startCue.dataset.cueIndex),
        endCueIndex: endCue ? parseInt(endCue.dataset.cueIndex) : parseInt(startCue.dataset.cueIndex)
      };
    }

    // For pages, capture page info
    let pageInfo = null;
    const startPage = startEl?.closest('.doc-page');
    if (startPage) {
      pageInfo = { page: parseInt(startPage.dataset.page) };
    }

    // Get speaker if transcript
    let speaker = null;
    if (startCue) {
      const speakerEl = startCue.querySelector('.cue-speaker');
      if (speakerEl) speaker = speakerEl.textContent;
    }

    state.set('ui.selectedText', {
      sourceId: currentSourceId,
      start: { offset: startOffset, ...pageInfo, ...(cueInfo ? { cueIndex: cueInfo.startCueIndex } : {}) },
      end: { offset: endOffset, ...(cueInfo ? { cueIndex: cueInfo.endCueIndex } : {}) },
      text,
      speaker
    }, { trackDirty: false });
  }

  /**
   * Selection in an imported document: offsets count the document's own text,
   * the passage is trimmed of surrounding spaces, and its text is taken from the
   * document itself, so what's stored is exactly what's in the .txt.
   */
  function handleCanonicalSelection(range) {
    const { text, render } = canonical;
    let start = canonicalOffset(contentRoot, range.startContainer, range.startOffset);
    let end = canonicalOffset(contentRoot, range.endContainer, range.endOffset);
    if (start < 0 || end < 0) return;
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end <= start) return;
    const startInfo = {}, endInfo = {};
    let speaker = null;
    if (render?.kind === 'transcript') {
      const i = locateInRender(render, start), j = locateInRender(render, end - 1);
      if (i >= 0) { startInfo.cueIndex = i; speaker = render.cues[i].speaker || null; }
      if (j >= 0) endInfo.cueIndex = j;
    } else if (render?.kind === 'pdf') {
      const p = locateInRender(render, start);
      if (p >= 0) startInfo.page = render.pages[p].pageNum;
    }
    state.set('ui.selectedText', {
      sourceId: currentSourceId,
      start: { offset: start, ...startInfo },
      end: { offset: end, ...endInfo },
      text: text.slice(start, end),
      speaker,
    }, { trackDirty: false });
  }

  function computeOffset(root, node, offset) {
    // If node is an element (not a text node), resolve to equivalent text position.
    // The Selection API can provide element nodes where offset is a child index.
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (offset < node.childNodes.length) {
        node = node.childNodes[offset];
        offset = 0;
        if (node.nodeType === Node.ELEMENT_NODE) {
          const inner = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          if (inner.nextNode()) {
            node = inner.currentNode;
            offset = 0;
          }
        }
      } else {
        // Past all children — resolve to end of last text node within element
        const inner = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let last = null;
        while (inner.nextNode()) last = inner.currentNode;
        if (last) {
          node = last;
          offset = last.textContent.length;
        }
      }
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let charCount = 0;
    while (walker.nextNode()) {
      if (walker.currentNode === node) {
        return charCount + offset;
      }
      charCount += walker.currentNode.textContent.length;
    }
    return -1;
  }

  // ── Highlight Rendering ──
  function renderHighlights() {
    // Remove existing highlights
    contentRoot.querySelectorAll('.code-highlight').forEach(el => {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
    });
    contentRoot.querySelectorAll('.highlight-tag').forEach(el => el.remove());

    // Merge adjacent text nodes to prevent fragmentation from splitText calls
    contentRoot.normalize();

    const codings = state.get(`codings.${currentSourceId}`);
    if (!codings || !codings.segments || codings.segments.length === 0) return;

    const codes = state.get('codebook.codes') || [];
    const codeMap = {};
    for (const c of codes) codeMap[c.id] = c;

    // Sort segments by start offset descending (apply from end to avoid offset shifts)
    const sortedSegments = [...codings.segments].sort((a, b) => {
      return (b.start?.offset || 0) - (a.start?.offset || 0);
    });

    for (const segment of sortedSegments) {
      const code = codeMap[segment.codeId];
      if (!code) continue;

      try {
        const range = canonical
          ? canonicalRange(contentRoot, segment.start.offset, segment.end.offset)
          : offsetToRange(contentRoot, segment.start.offset, segment.end.offset);
        if (!range) continue;

        const mark = document.createElement('mark');
        mark.className = 'code-highlight';
        mark.style.backgroundColor = hexToRGBA(safeColor(code.color, '#FFD700'), 0.3);
        mark.dataset.segmentId = segment.id;
        mark.dataset.codeId = segment.codeId;
        mark.title = code.name;

        highlightRange(range, mark);

        // Show note indicator if segment has a note attached
        if (segment.noteId) {
          // Find the first mark in the DOM (mark itself if surroundContents worked,
          // otherwise the first clone from highlightRange's multi-node fallback)
          const domMark = contentRoot.querySelector(`.code-highlight[data-segment-id="${escapeAttr(segment.id)}"]`);
          if (domMark) {
            const noteTag = document.createElement('span');
            noteTag.className = 'highlight-tag highlight-note-tag';
            // In imported documents the marker is drawn by CSS, so it adds no
            // characters and positions in the text stay exact. Older documents
            // keep the text marker: their stored positions count it.
            if (canonical) noteTag.classList.add('highlight-note-tag-css');
            else noteTag.textContent = '\u{1F4DD}';
            noteTag.dataset.noteId = segment.noteId;
            noteTag.addEventListener('click', (ev) => {
              ev.stopPropagation();
              window.dispatchEvent(new CustomEvent('koali-edit-note', { detail: { noteId: segment.noteId } }));
            });
            noteTag.addEventListener('mouseenter', (ev) => showNoteTooltip(ev, segment.noteId));
            noteTag.addEventListener('mouseleave', hideNoteTooltip);
            domMark.style.position = 'relative';
            domMark.appendChild(noteTag);
          }
        }
      } catch (e) {
        console.warn('Could not highlight segment:', segment.id, e.message);
      }
    }
  }

  function highlightRange(range, mark) {
    // If surroundContents works (single text node), use it directly
    try {
      range.surroundContents(mark);
      return;
    } catch (_) {
      // Range spans multiple nodes — wrap each text node individually
    }

    const doc = range.startContainer.ownerDocument;
    const walker = doc.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    const textNodes = [];

    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (range.intersectsNode(node)) {
        textNodes.push(node);
      }
    }

    for (const node of textNodes) {
      const clone = mark.cloneNode(false);
      let target = node;

      // Trim to range boundaries for start/end nodes
      if (node === range.startContainer && range.startOffset > 0) {
        target = node.splitText(range.startOffset);
      }
      if (target === range.endContainer && range.endOffset < target.textContent.length) {
        target.splitText(range.endOffset);
      } else if (node === range.endContainer && range.endOffset < node.textContent.length) {
        node.splitText(range.endOffset);
        target = node;
      }

      target.parentNode.insertBefore(clone, target);
      clone.appendChild(target);
    }
  }

  function offsetToRange(root, startOffset, endOffset) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let charCount = 0;
    let startNode = null, startOff = 0;
    let endNode = null, endOff = 0;

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const len = node.textContent.length;

      if (!startNode && charCount + len > startOffset) {
        startNode = node;
        startOff = startOffset - charCount;
      }
      if (!endNode && charCount + len >= endOffset) {
        endNode = node;
        endOff = endOffset - charCount;
        break;
      }
      charCount += len;
    }

    if (!startNode || !endNode) return null;

    const range = document.createRange();
    range.setStart(startNode, startOff);
    range.setEnd(endNode, endOff);
    return range;
  }

  // ── Segment Popover (Uncode) ──
  function showSegmentPopover(e, segment, code) {
    // Remove any existing popover
    document.querySelectorAll('.segment-popover').forEach(el => el.remove());

    const popover = document.createElement('div');
    popover.className = 'segment-popover';
    popover.style.left = e.clientX + 'px';
    popover.style.top = e.clientY + 'px';
    const hasNote = !!segment.noteId;
    popover.innerHTML = `
      <div class="segment-popover-header">
        <span class="code-color" style="background:${safeColor(code.color)}"></span>
        <strong>${escapeHtml(code.name)}</strong>
      </div>
      <div class="segment-popover-text">${escapeHtml((segment.text || '').slice(0, 80))}${(segment.text || '').length > 80 ? '...' : ''}</div>
      <div class="segment-popover-actions">
        <button class="btn btn-small segment-note-btn">${hasNote ? 'View Note' : 'Add Note'}</button>
        <button class="btn btn-small btn-danger segment-uncode-btn">Remove Code</button>
      </div>
    `;

    document.body.appendChild(popover);

    popover.querySelector('.segment-note-btn').addEventListener('click', () => {
      popover.remove();
      if (segment.noteId) {
        window.dispatchEvent(new CustomEvent('koali-edit-note', { detail: { noteId: segment.noteId } }));
      } else {
        window.dispatchEvent(new CustomEvent('koali-new-note', {
          detail: { segmentId: segment.id, sourceId: currentSourceId, segmentText: segment.text }
        }));
      }
    });

    popover.querySelector('.segment-uncode-btn').addEventListener('click', () => {
      state.pushUndo();
      const coding = state.get(`codings.${currentSourceId}`);
      if (coding) {
        coding.segments = coding.segments.filter(s => s.id !== segment.id);
        coding.version++;
        coding.modified = new Date().toISOString();
        state.set(`codings.${currentSourceId}`, { ...coding });
      }
      popover.remove();
    });

    // Close on outside click
    const closeHandler = (ev) => {
      if (!popover.contains(ev.target)) {
        popover.remove();
        document.removeEventListener('click', closeHandler);
      }
    };
    setTimeout(() => document.addEventListener('click', closeHandler), 0);
  }

  // ── Note Tooltip ──
  let noteTooltipEl = null;

  function showNoteTooltip(e, noteId) {
    hideNoteTooltip();
    const note = state.get(`notes.items.${noteId}`);
    if (!note) return;

    noteTooltipEl = document.createElement('div');
    noteTooltipEl.className = 'note-tooltip';

    // Strip HTML tags for plain text preview
    const plainContent = htmlToPlainText(note.content || '');
    const preview = plainContent.slice(0, 200) + (plainContent.length > 200 ? '...' : '');

    noteTooltipEl.innerHTML =
      `<div class="note-tooltip-title">${escapeHtml(note.title || 'Untitled Note')}</div>` +
      (preview ? `<div class="note-tooltip-content">${escapeHtml(preview)}</div>` : '') +
      (note.type ? `<div class="note-tooltip-type">${escapeHtml(note.type)}</div>` : '');

    document.body.appendChild(noteTooltipEl);

    // Position near the badge
    const rect = e.target.getBoundingClientRect();
    noteTooltipEl.style.left = Math.min(rect.left, window.innerWidth - 320) + 'px';
    noteTooltipEl.style.top = (rect.bottom + 6) + 'px';
  }

  function hideNoteTooltip() {
    if (noteTooltipEl) {
      noteTooltipEl.remove();
      noteTooltipEl = null;
    }
  }

  // ── Search ──
  searchEl.addEventListener('input', () => {
    const query = searchEl.value.trim().toLowerCase();
    if (!query || !contentRoot) return;

    // Simple text search: find and scroll to first match
    const walker = document.createTreeWalker(contentRoot, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const idx = walker.currentNode.textContent.toLowerCase().indexOf(query);
      if (idx !== -1) {
        const range = document.createRange();
        range.setStart(walker.currentNode, idx);
        range.setEnd(walker.currentNode, idx + query.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        walker.currentNode.parentElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
  });
}

function hexToRGBA(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
