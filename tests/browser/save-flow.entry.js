// The save dialog must only open once the export is fully built (Chrome empties the
// chosen file when it is picked), and never when the export fails.
import { KoaliState } from '../../app/js/state.js';
import { exportProjectQdpx } from '../../app/js/components/refi-export.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  // Progress stays visible even if a later step hangs.
  document.getElementById('result').textContent = 'RUNNING\n' + results.map(r => `${r.ok ? 'ok ' : 'NOT'} ${r.name} ${r.ok ? '' : r.detail}`).join('\n');
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(cond, ms = 8000) {
  for (let t = 0; t < ms && !cond(); t += 25) await sleep(25);
  return cond();
}

function setActivation(active) {
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: active, hasBeenActive: true } });
}

function project({ failParse = false } = {}) {
  const state = new KoaliState();
  const src = { id: 'aaaaaaaa-0000-4000-8000-000000000001', filename: 'a.txt', title: 'A', type: 'text', size: 11 };
  state.set('project', { projectId: 'aaaaaaaa-0000-4000-8000-0000000000ff', name: 'Save test' }, { trackDirty: false });
  state.set('user', { id: 'aaaaaaaa-0000-4000-8000-0000000000ee', displayName: 'T' }, { trackDirty: false });
  state.set('sources.manifest', [src], { trackDirty: false });
  state.set('codings', { [src.id]: { segments: [{ id: 'aaaaaaaa-0000-4000-8000-000000000002', codeId: 'aaaaaaaa-0000-4000-8000-000000000003', start: { offset: 0 }, end: { offset: 5 }, text: 'Hello' }] } }, { trackDirty: false });
  state.set('codebook.codes', [{ id: 'aaaaaaaa-0000-4000-8000-000000000003', name: 'C', color: '#E63946' }], { trackDirty: false });
  const log = [];
  const storage = {
    getCached: async () => null,
    readFile: async () => { log.push('read original'); if (failParse) throw Object.assign(new Error('boom'), { name: 'NotReadableError' }); return new File(['Hello world'], 'a.txt'); },
  };
  return { state, storage, log };
}

function stubPicker(log, { cancel = false } = {}) {
  window.__written = null;
  window.showSaveFilePicker = async ({ suggestedName }) => {
    log.push('picker opened');
    if (cancel) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    return { name: suggestedName, createWritable: async () => {
      log.push('writing');
      const parts = [];
      return { write: async (b) => parts.push(b), close: async () => { window.__written = new Blob(parts).size; log.push('written'); }, abort: async () => log.push('aborted') };
    } };
  };
}

async function run() {
  // 1. Click still active: picker opens after the export is built, write follows.
  {
    const { state, storage, log } = project();
    stubPicker(log); setActivation(true);
    await exportProjectQdpx(state, storage);
    check('active click: picker opens only after the original was read and the export built', log.indexOf('read original') < log.indexOf('picker opened'), log.join(' > '));
    check('active click: file written', window.__written > 0, log.join(' > '));
    check('active click: report shown', /Project exported/.test(document.getElementById('modal-content').textContent));
    state.set('ui.modal', null, { trackDirty: false });
  }
  // 2. Click expired: a "ready" dialog asks for a fresh click; nothing opens or is written before it.
  {
    const { state, storage, log } = project();
    stubPicker(log); setActivation(false);
    const done = exportProjectQdpx(state, storage);
    await waitFor(() => state.get('ui.modal') === 'refi-ready');
    check('expired click: ready dialog shown', state.get('ui.modal') === 'refi-ready', state.get('ui.modal'));
    check('expired click: picker not opened yet, nothing written', !log.includes('picker opened') && !window.__written, log.join(' > '));
    const saveBtn = document.getElementById('refi-ready-save');
    check('expired click: Save button present', !!saveBtn, `modal=${state.get('ui.modal')} html=${document.getElementById('modal-content').innerHTML.slice(0, 120)}`);
    saveBtn?.click();
    await done;
    check('expired click: Save opens the picker and writes', log.includes('picker opened') && window.__written > 0, log.join(' > '));
    state.set('ui.modal', null, { trackDirty: false });
  }
  // 3. Cancel at the ready dialog: nothing written.
  {
    const { state, storage, log } = project();
    stubPicker(log); setActivation(false);
    const done = exportProjectQdpx(state, storage);
    await waitFor(() => state.get('ui.modal') === 'refi-ready');
    const cancelBtn = document.getElementById('refi-ready-cancel');
    check('cancel: Cancel button present', !!cancelBtn, `modal=${state.get('ui.modal')} log=${log.join(' > ')} status=${state.get('ui.status')}`);
    cancelBtn?.click();
    await done;
    check('cancel: nothing opened or written', !log.includes('picker opened') && !window.__written, log.join(' > '));
    check('cancel: status says cancelled', state.get('ui.status') === 'Export cancelled', state.get('ui.status'));
  }
  // 4. A note is open when the export finishes: the ready dialog waits for it to close.
  {
    const { state, storage, log } = project();
    stubPicker(log); setActivation(false);
    state.set('ui.modal', 'note', { trackDirty: false });
    document.getElementById('modal-content').innerHTML = '<textarea id="draft">unsaved thoughts</textarea>';
    const done = exportProjectQdpx(state, storage);
    await waitFor(() => state.get('ui.status') === 'Export ready');
    await sleep(100);
    check('open note is not replaced', document.getElementById('draft')?.value === 'unsaved thoughts' && state.get('ui.modal') === 'note');
    state.set('ui.modal', null, { trackDirty: false });
    await waitFor(() => state.get('ui.modal') === 'refi-ready', 2000);
    check('ready dialog appears once the note is closed', state.get('ui.modal') === 'refi-ready', state.get('ui.modal'));
    document.getElementById('refi-ready-cancel')?.click();
    await done;
  }
  // 5. The export can't be built (unreadable document): it still completes with a report, and
  //    the picker is only opened after building. A thrown error before saving never opens it.
  {
    const { state, storage, log } = project();
    stubPicker(log); setActivation(true);
    state.set('codebook.codes', null, { trackDirty: false });
    const original = window.showSaveFilePicker;
    let threw = false;
    try {
      // Force a failure inside the build step.
      storage.getCached = async () => ({ type: 'text', text: 'Hello world' });
      state.get = ((get) => (k) => (k === 'sources.manifest' ? [{ get id() { throw new Error('corrupt project data'); } }] : get.call(state, k)))(state.get);
      await exportProjectQdpx(state, storage);
    } catch { threw = true; }
    check('failed build: picker never opened (no file emptied)', !log.includes('picker opened'), `${threw} ${log.join(' > ')}`);
    window.showSaveFilePicker = original;
  }
}

run().catch(e => check('test crashed', false, e.stack)).finally(() => {
  const failed = results.filter(r => !r.ok);
  document.getElementById('result').textContent = failed.length
    ? `FAIL (${failed.length}/${results.length})\n` + failed.map(f => `- ${f.name}: ${f.detail}`).join('\n')
    : `PASS (${results.length} checks)`;
});
