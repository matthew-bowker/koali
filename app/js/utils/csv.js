/**
 * One CSV cell. Names and text come from teammates (and from imported
 * projects), so a cell that a spreadsheet app would run as a formula
 * (starting =, +, -, @, tab or return) gets a leading apostrophe.
 */
export function csvEscape(value) {
  if (value == null || value === '') return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s) || s.startsWith("'")) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
