/**
 * The screens for updating an old-format project (see project/convert.js):
 * what will happen and what to check, then progress, then a short report.
 */
import { prepareConversion, commitConversion, readClaims, ConversionStopped } from '../project/convert.js';
import { lockWhileSaving } from './refi-import.js';
import { KoaliStorage } from '../storage.js';
import { deviceId, userFor } from '../sync/identity.js';
import { escapeHtml } from '../utils/html-safety.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const list = (items) => (items.length ? `<ul class="refi-report-notes">${items.map(i => `<li>${i}</li>`).join('')}</ul>` : '');

function show(state, html) {
  const modal = document.getElementById('modal-content');
  modal.innerHTML = html;
  state.set('ui.modal', 'convert', { trackDirty: false });
  return modal;
}
const close = (state) => state.set('ui.modal', null, { trackDirty: false });

/**
 * Offer to update the old project in `root`. Resolves true once it's updated
 * (the caller then opens it), false if the person chose "Not now".
 */
export function convertFlow(state, root) {
  return new Promise((resolve) => {
    const finish = (v) => { lockWhileSaving(state, false); resolve(v); };
    // The identity you use in projects on this browser (the lead of the updated project).
    const user = { ...state.get('user'), id: userFor(null, state.get('user')) };

    (async () => {
      // Someone else updating it right now?
      const others = (await readClaims(root)).filter(c => c.fresh && c.device !== deviceId());
      if (others.length) {
        const who = others[0].name || 'Someone';
        const m = show(state, `
          <div class="modal-header"><h2>This project is being updated</h2></div>
          <div class="modal-body refi-report"><p>${escapeHtml(who)} started updating this project to the new format ${escapeHtml(new Date(others[0].at).toLocaleTimeString())}. Wait for them to finish, then open it again.</p></div>
          <div class="modal-footer"><button class="btn" id="cv-notnow">Not now</button><button class="btn btn-primary" id="cv-again">Check again</button></div>`);
        m.querySelector('#cv-notnow').addEventListener('click', () => { close(state); finish(false); });
        m.querySelector('#cv-again').addEventListener('click', () => { close(state); convertFlow(state, root).then(resolve); });
        return;
      }

      const m1 = show(state, `
        <div class="modal-header"><h2>Reading the project\u2026</h2></div>
        <div class="modal-body refi-report"><p id="cv-progress">Getting ready\u2026</p></div>`);
      lockWhileSaving(state, true);
      let prepared;
      try {
        const storage = new KoaliStorage(state);
        storage.dirHandle = root;
        prepared = await prepareConversion(root, { storage, user, onProgress: (s) => { const p = m1.querySelector('#cv-progress'); if (p) p.textContent = s; } });
      } catch (e) {
        close(state);
        finish(false);
        alert(e instanceof ConversionStopped ? e.message : `Koali couldn\u2019t read this project. ${e.message || e}`);
        return;
      }
      lockWhileSaving(state, false);

      const s = prepared.summary;
      const points = [];
      points.push(passagesPoint(s));
      if (s.check) points.push(`${plural(s.check, 'passage appears', 'passages appear')} more than once in ${s.check === 1 ? 'its document' : 'their documents'}, so Koali will use the closest match. ${s.check === 1 ? 'It\u2019s' : 'They\u2019re'} listed under <strong>Needs checking</strong> in Explorer.`);
      if (s.unplaced) points.push(`${plural(s.unplaced, 'passage', 'passages')} couldn\u2019t be found in ${s.unplaced === 1 ? 'its document' : 'their documents'}. ${s.unplaced === 1 ? 'It\u2019s' : 'They\u2019re'} kept, listed under <strong>Needs checking</strong>.`);
      const WHY = {
        missing: 'its file is missing from the project folder',
        replaced: 'the file in the project folder has been replaced by a different one with the same name',
        corrupt: 'its file seems to be damaged',
        unsupported: 'Koali can\u2019t read this type of file',
      };
      for (const d of s.missingDocs) {
        points.push(`\u201C${escapeHtml(d.title)}\u201D will have no text, because ${WHY[d.problem] || 'its file couldn\u2019t be read'}. Its coded passages are kept, listed under <strong>Needs checking</strong>. If you put the file back later, open the document to rebuild its text.`);
      }
      if (s.missingNotes?.length) points.push(`${plural(s.missingNotes.length, 'note is', 'notes are')} listed in the project but ${s.missingNotes.length === 1 ? 'its file is' : 'their files are'} missing, so ${s.missingNotes.length === 1 ? 'it' : 'they'} can\u2019t be kept: ${s.missingNotes.slice(0, 5).map(t => `\u201C${escapeHtml(t)}\u201D`).join(', ')}${s.missingNotes.length > 5 ? '\u2026' : ''}.`);

      const m2 = show(state, `
        <div class="modal-header"><h2>Update \u201C${escapeHtml(s.projectName)}\u201D</h2></div>
        <div class="modal-body refi-report">
          <p>This project was saved by an older version of Koali. It needs updating so people can work on it together. A copy of the old files is kept in the project folder.</p>
          ${list(points)}
          <p><strong>Ask anyone else who has this project open to close it first.</strong></p>
          <p class="refi-report-footnote" id="cv-progress"></p>
        </div>
        <div class="modal-footer"><button class="btn" id="cv-notnow">Not now</button><button class="btn btn-primary" id="cv-go">Update project</button></div>`);
      state.set('ui.modalLocked', true, { trackDirty: false }); // answer with a button, not a click outside
      m2.querySelector('#cv-notnow').addEventListener('click', () => { close(state); finish(false); });
      m2.querySelector('#cv-go').addEventListener('click', async () => {
        const go = m2.querySelector('#cv-go');
        go.disabled = true;
        m2.querySelector('#cv-notnow').disabled = true;
        lockWhileSaving(state, true);
        try {
          const done = await commitConversion(root, prepared, {
            device: deviceId(), user,
            onProgress: (t) => { const p = m2.querySelector('#cv-progress'); if (p) p.textContent = t; },
          });
          lockWhileSaving(state, false);
          close(state);
          resolve({ updated: true, summary: s, backup: done.backup, late: done.late || 0 });
        } catch (e) {
          lockWhileSaving(state, false);
          close(state);
          finish(false);
          alert(e instanceof ConversionStopped ? e.message : `Koali couldn\u2019t finish updating this project, so it was left as it was. ${e.message || e}`);
        }
      });
    })();
  });
}

/** Whether the highlights will still be on the same words after the update. Passages Koali has to
 *  guess (text that appears more than once) or can't find are explained by the points after this one. */
export function passagesPoint(s) {
  const exact = s.placed - (s.check || 0);
  if (!s.passages) return 'There are no coded passages yet.';
  if (exact === s.passages) {
    return s.passages === 1
      ? 'Your coded passage will stay highlighted on the same words as before.'
      : `All ${s.passages} coded passages will stay highlighted on the same words as before.`;
  }
  if (exact === 0) {
    return s.passages === 1
      ? 'Your coded passage needs a check after the update:'
      : `All ${s.passages} coded passages need a check after the update:`;
  }
  const rest = s.passages - exact;
  return `${exact} of ${plural(s.passages, 'coded passage', 'coded passages')} will stay highlighted on the same words as before. ${rest === 1 ? 'The other one needs' : `The other ${rest} need`} a check:`;
}

/** After opening a just-updated project: what happened, in a few lines. */
export function showConversionReport(state, { summary: s, backup, late = 0 }) {
  const points = [];
  points.push(`${plural(s.documents, 'document', 'documents')}, ${plural(s.codes, 'code', 'codes')}, ${plural(s.passages, 'coded passage', 'coded passages')} and ${plural(s.notes, 'note', 'notes')}.`);
  if (s.check || s.unplaced) points.push(`${plural(s.check + s.unplaced, 'passage needs', 'passages need')} checking: see <strong>Needs checking</strong> in Explorer.`);
  points.push(`The old files are kept in <code>${escapeHtml(backup)}</code> inside the project folder.`);
  if (late) points.push(`${plural(late, 'old file was', 'old files were')} saved again while the project was being updated (an older Koali still open somewhere). ${late === 1 ? 'It\u2019s' : 'They\u2019re'} kept in a \u201C-late\u201D backup in the legacy-backup folder, but ${late === 1 ? 'its changes weren\u2019t' : 'their changes weren\u2019t'} added to the project.`);
  const m = show(state, `
    <div class="modal-header"><h2>Project updated</h2><button class="modal-close" id="cv-x">&times;</button></div>
    <div class="modal-body refi-report">${list(points)}<p>Teammates can now open it at the same time; everyone sees each other\u2019s changes as their cloud storage syncs.</p></div>
    <div class="modal-footer"><button class="btn btn-primary" id="cv-ok">Done</button></div>`);
  m.querySelector('#cv-x').addEventListener('click', () => close(state));
  m.querySelector('#cv-ok').addEventListener('click', () => close(state));
}
