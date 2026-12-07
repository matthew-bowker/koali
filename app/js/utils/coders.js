/**
 * A coder's display name: the name the project has for them (anyone can set
 * it in Settings → Coders), else your own Koali name for you, else a short
 * label from their id.
 */
export function coderName(state, id) {
  if (!id) return '';
  const users = state.get('project.users');
  const known = Array.isArray(users) ? users.find(u => u?.id === id) : null;
  if (known?.name) return known.name;
  const me = state.get('user');
  if (me?.id === id) return me.displayName || 'You';
  return `Coder ${String(id).slice(0, 4)}`;
}
