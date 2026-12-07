/** The open project's session (one at a time). Components reach operations through here. */
export const active = { session: null };

/** The operations of the open project (see sync/ops.js). */
export const ops = () => {
  if (!active.session) throw new Error('No project is open.');
  return active.session.ops;
};
