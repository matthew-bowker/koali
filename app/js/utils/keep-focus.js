/**
 * Run a render that replaces `container`'s HTML, then put the focus (and the
 * caret) back in the input it was in, found again by its id. Without this a
 * list that's rebuilt while you type in its search box (because you typed, or
 * because a teammate's change arrived) throws you out of the box.
 */
export function keepFocus(container, render) {
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  const inside = el && el.id && container?.contains(el) && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
  const id = inside ? el.id : null;
  let start = null, end = null;
  if (inside) { try { start = el.selectionStart; end = el.selectionEnd; } catch { /* type=search in some browsers */ } }
  render();
  if (!id) return;
  const again = container.querySelector(`#${CSS.escape(id)}`);
  if (!again) return;
  again.focus();
  if (start != null) { try { again.setSelectionRange(start, end); } catch { /* not a text input */ } }
}
