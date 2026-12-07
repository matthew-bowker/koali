/**
 * A coder's display name: you, a coder named in the project (imported projects
 * know their coders' names), or a short label from their id.
 */
export function coderName(state, id) {
  if (!id) return '';
  const me = state.get('user');
  if (me?.id === id) return me.displayName || 'You';
  const users = state.get('project.users');
  const known = Array.isArray(users) ? users.find(u => u?.id === id) : null;
  return known?.name || `Coder ${String(id).slice(0, 4)}`;
}
