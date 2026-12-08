#!/usr/bin/env node
// Runs tests/browser/*.html in headless Chrome in real time and prints each page's
// result line (the text of <pre id="result">). A page is finished once that text no
// longer starts with "RUNNING". Exits non-zero if any page doesn't report PASS.
//
// Uses the Chrome DevTools Protocol over Node's built-in WebSocket, so it needs
// `node --experimental-websocket` on Node 20 (the npm script passes it).
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PAGE_TIMEOUT_MS = Number(process.env.PAGE_TIMEOUT_MS || 120000);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.txt': 'text/plain', '.vtt': 'text/vtt', '.svg': 'image/svg+xml', '.png': 'image/png' };

const pages = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(join(ROOT, 'tests/browser')).filter(f => f.endsWith('.html')).sort().map(f => `tests/browser/${f}`);

// Static server for the repository (read-only, localhost only).
const server = createServer((req, res) => {
  const path = resolve(ROOT, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!path.startsWith(ROOT) || !existsSync(path) || statSync(path).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(readFileSync(path));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const profile = mkdtempSync(join(tmpdir(), 'koali-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let status = 0;
try {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 200 && !existsSync(portFile); i++) await sleep(50);
  const [port, wsPath] = readFileSync(portFile, 'utf8').trim().split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { const { resolve: ok, reject } = pending.get(msg.id); pending.delete(msg.id); msg.error ? reject(new Error(msg.error.message)) : ok(msg.result); }
  };
  const send = (method, params = {}, sessionId) => new Promise((ok, reject) => {
    const id = nextId++;
    pending.set(id, { resolve: ok, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  for (const page of pages) {
    const { targetId } = await send('Target.createTarget', { url: `${base}/${page}` });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    let text = 'NO RESULT';
    const started = Date.now();
    while (Date.now() - started < PAGE_TIMEOUT_MS) {
      await sleep(250);
      try {
        const { result } = await send('Runtime.evaluate', { expression: "document.getElementById('result')?.textContent ?? 'NO RESULT'", returnByValue: true }, sessionId);
        text = result.value;
        if (!text.startsWith('RUNNING') && text !== 'NO RESULT') break;
      } catch { /* page still loading */ }
    }
    if (text.startsWith('RUNNING')) text = `TIMED OUT after ${PAGE_TIMEOUT_MS / 1000}s\n${text}`;
    console.log(`${page}: ${text}`);
    if (!text.startsWith('PASS')) status = 1;
    await send('Target.closeTarget', { targetId });
  }
  ws.close();
} catch (e) {
  console.error('Browser test runner failed:', e.message);
  status = 1;
} finally {
  chrome.kill();
  server.close();
  await sleep(200);
  rmSync(profile, { recursive: true, force: true });
}
process.exit(status);
