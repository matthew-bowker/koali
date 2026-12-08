// A note saved by Koali (quill.root.innerHTML) and reopened through sanitizeNoteHtml
// must come back with identical content: otherwise the next Save silently loses it.
import { sanitizeNoteHtml } from '../../app/js/utils/html-safety.js';

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function editor() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  // Same configuration as the note editor (all of Quill's default formats stay registered).
  return new Quill(el, { theme: 'snow', modules: { toolbar: [['bold', 'italic', 'underline'], [{ list: 'ordered' }, { list: 'bullet' }], ['clean']] } });
}

const cases = {
  'bold/italic/underline/strike': [{ insert: 'b', attributes: { bold: true } }, { insert: ' i', attributes: { italic: true } }, { insert: ' u', attributes: { underline: true } }, { insert: ' s', attributes: { strike: true } }, { insert: '\n' }],
  'link': [{ insert: 'see ' }, { insert: 'this site', attributes: { link: 'https://example.org/page?a=1&b=2' } }, { insert: '\n' }],
  'mailto link': [{ insert: 'mail', attributes: { link: 'mailto:someone@example.org' } }, { insert: '\n' }],
  'text colour and highlight': [{ insert: 'red', attributes: { color: '#e60000' } }, { insert: ' marked', attributes: { background: '#ffff00' } }, { insert: '\n' }],
  'pasted image': [{ insert: 'before ' }, { insert: { image: PNG } }, { insert: ' after\n' }],
  'headers and quote': [{ insert: 'Title' }, { insert: '\n', attributes: { header: 1 } }, { insert: 'quoted' }, { insert: '\n', attributes: { blockquote: true } }],
  'lists and indent': [{ insert: 'one' }, { insert: '\n', attributes: { list: 'bullet' } }, { insert: 'nested' }, { insert: '\n', attributes: { list: 'bullet', indent: 1 } }, { insert: 'n1' }, { insert: '\n', attributes: { list: 'ordered' } }],
  'code and code block': [{ insert: 'x = 1', attributes: { code: true } }, { insert: '\n' }, { insert: 'line a' }, { insert: '\n', attributes: { 'code-block': 'plain' } }],
  'sub/superscript': [{ insert: 'H' }, { insert: '2', attributes: { script: 'sub' } }, { insert: 'O x' }, { insert: '2', attributes: { script: 'super' } }, { insert: '\n' }],
  'alignment and direction': [{ insert: 'centred' }, { insert: '\n', attributes: { align: 'center' } }, { insert: 'rtl' }, { insert: '\n', attributes: { direction: 'rtl', align: 'right' } }],
  'font and size': [{ insert: 'mono', attributes: { font: 'monospace' } }, { insert: ' big', attributes: { size: 'large' } }, { insert: '\n' }],
  'web image': [{ insert: { image: 'https://example.org/chart.png' } }, { insert: '\n' }],
  'everything together': [{ insert: 'Mixed ', attributes: { bold: true, color: '#0066cc' } }, { insert: 'link', attributes: { link: 'https://example.org', italic: true } }, { insert: { image: PNG } }, { insert: 'item' }, { insert: '\n', attributes: { list: 'ordered' } }],
};

// Hostile HTML must still be neutralised.
{
  const hostile = '<p><a href="java\nscript:alert(1)">x</a><img src="javascript:alert(2)"><img src="data:text/html;base64,PHNjcmlwdD4="><span style="color: red; background-image: url(https://evil/x)">y</span><iframe src="javascript:alert(3)"></iframe><a href="https://ok.example/" onclick="alert(4)">ok</a></p>';
  const clean = sanitizeNoteHtml(hostile);
  check('hostile URLs, handlers and styles removed', !/javascript|data:text|url\(|onclick|evil/i.test(clean), clean);
  check('safe link kept', /href="https:\/\/ok\.example\/"/.test(clean), clean);
}

for (const [name, ops] of Object.entries(cases)) {
  const a = editor();
  a.setContents(ops);
  const original = a.getContents().ops;
  const saved = a.root.innerHTML;            // what Koali stores
  const b = editor();
  b.root.innerHTML = sanitizeNoteHtml(saved); // what Koali does when the note is reopened
  b.update('silent');                           // Quill picks up DOM changes via a mutation observer
  const reopened = b.getContents().ops;
  // Control: the same HTML loaded without the sanitizer, to separate Quill's own behaviour.
  const c = editor();
  c.root.innerHTML = saved; c.update('silent');
  if (JSON.stringify(c.getContents().ops) !== JSON.stringify(original)) check(`${name} (control without sanitizer)`, false, 'Quill itself does not round-trip this');
  check(name, JSON.stringify(reopened) === JSON.stringify(original), `\n  saved:    ${saved}\n  original: ${JSON.stringify(original)}\n  reopened: ${JSON.stringify(reopened)}`);
}

const failed = results.filter(r => !r.ok);
document.getElementById('result').textContent = failed.length
  ? `FAIL (${failed.length}/${results.length})\n` + failed.map(f => `- ${f.name}: ${f.detail}`).join('\n')
  : `PASS (${results.length} formats survive a reopen and save)`;
