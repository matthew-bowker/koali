import { safeColor, htmlToPlainText, escapeHtml, escapeAttr } from '../utils/html-safety.js';
import { renderCanonical, canonicalOffset, canonicalRange, locateInRender } from './canonical-view.js';
import { active, ops } from '../project/active.js';
import { getDir, readText } from '../sync/fs.js';
import { repairText } from '../project/convert.js';
import { PARSERS, buildCanonical } from '../project/add-documents.js';

/**
 * The document viewer. Every document is shown from its canonical text
 * (sources/<id>.txt): what's on the page is exactly that text, so a position
 * in the text and a position on screen are the same number. Note markers are
 * drawn by CSS and add no characters.
 */
export function initDocumentViewer(state) {
  const viewer = document.getElementById('document-viewer');
  const toolbar = document.getElementById('document-toolbar');
  const titleEl = document.getElementById('doc-title');
  const searchEl = document.getElementById('doc-search');
  let currentSourceId = null;
  let contentRoot = null;
  let canonical = null; // { text, render } of the open document

  viewer.addEventListener('mouseup', handleSelection);

  state.subscribe('sources.activeSourceId', async (sourceId) => {
    const sources = state.get('sources.manifest') || [];
    const source = sourceId ? sources.find(s => s.id === sourceId) : null;
    if (!source) {
      if (sourceId && currentSourceId === sourceId) return; // a teammate's change hasn't arrived yet
      viewer.innerHTML = '<div class="empty-state">Select a document from the left panel to begin coding.</div>';
      toolbar.classList.add('hidden');
      currentSourceId = null;
      canonical = null;
      contentRoot = null;
      return;
    }
    titleEl.textContent = source.title;
    // Already showing it (the documents list changed for another reason): keep the page as it is.
    if (sourceId === currentSourceId && canonical) return;

    currentSourceId = sourceId;
    toolbar.classList.remove('hidden');
    viewer.innerHTML = '<div class="empty-state">Loading...</div>';
    contentRoot = null;
    canonical = null;
    // A slower load must not replace a document opened after it.
    const stillCurrent = () => currentSourceId === sourceId;
    try {
      const loaded = await loadDocument(source);
      if (!stillCurrent()) return;
      if (!loaded) {
        viewer.innerHTML = '<div class="empty-state">This document is still syncing to this computer. It will open once your cloud storage app has finished downloading it.</div>';
        currentSourceId = null; // try again next time it's selected or the list updates
        return;
      }
      canonical = loaded;
      renderDocument();
    } catch (e) {
      if (!stillCurrent()) return;
      console.error('Failed to load document:', e);
      viewer.innerHTML = `<div class="empty-state">Failed to load document: ${escapeHtml(e.message || String(e))}</div>`;
    }
  });

  async function loadDocument(source) {
    const session = active.session;
    const text = session?.text(source.id) ?? await session?.loadText(source.id);
    if (text === undefined) return null;
    let render = null;
    if (source.renderFile) {
      try {
        const dir = await getDir(session.root, 'sources');
        const r = dir ? await readText(dir, source.renderFile) : null;
        if (r) render = JSON.parse(r.text);
      } catch { /* shown as plain text */ }
    }
    return { text, render, mismatch: session?.textProblem(source.id) === 'mismatch' };
  }

  function renderDocument() {
    viewer.innerHTML = '';
    const container = document.createElement('div');
    container.className = 'doc-content';
    contentRoot = container;
    if (canonical.mismatch) {
      // Only possible if two people updated an old project at the same moment.
      const warn = document.createElement('div');
      warn.className = 'warning';
      warn.innerHTML = 'This document\u2019s text doesn\u2019t match the text it was coded on, so highlights may be out of place. <button class="btn btn-small" id="doc-repair">Try to repair</button>';
      viewer.appendChild(warn);
      warn.querySelector('#doc-repair').addEventListener('click', async () => {
        const session = active.session;
        const source = (state.get('sources.manifest') || []).find(s => s.id === currentSourceId);
        const ok = source && await repairText(session.root, source, {
          buildFromOriginal: async (file, type) => { const parser = PARSERS[type]; return parser ? buildCanonical(type, await parser(file)).text : null; },
        }).catch(() => false);
        if (ok) {
          await session.reloadText(source.id);
          canonical = null; currentSourceId = null;
          state.set('sources.activeSourceId', source.id, { trackDirty: false });
        } else {
          warn.textContent = 'Koali couldn\u2019t rebuild this document\u2019s text from its original file. Its coded passages are unchanged; check them before relying on them.';
        }
      });
    }
    renderCanonical(container, canonical.text, canonical.render);
    viewer.appendChild(container);
    setupSelectionHandler();
    renderHighlights();
  }

  // Redraw highlights when this document's passages change, or a code's name or colour does.
  state.subscribe('codings', (_v, _old, changedPath) => {
    if (!currentSourceId || !contentRoot) return;
    if (changedPath === 'codings' || changedPath === `codings.${currentSourceId}`) renderHighlights();
  });
  state.subscribe('codebook.codes', () => { if (currentSourceId && contentRoot) renderHighlights(); });
  // The open document was removed (by you or a teammate).
  state.subscribe('sources', () => {
    if (!currentSourceId) return;
    const src = (state.get('sources.manifest') || []).find(s => s.id === currentSourceId);
    if (src) titleEl.textContent = src.title;
    else if (state.get('sources.activeSourceId') === currentSourceId) state.set('sources.activeSourceId', null, { trackDirty: false });
  });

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

  /**
   * A selection: offsets count the document's own text, the passage is trimmed
   * of surrounding spaces, and its text is taken from the document itself.
   */
  function handleSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !contentRoot || !canonical) return;
    if (!contentRoot.contains(sel.anchorNode) || !contentRoot.contains(sel.focusNode)) return;
    const range = sel.getRangeAt(0);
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

    const codeMap = {};
    for (const c of state.get('codebook.codes') || []) codeMap[c.id] = c;

    // Apply from the end so earlier offsets are unaffected.
    const sortedSegments = [...codings.segments].sort((a, b) => (b.start?.offset || 0) - (a.start?.offset || 0));

    for (const segment of sortedSegments) {
      const code = codeMap[segment.codeId];
      if (!code) continue;

      try {
        const range = canonicalRange(contentRoot, segment.start.offset, segment.end.offset);
        if (!range) continue;

        const mark = document.createElement('mark');
        mark.className = 'code-highlight';
        mark.style.backgroundColor = hexToRGBA(safeColor(code.color, '#FFD700'), 0.3);
        mark.dataset.segmentId = segment.id;
        mark.dataset.codeId = segment.codeId;
        mark.title = code.name;

        highlightRange(range, mark);

        // Note marker, drawn by CSS so it adds no characters to the text.
        if (segment.noteId && state.get(`notes.items.${segment.noteId}`)) {
          const domMark = contentRoot.querySelector(`.code-highlight[data-segment-id="${escapeAttr(segment.id)}"]`);
          if (domMark) {
            const noteTag = document.createElement('span');
            noteTag.className = 'highlight-tag highlight-note-tag highlight-note-tag-css';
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
      popover.remove();
      ops().removeSegment(segment.id);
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
