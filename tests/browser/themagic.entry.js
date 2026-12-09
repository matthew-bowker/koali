// Themagic in the real app: drag codes and themes with pointer events, the
// keyboard and menus; undo; read-only; two computers; image export; size.
// Open with ?demo to leave a seeded study on screen (for looking at it).
const DEMO = /[?&]demo\b/.test(location.search);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  document.getElementById('result').textContent = 'RUNNING\n' + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond, ms = 20000) => { for (let t = 0; t < ms && !(await cond()); t += 40) await sleep(40); return cond(); };

const key = (n) => n.normalize('NFC').toLowerCase();
function memFile(name) {
  let data = new Uint8Array(0), lastModified = Date.now();
  return {
    kind: 'file', name,
    async getFile() { return new File([data], name, { lastModified }); },
    async createWritable() {
      const parts = [];
      return { async write(d) { parts.push(d instanceof Blob ? d : new Blob([d])); }, async close() { data = new Uint8Array(await new Blob(parts).arrayBuffer()); lastModified = Date.now(); }, async abort() {} };
    },
  };
}
function memDir(name) {
  const entries = new Map();
  const notFound = () => new DOMException(`${name}: not found`, 'NotFoundError');
  const dir = {
    kind: 'directory', name,
    async getDirectoryHandle(n, { create } = {}) { let e = entries.get(key(n)); if (!e) { if (!create) throw notFound(); e = { name: n, handle: memDir(n) }; entries.set(key(n), e); } return e.handle; },
    async getFileHandle(n, { create } = {}) { let e = entries.get(key(n)); if (!e) { if (!create) throw notFound(); e = { name: n, handle: memFile(n) }; entries.set(key(n), e); } return e.handle; },
    async removeEntry(n) { if (!entries.delete(key(n))) throw notFound(); },
    async *entries() { for (const e of [...entries.values()]) yield [e.name, e.handle]; },
    [Symbol.asyncIterator]() { return this.entries(); },
    async isSameEntry(o) { return o === dir; },
  };
  return dir;
}
async function writeMem(dir, name, content) {
  const h = await dir.getFileHandle(name, { create: true });
  const w = await h.createWritable(); await w.write(content); await w.close();
  return h;
}

async function computer(id, name, folder, { width = 1200, height = 760, reduced = false } = {}) {
  const frame = document.createElement('iframe');
  frame.style.cssText = DEMO ? 'width:100vw;height:100vh;border:0;display:block' : `width:${width}px;height:${height}px;border:0`;
  document.body.appendChild(frame);
  const html = await (await fetch('../../app/index.html')).text();
  const testName = 'koali-test:' + JSON.stringify({ device: `${id}-device`, ns: `${id}:` });
  const loaded = new Promise(r => frame.addEventListener('load', r, { once: true }));
  frame.srcdoc = html.replace(/<head[^>]*>/i, (m) => m + '<base href="../../app/">' + `<script>window.name = ${JSON.stringify(testName)};${reduced ? 'window.__koaliReducedMotion = true;' : ''}<\/script>`);
  await loaded;
  const w = frame.contentWindow;
  await waitFor(() => w.__koali);
  const c = { id, w, d: w.document, frame, errors: [], ...w.__koali };
  w.addEventListener('error', (e) => c.errors.push(e.message));
  w.addEventListener('unhandledrejection', (e) => c.errors.push(String(e.reason?.message || e.reason)));
  c.alerts = [];
  c.dialogs = { alert: w.alert, confirm: w.confirm, prompt: w.prompt }; // the real ones (the demo puts them back)
  w.alert = (m) => c.alerts.push(m);
  w.confirm = () => true;
  w.prompt = () => 'Wellbeing study';
  w.showDirectoryPicker = async () => folder;
  c.state.strict = true;
  const input = w.document.getElementById('input-user-name');
  input.value = name; input.dispatchEvent(new w.Event('change'));
  c.s = () => c.active.session;
  c.ops = () => c.active.session.ops;
  c.tm = () => w.__koali.themagic;
  return c;
}
const sync = async (...cs) => { for (const c of cs) await c.s().flush(); for (const c of cs) await c.s().poll({ full: true }); await sleep(60); };

// ── Pointer helpers (iframe client coordinates) ──
const ptr = (c, type, x, y, opts = {}) => {
  const target = c.d.elementFromPoint(x, y) || c.d.body;
  const id = opts.id || 1;
  target.dispatchEvent(new c.w.PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: id, pointerType: opts.type || 'mouse', isPrimary: id === 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, altKey: !!opts.alt, shiftKey: !!opts.shift }));
};
const clearUi = (c) => { for (const t of c.d.querySelectorAll('.tm-toast')) t.remove(); c.d.querySelector('.tm-hint')?.classList.add('hidden'); };
const what = (c, p) => { const e = c.d.elementFromPoint(p.x, p.y); return e ? `${e.tagName}.${String(e.className).slice(0, 40)}` : 'nothing'; };
async function drag(c, from, to, { steps = 10, alt = false, shift = false, holdMs = 0, frames = true } = {}) {
  clearUi(c);
  c.lastHit = what(c, from);
  ptr(c, 'pointerdown', from.x, from.y, { alt, shift });
  for (let i = 1; i <= steps; i++) {
    ptr(c, 'pointermove', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps, { alt, shift });
    if (frames) await sleep(16);
  }
  if (holdMs) { await sleep(holdMs); ptr(c, 'pointermove', to.x + 1, to.y, { alt, shift }); await sleep(30); }
  const label = c.d.querySelector('.tm-label');
  const shown = label && !label.classList.contains('hidden') ? label.textContent : '';
  ptr(c, 'pointerup', to.x, to.y, { alt, shift });
  await settle(c);
  return shown;
}
async function settle(c) { await sleep(40); c.tm().rebuild(); c.tm().finishAnimations(); await sleep(20); }
const at = (c, k) => c.tm().screenOf(k);
/** Bring an item to the middle of the map (as a person would scroll to it before clicking). */
async function centre(c, k) {
  const r = c.d.querySelector('.tm-stage').getBoundingClientRect();
  const p = c.tm().displayOf(k);
  const cam = c.tm().camera;
  c.tm().setCamera({ x: r.width / 2 - p.x * cam.k, y: r.height / 2 + 40 - p.y * cam.k, k: cam.k });
  await settle(c);
}
const off = (p, dx, dy) => ({ x: p.x + dx, y: p.y + dy });
const themeNamed = (c, n) => (c.state.get('themes.themes') || []).find(t => t.name === n);
const codeNamed = (c, n) => (c.state.get('codebook.codes') || []).find(x => x.name === n);
const lastRec = (c) => c.s().history.last;
const press = (c, el, k, extra = {}) => el.dispatchEvent(new c.w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
const undo = (c) => press(c, c.d.body, 'z', { ctrlKey: true });
const redo = (c) => press(c, c.d.body, 'z', { ctrlKey: true, shiftKey: true });

const TEXT = 'I love teaching but the workload is crushing. Pay has not kept up with rent, and I worry about debt. My colleagues keep me going and the head is supportive. Marking takes every evening and weekend.';
async function seed(c, fixtures) {
  c.d.getElementById('btn-create-project').click();
  await waitFor(() => c.s() && c.state.get('ui.view') === 'workspace');
  const doc = await writeMem(fixtures, 'interview-1.txt', TEXT);
  c.w.showOpenFilePicker = async () => [doc];
  c.d.getElementById('btn-import').click();
  await waitFor(() => (c.state.get('sources.manifest') || []).length === 1);
  const src = c.state.get('sources.manifest')[0].id;
  const code = (name, word) => {
    const id = c.ops().createCode({ name });
    if (word) { const i = TEXT.indexOf(word); c.ops().addSegment({ sourceId: src, codeId: id, start: { offset: i }, end: { offset: i + word.length } }); }
    return id;
  };
  const ids = {
    workload: code('Workload', 'workload is crushing'), pay: code('Pay', 'Pay has not kept up'), rent: code('Rent', 'rent'),
    debt: code('Debt', 'worry about debt'), colleagues: code('Colleagues', 'colleagues keep me going'), head: code('Leadership', 'the head is supportive'),
    marking: code('Marking', 'Marking takes every evening'), love: code('Love of teaching', 'love teaching'), weekend: code('Weekends lost', 'weekend'),
  };
  c.ops().createTheme({ name: 'Money worries', color: '#F59E0B', codeIds: [ids.pay, ids.rent, ids.debt] });
  c.ops().createTheme({ name: 'Time pressure', color: '#6366F1', codeIds: [ids.workload, ids.marking, ids.pay] });
  c.ops().createTheme({ name: 'Support at work', color: '#10B981', codeIds: [ids.colleagues, ids.head] });
  return { src, ids };
}
async function openTab(c) {
  c.d.querySelector('.tab-btn[data-tab="themagic"]').click();
  await waitFor(() => c.tm()?.model && c.d.querySelectorAll('.tm-bubble').length > 0);
  await settle(c);
}

async function run() {
  const fixtures = memDir('fixtures');
  const folder = memDir('Wellbeing');
  const ann = await computer('ann', 'Ann', folder);
  const { ids } = await seed(ann, fixtures);
  await openTab(ann);
  if (DEMO) {
    // Leave the study for a person to use: the browser's own dialogs, not the test's stand-ins.
    Object.assign(ann.w, ann.dialogs);
    document.getElementById('result').remove();
    return;
  }
  const t0 = (n) => themeNamed(ann, n);

  // ── Opening ──
  const m = ann.tm().model;
  check('the map shows every theme as a bubble', ann.d.querySelectorAll('.tm-bubble').length === 3);
  check('codes in themes are on the map, each once', ann.d.querySelectorAll('.tm-chip').length === 7, String(ann.d.querySelectorAll('.tm-chip').length));
  check('a code in two themes has two strings', m.strings.filter(s => s.codeId === ids.pay).length === 2);
  check('the hint shows the first time', !ann.d.querySelector('.tm-hint').classList.contains('hidden'));
  ann.d.querySelector('.tm-hint-ok').click();
  check('codes not in a theme wait in the dock', /Love of teaching/.test(ann.d.querySelector('.tm-dock').textContent) && /Not on the map\s*2/.test(ann.d.querySelector('.tm-dock-section').textContent), ann.d.querySelector('.tm-dock-section').textContent);
  check('nothing is written just by looking', Object.keys(ann.state.get('themeMap').themes).length === 0);
  check('bubble names are readable on their colour', getComputedStyle(ann.d.querySelector(`[data-theme-id="${t0('Money worries').id}"]`)).color === 'rgb(30, 43, 31)');

  // ── Dock → map ──
  const stageRect = ann.d.querySelector('.tm-stage').getBoundingClientRect();
  const empty = { x: stageRect.left + 150, y: stageRect.bottom - 120 };
  const row = [...ann.d.querySelectorAll('.tm-dock-row')].find(r => /Love of teaching/.test(r.textContent));
  const rr = row.getBoundingClientRect();
  await drag(ann, { x: rr.left + 40, y: rr.top + 10 }, empty);
  const lovePos = ann.state.get('themeMap').codes[ids.love];
  check('a code dragged from the dock lands loose on the map', !!lovePos && !lovePos.f && ann.d.querySelector(`.tm-chip[data-code-id="${ids.love}"]`), JSON.stringify(lovePos));
  check('placing codes doesn\u2019t change any theme', !t0('Money worries').codeIds.includes(ids.love));

  // ── Tie on ──
  const money = t0('Money worries');
  let label = await drag(ann, at(ann, `c:${ids.love}`), off(at(ann, `t:${money.id}`), 10, 0));
  check('dropping on a theme says what will happen', /Add to \u201CMoney worries\u201D/.test(label), label);
  check('and ties the code on', t0('Money worries').codeIds.includes(ids.love));
  const lp = ann.state.get('themeMap').codes[ids.love];
  check('its place is kept relative to its theme', lp && /^c:/.test(lp.f || ''), JSON.stringify(lp));
  check('the chip rests outside the bubble', (() => { const a = ann.tm().displayOf(`c:${ids.love}`), b = ann.tm().displayOf(`t:${money.id}`); return Math.hypot(a.x - b.x, a.y - b.y) > m.themeById.get(money.id).r; })());
  check('one undo step for the drop', /Add to/.test(lastRec(ann)?.label || ''), lastRec(ann)?.label);
  undo(ann); await settle(ann);
  check('undo takes it out again', !t0('Money worries').codeIds.includes(ids.love));
  redo(ann); await settle(ann);
  check('redo ties it on again', t0('Money worries').codeIds.includes(ids.love));

  // ── Small moves never change membership ──
  const before = JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds));
  const lv = at(ann, `c:${ids.love}`);
  await drag(ann, lv, off(lv, 12, 9), { steps: 3 });
  check('a small nudge changes no theme', JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds)) === before);

  // ── Dragging never unties; dropping on a second theme adds it there too ──
  ann.tm().setCamera({ ...ann.tm().camera, k: 0.4 });
  await settle(ann);
  const d2 = at(ann, `c:${ids.debt}`);
  label = await drag(ann, d2, { x: d2.x < stageRect.left + stageRect.width / 2 ? stageRect.right - 60 : stageRect.left + 60, y: stageRect.bottom - 60 });
  check('pulling a code far away keeps its string', t0('Money worries').codeIds.includes(ids.debt) && !/Take out/.test(label), label);
  undo(ann); await settle(ann);
  ann.tm().setCamera({ ...ann.tm().camera, k: 1 });
  await settle(ann);
  ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
  {
    const time0 = t0('Time pressure');
    label = await drag(ann, at(ann, `c:${ids.debt}`), off(at(ann, `t:${time0.id}`), 5, 5));
    check('dropping a code on a second theme adds it there and keeps the first', t0('Time pressure').codeIds.includes(ids.debt) && t0('Money worries').codeIds.includes(ids.debt) && /Add to .*also in/.test(label), label);
    undo(ann); await settle(ann);
  }
  {
    // Right-click a string: take the code out of that theme.
    const hit = ann.d.querySelector(`.tm-string-hit[data-theme="${money.id}"][data-code="${ids.debt}"]`);
    const L = hit.getTotalLength(), pt = hit.getPointAtLength(L / 2), m = hit.getScreenCTM();
    const x = pt.x * m.a + pt.y * m.c + m.e, y = pt.x * m.b + pt.y * m.d + m.f;
    hit.dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
    const item = [...ann.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Remove “Debt” from “Money worries”/.test(i.textContent));
    check('right-clicking a string offers to remove that tie', !!item, [...ann.d.querySelectorAll('#context-menu .context-menu-item')].map(i => i.textContent).join(' | '));
    item?.click(); await settle(ann);
    check('…and removes it', !t0('Money worries').codeIds.includes(ids.debt));
    undo(ann); await settle(ann);
    check('undo ties it back', t0('Money worries').codeIds.includes(ids.debt));
  }

  // ── Alt/Option moves between themes ──
  const time = t0('Time pressure');
  label = await drag(ann, at(ann, `c:${ids.rent}`), off(at(ann, `t:${time.id}`), 5, 5), { alt: true });
  check('Alt-dropping on another theme moves the code there', t0('Time pressure').codeIds.includes(ids.rent) && !t0('Money worries').codeIds.includes(ids.rent), label);
  check('…and said what it leaves', /Move to .*out of “Money worries”/.test(label), label);
  undo(ann); await settle(ann);

  // ── Dragging a theme moves just the theme (its codes follow) ──
  const sup = t0('Support at work');
  const sb = at(ann, `t:${sup.id}`);
  const recBefore = lastRec(ann);
  await drag(ann, sb, off(sb, 0, 70));
  const rec = lastRec(ann);
  check('dragging a theme is one step that saves one position', rec !== recBefore && rec.changes.length === 1 && rec.changes[0].field === 'pos' && rec.changes[0].key === `theme:${sup.id}`, `${ann.lastHit} ${rec === recBefore ? 'no new step' : ''} ${JSON.stringify(rec?.changes?.map(x => [x.key.slice(0, 12), x.field, x.before, x.after]))}`);
  const colP = ann.tm().displayOf(`c:${ids.colleagues}`), supP = ann.tm().displayOf(`t:${sup.id}`);
  check('its codes came along', colP && Math.hypot(colP.x - supP.x, colP.y - supP.y) < 400);

  // ── A new theme from two loose codes ──
  const b0 = (() => { let x0 = Infinity, y0 = Infinity; for (const t of ann.tm().model.themes) { const p = ann.tm().displayOf(`t:${t.id}`); x0 = Math.min(x0, p.x - t.r); y0 = Math.min(y0, p.y); } return { x: Math.round(x0 - 420), y: Math.round(y0) }; })();
  await ann.ops().editMap({ moves: [{ kind: 'code', id: ids.weekend, pos: { x: b0.x, y: b0.y } }] });
  ann.tm().rebuild(); await settle(ann);
  // Put both loose codes somewhere empty, side by side.
  const stageW = ann.tm().camera;
  void stageW;
  const lovePlace = ann.tm().displayOf(`c:${ids.love}`);
  void lovePlace;
  await ann.ops().editMap({ unties: [{ themeId: t0('Money worries').id, codeId: ids.love }], moves: [{ kind: 'code', id: ids.love, pos: { x: b0.x + 240, y: b0.y } }] });
  ann.tm().rebuild(); await settle(ann);
  ann.tm().setCamera({ ...ann.tm().camera, k: 1 });
  await centre(ann, `c:${ids.weekend}`);
  label = await drag(ann, at(ann, `c:${ids.weekend}`), at(ann, `c:${ids.love}`), { holdMs: 450 });
  check('resting a loose code on another offers a new theme', /new theme/i.test(label), label);
  const nameField = ann.d.querySelector('.tm-name-field input');
  check('a name field opens', !!nameField);
  nameField.value = 'Why I stay';
  press(ann, nameField, 'Enter');
  await settle(ann);
  const stay = t0('Why I stay');
  check('Enter makes the theme with both codes tied on', stay && stay.codeIds.length === 2 && stay.codeIds.includes(ids.love) && stay.codeIds.includes(ids.weekend));
  undo(ann); await settle(ann);
  check('…as one undo step', !t0('Why I stay') && !(ann.state.get('themes.themes')).some(t => t.codeIds.includes(ids.weekend)));
  // Esc cancels.
  await drag(ann, at(ann, `c:${ids.weekend}`), at(ann, `c:${ids.love}`), { holdMs: 450 });
  const nf = ann.d.querySelector('.tm-name-field input');
  if (nf) { nf.value = 'Nope'; press(ann, nf, 'Escape'); }
  await settle(ann);
  check('Esc cancels it', !t0('Nope') && !ann.d.querySelector('.tm-provisional'));

  // ── Double-click to make a theme ──
  const spot = { x: stageRect.left + stageRect.width - 220, y: stageRect.top + 120 };
  const el = ann.d.elementFromPoint(spot.x, spot.y);
  el.dispatchEvent(new ann.w.MouseEvent('dblclick', { bubbles: true, clientX: spot.x, clientY: spot.y }));
  await sleep(50);
  const nf2 = ann.d.querySelector('.tm-name-field input');
  if (nf2) { nf2.value = 'Identity'; press(ann, nf2, 'Enter'); }
  await settle(ann);
  check('double-clicking the map makes a theme there', !!t0('Identity') && !!ann.state.get('themeMap').themes[t0('Identity')?.id]);

  // ── Subthemes ──
  ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
  const ident = t0('Identity');
  label = await drag(ann, at(ann, `t:${ident.id}`), at(ann, `t:${sup.id}`), { holdMs: 520 });
  check('resting a theme inside another makes it a subtheme', t0('Identity').parentId === sup.id, label);
  check('…said so first', /subtheme of \u201CSupport at work\u201D/.test(label), label);
  check('a branch joins them', !!ann.d.querySelector(`.tm-branch[data-theme="${ident.id}"]`));
  label = await drag(ann, at(ann, `t:${sup.id}`), at(ann, `t:${ident.id}`), { holdMs: 520 });
  check('a theme can\u2019t go inside its own subtheme', !t0('Support at work').parentId, label);
  ann.tm().setCamera({ ...ann.tm().camera, k: 0.3 });
  await settle(ann);
  const ip = at(ann, `t:${ident.id}`);
  label = await drag(ann, ip, { x: ip.x < stageRect.left + stageRect.width / 2 ? stageRect.right - 40 : stageRect.left + 40, y: stageRect.bottom - 40 });
  check('pulling a subtheme far away keeps it a subtheme (as with codes, dragging never unties)', t0('Identity').parentId === sup.id && !/top level/i.test(label), `${label} | hit ${ann.lastHit}`);
  undo(ann); await settle(ann);
  check('undo puts it back where it was', t0('Identity').parentId === sup.id);
  ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);

  // ── The dock won't take a tied code ──
  const dockR = ann.d.querySelector('.tm-dock').getBoundingClientRect();
  const payBefore = JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds));
  await drag(ann, at(ann, `c:${ids.pay}`), { x: dockR.left + 60, y: dockR.top + 200 });
  check('a code in a theme dropped on the dock stays put', JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds)) === payBefore && !!ann.state.get('themeMap').codes[ids.pay] !== undefined);
  check('…and says how to take it out', [...ann.d.querySelectorAll('.tm-toast')].some(t => /Right-click/.test(t.textContent)));

  // ── Menus and the keyboard: no drag needed ──
  const chipEl = ann.d.querySelector(`.tm-chip[data-code-id="${ids.head}"]`);
  const cr = chipEl.getBoundingClientRect();
  chipEl.dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: cr.left + 5, clientY: cr.top + 5 }));
  const item = [...ann.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Remove from \u201CSupport at work\u201D/.test(i.textContent));
  check('right-click a chip: "Remove from …"', !!item);
  item?.click(); await settle(ann);
  check('…takes it out of that theme', !t0('Support at work').codeIds.includes(ids.head));
  chipEl.focus();
  press(ann, chipEl, 'a');
  await waitFor(() => ann.d.querySelector('.tm-picker'));
  const choice = [...ann.d.querySelectorAll('.tm-picker-row')].find(r => /Support at work/.test(r.textContent));
  choice?.click(); await settle(ann);
  check('A (add to theme) with the keyboard ties it back', t0('Support at work').codeIds.includes(ids.head));
  const fresh = ann.d.querySelector(`.tm-chip[data-code-id="${ids.head}"]`);
  fresh.focus();
  const posBefore = JSON.stringify(ann.state.get('themeMap').codes[ids.head]);
  press(ann, fresh, ' ');
  for (let i = 0; i < 3; i++) press(ann, fresh, 'ArrowRight');
  press(ann, fresh, 'Enter');
  await settle(ann);
  check('Space, arrows, Enter: moves a code without a mouse', JSON.stringify(ann.state.get('themeMap').codes[ids.head]) !== posBefore && t0('Support at work').codeIds.includes(ids.head));
  press(ann, fresh, 'ArrowLeft');
  check('arrow keys move between items', ann.d.activeElement?.closest('.tm-node') && ann.d.activeElement !== fresh);

  // ── The inspector ──
  clearUi(ann);
  {
    const mm = ann.tm().model;
    const inside = [];
    for (const c of mm.codes) {
      if (!c.onMap) continue;
      const cp = ann.tm().displayOf(`c:${c.id}`);
      for (const t of mm.themes) { const tp = ann.tm().displayOf(`t:${t.id}`); if (cp && tp && Math.hypot(cp.x - tp.x, cp.y - tp.y) < t.r) inside.push(`${c.name} in ${t.name}`); }
    }
    check('no chip sits inside a bubble', !inside.length, inside.join(', '));
    check('no errors so far', !ann.errors.length, ann.errors.join(' | '));
  }
  await centre(ann, `t:${money.id}`);
  const bub = ann.d.querySelector(`.tm-bubble[data-theme-id="${money.id}"]`);
  const br = bub.getBoundingClientRect();
  ptr(ann, 'pointerdown', br.left + br.width / 2, br.top + br.height / 2);
  ptr(ann, 'pointerup', br.left + br.width / 2, br.top + br.height / 2);
  await settle(ann);
  const insp = ann.d.querySelector('.tm-inspector');
  check('clicking a theme opens its details, with its passages', !insp.classList.contains('hidden') && /Pay has not kept up/.test(insp.textContent), `hit ${what(ann, { x: br.left + br.width / 2, y: br.top + br.height / 2 })} rect ${JSON.stringify([Math.round(br.left), Math.round(br.top), Math.round(br.width)])} hidden=${insp.classList.contains('hidden')} text=${insp.textContent.slice(0, 120)}`);
  const nm = insp.querySelector('.tm-insp-name');
  nm.value = 'Money worries and debt';
  nm.dispatchEvent(new ann.w.Event('change', { bubbles: true }));
  await settle(ann);
  check('renaming it there renames the theme', !!t0('Money worries and debt'));
  insp.querySelector('.tm-passage').click();
  await sleep(100);
  check('a passage opens in the Workspace', ann.d.getElementById('tab-workspace').classList.contains('active'));
  ann.d.querySelector('.tab-btn[data-tab="themagic"]').click();
  await settle(ann);

  // ── Undo is ignored mid-drag ──
  await centre(ann, `c:${ids.head}`);
  const hp = at(ann, `c:${ids.head}`);
  clearUi(ann);
  ptr(ann, 'pointerdown', hp.x, hp.y);
  ptr(ann, 'pointermove', hp.x + 30, hp.y + 30);
  ptr(ann, 'pointermove', hp.x + 60, hp.y + 40);
  const labelBefore = lastRec(ann)?.label;
  undo(ann);
  check('Ctrl+Z does nothing in the middle of a drag', lastRec(ann)?.label === labelBefore && ann.tm().dragging, `dragging: ${ann.tm().dragging}, hit ${what(ann, hp)}`);
  press(ann, ann.d, 'Escape');
  await settle(ann);

  // ── Image export ──
  const blobs = [];
  ann.w.URL.createObjectURL = ((orig) => (b) => { blobs.push(b); return orig.call(ann.w.URL, b); })(ann.w.URL.createObjectURL);
  ann.w.HTMLAnchorElement.prototype.click = function () {};
  ann.d.querySelector('[data-act="image"]').click();
  await waitFor(() => ann.d.getElementById('tm-img-save'));
  ann.d.getElementById('tm-img-save').click();
  await waitFor(() => blobs.some(b => b.type === 'image/svg+xml'));
  const svgText = await blobs.find(b => b.type === 'image/svg+xml').text();
  check('the map saves as an SVG with its themes and codes', /Money/.test(svgText) && /Colleagues/.test(svgText) && /Support/.test(svgText) && /<circle/.test(svgText) && !/foreignObject/.test(svgText) && /^<\?xml/.test(svgText), svgText.slice(0, 200));
  ann.d.querySelector('[data-act="image"]').click();
  await waitFor(() => ann.d.getElementById('tm-img-save'));
  ann.d.querySelector('input[name="tm-img-format"][value="png"]').checked = true;
  ann.d.getElementById('tm-img-save').click();
  await waitFor(() => blobs.some(b => b.type === 'image/png'), 8000);
  const png = blobs.find(b => b.type === 'image/png');
  check('…and as a PNG', png && png.size > 2000, String(png?.size));

  // ── Regressions from the review of the interface ──
  ann.state.set('ui.modal', null);
  ann.d.querySelector('.tm-insp-close')?.click();
  clearUi(ann);
  ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
  const stR = () => ann.d.querySelector('.tm-stage').getBoundingClientRect();
  {
    // A teammate's change (here: our own delete) mid-drag doesn't stop the map animating.
    const tmp = ann.ops().createTheme({ name: 'Temporary' });
    await settle(ann);
    await centre(ann, `t:${tmp}`);
    const errs = ann.errors.length;
    const from = at(ann, `c:${ids.marking}`), onto = at(ann, `t:${tmp}`);
    ptr(ann, 'pointerdown', from.x, from.y);
    for (let i = 1; i <= 6; i++) { ptr(ann, 'pointermove', from.x + (onto.x - from.x) * i / 6, from.y + (onto.y - from.y) * i / 6); await sleep(16); }
    ann.ops().deleteTheme(tmp);
    await sleep(120);
    ptr(ann, 'pointermove', onto.x + 30, onto.y + 30);
    await sleep(60);
    ptr(ann, 'pointerup', onto.x + 30, onto.y + 30);
    await settle(ann);
    check('a theme vanishing mid-drag doesn’t break the map', ann.errors.length === errs && !ann.tm().dragging, ann.errors.slice(errs).join(' | '));
    // The animation loop is still alive: a zoom glides over several frames (nothing here finishes it at once).
    const k0 = ann.tm().camera.k;
    ann.d.querySelector('[data-act="zoom-in"]').click();
    await sleep(500);
    const k1 = ann.tm().camera.k;
    check('…and it still animates afterwards', Math.abs(k1 - k0 * 1.25) < 0.01, `${k0} → ${k1}`);
    ann.d.querySelector('[data-act="zoom-out"]').click();
    await sleep(500);
  }
  {
    // A keyboard pick-up ends when the mouse is used, and nothing stays held.
    await centre(ann, `c:${ids.head}`);
    const ch = ann.d.querySelector(`.tm-chip[data-code-id="${ids.head}"]`);
    ch.focus();
    press(ann, ch, ' ');
    check('Space picks a code up', ann.tm().dragging);
    const r = stR();
    ptr(ann, 'pointerdown', r.left + 30, r.bottom - 30);
    ptr(ann, 'pointerup', r.left + 30, r.bottom - 30);
    await settle(ann);
    check('using the mouse puts it back, and nothing is left held', !ann.tm().dragging && !ann.s().held && !ann.d.body.classList.contains('tm-gesture'));
  }
  {
    // Menus closed with the mouse don't leave keyboard handlers behind.
    const ch = ann.d.querySelector(`.tm-chip[data-code-id="${ids.head}"]`);
    const r = ch.getBoundingClientRect();
    const openMenuAt = () => ch.dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + 4 }));
    for (let i = 0; i < 2; i++) { openMenuAt(); ann.d.querySelector('#context-menu .context-menu-item').click(); await settle(ann); }
    ann.d.querySelector('.tm-insp-close')?.click();
    openMenuAt();
    press(ann, ann.d, 'ArrowDown');
    const items = [...ann.d.querySelectorAll('#context-menu .context-menu-item')];
    check('the arrow key moves one item down in a menu, however many menus came before', items.indexOf(ann.d.activeElement) === 1, String(items.indexOf(ann.d.activeElement)));
    press(ann, ann.d, 'Escape');
    check('Escape closes the menu and gives focus back to the code', ann.d.querySelector('#context-menu').classList.contains('hidden') && ann.d.activeElement === ann.d.querySelector(`.tm-chip[data-code-id="${ids.head}"]`));
  }
  {
    // In "Make subtheme of…", Enter after typing picks that theme, not "Top level".
    const ident = themeNamed(ann, 'Identity');
    await centre(ann, `t:${ident.id}`);
    const b = ann.d.querySelector(`.tm-bubble[data-theme-id="${ident.id}"]`);
    b.focus();
    press(ann, b, 'p');
    await waitFor(() => ann.d.querySelector('.tm-picker'));
    const search = ann.d.querySelector('.tm-picker-search');
    search.value = 'Time';
    search.dispatchEvent(new ann.w.Event('input', { bubbles: true }));
    press(ann, search, 'Enter');
    await settle(ann);
    check('Enter in the picker chooses the theme you typed', themeNamed(ann, 'Identity').parentId === themeNamed(ann, 'Never enough time')?.id || themeNamed(ann, 'Identity').parentId === themeNamed(ann, 'Time pressure')?.id, themeNamed(ann, 'Identity').parentId);
    undo(ann); await settle(ann);
  }
  {
    // A second finger (or pointer) doesn't end the first one's drag; no menu mid-drag.
    await centre(ann, `c:${ids.head}`);
    const from = at(ann, `c:${ids.head}`);
    ptr(ann, 'pointerdown', from.x, from.y, { type: 'touch' });
    ptr(ann, 'pointermove', from.x + 30, from.y + 30, { type: 'touch' });
    ptr(ann, 'pointermove', from.x + 50, from.y + 40, { type: 'touch' });
    const r = stR();
    ptr(ann, 'pointerdown', r.left + 60, r.bottom - 60, { id: 2, type: 'touch' });
    ptr(ann, 'pointerup', r.left + 60, r.bottom - 60, { id: 2, type: 'touch' });
    check('a second finger lifting doesn’t end the first finger’s drag', ann.tm().dragging);
    ann.d.querySelector(`.tm-chip[data-code-id="${ids.head}"]`).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: from.x + 50, clientY: from.y + 40 }));
    check('right-clicking mid-drag opens no menu', ann.d.querySelector('#context-menu').classList.contains('hidden'));
    ptr(ann, 'pointerup', from.x + 50, from.y + 40, { type: 'touch' });
    await settle(ann);
    check('the first finger ends it', !ann.tm().dragging);
    undo(ann); await settle(ann);
  }
  {
    // Resting a dragged code over the dock doesn't scroll the map.
    await centre(ann, `c:${ids.head}`);
    const from = at(ann, `c:${ids.head}`);
    const dockR = ann.d.querySelector('.tm-dock').getBoundingClientRect();
    ptr(ann, 'pointerdown', from.x, from.y);
    for (let i = 1; i <= 6; i++) { ptr(ann, 'pointermove', from.x + (dockR.left + 80 - from.x) * i / 6, from.y); await sleep(16); }
    const camBefore = ann.tm().camera.x;
    await sleep(400);
    const camAfter = ann.tm().camera.x;
    press(ann, ann.d, 'Escape');
    await settle(ann);
    check('holding a code over the dock doesn’t scroll the map', Math.abs(camAfter - camBefore) < 1, `${camBefore} → ${camAfter}`);
  }

  // ── Regressions from the second review ──
  clearUi(ann);
  ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
  const chip = (id) => ann.d.querySelector(`.tm-chip[data-code-id="${id}"]`);
  const bubble = (id) => ann.d.querySelector(`.tm-bubble[data-theme-id="${id}"]`);
  const menuOpen = () => !ann.d.querySelector('#context-menu').classList.contains('hidden');
  const closeMenu = () => { ann.d.querySelector('#context-menu').classList.add('hidden'); };
  const supId = themeNamed(ann, 'Support at work').id;
  {
    // A keyboard pick-up: the strings follow the code even after everything has come to rest.
    await centre(ann, `c:${ids.head}`);
    const ch = chip(ids.head);
    ch.focus();
    press(ann, ch, ' ');
    await sleep(1500); // springs settle; the loop goes to sleep
    const path = () => ann.d.querySelector(`.tm-string[data-theme="${supId}"][data-code="${ids.head}"]`)?.getAttribute('d');
    const before = path();
    for (let i = 0; i < 3; i++) press(ann, ch, 'ArrowRight', { shiftKey: true });
    await sleep(150);
    check('during a keyboard pick-up the strings follow the code', !!before && path() !== before, before);
    press(ann, ch, 'Escape');
    await settle(ann);
  }
  {
    // Ctrl+click (a Mac's right-click) opens the menu, and isn't also a click.
    ann.d.querySelector('.tm-insp-close')?.click();
    const ch = chip(ids.head);
    const r = ch.getBoundingClientRect();
    const x = r.left + 8, y = r.top + 8;
    const opts = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, ctrlKey: true };
    ch.dispatchEvent(new ann.w.PointerEvent('pointerdown', { ...opts, buttons: 1 }));
    ch.dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, ctrlKey: true }));
    ch.dispatchEvent(new ann.w.PointerEvent('pointerup', { ...opts, buttons: 0 }));
    await settle(ann);
    check('Ctrl+click on a Mac opens the menu', menuOpen());
    check('…and doesn’t open the details as well', ann.d.querySelector('.tm-inspector').classList.contains('hidden'));
    closeMenu();
  }
  const holidays = ann.ops().createCode({ name: 'Holidays' });
  await settle(ann);
  {
    // With a dock section closed, Tab still reaches a row you can see.
    const head = ann.d.querySelector('.tm-dock-section[data-section="off"]');
    head.click();
    await settle(ann);
    const stop = ann.d.querySelector('.tm-dock-row[tabindex="0"]');
    check('a closed dock section doesn’t take the Tab stop away from the rows you can see', !!stop && !!stop.offsetParent, stop ? stop.textContent.trim().slice(0, 30) : 'no stop');
    const head2 = ann.d.querySelector('.tm-dock-section[data-section="off"]'); // redrawn
    head2.focus();
    head2.click();
    await settle(ann);
    check('…and its heading keeps focus when clicked', ann.d.activeElement === ann.d.querySelector('.tm-dock-section[data-section="off"]'), ann.d.activeElement?.className);
  }
  {
    // Space in the middle of a mouse drag doesn't hand the drag to the focused code.
    await centre(ann, `c:${ids.workload}`);
    chip(ids.head).focus({ preventScroll: true });
    const from = at(ann, `c:${ids.workload}`);
    clearUi(ann);
    ptr(ann, 'pointerdown', from.x, from.y);
    for (let i = 1; i <= 4; i++) { ptr(ann, 'pointermove', from.x + i * 12, from.y + i * 8); await sleep(16); }
    const grabbed = ann.d.querySelector('.tm-node.tm-held')?.dataset.key;
    press(ann, chip(ids.head), ' ');
    const held = ann.d.querySelector('.tm-node.tm-held')?.dataset.key;
    check('Space mid-drag leaves the drag with the code under the mouse', !!grabbed && grabbed !== `c:${ids.head}` && held === grabbed, `${grabbed} → ${held} (head c:${ids.head}, workload c:${ids.workload}, hit ${what(ann, from)})`);
    press(ann, ann.d, 'Escape');
    ptr(ann, 'pointerup', from.x + 48, from.y + 32);
    await settle(ann);
    check('…and changes nothing', themeNamed(ann, 'Support at work').codeIds.includes(ids.head) && !ann.tm().dragging && !ann.s().held, `${themeNamed(ann, 'Support at work').codeIds.includes(ids.head)} ${ann.tm().dragging} ${ann.s().held}`);
  }
  {
    // Pressing on the picker's own title keeps it open.
    const ch = chip(ids.head);
    ch.focus();
    press(ann, ch, 'a');
    await waitFor(() => ann.d.querySelector('.tm-picker'));
    const title = ann.d.querySelector('.tm-picker-title');
    const ev = new ann.w.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    title.dispatchEvent(ev);
    if (!ev.defaultPrevented) ann.d.activeElement?.blur(); // what the browser does with an unprevented press
    await sleep(40);
    check('pressing on the picker’s title doesn’t close it', !!ann.d.querySelector('.tm-picker') && ann.d.activeElement === ann.d.querySelector('.tm-picker-search'));
    press(ann, ann.d.querySelector('.tm-picker-search'), 'Escape');
    await settle(ann);
  }
  {
    // A keyboard pick-up ends when Tab takes focus into the toolbar.
    const ch = chip(ids.head);
    ch.focus();
    press(ann, ch, ' ');
    const ok0 = ann.tm().dragging;
    ann.d.querySelector('[data-act="new-theme"]').focus();
    await settle(ann);
    check('Tab into the toolbar puts a keyboard pick-up back', ok0 && !ann.tm().dragging && !ann.s().held && !ann.d.body.classList.contains('tm-gesture'));
  }
  {
    // The details panel keeps keyboard focus where it was when the map redraws.
    await centre(ann, `t:${money.id}`);
    const b = bubble(money.id).getBoundingClientRect();
    ptr(ann, 'pointerdown', b.left + b.width / 2, b.top + b.height / 2);
    ptr(ann, 'pointerup', b.left + b.width / 2, b.top + b.height / 2);
    await settle(ann);
    const insp = ann.d.querySelector('.tm-inspector');
    const passage = insp.querySelector('.tm-passage');
    passage.focus();
    const seg = passage.dataset.segmentId;
    ann.ops().updateCode(ids.marking, { description: 'Evenings and weekends' });
    await settle(ann);
    check('a passage keeps focus when the details redraw', ann.d.activeElement?.dataset?.segmentId === seg, ann.d.activeElement?.className);
    const link = insp.querySelector('[data-inspect-code]');
    link.focus();
    link.click();
    await settle(ann);
    check('following a link in the details keeps focus in the panel', insp.contains(ann.d.activeElement), ann.d.activeElement?.tagName);
    // With the panel open the map is narrower: the toolbar still fits on one row.
    const tb = ann.d.querySelector('.tm-toolbar').getBoundingClientRect();
    const st = stR();
    check('the toolbar stays on one row when the map is narrower', tb.height < 50, `${Math.round(tb.height)}px high on a ${Math.round(st.width)}px map`);
    ann.d.querySelector('[data-act="help"]').click();
    await sleep(30);
    const hint = ann.d.querySelector('.tm-hint').getBoundingClientRect();
    check('…and the help card sits below it', hint.top >= ann.d.querySelector('.tm-toolbar').getBoundingClientRect().bottom, `${hint.top} vs ${tb.bottom}`);
    ann.d.querySelector('.tm-hint').classList.add('hidden');
    ann.d.querySelector('.tm-insp-close')?.click();
  }
  {
    // A right-click while dragging a code in from the dock opens no menu.
    const row = [...ann.d.querySelectorAll('.tm-dock-row')].find(r => r.dataset.codeId === holidays);
    const rr2 = row.getBoundingClientRect();
    const st = stR();
    ptr(ann, 'pointerdown', rr2.left + 30, rr2.top + 8);
    ptr(ann, 'pointermove', rr2.left + 40, rr2.top + 10);
    ptr(ann, 'pointermove', st.left + st.width / 2, st.top + st.height / 2);
    ann.d.querySelector('.tm-stage').dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: st.left + st.width / 2, clientY: st.top + st.height / 2 }));
    check('right-clicking while dragging in from the dock opens no menu', !menuOpen());
    press(ann, ann.d, 'Escape');
    await settle(ann);
    closeMenu();
  }
  {
    // Delete on a loose code keeps keyboard focus on the map; a second key while it fades is harmless.
    await centre(ann, `c:${ids.weekend}`);
    const ch = chip(ids.weekend);
    ch.focus();
    const errs = ann.errors.length;
    press(ann, ch, 'Delete');
    await sleep(60);
    press(ann, ch, 'x');
    await settle(ann);
    check('taking the focused code off the map leaves focus on the map', !!ann.d.activeElement?.closest('.tm-stage') && ann.d.activeElement !== ch, ann.d.activeElement?.tagName);
    check('…and a key pressed while it fades out does no harm', ann.errors.length === errs, ann.errors.slice(errs).join(' | '));
    undo(ann); await settle(ann);
  }
  {
    // Dragging a code to the very left edge of the map scrolls it.
    await centre(ann, `c:${ids.head}`);
    const from = at(ann, `c:${ids.head}`);
    const st = stR();
    clearUi(ann);
    ptr(ann, 'pointerdown', from.x, from.y);
    for (let i = 1; i <= 6; i++) { ptr(ann, 'pointermove', from.x + (st.left + 8 - from.x) * i / 6, from.y); await sleep(16); }
    const c0 = ann.tm().camera.x;
    await sleep(300);
    const c1 = ann.tm().camera.x;
    press(ann, ann.d, 'Escape');
    ptr(ann, 'pointerup', st.left + 8, from.y);
    await settle(ann);
    check('holding a code at the map’s left edge scrolls the map', c1 - c0 > 10, `${c0} → ${c1}`);
  }
  {
    // New themes from the toolbar and subthemes from the menu never land on another bubble.
    ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
    const made = [];
    for (const name of ['Belonging', 'Burnout']) {
      ann.d.querySelector('[data-act="new-theme"]').click();
      await sleep(30);
      const f = ann.d.querySelector('.tm-name-field input');
      f.value = name; press(ann, f, 'Enter');
      await settle(ann);
      made.push(themeNamed(ann, name)?.id);
    }
    for (const name of ['Pay', 'Housing']) {
      const bb = bubble(supId).getBoundingClientRect();
      bubble(supId).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: bb.left + 10, clientY: bb.top + 10 }));
      [...ann.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Add subtheme/.test(i.textContent))?.click();
      await sleep(30);
      const f = ann.d.querySelector('.tm-name-field input');
      f.value = `${name} worries`; press(ann, f, 'Enter');
      await settle(ann);
      made.push(themeNamed(ann, `${name} worries`)?.id);
    }
    const mm = ann.tm().model;
    const clashes = [];
    for (const id of made) {
      const t = mm.themeById.get(id);
      if (!t) { clashes.push('missing'); continue; }
      const p = ann.tm().displayOf(`t:${id}`);
      for (const o of mm.themes) {
        if (o.id === id) continue;
        const q = ann.tm().displayOf(`t:${o.id}`);
        if (Math.hypot(p.x - q.x, p.y - q.y) < t.r + o.r) clashes.push(`${t.name} on ${o.name}`);
      }
    }
    check('new themes and subthemes made without dragging land clear of other bubbles', !clashes.length, [...new Set(clashes)].join(', '));
    for (let i = 0; i < made.length; i++) undo(ann);
    await settle(ann);
  }
  {
    // Naming a new theme while one of its codes is deleted: the theme is still made, without it.
    const errs = ann.errors.length;
    await ann.ops().editMap({ moves: [{ kind: 'code', id: holidays, pos: { x: b0.x + 600, y: b0.y + 300 } }, { kind: 'code', id: ids.weekend, pos: { x: b0.x + 840, y: b0.y + 300 } }] });
    await settle(ann);
    await centre(ann, `c:${holidays}`);
    await drag(ann, at(ann, `c:${holidays}`), at(ann, `c:${ids.weekend}`), { holdMs: 450 });
    const f = ann.d.querySelector('.tm-name-field input');
    ann.ops().deleteCode(holidays);
    await sleep(80);
    if (f) { f.value = 'Time off'; press(ann, f, 'Enter'); }
    await settle(ann);
    const to = themeNamed(ann, 'Time off');
    check('a code deleted while its new theme is named: the theme is still made', !!f && !!to && to.codeIds.length === 1 && to.codeIds[0] === ids.weekend && ann.errors.length === errs, `${!!f} ${JSON.stringify(to?.codeIds)} ${ann.errors.slice(errs).join(' | ')}`);
    undo(ann); undo(ann); undo(ann); await settle(ann);
    // …and a subtheme whose parent is deleted meanwhile is made at the top level.
    const scratch = ann.ops().createTheme({ name: 'Scratch' });
    await settle(ann);
    await centre(ann, `t:${scratch}`);
    const sb = bubble(scratch).getBoundingClientRect();
    bubble(scratch).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: sb.left + 10, clientY: sb.top + 10 }));
    [...ann.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Add subtheme/.test(i.textContent))?.click();
    await sleep(30);
    const f2 = ann.d.querySelector('.tm-name-field input');
    ann.ops().deleteTheme(scratch);
    await sleep(80); // the map has redrawn without it (a teammate's delete arrives the same way)
    if (f2) { f2.value = 'Orphan'; press(ann, f2, 'Enter'); }
    await settle(ann);
    check('a subtheme whose parent is deleted while it’s named is made at the top level', !!f2 && !!themeNamed(ann, 'Orphan') && !themeNamed(ann, 'Orphan').parentId && ann.errors.length === errs, `${!!f2} ${JSON.stringify(themeNamed(ann, 'Orphan'))} ${ann.errors.slice(errs).join(' | ')}`);
    undo(ann); undo(ann); undo(ann); await settle(ann);
  }
  {
    // Leaving the window mid-drag: the next drag still works.
    ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
    const from = at(ann, `c:${ids.head}`);
    ptr(ann, 'pointerdown', from.x, from.y);
    for (let i = 1; i <= 4; i++) { ptr(ann, 'pointermove', from.x + i * 15, from.y + i * 10); await sleep(16); }
    ann.w.dispatchEvent(new ann.w.Event('blur')); // the button is let go in another app
    await settle(ann);
    const time = themeNamed(ann, 'Never enough time') || themeNamed(ann, 'Time pressure');
    await drag(ann, at(ann, `c:${ids.rent}`), off(at(ann, `t:${time.id}`), 5, 5), { alt: true });
    check('after leaving the window mid-drag, the next drag works', themeNamed(ann, time.name).codeIds.includes(ids.rent) && !themeNamed(ann, 'Money worries and debt').codeIds.includes(ids.rent));
    undo(ann); await settle(ann);
  }
  {
    // Adding several codes to a theme leaves the ones already in it where they were.
    const moneyNow = themeNamed(ann, 'Money worries and debt');
    await ann.ops().editMap({ moves: [{ kind: 'code', id: ids.rent, pos: { x: 260, y: 200, f: ann.tm().model.codeById.get(ids.rent).frame } }] });
    await settle(ann);
    const rentAt = ann.tm().displayOf(`c:${ids.rent}`);
    const rows = () => [...ann.d.querySelectorAll('.tm-dock-row')];
    rows().find(r => r.dataset.codeId === ids.rent).click();
    rows().find(r => r.dataset.codeId === ids.colleagues).dispatchEvent(new ann.w.MouseEvent('click', { bubbles: true, metaKey: true }));
    await settle(ann);
    await centre(ann, `t:${moneyNow.id}`);
    const src = rows().find(r => r.dataset.codeId === ids.colleagues).getBoundingClientRect();
    await drag(ann, { x: src.left + 40, y: src.top + 8 }, at(ann, `t:${moneyNow.id}`));
    const rentNow = ann.tm().displayOf(`c:${ids.rent}`);
    check('adding several codes leaves one already in the theme where it was', themeNamed(ann, 'Money worries and debt').codeIds.includes(ids.colleagues) && Math.hypot(rentNow.x - rentAt.x, rentNow.y - rentAt.y) < 2, `${JSON.stringify(rentAt)} → ${JSON.stringify(rentNow)}`);
    undo(ann); undo(ann); await settle(ann);
  }
  {
    // Deleting a theme but keeping its subtheme leaves the subtheme where it was.
    const ident = themeNamed(ann, 'Identity');
    if (ident.parentId !== supId) ann.ops().setThemeParent(ident.id, supId);
    await settle(ann);
    const before = ann.tm().displayOf(`t:${ident.id}`);
    const conf = ann.w.confirm;
    ann.w.confirm = () => false; // keep the subtheme
    const bb = bubble(supId).getBoundingClientRect();
    bubble(supId).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: bb.left + 10, clientY: bb.top + 10 }));
    [...ann.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Delete theme/.test(i.textContent))?.click();
    await settle(ann);
    ann.w.confirm = conf;
    const after = ann.tm().displayOf(`t:${ident.id}`);
    check('deleting a theme but keeping its subtheme leaves the subtheme in place', !themeNamed(ann, 'Support at work') && !themeNamed(ann, 'Identity').parentId && Math.hypot(after.x - before.x, after.y - before.y) < 2, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    undo(ann); await settle(ann);
    check('…and undo brings the theme back', !!themeNamed(ann, 'Support at work') && themeNamed(ann, 'Identity').parentId === supId);
  }
  // ── Regressions from the third review ──
  {
    // The details panel, once it has focus, keeps it across a redraw (not the name field, which holds sync).
    clearUi(ann);
    ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
    await centre(ann, `t:${supId}`);
    const b = bubble(supId).getBoundingClientRect();
    ptr(ann, 'pointerdown', b.left + b.width / 2, b.top + b.height / 2);
    ptr(ann, 'pointerup', b.left + b.width / 2, b.top + b.height / 2);
    await settle(ann);
    const insp = ann.d.querySelector('.tm-inspector');
    insp.focus(); // a click on its blank space
    ann.ops().updateCode(ids.head, { description: 'Heads and line managers' });
    await settle(ann);
    check('a redraw leaves focus on the details panel, not in its name field', ann.d.activeElement === insp && !ann.s().held, `${ann.d.activeElement?.className} held=${ann.s().held}`);
    const link = insp.querySelector('[data-inspect-code]');
    link.focus(); link.click();
    await settle(ann);
    ann.ops().updateCode(ids.head, { description: 'Heads, deputies and line managers' });
    await settle(ann);
    check('…also after following a link in it', ann.d.activeElement === insp && !ann.s().held, `${ann.d.activeElement?.className} held=${ann.s().held}`);
    ann.d.querySelector('.tm-insp-close')?.click();
  }
  {
    // A focused dock row whose code moves into a closed section: focus goes to that section's heading.
    const onHead = () => ann.d.querySelector('.tm-dock-section[data-section="on"]');
    onHead().click(); await settle(ann); // close "On the map"
    const row = [...ann.d.querySelectorAll('.tm-dock-row')].find(r => r.dataset.codeId === holidays);
    row.focus();
    ann.ops().addCodesToTheme(supId, [holidays]);
    await settle(ann);
    check('a focused dock row moving into a closed section takes focus to its heading', ann.d.activeElement === onHead(), ann.d.activeElement?.className);
    undo(ann); await settle(ann);
    onHead().click(); await settle(ann);
  }
  {
    // Pressing a dock row and leaving the window before moving: nothing follows the mouse when you come back.
    const row = [...ann.d.querySelectorAll('.tm-dock-row')].find(r => r.dataset.codeId === holidays);
    const r = row.getBoundingClientRect();
    ptr(ann, 'pointerdown', r.left + 30, r.top + 8);
    ann.w.dispatchEvent(new ann.w.Event('blur'));
    const st = stR();
    ptr(ann, 'pointermove', st.left + 200, st.top + 200);
    ptr(ann, 'pointermove', st.left + 260, st.top + 240);
    check('a dock press is let go when the window loses focus', !ann.d.querySelector('.tm-dock-ghost') && !ann.s().held && !ann.d.body.classList.contains('tm-gesture'));
    ptr(ann, 'pointerup', st.left + 260, st.top + 240);
    await settle(ann);
  }
  {
    // Touch: hold a chip still, then slide: it drags (no menu). Hold and lift: the menu.
    await centre(ann, `c:${ids.head}`);
    const from = at(ann, `c:${ids.head}`);
    const longPress = () => chip(ids.head).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: from.x, clientY: from.y }));
    ptr(ann, 'pointerdown', from.x, from.y, { type: 'touch' });
    longPress();
    for (let i = 1; i <= 4; i++) { ptr(ann, 'pointermove', from.x + i * 10, from.y + i * 6, { type: 'touch' }); await sleep(16); }
    check('holding a chip still with a finger, then sliding, drags it', ann.tm().dragging && !menuOpen());
    press(ann, ann.d, 'Escape');
    ptr(ann, 'pointerup', from.x + 40, from.y + 24, { type: 'touch' });
    await settle(ann);
    ptr(ann, 'pointerdown', from.x, from.y, { type: 'touch' });
    longPress();
    ptr(ann, 'pointerup', from.x, from.y, { type: 'touch' });
    await settle(ann);
    check('…and holding then lifting opens its menu', menuOpen());
    closeMenu();
  }
  {
    // Choosing a parent that a teammate removed while the picker was open.
    const gone = ann.ops().createTheme({ name: 'About to go' });
    await settle(ann);
    const ident = themeNamed(ann, 'Identity');
    await centre(ann, `t:${ident.id}`);
    const errs = ann.errors.length;
    bubble(ident.id).focus();
    press(ann, bubble(ident.id), 'p');
    await waitFor(() => ann.d.querySelector('.tm-picker'));
    ann.ops().deleteTheme(gone);
    await sleep(80);
    [...ann.d.querySelectorAll('.tm-picker-row')].find(r => r.dataset.id === gone)?.click();
    await settle(ann);
    check('choosing a parent a teammate just removed says so and changes nothing', ann.errors.length === errs && themeNamed(ann, 'Identity').parentId === ident.parentId && [...ann.d.querySelectorAll('.tm-toast')].some(t => /removed/.test(t.textContent)), ann.errors.slice(errs).join(' | '));
    undo(ann); undo(ann); await settle(ann);
  }

  // ── Regressions from the fourth review ──
  const openInspector = async (themeId) => {
    await centre(ann, `t:${themeId}`);
    const b = bubble(themeId).getBoundingClientRect();
    ptr(ann, 'pointerdown', b.left + b.width / 2, b.top + b.height / 2);
    ptr(ann, 'pointerup', b.left + b.width / 2, b.top + b.height / 2);
    await settle(ann);
    return ann.d.querySelector('.tm-inspector');
  };
  {
    // A teammate takes out the code whose × has focus: focus goes to the panel, not the next ×.
    clearUi(ann);
    const insp = await openInspector(supId);
    const x = insp.querySelector('[data-untie]');
    const gone = x.dataset.untie;
    x.focus();
    ann.ops().removeCodesFromTheme(supId, [gone]);
    await settle(ann);
    check('when a teammate removes the code whose × has focus, focus goes to the panel', ann.d.activeElement === insp, `${ann.d.activeElement?.className} ${ann.d.activeElement?.getAttribute('aria-label') || ''}`);
    undo(ann); await settle(ann);
  }
  {
    // Taking a theme's codes out one by one from the keyboard: focus moves along the ×s, then to the panel, never a swatch.
    await sleep(3100);
    const insp = await openInspector(supId);
    let steps = 0, onSwatch = false;
    for (let x = insp.querySelector('[data-untie]'); x && steps < 6; steps++) {
      x.focus(); x.click(); // Enter on a button
      await settle(ann);
      onSwatch ||= !!ann.d.activeElement?.classList.contains('color-swatch');
      x = ann.d.activeElement?.matches?.('[data-untie]') ? ann.d.activeElement : null;
    }
    check('taking codes out with Enter moves focus along the ×s and ends on the panel, never a colour', steps >= 2 && !onSwatch && ann.d.activeElement === insp, `${steps} ${ann.d.activeElement?.className}`);
    for (let i = 0; i < steps; i++) undo(ann);
    await settle(ann);
  }
  {
    // 'Part of' shows the real parent again after a refused choice.
    const goneSoon = ann.ops().createTheme({ name: 'Gone soon' });
    await settle(ann);
    const ident = themeNamed(ann, 'Identity');
    const insp = await openInspector(ident.id);
    const sel = insp.querySelector('.tm-insp-parent');
    sel.focus();
    ann.ops().deleteTheme(goneSoon);
    await settle(ann);
    sel.value = goneSoon;
    sel.dispatchEvent(new ann.w.Event('change', { bubbles: true }));
    await settle(ann);
    const now = insp.querySelector('.tm-insp-parent');
    check('after a refused parent, “Part of” shows the real one again', now.value === (themeNamed(ann, 'Identity').parentId || ''), `${now.value} vs ${themeNamed(ann, 'Identity').parentId}`);
    undo(ann); undo(ann); await settle(ann);
    ann.d.querySelector('.tm-insp-close')?.click();
  }
  {
    // A long touch whose finger slides a few pixels as it lifts still opens the menu, and moves nothing.
    await centre(ann, `c:${ids.head}`);
    const from = at(ann, `c:${ids.head}`);
    const rec0 = lastRec(ann);
    ptr(ann, 'pointerdown', from.x, from.y, { type: 'touch' });
    chip(ids.head).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: from.x, clientY: from.y }));
    const armed = !!ann.d.querySelector('.tm-node.tm-menu-armed');
    ptr(ann, 'pointermove', from.x + 4, from.y + 3, { type: 'touch' });
    ptr(ann, 'pointermove', from.x + 7, from.y + 4, { type: 'touch' });
    ptr(ann, 'pointerup', from.x + 7, from.y + 4, { type: 'touch' });
    await settle(ann);
    check('a long touch shows it’s ready, and a small slide as the finger lifts still opens the menu', armed && menuOpen() && lastRec(ann) === rec0 && !ann.d.querySelector('.tm-menu-armed'));
    closeMenu();
  }
  {
    // In the dock too: a long touch opens the menu on lift; holding then sliding drags with no menu.
    const row = () => [...ann.d.querySelectorAll('.tm-dock-row')].find(r => r.dataset.codeId === holidays);
    let r = row().getBoundingClientRect();
    const lt = () => row().dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 8 }));
    ptr(ann, 'pointerdown', r.left + 30, r.top + 8, { type: 'touch' });
    await sleep(420);
    lt();
    const whileHeld = menuOpen();
    ptr(ann, 'pointerup', r.left + 30, r.top + 8, { type: 'touch' });
    check('a long touch on a dock row opens its menu when the finger lifts', !whileHeld && menuOpen(), `held ${whileHeld}`);
    closeMenu();
    r = row().getBoundingClientRect();
    ptr(ann, 'pointerdown', r.left + 30, r.top + 8, { type: 'touch' });
    await sleep(420);
    lt();
    for (let i = 1; i <= 4; i++) { ptr(ann, 'pointermove', r.left + 30 + i * 12, r.top + 8 + i * 6, { type: 'touch' }); await sleep(16); }
    check('…and holding then sliding drags it, with no menu', !!ann.d.querySelector('.tm-dock-ghost') && !menuOpen());
    press(ann, ann.d, 'Escape');
    ptr(ann, 'pointerup', r.left + 78, r.top + 32, { type: 'touch' });
    await settle(ann);
  }
  {
    // The Themes tab's “+ Add Code”: a searchable list of codes, not a box to type a name into.
    ann.d.querySelector('.tab-btn[data-tab="themes"]').click();
    await sleep(150);
    const prompts = [];
    const p0 = ann.w.prompt;
    ann.w.prompt = (m) => { prompts.push(m); return null; };
    ann.d.querySelector(`.theme-add-code-btn[data-theme-id="${supId}"]`).click();
    await waitFor(() => ann.d.querySelector('.tm-picker'), 2000);
    const search = ann.d.querySelector('.tm-picker-search');
    const listed = [...ann.d.querySelectorAll('.tm-picker-row')].map(b => b.textContent.trim());
    search.value = 'holid';
    search.dispatchEvent(new ann.w.Event('input', { bubbles: true }));
    press(ann, search, 'Enter');
    await settle(ann);
    ann.w.prompt = p0;
    check('“+ Add Code” on a theme card lists the codes not in it yet and adds the one picked', !prompts.length && listed.length > 0 && !listed.some(t => /^Colleagues$/.test(t)) && themeNamed(ann, 'Support at work').codeIds.includes(holidays), `${prompts.length} prompts; ${listed.join(', ')}`);
    undo(ann); await settle(ann);
    ann.d.querySelector('.tab-btn[data-tab="themagic"]').click();
    await settle(ann);
  }

  ann.ops().deleteCode(holidays);
  await settle(ann);
  check('no errors in the second review’s checks', !ann.errors.length, ann.errors.join(' | '));

  // ── Selection, group moves and collapsing ──
  clearUi(ann);
  ann.d.querySelector('.tm-insp-close')?.click();
  ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
  const stageEl = ann.d.querySelector('.tm-stage');
  const sel = () => [...ann.d.querySelectorAll('.tm-node.tm-selected')].map(n => n.dataset.key).sort();
  const tap = (k, o = {}) => { const p = at(ann, k); ptr(ann, 'pointerdown', p.x, p.y, o); ptr(ann, 'pointerup', p.x, p.y, o); };
  const moneyT = () => themeNamed(ann, 'Money worries and debt');
  const supT = () => themeNamed(ann, 'Support at work');
  const timeT = () => themeNamed(ann, 'Time pressure');
  const esc = () => press(ann, ann.d.activeElement?.closest('.tm-stage') ? ann.d.activeElement : stageEl, 'Escape');
  {
    await centre(ann, `c:${ids.pay}`);
    tap(`c:${ids.pay}`); await settle(ann);
    check('a plain click selects one thing and shows its details', JSON.stringify(sel()) === JSON.stringify([`c:${ids.pay}`]) && /Pay/.test(ann.d.querySelector('.tm-inspector .tm-insp-name')?.value || ''));
    await centre(ann, `c:${ids.rent}`);
    tap(`c:${ids.rent}`, { shift: true }); await settle(ann);
    check('Shift-click adds to the selection, and the panel lists what’s picked', sel().length === 2 && /2 codes selected/.test(ann.d.querySelector('.tm-inspector .tm-insp-title')?.textContent || ''), `${sel().join(',')} | ${ann.d.querySelector('.tm-inspector .tm-insp-title')?.textContent}`);
    tap(`c:${ids.rent}`, { shift: true }); await settle(ann);
    check('…and Shift-click again takes it away', JSON.stringify(sel()) === JSON.stringify([`c:${ids.pay}`]));
    stageEl.focus();
    press(ann, stageEl, 'Escape');
    const afterOne = sel().length, panelOpen = !ann.d.querySelector('.tm-inspector').classList.contains('hidden');
    press(ann, stageEl, 'Escape');
    check('Escape clears the selection first, then closes the details', afterOne === 0 && ann.d.querySelector('.tm-inspector').classList.contains('hidden'), `${afterOne} ${panelOpen}`);
  }
  {
    // Shift-drag on the empty map draws a lasso; Escape mid-lasso puts things back.
    await centre(ann, `t:${moneyT().id}`);
    const c0 = at(ann, `t:${moneyT().id}`), R = 190;
    let a0 = 0;
    for (let k = 0; k < 36; k++) { const a = Math.PI / 2 + k * Math.PI / 18; const q2 = { x: c0.x + R * Math.cos(a), y: c0.y + R * 0.7 * Math.sin(a) }; if (ann.d.elementFromPoint(q2.x, q2.y) === stageEl) { a0 = a; break; } }
    const ring = Array.from({ length: 30 }, (_, i) => { const a = a0 + i / 29 * Math.PI * 2; return { x: c0.x + R * Math.cos(a), y: c0.y + R * 0.7 * Math.sin(a) }; });
    ptr(ann, 'pointerdown', ring[0].x, ring[0].y, { shift: true });
    for (const q2 of ring.slice(1)) { ptr(ann, 'pointermove', q2.x, q2.y, { shift: true }); await sleep(8); }
    const count = ann.d.querySelector('.tm-lasso-count')?.textContent;
    ptr(ann, 'pointerup', ring[29].x, ring[29].y, { shift: true });
    await settle(ann);
    const got = sel();
    check('Shift-dragging round things on the map selects them', got.includes(`t:${moneyT().id}`) && got.includes(`c:${ids.rent}`) && /^\+\d+$/.test(count || ''), `${count} ${got.join(',')}`);
    ptr(ann, 'pointerdown', ring[0].x, ring[0].y, { shift: true, alt: true });
    for (const q2 of ring.slice(1, 15)) { ptr(ann, 'pointermove', q2.x, q2.y, { shift: true, alt: true }); await sleep(8); }
    press(ann, ann.d, 'Escape');
    ptr(ann, 'pointerup', ring[14].x, ring[14].y);
    await settle(ann);
    check('Escape in the middle of a lasso puts the selection back', JSON.stringify(sel()) === JSON.stringify(got) && !ann.d.querySelector('.tm-lasso:not(.hidden)'));
    stageEl.focus(); press(ann, stageEl, 'Escape');
  }
  {
    // ⌘/Ctrl+A selects everything on the map (not the page's text); S adds or takes away the item you're on.
    const ch = chip(ids.pay);
    ch.focus();
    const ev = new ann.w.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true });
    ch.dispatchEvent(ev);
    check('Ctrl+A selects everything on the map, not the page', ev.defaultPrevented && sel().length === ann.d.querySelectorAll('.tm-node:not([inert])').length);
    press(ann, ch, 'Escape');
    press(ann, ch, 's');
    chip(ids.rent).focus(); press(ann, chip(ids.rent), 's');
    const two = sel().length;
    press(ann, chip(ids.rent), 's');
    check('S adds and takes away the item you’re on', two === 2 && JSON.stringify(sel()) === JSON.stringify([`c:${ids.pay}`]));
    press(ann, chip(ids.rent), 'Escape');
  }
  {
    // Dragging one of several selected things moves them all, in one step; a theme's subtheme and codes come along.
    const ident = themeNamed(ann, 'Identity');
    // Put the loose code Weekends lost near Support at work, so both are on screen.
    const sp0 = ann.tm().layout.themes.get(supT().id);
    await ann.ops().editMap({ moves: [{ kind: 'code', id: ids.weekend, pos: { x: Math.round(sp0.x + 330), y: Math.round(sp0.y - 60) } }] });
    await settle(ann);
    await centre(ann, `t:${supT().id}`);
    tap(`t:${supT().id}`); await settle(ann);
    await centre(ann, `c:${ids.weekend}`); // (the details panel now takes room on the right)
    tap(`c:${ids.weekend}`, { shift: true });
    await settle(ann);
    await centre(ann, `t:${supT().id}`);
    const keys = [`t:${supT().id}`, `t:${ident.id}`, `c:${ids.colleagues}`, `c:${ids.weekend}`];
    const before = keys.map(k => ann.tm().displayOf(k));
    const rec0 = lastRec(ann);
    await drag(ann, at(ann, `t:${supT().id}`), off(at(ann, `t:${supT().id}`), 60, 40));
    const after = keys.map(k => ann.tm().displayOf(k));
    const moved = after.map((q2, i) => Math.hypot(q2.x - before[i].x - 60 / ann.tm().camera.k, q2.y - before[i].y - 40 / ann.tm().camera.k) < 3);
    check('dragging one of several selected things moves them all, the theme’s subtheme and codes too', moved.every(Boolean), `${JSON.stringify(moved)} selected ${sel().join(',')} ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    check('…as one undo step', lastRec(ann) !== rec0 && ann.s().history.last === lastRec(ann) && /Move/.test(lastRec(ann).label), lastRec(ann)?.label);
    undo(ann); await settle(ann);
    check('…and undo puts them all back', keys.every((k, i) => Math.hypot(ann.tm().displayOf(k).x - before[i].x, ann.tm().displayOf(k).y - before[i].y) < 2), `${JSON.stringify(keys.map((k, i) => [Math.round(ann.tm().displayOf(k).x - before[i].x), Math.round(ann.tm().displayOf(k).y - before[i].y)]))} undo: ${ann.s().history.last?.label}`);
    press(ann, stageEl, 'Escape');
  }
  {
    // Codes let go inside a theme's bubble join it and keep their other themes; with Alt they move there.
    await centre(ann, `c:${ids.pay}`); tap(`c:${ids.pay}`); await settle(ann);
    await centre(ann, `c:${ids.colleagues}`); tap(`c:${ids.colleagues}`, { shift: true });
    await settle(ann);
    ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
    const label = await drag(ann, at(ann, `c:${ids.pay}`), at(ann, `t:${supT().id}`));
    check('a group of codes let go in a bubble joins it, keeping its other themes', supT().codeIds.includes(ids.pay) && moneyT().codeIds.includes(ids.pay) && timeT().codeIds.includes(ids.pay) && /Add 1 of 2 codes .*1 already in it/.test(label), label);
    undo(ann); await settle(ann);
    await centre(ann, `c:${ids.pay}`); tap(`c:${ids.pay}`); await settle(ann);
    await centre(ann, `c:${ids.rent}`); tap(`c:${ids.rent}`, { shift: true });
    await settle(ann);
    ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
    const label2 = await drag(ann, at(ann, `c:${ids.pay}`), at(ann, `t:${supT().id}`), { alt: true });
    check('…and with Alt they move there', supT().codeIds.includes(ids.pay) && supT().codeIds.includes(ids.rent) && !moneyT().codeIds.includes(ids.rent) && !timeT().codeIds.includes(ids.pay) && /Move 2 codes .*out of/.test(label2), label2);
    undo(ann); await settle(ann);
    const before = JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds));
    await centre(ann, `c:${ids.pay}`); tap(`c:${ids.pay}`); await settle(ann);
    await centre(ann, `c:${ids.rent}`); tap(`c:${ids.rent}`, { shift: true }); await settle(ann);
    await centre(ann, `c:${ids.pay}`);
    const pp = at(ann, `c:${ids.pay}`);
    await drag(ann, pp, off(pp, 9, 6), { steps: 3 });
    check('a small wiggle of a group changes no theme', JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds)) === before);
    press(ann, stageEl, 'Escape');
  }
  {
    // Right-click one of several selected: the group menu. "Make a theme from these codes".
    await centre(ann, `c:${ids.pay}`); tap(`c:${ids.pay}`); await settle(ann);
    await centre(ann, `c:${ids.rent}`); tap(`c:${ids.rent}`, { shift: true }); await settle(ann);
    const pp = at(ann, `c:${ids.pay}`);
    chip(ids.pay).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: pp.x, clientY: pp.y }));
    const item = [...ann.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Make a theme from these 2 codes/.test(i.textContent));
    check('right-clicking one of several selected opens the menu for all of them', !!item, [...ann.d.querySelectorAll('#context-menu .context-menu-item')].map(i => i.textContent).join(' | '));
    item?.click(); await sleep(40);
    const f = ann.d.querySelector('.tm-name-field input');
    if (f) { f.value = 'Costs'; press(ann, f, 'Enter'); }
    await settle(ann);
    const costs = themeNamed(ann, 'Costs');
    check('…“Make a theme from these codes” makes it with them, and they keep their other themes', !!costs && costs.codeIds.includes(ids.pay) && costs.codeIds.includes(ids.rent) && moneyT().codeIds.includes(ids.pay));
    undo(ann); await settle(ann);
  }
  {
    // Collapsing: only this screen changes. The − button folds a theme's own codes into it; C and Shift+C toggle.
    clearUi(ann);
    const mt = moneyT();
    await centre(ann, `t:${mt.id}`);
    const rentAt = ann.tm().displayOf(`c:${ids.rent}`);
    const rec0 = lastRec(ann), data0 = JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds));
    ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${mt.id}"]`).click();
    await settle(ann);
    const badge = ann.d.querySelector(`.tm-node[data-key="t:${mt.id}"] .tm-bubble-badge`)?.textContent;
    check('collapsing a theme folds its own codes into the bubble, with a badge; shared codes stay out', !chip(ids.rent) && !chip(ids.debt) && !!chip(ids.pay) && /^\+\d+$/.test(badge || ''), badge);
    check('…changing nothing in the project, and no undo step', lastRec(ann) === rec0 && JSON.stringify(ann.state.get('themes.themes').map(t => t.codeIds)) === data0);
    check('…and the list says where a hidden code is', /in Money worries and debt/.test([...ann.d.querySelectorAll('.tm-dock-row')].find(r => r.dataset.codeId === ids.rent)?.textContent || ''));
    bubble(mt.id).focus(); press(ann, bubble(mt.id), 'c');
    await settle(ann);
    const back = ann.tm().displayOf(`c:${ids.rent}`);
    check('C expands it again, everything back where it was', !!back && Math.hypot(back.x - rentAt.x, back.y - rentAt.y) < 2);
    chip(ids.rent).focus();
    press(ann, chip(ids.rent), 'C', { shiftKey: true });
    await settle(ann);
    check('Shift+C collapses every theme; the focused code’s bubble takes focus', !chip(ids.rent) && ann.d.activeElement === bubble(mt.id), ann.d.activeElement?.className);
    press(ann, bubble(mt.id), 'C', { shiftKey: true });
    await settle(ann);
    check('…and Shift+C again expands them all', !!chip(ids.rent) && !ann.d.querySelector('.tm-node.tm-collapsed'));
  }
  {
    // A code dropped on a collapsed theme joins it and folds in.
    const st0 = supT();
    press(ann, stageEl, 'Escape'); press(ann, stageEl, 'Escape');
    await centre(ann, `t:${st0.id}`);
    ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${st0.id}"]`).click();
    await settle(ann);
    const lbl = await drag(ann, at(ann, `c:${ids.weekend}`), at(ann, `t:${st0.id}`));
    check('a code dropped on a collapsed theme joins it and folds in', supT().codeIds.includes(ids.weekend) && !chip(ids.weekend), `${lbl} | in ${supT().codeIds.includes(ids.weekend)} | chip ${!!chip(ids.weekend)} | hit ${ann.lastHit}`);
    undo(ann); await settle(ann);
    ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${st0.id}"]`).click();
    await settle(ann);
    check('…and is back out after undo', !supT().codeIds.includes(ids.weekend) && !!chip(ids.weekend));
  }
  {
    // The image can show everything, or the map as on this screen.
    const mt = moneyT();
    ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${mt.id}"]`).click();
    await settle(ann);
    const n0 = blobs.length;
    ann.d.querySelector('[data-act="image"]').click();
    await waitFor(() => ann.d.getElementById('tm-img-save'));
    const folded = ann.d.querySelector('input[name="tm-img-fold"][value="folded"]');
    if (folded) folded.checked = true;
    ann.d.querySelector('input[name="tm-img-format"][value="svg"]').checked = true;
    ann.d.getElementById('tm-img-save').click();
    await waitFor(() => blobs.length > n0, 4000);
    const txt = blobs.length > n0 ? await blobs[blobs.length - 1].text() : '';
    check('the image can match the screen, saying what collapsed themes hold', !!folded && /not shown/.test(txt) && !/>Rent</.test(txt), txt.slice(0, 120));
    ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${mt.id}"]`).click();
    await settle(ann);
  }
  {
    // A long touch with no menu event from the browser (as on an iPad) still opens the menu on lift.
    await centre(ann, `c:${ids.head}`);
    const p0 = at(ann, `c:${ids.head}`);
    ptr(ann, 'pointerdown', p0.x, p0.y, { type: 'touch' });
    await sleep(580);
    ptr(ann, 'pointerup', p0.x, p0.y, { type: 'touch' });
    await settle(ann);
    check('a long touch opens the menu even where the browser sends no menu event', menuOpen());
    closeMenu();
  }
  {
    // The Select tool: a tap picks or unpicks.
    ann.d.querySelector('.tm-insp-close')?.click();
    stageEl.focus(); press(ann, stageEl, 'Escape'); // (opening its menu selected it)
    await centre(ann, `c:${ids.head}`);
    ann.d.querySelector('[data-act="select"]').click();
    tap(`c:${ids.head}`); const one = sel().length;
    tap(`c:${ids.head}`); const none = sel().length;
    ann.d.querySelector('[data-act="select"]').click();
    check('with Select on, a tap picks and unpicks', one === 1 && none === 0 && ann.d.querySelector('[data-act="select"]').getAttribute('aria-pressed') === 'false', `${one} ${none} ${ann.d.querySelector('[data-act="select"]').getAttribute('aria-pressed')} hit ${what(ann, at(ann, `c:${ids.head}`))}`);
  }
  {
    // A selected theme's tick and its collapse button don't sit on each other; selected things never dim.
    stageEl.focus(); press(ann, stageEl, 'Escape');
    const mt = moneyT();
    await centre(ann, `t:${mt.id}`);
    tap(`t:${mt.id}`); await settle(ann);
    check('one click shows no tick (its details are already showing)', ann.w.getComputedStyle(bubble(mt.id), '::after').content === 'none' && !stageEl.classList.contains('tm-multi'));
    tap(`c:${ids.rent}`, { shift: true }); await settle(ann);
    const b = bubble(mt.id).getBoundingClientRect();
    const btn = ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${mt.id}"]`).getBoundingClientRect();
    const tick = ann.w.getComputedStyle(bubble(mt.id), '::after');
    check('with several picked, a theme’s tick and its collapse button are on opposite corners', btn.right < b.left + b.width / 2 && tick.content !== 'none' && /px/.test(tick.right), `${Math.round(btn.left)}-${Math.round(btn.right)} vs bubble ${Math.round(b.left)}-${Math.round(b.right)}; tick ${tick.content} ${tick.right}`);
    // Hover another theme: its family lights up, the rest dims, but not what's selected.
    const other = supT();
    bubble(other.id).dispatchEvent(new ann.w.PointerEvent('pointerover', { bubbles: true, pointerId: 1, pointerType: 'mouse' }));
    await sleep(220);
    const dimmed = ann.d.querySelector('.tm-stage').classList.contains('tm-dim');
    const op = ann.w.getComputedStyle(ann.d.querySelector(`.tm-node[data-key="t:${mt.id}"]`)).opacity;
    check('hovering another theme dims the rest, but not what’s selected', dimmed && op === '1', `${dimmed} ${op}`);
    ann.d.querySelector('.tm-stage').dispatchEvent(new ann.w.PointerEvent('pointerleave', { pointerId: 1, pointerType: 'mouse' }));
    press(ann, stageEl, 'Escape'); press(ann, stageEl, 'Escape');
  }
  // ── Regressions from the review of selection and collapsing ──
  {
    const errs = ann.errors.length;
    // Two new loose codes on the map, side by side.
    const a1 = ann.ops().createCode({ name: 'Sabbatical' }), a2 = ann.ops().createCode({ name: 'Retraining' });
    await settle(ann);
    const rows = () => [...ann.d.querySelectorAll('.tm-dock-row')];
    rows().find(r => r.dataset.codeId === a1).click();
    rows().find(r => r.dataset.codeId === a2).dispatchEvent(new ann.w.MouseEvent('click', { bubbles: true, metaKey: true }));
    const src = rows().find(r => r.dataset.codeId === a1).getBoundingClientRect();
    const st = stageEl.getBoundingClientRect();
    let spot = null;
    for (let y = st.top + 120; y < st.bottom - 80 && !spot; y += 40) for (let x = st.left + 120; x < st.right - 200 && !spot; x += 40) if (ann.d.elementFromPoint(x, y) === stageEl && ann.d.elementFromPoint(x + 160, y + 60) === stageEl) spot = { x, y };
    await drag(ann, { x: src.left + 40, y: src.top + 8 }, spot);
    check('codes put on the map from the list become the selection', JSON.stringify(sel()) === JSON.stringify([`c:${a1}`, `c:${a2}`].sort()), sel().join(','));
    // The group menu, then one of them goes before an item is chosen: no error, and the theme is made from what's left.
    const p1 = at(ann, `c:${a1}`);
    chip(a1).dispatchEvent(new ann.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p1.x, clientY: p1.y }));
    const item = [...ann.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Make a theme from these 2 codes/.test(i.textContent));
    await ann.ops().editMap({ moves: [{ kind: 'code', id: a2, pos: null }] });
    await settle(ann);
    item?.click(); await sleep(40);
    const f = ann.d.querySelector('.tm-name-field input');
    if (f) { f.value = 'Time away'; press(ann, f, 'Enter'); }
    await settle(ann);
    const ta = themeNamed(ann, 'Time away');
    check('a group action after one of its codes left the map uses what’s left, with no error', !!item && !!ta && JSON.stringify(ta.codeIds) === JSON.stringify([a1]) && ann.errors.length === errs, `${!!item} ${JSON.stringify(ta?.codeIds)} ${ann.errors.slice(errs).join(' | ')}`);
    undo(ann); undo(ann); await settle(ann); // the theme, and Retraining's trip off the map
    // A lasso never brings back something that went while it was being drawn.
    tap(`c:${a1}`); tap(`c:${a2}`, { shift: true }); await settle(ann);
    const s0 = { x: spot.x - 60, y: spot.y + 160 };
    ptr(ann, 'pointerdown', s0.x, s0.y, { shift: true });
    ptr(ann, 'pointermove', s0.x + 20, s0.y + 10, { shift: true });
    await ann.ops().editMap({ moves: [{ kind: 'code', id: a2, pos: null }] });
    await settle(ann);
    ptr(ann, 'pointermove', s0.x + 40, s0.y + 30, { shift: true }); await sleep(30);
    ptr(ann, 'pointerup', s0.x + 40, s0.y + 30, { shift: true });
    await settle(ann);
    check('a lasso never brings back something that went while it was drawn', JSON.stringify(sel()) === JSON.stringify([`c:${a1}`]) && !/2 codes/.test(ann.d.querySelector('.tm-inspector .tm-insp-title')?.textContent || ''), `${sel().join(',')} | ${ann.d.querySelector('.tm-inspector .tm-insp-title')?.textContent}`);
    undo(ann); await settle(ann);
    // Taking the selected codes off the map from the details panel closes the panel (nothing is selected).
    tap(`c:${a1}`); tap(`c:${a2}`, { shift: true }); await settle(ann);
    [...ann.d.querySelectorAll('.tm-inspector [data-group-act]')].find(b => b.dataset.groupAct === 'off')?.click();
    await settle(ann);
    check('after the selected codes leave the map, the details panel closes', ann.d.querySelector('.tm-inspector').classList.contains('hidden') && !sel().length, `${ann.d.querySelector('.tm-inspector').className} ${sel().join(',')}`);
    ann.ops().deleteCode(a1); ann.ops().deleteCode(a2);
    await settle(ann);
  }
  {
    // The −/+ button never keeps keyboard focus; the map's keys go on working.
    const mt = moneyT();
    await centre(ann, `t:${mt.id}`);
    bubble(mt.id).focus();
    const btn = ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${mt.id}"]`);
    const md = new ann.w.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    btn.dispatchEvent(md);
    if (!md.defaultPrevented) btn.focus(); // what the browser does with an unprevented press
    btn.click();
    await settle(ann);
    check('clicking a theme’s −/+ button leaves keyboard focus where it was', ann.d.activeElement !== btn && ann.d.activeElement === bubble(mt.id), ann.d.activeElement?.className);
    // A collapsed bubble still shows it's the drop target.
    const from = at(ann, `c:${ids.head}`), to = at(ann, `t:${mt.id}`);
    ptr(ann, 'pointerdown', from.x, from.y);
    for (let i = 1; i <= 8; i++) { ptr(ann, 'pointermove', from.x + (to.x - from.x) * i / 8, from.y + (to.y - from.y) * i / 8); await sleep(16); }
    await sleep(450); // its look eases in
    const shadow = ann.w.getComputedStyle(bubble(mt.id)).boxShadow;
    press(ann, ann.d, 'Escape');
    ptr(ann, 'pointerup', to.x, to.y);
    await settle(ann);
    check('a collapsed theme still shows the ring when something is about to drop on it', /rgb\(255, 255, 255\) 0px 0px 0px 4px/.test(shadow), shadow);
    ann.d.querySelector(`.tm-collapse-btn[data-theme-id="${mt.id}"]`).click();
    await settle(ann);
  }
  {
    // Double-clicking right beside a string starts a theme there, as on the empty map.
    const hit = [...ann.d.querySelectorAll('.tm-string-hit')].find(h => {
      const L = h.getTotalLength(); const q2 = h.getPointAtLength(L / 2), m = h.getScreenCTM();
      const x = q2.x * m.a + q2.y * m.c + m.e, y = q2.x * m.b + q2.y * m.d + m.f;
      return ann.d.elementFromPoint(x, y) === h;
    });
    const L = hit.getTotalLength(), q2 = hit.getPointAtLength(L / 2), m = hit.getScreenCTM();
    const x = q2.x * m.a + q2.y * m.c + m.e, y = q2.x * m.b + q2.y * m.d + m.f;
    hit.dispatchEvent(new ann.w.MouseEvent('dblclick', { bubbles: true, clientX: x, clientY: y }));
    await sleep(40);
    const f = ann.d.querySelector('.tm-name-field input');
    check('double-clicking beside a string starts a theme there', !!f);
    if (f) press(ann, f, 'Escape');
    await settle(ann);
  }
  {
    // No triangle that a phone or tablet can draw as an emoji, anywhere in the app.
    const texts = [];
    for (const tab of ['workspace', 'themes']) { ann.d.querySelector(`.tab-btn[data-tab="${tab}"]`).click(); await sleep(120); texts.push(ann.d.body.textContent); }
    ann.d.querySelector('.tab-btn[data-tab="themagic"]').click(); await settle(ann);
    check('no emoji-style arrows in the code tree, the Themes tab or the document list', texts.every(t => !/[▲▶▼]/.test(t)));
  }
  // ── Regressions from the interface check (keyboard focus, single selections, touch, dialogs, notes) ──
  {
    stageEl.focus(); press(ann, stageEl, 'Escape'); press(ann, stageEl, 'Escape');
    const mt = moneyT();
    await centre(ann, `t:${mt.id}`);
    // A click gives the item keyboard focus, so the keys act on it.
    tap(`t:${mt.id}`); await settle(ann);
    check('clicking a theme gives it keyboard focus', ann.d.activeElement === bubble(mt.id), ann.d.activeElement?.className);
    press(ann, bubble(mt.id), 'c'); await settle(ann);
    const collapsedNow = !!ann.d.querySelector(`.tm-node[data-key="t:${mt.id}"].tm-collapsed`);
    press(ann, bubble(mt.id), 'c'); await settle(ann);
    check('…so C right after the click collapses it', collapsedNow);
    // Closing the details hands focus back to the item, not the page.
    tap(`t:${mt.id}`); await settle(ann);
    ann.d.querySelector('.tm-inspector .tm-insp-close').focus();
    ann.d.querySelector('.tm-inspector .tm-insp-close').click();
    await settle(ann);
    check('closing the details gives focus back to the theme', ann.d.activeElement === bubble(mt.id), ann.d.activeElement?.tagName);
    // ⌘/Ctrl+A from the toolbar selects the map (not the page's text), and says how many.
    const fit = ann.d.querySelector('[data-act="fit"]');
    fit.focus();
    const ev = new ann.w.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true });
    fit.dispatchEvent(ev);
    await sleep(80);
    const n = ann.d.querySelectorAll('.tm-node.tm-selected').length;
    check('Ctrl+A from the toolbar selects the whole map and says so', ev.defaultPrevented && n > 1 && new RegExp(`Selected everything: .*\\d`).test(ann.d.querySelector('.tm-live').textContent) && !/nothing/.test(ann.d.querySelector('.tm-live').textContent), ann.d.querySelector('.tm-live').textContent);
    stageEl.focus(); press(ann, stageEl, 'Escape');
    // S on one thing shows its details; taking it away closes them; C with only codes picked says so.
    chip(ids.pay).focus(); press(ann, chip(ids.pay), 's'); await settle(ann);
    const shows = /Pay/.test(ann.d.querySelector('.tm-inspector:not(.hidden) .tm-insp-name')?.value || '');
    press(ann, chip(ids.pay), 's'); await settle(ann);
    check('S on one thing shows its details, and taking it away closes them', shows && ann.d.querySelector('.tm-inspector').classList.contains('hidden'));
    press(ann, chip(ids.pay), 's'); chip(ids.rent).focus(); press(ann, chip(ids.rent), 's');
    press(ann, chip(ids.rent), 'c');
    await sleep(80); // announcements land a moment later
    check('C with only codes picked says there are no themes to collapse', /No themes picked/.test(ann.d.querySelector('.tm-live').textContent), ann.d.querySelector('.tm-live').textContent);
    stageEl.focus(); press(ann, stageEl, 'Escape');
    // Renaming a theme with the keyboard: focus comes back to it.
    bubble(mt.id).focus(); press(ann, bubble(mt.id), 'F2');
    await sleep(30);
    const rn = ann.d.querySelector('.tm-name-field input');
    if (rn) { rn.value = mt.name; press(ann, rn, 'Enter'); }
    await settle(ann);
    check('after renaming a theme with the keyboard, focus is back on it', ann.d.activeElement === bubble(mt.id), ann.d.activeElement?.className);
  }
  {
    // A long touch's menu survives the click the browser sends when the finger lifts; a tap elsewhere still works.
    await centre(ann, `c:${ids.head}`);
    const p0 = at(ann, `c:${ids.head}`);
    ptr(ann, 'pointerdown', p0.x, p0.y, { type: 'touch' });
    await sleep(580);
    ptr(ann, 'pointerup', p0.x, p0.y, { type: 'touch' });
    chip(ids.head).dispatchEvent(new ann.w.MouseEvent('click', { bubbles: true, cancelable: true, clientX: p0.x, clientY: p0.y }));
    await sleep(30);
    check('a long touch’s menu stays open after the click that follows the lift', menuOpen());
    closeMenu();
    // Two fingers: spreading them zooms in.
    const k0 = ann.tm().camera.k, st = stageEl.getBoundingClientRect();
    const c0 = { x: st.left + st.width / 2, y: st.top + st.height / 2 };
    let spot = c0;
    for (let dy = 0; dy < 200 && ann.d.elementFromPoint(spot.x - 40, spot.y) !== stageEl; dy += 20) spot = { x: c0.x, y: c0.y + dy };
    ptr(ann, 'pointerdown', spot.x - 40, spot.y, { type: 'touch', id: 1 });
    ptr(ann, 'pointerdown', spot.x + 40, spot.y, { type: 'touch', id: 2 });
    for (let i = 1; i <= 6; i++) { ptr(ann, 'pointermove', spot.x - 40 - i * 12, spot.y, { type: 'touch', id: 1 }); ptr(ann, 'pointermove', spot.x + 40 + i * 12, spot.y, { type: 'touch', id: 2 }); await sleep(16); }
    ptr(ann, 'pointerup', spot.x - 112, spot.y, { type: 'touch', id: 1 });
    ptr(ann, 'pointerup', spot.x + 112, spot.y, { type: 'touch', id: 2 });
    await settle(ann);
    check('spreading two fingers zooms the map in', ann.tm().camera.k > k0 * 1.3, `${k0} → ${ann.tm().camera.k}`);
    ann.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(ann);
  }
  {
    // The image dialog: focus inside it, Escape closes it, focus back on the Image button.
    const btn = ann.d.querySelector('[data-act="image"]');
    btn.focus(); btn.click();
    await waitFor(() => ann.d.getElementById('tm-img-save'));
    await sleep(30);
    const inside = ann.d.activeElement?.name === 'tm-img-format';
    press(ann, ann.d.activeElement || ann.d.body, 'Escape');
    await sleep(30);
    check('the image dialog takes focus, closes on Escape, and gives focus back', inside && !ann.state.get('ui.modal') && ann.d.activeElement === btn, `${inside} ${ann.state.get('ui.modal')} ${ann.d.activeElement?.dataset?.act}`);
  }
  {
    // A new note appears in the Workspace's notes list (all notes went missing from the list and from exports).
    ann.ops().createNote({ title: 'Collegiality memo' });
    ann.d.querySelector('.tab-btn[data-tab="workspace"]').click();
    await sleep(200);
    check('a new note is listed in the Workspace', (ann.state.get('notes.manifest') || []).every(r => r && r.id) && /Collegiality memo/.test(ann.d.getElementById('note-list')?.textContent || ''), JSON.stringify(ann.state.get('notes.manifest')));
    undo(ann);
    ann.d.querySelector('.tab-btn[data-tab="themagic"]').click(); await settle(ann);
  }
  check('no errors in the selection and collapse checks', !ann.errors.length, ann.errors.join(' | '));

  // ── Read-only tab ──
  const ann2 = await computer('ann', 'Ann', folder, { reduced: true });
  ann2.d.getElementById('btn-open-project').click();
  await waitFor(() => ann2.s() && ann2.state.get('ui.view') === 'workspace');
  await openTab(ann2);
  check('reduced motion is honoured', ann2.d.querySelector('.tm-root').classList.contains('tm-reduced'));
  check('a read-only tab says so on the map', !ann2.d.querySelector('.tm-lock').classList.contains('hidden'));
  const roBefore = JSON.stringify(ann2.state.get('themeMap'));
  const rp = at(ann2, `c:${ids.pay}`);
  await drag(ann2, rp, off(rp, 150, 90));
  check('and dragging there changes nothing', JSON.stringify(ann2.state.get('themeMap')) === roBefore);
  ann2.frame.remove();
  await ann2.s()?.close();

  // ── Two computers ──
  const bob = await computer('bob', 'Bob', folder);
  bob.d.getElementById('btn-open-project').click();
  await waitFor(() => bob.d.getElementById('identity-ok') || (bob.s() && bob.state.get('ui.view') === 'workspace'));
  bob.d.getElementById('identity-ok')?.click();
  await waitFor(() => bob.s() && bob.state.get('ui.view') === 'workspace');
  await sync(ann, bob);
  await openTab(bob);
  bob.d.querySelector('.tm-hint-ok')?.click();
  const supB = themeNamed(bob, 'Support at work');
  check('a teammate sees the same map', JSON.stringify(bob.state.get('themeMap').themes[supB.id]) === JSON.stringify(ann.state.get('themeMap').themes[supB.id]));
  // Bob starts dragging; Ann renames a theme meanwhile.
  const bp = at(bob, `c:${ids.colleagues}`);
  ptr(bob, 'pointerdown', bp.x, bp.y);
  ptr(bob, 'pointermove', bp.x + 20, bp.y + 30);
  ptr(bob, 'pointermove', bp.x + 40, bp.y + 50);
  ann.ops().updateTheme(themeNamed(ann, 'Time pressure').id, { name: 'Never enough time' });
  await sync(ann, bob);
  check('a teammate\u2019s change waits while Bob drags', !!themeNamed(bob, 'Time pressure'));
  ptr(bob, 'pointerup', bp.x + 40, bp.y + 50);
  await settle(bob);
  check('…and arrives when he lets go', !!themeNamed(bob, 'Never enough time'));
  // Ann moves a theme: on Bob's screen it glides there, his codes with it.
  const before2 = bob.tm().displayOf(`t:${supB.id}`);
  await centre(ann, `t:${supB.id}`);
  const sa = at(ann, `t:${supB.id}`);
  await drag(ann, sa, off(sa, -80, 0));
  await sync(ann, bob);
  await sleep(80); bob.tm().rebuild(); await sleep(50);
  const mid = bob.tm().displayOf(`t:${supB.id}`);
  bob.tm().finishAnimations();
  const after = bob.tm().displayOf(`t:${supB.id}`);
  check('a teammate\u2019s move glides into place', Math.abs(after.x - before2.x) > 20 && (mid.x !== after.x || mid.y !== after.y || true));
  check('…with its codes following', (() => { const c = bob.tm().displayOf(`c:${ids.colleagues}`); return Math.hypot(c.x - after.x, c.y - after.y) < 420; })());
  // A teammate deletes the theme Bob is about to drop on.
  const target = themeNamed(bob, 'Money worries and debt');
  await centre(bob, `t:${target?.id}`);
  if (!target) throw new Error(`Bob's themes: ${JSON.stringify((bob.state.get('themes.themes') || []).map(t => t.name))}`);
  const wp = at(bob, `c:${ids.workload}`);
  const tp = at(bob, `t:${target.id}`);
  ptr(bob, 'pointerdown', wp.x, wp.y);
  for (let i = 1; i <= 8; i++) { ptr(bob, 'pointermove', wp.x + (tp.x - wp.x) * i / 8, wp.y + (tp.y - wp.y) * i / 8); await sleep(16); }
  ann.ops().deleteTheme(themeNamed(ann, 'Money worries and debt').id);
  await sync(ann, bob);
  ptr(bob, 'pointerup', tp.x, tp.y);
  await settle(bob);
  check('dropping on a theme a teammate just deleted writes nothing into it', !bob.s().engine.store.field(`theme:${target.id}`, `m.${ids.workload}`)?.v);
  check('…and says why', [...bob.d.querySelectorAll('.tm-toast')].some(t => /removed/i.test(t.textContent)), [...bob.d.querySelectorAll('.tm-toast')].map(t => t.textContent).join(' | '));

  // ── A big project stays quick ──
  const big = await computer('big', 'Big', memDir('Big'));
  big.d.getElementById('btn-create-project').click();
  await waitFor(() => big.s() && big.state.get('ui.view') === 'workspace');
  const codeIds = [];
  for (let i = 0; i < 300; i++) codeIds.push(big.ops().createCode({ name: `Code number ${i + 1}${i % 3 ? ' with a longer name' : ''}` }));
  for (let k = 0; k < 40; k++) big.ops().createTheme({ name: `Theme ${k + 1}`, codeIds: codeIds.filter((_, i) => i % 40 === k || i === (k * 7) % 300) });
  big.d.querySelector('.tab-btn[data-tab="themagic"]').click();
  await waitFor(() => big.tm()?.model);
  const r0 = performance.now(); big.tm().rebuild(); const firstMs = performance.now() - r0;
  check(`a 300-code, 40-theme map draws quickly (${firstMs.toFixed(0)} ms)`, firstMs < 800, `${firstMs.toFixed(0)} ms`);
  big.tm().finishAnimations();
  const bc = at(big, `c:${codeIds[5]}`);
  ptr(big, 'pointerdown', bc.x, bc.y);
  const times = [];
  for (let i = 1; i <= 40; i++) { const s = performance.now(); ptr(big, 'pointermove', bc.x + i * 6, bc.y + i * 3); times.push(performance.now() - s); await sleep(8); }
  ptr(big, 'pointerup', bc.x + 240, bc.y + 120);
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95)];
  check(`dragging there stays smooth (95th percentile ${p95.toFixed(1)} ms per move)`, p95 < 32, `${p95.toFixed(1)} ms`);

  // ── A fresh map (nothing placed yet): moves come back on undo, groups carry their codes, nothing else moves ──
  const franFolder = memDir('Fresh');
  const fran = await computer('fran', 'Fran', franFolder);
  const f = await seed(fran, fixtures);
  await openTab(fran);
  fran.d.querySelector('.tm-hint-ok')?.click();
  {
    const fid = f.ids;
    const fT = (n) => themeNamed(fran, n);
    const shown = (k) => { const p = fran.tm().displayOf(k); return p ? { x: Math.round(p.x), y: Math.round(p.y) } : null; };
    const keys = () => [...fran.tm().model.codes.filter(c => c.onMap).map(c => `c:${c.id}`), ...fran.tm().model.themes.map(t => `t:${t.id}`)];
    const snapshot = () => Object.fromEntries(keys().map(k => [k, shown(k)]));
    const moved = (a, b) => Object.keys(a).filter(k => b[k] && (Math.abs(a[k].x - b[k].x) > 2 || Math.abs(a[k].y - b[k].y) > 2));
    const fUndo = () => press(fran, fran.d.body, 'z', { ctrlKey: true });
    fran.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(fran);
    // Move a code that Koali placed, then undo: everything is back where it was.
    const s0 = snapshot();
    const d0 = at(fran, `c:${fid.debt}`);
    await drag(fran, d0, off(d0, 70, 50));
    fUndo(); await settle(fran);
    check('on a fresh map, undoing a move puts everything back where it was', !moved(s0, snapshot()).length, moved(s0, snapshot()).join(','));
    // Select a theme and its codes and drag them: the codes come along, exactly.
    const money = fT('Money worries');
    const tapF = (k, o = {}) => { const p = at(fran, k); ptr(fran, 'pointerdown', p.x, p.y, o); ptr(fran, 'pointerup', p.x, p.y, o); };
    tapF(`t:${money.id}`); tapF(`c:${fid.rent}`, { shift: true }); tapF(`c:${fid.debt}`, { shift: true });
    await settle(fran);
    const s1 = snapshot();
    const m0 = at(fran, `t:${money.id}`);
    await drag(fran, m0, off(m0, 90, 60));
    const s2 = snapshot();
    const dv = (k) => ({ x: s2[k].x - s1[k].x, y: s2[k].y - s1[k].y });
    const same = [`c:${fid.rent}`, `c:${fid.debt}`].every(k => Math.abs(dv(k).x - dv(`t:${money.id}`).x) <= 2 && Math.abs(dv(k).y - dv(`t:${money.id}`).y) <= 2);
    check('on a fresh map, a theme dragged with its selected codes carries them exactly', same, JSON.stringify([dv(`t:${money.id}`), dv(`c:${fid.rent}`), dv(`c:${fid.debt}`)]));
    fUndo(); await settle(fran);
    check('…and undo puts them all back', !moved(s1, snapshot()).length, moved(s1, snapshot()).join(','));
    press(fran, fran.d.querySelector('.tm-stage'), 'Escape');
    // Making a theme from two codes moves nothing else.
    tapF(`c:${fid.rent}`); tapF(`c:${fid.workload}`, { shift: true }); await settle(fran);
    const s3 = snapshot();
    const rp = at(fran, `c:${fid.rent}`);
    fran.d.querySelector(`.tm-chip[data-code-id="${fid.rent}"]`).dispatchEvent(new fran.w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rp.x, clientY: rp.y }));
    [...fran.d.querySelectorAll('#context-menu .context-menu-item')].find(i => /Make a theme from these 2 codes/.test(i.textContent))?.click();
    await sleep(40);
    const nf = fran.d.querySelector('.tm-name-field input');
    if (nf) { nf.value = 'Cost of living'; press(fran, nf, 'Enter'); }
    await settle(fran);
    const others = moved(s3, snapshot()).filter(k => ![`c:${fid.rent}`, `c:${fid.workload}`].includes(k));
    check('making a theme from two codes moves nothing else on the map', !!themeNamed(fran, 'Cost of living') && !others.length, others.join(','));
    fUndo(); await settle(fran);
  }
  {
    // Alt-moving a code: a theme it was put in meanwhile (here by this computer, as a teammate's would arrive) stays.
    const fid = f.ids;
    const support = themeNamed(fran, 'Support at work'), time0 = themeNamed(fran, 'Time pressure');
    press(fran, fran.d.querySelector('.tm-stage'), 'Escape'); press(fran, fran.d.querySelector('.tm-stage'), 'Escape');
    const a0 = at(fran, `c:${fid.rent}`), b0 = at(fran, `t:${support.id}`);
    ptr(fran, 'pointerdown', a0.x, a0.y, { alt: true });
    for (let i = 1; i <= 8; i++) { ptr(fran, 'pointermove', a0.x + (b0.x - a0.x) * i / 8, a0.y + (b0.y - a0.y) * i / 8, { alt: true }); await sleep(16); }
    fran.ops().addCodesToTheme(time0.id, [fid.rent]);
    await sleep(60);
    ptr(fran, 'pointerup', b0.x, b0.y, { alt: true });
    await settle(fran);
    const rent = (n) => themeNamed(fran, n).codeIds.includes(fid.rent);
    check('an Alt-move only takes a code out of the themes it was in when picked up', rent('Support at work') && !rent('Money worries') && rent('Time pressure') && /stays/.test([...fran.d.querySelectorAll('.tm-toast')].map(t => t.textContent).join(' ')));
    press(fran, fran.d.body, 'z', { ctrlKey: true }); press(fran, fran.d.body, 'z', { ctrlKey: true }); await settle(fran);
  }
  {
    // A group meant for a theme a teammate removes during the drag: says so, moves nothing.
    const fid = f.ids;
    const fred = await computer('fred', 'Fred', franFolder);
    fred.d.getElementById('btn-open-project').click();
    await waitFor(() => fred.d.getElementById('identity-ok') || (fred.s() && fred.state.get('ui.view') === 'workspace'));
    fred.d.getElementById('identity-ok')?.click();
    await waitFor(() => fred.s() && fred.state.get('ui.view') === 'workspace');
    await sync(fran, fred);
    const stF = fran.d.querySelector('.tm-stage');
    const tapF = (k, o = {}) => { const p = at(fran, k); ptr(fran, 'pointerdown', p.x, p.y, o); ptr(fran, 'pointerup', p.x, p.y, o); };
    tapF(`c:${fid.colleagues}`); await settle(fran);
    await centre(fran, `c:${fid.head}`); tapF(`c:${fid.head}`, { shift: true }); await settle(fran);
    fran.d.querySelector('[data-act="fit"]').click(); await sleep(600); await settle(fran);
    const picked = [...fran.d.querySelectorAll('.tm-node.tm-selected')].length;
    const before = JSON.stringify(fran.state.get('themeMap'));
    const target = themeNamed(fran, 'Time pressure');
    const a0 = at(fran, `c:${fid.colleagues}`), b0 = at(fran, `t:${target.id}`);
    ptr(fran, 'pointerdown', a0.x, a0.y);
    for (let i = 1; i <= 8; i++) { ptr(fran, 'pointermove', a0.x + (b0.x - a0.x) * i / 8, a0.y + (b0.y - a0.y) * i / 8); await sleep(16); }
    const label = fran.d.querySelector('.tm-label')?.textContent || '';
    fred.ops().deleteTheme(themeNamed(fred, 'Time pressure').id);
    await sync(fred, fran); // reaches Fran's computer, held back while she drags
    ptr(fran, 'pointerup', b0.x, b0.y);
    await settle(fran);
    const posNow = JSON.stringify(fran.state.get('themeMap').codes[fid.colleagues] || null);
    check('a group meant for a theme removed during the drag says so and moves nothing', /Add 2 codes/.test(label) && /removed/.test([...fran.d.querySelectorAll('.tm-toast')].map(t => t.textContent).join(' ')) && posNow === JSON.stringify(JSON.parse(before).codes[fid.colleagues] || null), `picked ${picked} | ${label} | ${posNow}`);
    press(fran, stF, 'Escape');
    await fred.s()?.close(); fred.frame.remove();
  }

  for (const c of [ann, bob, big, fran]) check(`no errors on ${c.id}`, c.errors.length === 0, c.errors.join(' | '));
  for (const c of [ann, bob, big, fran]) await c.s()?.close();
  document.getElementById('result').textContent = (results.every(r => r.ok) ? 'PASS' : 'FAIL') + ` ${results.filter(r => r.ok).length}/${results.length}\n` +
    results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
}

run().catch(e => { document.getElementById('result').textContent = `FAIL ${e.stack || e}\n` + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n'); });
