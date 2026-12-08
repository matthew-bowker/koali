// Two people working on one project: two copies of the real app (in two iframes,
// each its own "computer": device, identity and browser storage kept apart) on
// one shared folder. Cloud delays are simulated in the Node tests; here the
// folder is shared directly, and each side saves and checks for changes on cue.
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  document.getElementById('result').textContent = 'RUNNING\n' + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond, ms = 30000) => { for (let t = 0; t < ms && !(await cond()); t += 50) await sleep(50); return cond(); };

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

/** Load a copy of the app as one "computer". */
async function computer(id, name, folder) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'width:900px;height:600px';
  document.body.appendChild(frame);
  const html = await (await fetch('../../app/index.html')).text();
  const testName = 'koali-test:' + JSON.stringify({ device: `${id}-device`, ns: `${id}:` });
  const loaded = new Promise(r => frame.addEventListener('load', r, { once: true }));
  frame.srcdoc = html.replace(/<head[^>]*>/i, (m) => m + '<base href="../../app/">' + `<script>window.name = ${JSON.stringify(testName)};<\/script>`);
  await loaded;
  const w = frame.contentWindow;
  await waitFor(() => w.__koali);
  const c = { id, w, frame, errors: [], ...w.__koali };
  w.addEventListener('error', (e) => c.errors.push(e.message));
  w.addEventListener('unhandledrejection', (e) => c.errors.push(String(e.reason?.message || e.reason)));
  w.alert = (m) => c.errors.push('alert: ' + m);
  w.confirm = () => true;
  w.prompt = () => 'Team study';
  w.showDirectoryPicker = async () => folder;
  c.state.strict = true;
  const input = w.document.getElementById('input-user-name');
  input.value = name; input.dispatchEvent(new w.Event('change'));
  c.s = () => c.active.session;
  c.ops = () => c.active.session.ops;
  return c;
}
/** Save on one side, check for changes on the other(s). */
async function sync(...cs) {
  for (const c of cs) await c.s().flush();
  for (const c of cs) await c.s().poll({ full: true });
  await sleep(50);
}
const codeNamed = (c, n) => (c.state.get('codebook.codes') || []).find(x => x.name === n);
const allSegs = (c) => Object.values(c.state.get('codings') || {}).flatMap(x => x.segments);

async function run() {
  const folder = memDir('Team');
  const fixtures = memDir('fixtures');
  const docHandle = await writeMem(fixtures, 'interview.txt', 'We talked about pay, workload and morale in the team meeting today.');

  // ── Ann creates the project and adds a document ──
  const ann = await computer('ann', 'Ann', folder);
  ann.w.document.getElementById('btn-create-project').click();
  await waitFor(() => ann.s() && ann.state.get('project.name') === 'Team study');
  ann.w.showOpenFilePicker = async () => [docHandle];
  ann.w.document.getElementById('btn-import').click();
  await waitFor(() => (ann.state.get('sources.manifest') || []).length === 1);
  const docId = ann.state.get('sources.manifest')[0].id;
  const pay = ann.ops().createCode({ name: 'Pay', color: '#E63946' });
  await ann.s().flush();

  // ── Bob opens the same folder on his computer ──
  const bob = await computer('bob', 'Bob', folder);
  bob.w.document.getElementById('btn-open-project').click();
  await waitFor(() => bob.w.document.getElementById('identity-ok'));
  check('a new computer is asked "Which of these is you?"', /Ann/.test(bob.w.document.getElementById('modal-content').textContent));
  const overlay = bob.w.document.getElementById('modal-overlay');
  overlay.dispatchEvent(new bob.w.MouseEvent('click', { bubbles: true }));
  check('"Which of these is you?" can’t be clicked away', !!bob.w.document.getElementById('identity-ok'));
  bob.w.document.getElementById('identity-ok').click(); // "I'm new to this project"
  await waitFor(() => bob.s() && bob.state.get('ui.view') === 'workspace');
  check('Bob sees Ann’s project, document and code', bob.state.get('project.name') === 'Team study' && bob.state.get('sources.manifest').length === 1 && !!codeNamed(bob, 'Pay'));
  check('Ann is the lead', bob.state.get('project.lead') === ann.s().engine.user);
  const annId = ann.s().engine.user, bobId = bob.s().engine.user;
  check('two different coders', annId && bobId && annId !== bobId);

  // ── Coding at the same time ──
  ann.ops().addSegment({ sourceId: docId, codeId: pay, start: { offset: 16 }, end: { offset: 19 } });          // "pay"
  bob.ops().addSegment({ sourceId: docId, codeId: pay, start: { offset: 21 }, end: { offset: 29 } });          // "workload"
  await sync(ann, bob);
  for (const c of [ann, bob]) {
    const texts = allSegs(c).map(s => s.text).sort();
    check(`${c.id} sees both coded passages`, JSON.stringify(texts) === JSON.stringify(['pay', 'workload']), JSON.stringify(texts));
  }
  check('coder names come through', bob.state.get('coders').some(x => x.id === annId && x.name === 'Ann') && ann.state.get('coders').some(x => x.id === bobId && x.name === 'Bob'));

  // ── Presence ──
  await ann.s().io.heartbeat('Ann'); await bob.s().io.heartbeat('Bob');
  await sync(ann, bob);
  check('Ann sees Bob is here', (ann.state.get('ui.sync')?.here || []).some(h => h.userId === bobId));
  check('a presence chip is shown', !!ann.w.document.querySelector('#presence .presence-chip'));

  // ── Renaming the same code at the same time ──
  ann.ops().updateCode(pay, { name: 'Pay (Ann)' });
  bob.ops().updateCode(pay, { name: 'Pay (Bob)' });
  await sync(ann, bob);
  const nameA = ann.state.get('codebook.codes').find(c => c.id === pay).name;
  const nameB = bob.state.get('codebook.codes').find(c => c.id === pay).name;
  check('both end up with the same name', nameA === nameB, `${nameA} / ${nameB}`);
  const versions = ann.s().otherVersions();
  check('the other version is kept in Recent changes', versions.some(o => o.field === 'name' && o.others.some(x => ['Pay (Ann)', 'Pay (Bob)'].includes(x.v))), JSON.stringify(versions.map(o => o.others.map(x => x.v))));
  // Use the other version from the panel.
  ann.w.document.getElementById('btn-changes').click();
  await waitFor(() => ann.w.document.querySelector('.rc-use'));
  ann.w.document.querySelector('.rc-use').click();
  await sync(ann, bob);
  const after = bob.state.get('codebook.codes').find(c => c.id === pay).name;
  check('"Use this version" brings the other name back, for both', after !== nameB && ['Pay (Ann)', 'Pay (Bob)'].includes(after), after);
  ann.state.set('ui.modal', null, { trackDirty: false });

  // ── Delete and restore across computers ──
  const morale = bob.ops().createCode({ name: 'Morale' });
  await sync(ann, bob);
  bob.ops().deleteCode(morale);
  await sync(ann, bob);
  check('Bob’s delete reaches Ann', !codeNamed(ann, 'Morale'));
  const del = ann.s().recentlyDeleted().find(d => d.id === morale);
  check('Ann sees who deleted it', del && del.by === bobId);
  ann.ops().useVersion(del.key, 'deleted', false);
  await sync(ann, bob);
  check('Ann’s restore reaches Bob', !!codeNamed(bob, 'Morale'));

  // ── Undo never removes what a teammate is using ──
  const team = ann.ops().createCode({ name: 'Team' });
  await sync(ann, bob);
  bob.ops().addSegment({ sourceId: docId, codeId: team, start: { offset: 42 }, end: { offset: 46 } });          // "team"
  await sync(ann, bob);
  ann.w.document.body.dispatchEvent(new ann.w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  check('Ann’s undo keeps the code Bob used', !!codeNamed(ann, 'Team') && (ann.state.get('ui.historyNotes') || []).length > 0);

  // ── A selection survives a teammate's change ──
  ann.state.set('sources.activeSourceId', docId, { trackDirty: false });
  await waitFor(() => ann.w.document.querySelector('#document-viewer .doc-canonical'));
  const tn = (() => { const wk = ann.w.document.createTreeWalker(ann.w.document.querySelector('#document-viewer .doc-content'), ann.w.NodeFilter.SHOW_TEXT); while (wk.nextNode()) if (wk.currentNode.data.includes('morale')) return wk.currentNode; })();
  const range = ann.w.document.createRange();
  range.setStart(tn, tn.data.indexOf('morale')); range.setEnd(tn, tn.data.indexOf('morale') + 6);
  ann.w.getSelection().removeAllRanges(); ann.w.getSelection().addRange(range);
  ann.w.document.getElementById('document-viewer').dispatchEvent(new ann.w.MouseEvent('mouseup', { bubbles: true }));
  check('Ann has a selection', ann.state.get('ui.selectedText')?.text === 'morale');
  bob.ops().addSegment({ sourceId: docId, codeId: pay, start: { offset: 0 }, end: { offset: 2 } });            // "We"
  await sync(bob, ann);
  check('a teammate’s change waits while Ann is selecting', !ann.w.getSelection().isCollapsed && ann.state.get('ui.selectedText')?.text === 'morale' && !allSegs(ann).some(s => s.text === 'We'));
  ann.w.dispatchEvent(new ann.w.CustomEvent('koali-apply-code', { detail: { codeId: pay } }));
  await waitFor(() => allSegs(ann).some(s => s.text === 'We'));
  check('then arrives once she’s done', allSegs(ann).some(s => s.text === 'morale') && allSegs(ann).some(s => s.text === 'We'));

  // ── Highlights follow every change, drawn one passage at a time ──
  const viewer = ann.w.document.getElementById('document-viewer');
  const marked = () => [...new Set([...viewer.querySelectorAll('.code-highlight')].map(m => m.dataset.segmentId))].sort();
  const docSegIds = () => (ann.state.get(`codings.${docId}`)?.segments || []).map(x => x.id).sort();
  const shownText = viewer.querySelector('.doc-content').textContent;
  check('every passage of the open document is highlighted', JSON.stringify(marked()) === JSON.stringify(docSegIds()), `${marked().length} / ${docSegIds().length}`);
  const moraleSeg = allSegs(ann).find(x => x.text === 'morale');
  ann.ops().removeSegment(moraleSeg.id);
  check('uncoding removes just that highlight', !marked().includes(moraleSeg.id) && JSON.stringify(marked()) === JSON.stringify(docSegIds()) && viewer.querySelector('.doc-content').textContent === shownText);
  bob.ops().updateCode(team, { name: 'Team spirit', color: '#2A9D8F' });
  await sync(bob, ann);
  const teamMark = viewer.querySelector(`.code-highlight[data-code-id="${team}"]`);
  check('a teammate renaming a code updates its highlights in place', teamMark && teamMark.title === 'Team spirit' && /42, 157, 143/.test(teamMark.style.backgroundColor), teamMark?.title);

  // ── A selection left behind ──
  ann.w.getSelection().removeAllRanges();
  viewer.dispatchEvent(new ann.w.MouseEvent('mouseup', { bubbles: true }));
  check('clicking in the text lets go of the selection', !ann.state.get('ui.selectedText'));
  ann.state.set('ui.selectedText', { sourceId: docId, start: { offset: 3 }, end: { offset: 9 }, text: 'talked' }, { trackDirty: false }); // no live selection on the page
  bob.ops().updateCode(team, { name: 'Team mood' });
  await sync(bob, ann);
  check('a left-over selection doesn’t hold back teammates’ changes', !!codeNamed(ann, 'Team mood'));
  ann.w.document.body.dispatchEvent(new ann.w.KeyboardEvent('keydown', { key: '1', bubbles: true }));
  check('number keys don’t code a selection that’s no longer there', !allSegs(ann).some(x => x.text === 'talked'));
  ann.state.set('sources.activeSourceId', null, { trackDirty: false });
  check('closing the document drops its selection', !ann.state.get('ui.selectedText'));

  // ── Search boxes keep their focus when the list changes ──
  ann.ops().createNote({ title: 'A first note' });
  await sync(ann, bob);
  const search = bob.w.document.getElementById('note-search-input');
  search.focus();
  ann.ops().createNote({ title: 'Arrives while Bob types' });
  await sync(ann, bob);
  check('a teammate’s note arriving doesn’t take Bob out of the search box', bob.w.document.activeElement?.id === 'note-search-input' && bob.state.get('notes.manifest').length > 0);
  search.blur?.();

  // ── Editing a note keeps its link to a passage this view doesn't show ──
  const workloadSeg = allSegs(ann).find(x => x.text === 'workload');
  const noteId = ann.ops().createNote({ title: 'On workload', linkedTo: { type: 'segment', id: workloadSeg.id, sourceId: docId } });
  ann.state.set('ui.coderFilter', 'me', { trackDirty: false }); ann.s().refresh(); // Bob's passage hidden
  ann.w.dispatchEvent(new ann.w.CustomEvent('koali-edit-note', { detail: { noteId } }));
  await waitFor(() => ann.w.document.getElementById('note-save'));
  ann.w.document.getElementById('note-title').value = 'On workload (edited)';
  ann.w.document.getElementById('note-save').click();
  const edited = ann.state.get(`notes.items.${noteId}`);
  check('a note’s link survives editing it while its passage is filtered out', edited?.title === 'On workload (edited)' && edited?.linkedTo?.id === workloadSeg.id, JSON.stringify(edited?.linkedTo));
  ann.state.set('ui.coderFilter', 'all', { trackDirty: false }); ann.s().refresh();

  // ── Independent coding ──
  bob.ops().setIndependentCoding(true);
  await sync(ann, bob);
  check('only the lead can turn on independent coding', !ann.state.get('project.independentCoding'));
  ann.ops().setIndependentCoding(true);
  await sync(ann, bob);
  check('Bob now sees only his own passages', allSegs(bob).length > 0 && allSegs(bob).every(s => s.createdBy === bobId));
  check('Ann (lead) still sees everyone’s', allSegs(ann).some(s => s.createdBy === bobId) && allSegs(ann).some(s => s.createdBy === annId));
  check('Bob’s filter is locked to his own coding', bob.w.document.getElementById('coder-filter').disabled);
  bob.state.set('ui.activeTab', 'irr', { trackDirty: false });
  check('IRR is for the lead only meanwhile', /only the lead/.test(bob.w.document.getElementById('irr-dashboard').textContent));
  check('Bob can’t delete codes meanwhile', bob.ops().deleteCode(pay) === null);
  bob.ops().takeLead();
  await sync(ann, bob);
  check('anyone can take over as lead', ann.state.get('project.lead') === bobId && allSegs(bob).some(s => s.createdBy === annId));

  // ── A second tab on the same computer is read-only ──
  const ann2 = await computer('ann', 'Ann', folder);
  ann2.w.document.getElementById('btn-open-project').click();
  await waitFor(() => ann2.s() && ann2.state.get('ui.view') === 'workspace');
  check('a second tab on the same computer opens read-only', ann2.state.get('ui.sync')?.readOnly === 'other-tab');
  check('and can’t change anything', ann2.ops().createCode({ name: 'Nope' }) === null && !codeNamed(ann2, 'Nope'));
  check('it says so on screen', !ann2.w.document.getElementById('sync-banner').classList.contains('hidden') && /read-only/.test(ann2.w.document.getElementById('sync-banner').textContent));
  const alerts = [];
  const realAlert = ann2.w.alert;
  ann2.w.alert = (m) => alerts.push(m);
  ann2.w.dispatchEvent(new ann2.w.CustomEvent('koali-new-code'));
  await waitFor(() => ann2.w.document.getElementById('code-form-save'));
  ann2.w.document.getElementById('code-form-name').value = 'Typed in a read-only tab';
  ann2.w.document.getElementById('code-form-save').click();
  check('saving there keeps the dialog open and says why', alerts.length === 1 && /read-only/.test(alerts[0]) && ann2.w.document.getElementById('code-form-name')?.value === 'Typed in a read-only tab');
  ann2.w.alert = realAlert;
  ann2.state.set('ui.modal', null, { trackDirty: false });

  // ── Code colours: varied by default, and changeable ──
  const doc = bob.w.document;
  bob.w.dispatchEvent(new bob.w.CustomEvent('koali-new-code'));
  await waitFor(() => doc.getElementById('code-form-save'));
  const suggested = doc.querySelector('#code-form-colors .color-swatch.selected')?.dataset.color;
  check('a new code suggests a colour no code has yet', !!suggested && !(bob.state.get('codebook.codes') || []).some(c => c.color === suggested), suggested);
  doc.getElementById('code-form-name').value = 'Belonging';
  doc.getElementById('code-form-save').click();
  await waitFor(() => codeNamed(bob, 'Belonging'));
  check('and gets it', codeNamed(bob, 'Belonging').color === suggested, `${codeNamed(bob, 'Belonging').color} vs ${suggested}`);
  const dot = [...doc.querySelectorAll('#code-tree .code-node-row')].find(r => /Belonging/.test(r.textContent))?.querySelector('.code-color');
  dot?.click();
  await waitFor(() => doc.getElementById('code-form-save'));
  check('clicking a code’s colour dot opens its dialog with the colour picked', doc.querySelector('#code-form-colors .color-swatch.selected')?.dataset.color === suggested && doc.getElementById('code-form-name').value === 'Belonging');
  doc.querySelector('#code-form-colors .color-swatch[data-color="#2A9D8F"]').click();
  doc.getElementById('code-form-save').click();
  await waitFor(() => codeNamed(bob, 'Belonging')?.color === '#2A9D8F');
  check('picking another colour changes it', codeNamed(bob, 'Belonging').color === '#2A9D8F');
  bob.w.dispatchEvent(new bob.w.CustomEvent('koali-new-code'));
  await waitFor(() => doc.getElementById('code-form-save'));
  const customIn = doc.getElementById('code-form-custom-color');
  customIn.value = '#123abc';
  customIn.dispatchEvent(new bob.w.Event('input', { bubbles: true }));
  doc.getElementById('code-form-name').value = 'Custom';
  doc.getElementById('code-form-save').click();
  await waitFor(() => codeNamed(bob, 'Custom'));
  check('any colour can be chosen', codeNamed(bob, 'Custom').color === '#123ABC');

  for (const c of [ann, bob, ann2]) check(`no errors on ${c.id}`, c.errors.length === 0, c.errors.join(' | '));
  for (const c of [ann, bob, ann2]) await c.s()?.close();

  document.getElementById('result').textContent = (results.every(r => r.ok) ? 'PASS' : 'FAIL') + ` ${results.filter(r => r.ok).length}/${results.length}\n` +
    results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
}

run().catch(e => { document.getElementById('result').textContent = `FAIL ${e.stack || e}\n` + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n'); });
