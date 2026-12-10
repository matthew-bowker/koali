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

  // A selection belongs to the document it was made in: drop it when another opens.
  const dropSelection = () => { if (state.get('ui.selectedText')) state.set('ui.selectedText', null, { trackDirty: false }); };

  state.subscribe('sources.activeSourceId', async (sourceId) => {
    if (state.get('ui.selectedText')?.sourceId !== sourceId) dropSelection();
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
    return { text, render, mismatch: session?.textProblem(source.id) === 'mismatch', textMissing: !!source.textMissing && !text };
  }

  function renderDocument() {
    viewer.innerHTML = '';
    const container = document.createElement('div');
    container.className = 'doc-content';
    contentRoot = container;
    if (canonical.mismatch || canonical.textMissing) {
      const source = (state.get('sources.manifest') || []).find(s => s.id === currentSourceId);
      const warn = document.createElement('div');
      warn.className = 'warning';
      warn.innerHTML = canonical.textMissing
        // Its original was missing or unreadable when the old project was updated.
        ? `Koali has no text for this document: its original file wasn\u2019t available when the project was updated. Its coded passages are kept under <strong>Needs checking</strong> in Explorer. If you put the file back in the project\u2019s <code>sources</code> folder${source?.originalFile ? ` as <code>${escapeHtml(source.originalFile)}</code>` : ''}, Koali can rebuild the text. <button class="btn btn-small" id="doc-repair">Rebuild the text</button>`
        // Only possible if two people updated an old project at the same moment.
        : 'This document\u2019s text doesn\u2019t match the text it was coded on, so highlights may be out of place. <button class="btn btn-small" id="doc-repair">Try to repair</button>';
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
    if (changedPath === 'codings' || changedPath === `codings.${currentSourceId}`) syncHighlights();
  });
  state.subscribe('codebook.codes', () => { if (currentSourceId && contentRoot) syncHighlights(); });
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

    // Delegated contextmenu handler for code highlights. Overlapping passages
    // nest, so every mark around the click is a code on this text: list them all,
    // outermost first (the order of the stripes and the tooltip).
    contentRoot.addEventListener('contextmenu', (e) => {
      const mark = e.target.closest('.code-highlight');
      if (!mark) return;
      e.preventDefault();
      e.stopPropagation();

      const segments = state.get(`codings.${currentSourceId}`)?.segments || [];
      const codes = state.get('codebook.codes') || [];
      const items = [];
      for (let el = mark; el && el !== contentRoot; el = el.parentElement) {
        if (el.tagName !== 'MARK' || !el.classList.contains('code-highlight')) continue;
        const segment = segments.find(s => s.id === el.dataset.segmentId);
        const code = codes.find(c => c.id === el.dataset.codeId);
        if (segment && code) items.unshift({ segment, code });
      }
      if (items.length) showSegmentPopover(e, items);
    });
  }

  /**
   * A selection: offsets count the document's own text, the passage is trimmed
   * of surrounding spaces, and its text is taken from the document itself.
   */
  function handleSelection() {
    const sel = window.getSelection();
    // Clicking in the text without selecting anything lets go of the last selection.
    if (!sel || sel.isCollapsed) { dropSelection(); return; }
    if (!contentRoot || !canonical) return;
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
  // What's on the page now: segId → { seg, color, name }. Updates redraw only
  // the passages that changed (a teammate's coding elsewhere costs nothing).
  let drawn = new Map();
  const marksOf = (id) => contentRoot.querySelectorAll(`.code-highlight[data-segment-id="${escapeAttr(id)}"]`);

  /** Clear every highlight and draw them all again (a newly opened document). */
  function renderHighlights() {
    contentRoot.querySelectorAll('.highlight-tag').forEach(el => el.remove());
    contentRoot.querySelectorAll('.code-highlight').forEach(el => {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
    });
    // Merge adjacent text nodes to prevent fragmentation from splitText calls
    contentRoot.normalize();
    drawn = new Map();
    syncHighlights();
  }

  function removeHighlight(id) {
    contentRoot.querySelectorAll(`.highlight-tag[data-segment-id="${escapeAttr(id)}"]`).forEach(el => el.remove());
    const parents = new Set();
    marksOf(id).forEach(el => {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
      parents.add(parent);
    });
    for (const p of parents) if (p.isConnected) p.normalize();
    drawn.delete(id);
  }

  function syncHighlights() {
    if (!contentRoot || !currentSourceId) return;
    const segments = state.get(`codings.${currentSourceId}`)?.segments || [];
    const codeMap = new Map((state.get('codebook.codes') || []).map(c => [c.id, c]));
    const want = new Map();
    for (const seg of segments) {
      const code = codeMap.get(seg.codeId);
      if (code) { const hex = safeColor(code.color, '#FFD700'); want.set(seg.id, { seg, color: hexToRGBA(hex, 0.3), stripe: hexToRGBA(hex, STRIPE_ALPHA), name: code.name }); }
    }
    const remove = [];
    for (const [id, d] of drawn) {
      const w = want.get(id);
      if (!w || w.seg !== d.seg) { remove.push(id); continue; }
      if (w.color !== d.color || w.name !== d.name) drawn.set(id, w); // paintMarks shows it
    }
    const removing = new Set(remove);
    const add = [...want.values()].filter(w => !drawn.has(w.seg.id) || removing.has(w.seg.id));
    // Most of the page changed (e.g. "Show coding from"): one clean redraw is quicker.
    if (drawn.size && remove.length + add.length > Math.max(200, drawn.size / 2)) { drawn.clear(); renderHighlights(); return; }
    for (const id of remove) removeHighlight(id);
    // Apply from the end so earlier offsets are unaffected.
    add.sort((a, b) => (b.seg.start?.offset || 0) - (a.seg.start?.offset || 0));
    for (const w of add) drawHighlight(w);
    paintMarks();
  }

  /**
   * Text with more than one code shows each code's colour as a diagonal stripe.
   * Where passages overlap their marks nest, so a mark's codes are its own and
   * those of the marks around it. A nested mark is painted over the page's white
   * (the viewer's background) so the tint of the marks around it doesn't show
   * through and muddy its stripes. Stripes are a stronger tint than a single
   * code's, or neighbouring colours (teal and blue) look the same.
   */
  const painted = new WeakMap(); // mark → what it was last painted with
  function paintMarks() {
    for (const m of contentRoot.querySelectorAll('mark.code-highlight')) {
      const codes = new Map(); // codeId → { color, name }, outermost first
      let depth = 0;
      for (let el = m; el && el !== contentRoot; el = el.parentElement) {
        if (el.tagName !== 'MARK' || !el.classList.contains('code-highlight')) continue;
        depth++;
        const d = drawn.get(el.dataset.segmentId);
        if (d) codes.set(el.dataset.codeId, d);
      }
      const list = [...codes.values()].reverse();
      if (!list.length) continue;
      let color = list[0].color, image = '';
      if (depth > 1) {
        color = '#fff';
        const band = 6;
        image = list.length === 1
          ? `linear-gradient(${list[0].color},${list[0].color})`
          : `repeating-linear-gradient(135deg,${list.map((c, i) => `${c.stripe} ${i * band}px ${(i + 1) * band}px`).join(',')})`;
      }
      const title = list.map(c => c.name).join(' + ');
      const key = `${color}|${image}|${title}`;
      if (painted.get(m) === key) continue;
      painted.set(m, key);
      m.style.backgroundColor = color;
      m.style.backgroundImage = image;
      m.title = title;
    }
  }

  function drawHighlight(w) {
    const segment = w.seg;
    try {
      const range = canonicalRange(contentRoot, segment.start.offset, segment.end.offset);
      if (!range) return;

      const mark = document.createElement('mark');
      mark.className = 'code-highlight';
      mark.style.backgroundColor = w.color;
      mark.dataset.segmentId = segment.id;
      mark.dataset.codeId = segment.codeId;
      mark.title = w.name;

      highlightRange(range, mark);
      drawn.set(segment.id, w);

      // Note marker, drawn by CSS so it adds no characters to the text.
      if (segment.noteId && state.get(`notes.items.${segment.noteId}`)) {
        const domMark = marksOf(segment.id)[0];
        if (domMark) {
          const noteTag = document.createElement('span');
          noteTag.className = 'highlight-tag highlight-note-tag highlight-note-tag-css';
          noteTag.dataset.noteId = segment.noteId;
          noteTag.dataset.segmentId = segment.id;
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
  /** One section per code on the clicked text, each with its own note and remove buttons. */
  function showSegmentPopover(e, items) {
    // Remove any existing popover
    document.querySelectorAll('.segment-popover').forEach(el => el.remove());

    const popover = document.createElement('div');
    popover.className = 'segment-popover';
    popover.style.left = e.clientX + 'px';
    popover.style.top = e.clientY + 'px';
    popover.innerHTML = items.map(({ segment, code }, i) => `
      <div class="segment-popover-item" data-index="${i}">
        <div class="segment-popover-header">
          <span class="code-color" style="background:${safeColor(code.color)}"></span>
          <strong>${escapeHtml(code.name)}</strong>
        </div>
        <div class="segment-popover-text">${escapeHtml((segment.text || '').slice(0, 80))}${(segment.text || '').length > 80 ? '...' : ''}</div>
        <div class="segment-popover-actions">
          <button class="btn btn-small segment-note-btn">${segment.noteId ? 'View Note' : 'Add Note'}</button>
          <button class="btn btn-small btn-danger segment-uncode-btn">Remove Code</button>
        </div>
      </div>
    `).join('');

    document.body.appendChild(popover);
    // Several codes make a tall popover: keep it inside the window.
    const box = popover.getBoundingClientRect();
    popover.style.left = Math.max(8, Math.min(e.clientX, window.innerWidth - box.width - 8)) + 'px';
    popover.style.top = Math.max(8, Math.min(e.clientY, window.innerHeight - box.height - 8)) + 'px';

    popover.querySelectorAll('.segment-popover-item').forEach((itemEl) => {
      const { segment } = items[Number(itemEl.dataset.index)];
      itemEl.querySelector('.segment-note-btn').addEventListener('click', () => {
        popover.remove();
        if (segment.noteId) {
          window.dispatchEvent(new CustomEvent('koali-edit-note', { detail: { noteId: segment.noteId } }));
        } else {
          window.dispatchEvent(new CustomEvent('koali-new-note', {
            detail: { segmentId: segment.id, sourceId: currentSourceId, segmentText: segment.text }
          }));
        }
      });
      itemEl.querySelector('.segment-uncode-btn').addEventListener('click', () => {
        popover.remove();
        ops().removeSegment(segment.id);
      });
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

/** Text on the darkest palette colour at this tint still has 5:1 contrast. */
const STRIPE_ALPHA = 0.45;

function hexToRGBA(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
