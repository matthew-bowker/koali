/**
 * The app's icons: simple line drawings in one style (24×24, round strokes in
 * the text colour), used instead of emoji so they look the same on every
 * system and sit neatly beside text.
 *
 * icon(name) returns inline SVG markup; it's decorative (aria-hidden), so give
 * the button or link holding it a label.
 */
const PATHS = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  settings: '<path d="M19.2 9.4 L21.8 10.1 L21.8 13.9 L19.2 14.6 L18.9 15.2 L20.3 17.6 L17.6 20.3 L15.2 18.9 L14.6 19.2 L13.9 21.8 L10.1 21.8 L9.4 19.2 L8.8 18.9 L6.4 20.3 L3.7 17.6 L5.1 15.2 L4.8 14.6 L2.2 13.9 L2.2 10.1 L4.8 9.4 L5.1 8.8 L3.7 6.4 L6.4 3.7 L8.8 5.1 L9.4 4.8 L10.1 2.2 L13.9 2.2 L14.6 4.8 L15.2 5.1 L17.6 3.7 L20.3 6.4 L18.9 8.8Z"/><circle cx="12" cy="12" r="3"/>',
  note: '<path d="M5 3.5h10.5L19 7v13.5H5z"/><path d="M15 3.5V7.5h4"/><path d="M8.5 11.5h7M8.5 15h7M8.5 18.5h4"/>',
  file: '<path d="M6 3h8.5L18.5 7v14H6z"/><path d="M14 3v4.5h4.5"/>',
  'file-text': '<path d="M6 3h8.5L18.5 7v14H6z"/><path d="M14 3v4.5h4.5"/><path d="M9 12h6M9 15.5h6M9 19h3.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21M9 21h6"/>',
  pencil: '<path d="M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 0l.5.5a2.1 2.1 0 0 1 0 3L8.5 19z"/><path d="M13.5 7l3.5 3.5"/>',
  'chevron-right': '<path d="M9.5 6l6 6-6 6"/>',
  'chevron-down': '<path d="M6 9.5l6 6 6-6"/>',
  'chevron-up': '<path d="M6 14.5l6-6 6 6"/>',
};

export function icon(name, { size = 16, className = '' } = {}) {
  const body = PATHS[name] || PATHS.file;
  return `<svg class="icon${className ? ` ${className}` : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** The same drawing as a CSS url() (for ::before marks), in a given colour. */
export function iconUrl(name, color = '#5c6b5e') {
  const svg = icon(name, { size: 24 }).replace('stroke="currentColor"', `stroke="${color}"`).replace(' class="icon"', ' xmlns="http://www.w3.org/2000/svg"');
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
