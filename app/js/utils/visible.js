/**
 * Redraw a panel only while its tab is shown; if it changed while hidden,
 * redraw when the tab is next opened. (Components are never unmounted, so a
 * hidden panel would otherwise rebuild itself on every change.)
 */
export function renderWhenShown(state, tab, render) {
  let stale = false;
  const shown = () => document.getElementById(`tab-${tab}`)?.classList.contains('active');
  state.subscribe('ui.activeTab', (t) => { if (t === tab && stale) { stale = false; render(); } });
  return () => {
    if (shown()) { stale = false; render(); } else stale = true;
  };
}
