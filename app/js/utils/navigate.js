/**
 * Open a coded passage in the Workspace: switch tab, open its document, and
 * scroll the passage into view with a brief flash.
 */
import { escapeAttr } from './html-safety.js';

export function openPassage(state, { sourceId, codeId = null, segmentId = null }) {
  document.querySelector('.tab-btn[data-tab="workspace"]')?.click();
  state.set('sources.activeSourceId', sourceId, { trackDirty: false });
  if (codeId) state.set('ui.activeCodeId', codeId, { trackDirty: false });
  if (!segmentId) return;
  // The document renders after the switch; look for the passage for a moment.
  let tries = 0;
  const find = () => {
    const mark = document.querySelector(`#document-viewer .code-highlight[data-segment-id="${escapeAttr(segmentId)}"]`);
    if (mark) {
      mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Keyboard focus goes with you to the passage (not left behind on the tab you came from).
      if (!mark.hasAttribute('tabindex')) mark.tabIndex = -1;
      mark.focus({ preventScroll: true });
      mark.classList.add('flash-highlight');
      setTimeout(() => mark.classList.remove('flash-highlight'), 1600);
      return;
    }
    if (++tries < 30) setTimeout(find, 50);
  };
  setTimeout(find, 0);
}
