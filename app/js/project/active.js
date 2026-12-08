/** The open project's session (one at a time). Components reach operations through here. */
export const active = { session: null };

/** The operations of the open project (see sync/ops.js). */
export const ops = () => {
  if (!active.session) throw new Error('No project is open.');
  return active.session.ops;
};

/**
 * If the open project is read-only in this tab, say why and return true. Call
 * before closing a dialog that saves, so whatever was typed stays on screen.
 */
export function readOnlyStop() {
  const reason = active.session?.readOnly;
  if (!reason) return false;
  alert(reason === 'other-tab'
    ? 'This tab is read-only: the project is open in another tab or window on this computer. Copy anything you typed here, then make the change in the other tab.'
    : 'This project is read-only here: someone saved it with a newer version of Koali. Copy anything you typed, then reload the page to update Koali.');
  return true;
}
