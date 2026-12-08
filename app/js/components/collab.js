/**
 * Working together, in the toolbar:
 *  - who else has the project open right now;
 *  - "Show coding from": everyone, you, or one coder (locked to you while
 *    independent coding is on and you're not the lead);
 *  - Recent changes: versions that lost to a teammate's edit made at the same
 *    time (with "Use this version"), and things deleted lately (with "Restore").
 */
import { active } from '../project/active.js';
import { coderName } from '../utils/coders.js';
import { escapeHtml, htmlToPlainText } from '../utils/html-safety.js';

export function initCollab(state) {
  const presenceEl = document.getElementById('presence');
  const filterEl = document.getElementById('coder-filter');
  const changesBtn = document.getElementById('btn-changes');

  // ── Who's here ──
  function renderPresence() {
    const sync = state.get('ui.sync');
    const here = (sync?.here || []).filter(h => h.userId);
    const byUser = new Map();
    for (const h of here) byUser.set(h.userId, h);
    const me = active.session?.engine.user;
    presenceEl.innerHTML = [...byUser.values()].map(h => {
      const name = coderName(state, h.userId);
      const self = h.userId === me;
      const initials = name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
      return `<span class="presence-chip" title="${escapeHtml(self ? 'You, on another computer' : `${name} has this project open`)}">${escapeHtml(initials)}</span>`;
    }).join('');
  }
  state.subscribe('ui.sync', renderPresence);
  state.subscribe('project', renderPresence);

  // ── Show coding from ──
  function renderFilter() {
    const project = state.get('project') || {};
    const coders = state.get('coders') || [];
    const locked = !!project.independentForMe;
    const value = locked ? 'me' : state.get('ui.coderFilter') || 'all';
    const me = active.session?.engine.user;
    filterEl.innerHTML = `
      <option value="all">Coding from everyone</option>
      <option value="me">Only my coding</option>
      ${coders.filter(c => c.id !== me).map(c => `<option value="${escapeHtml(c.id)}">Only ${escapeHtml(coderName(state, c.id))}</option>`).join('')}`;
    filterEl.value = [...filterEl.options].some(o => o.value === value) ? value : 'all';
    filterEl.disabled = locked;
    filterEl.title = locked ? 'Independent coding is on: you see only your own coding until the lead turns it off.' : 'Whose coded passages to show';
    filterEl.classList.toggle('hidden', !locked && coders.length < 2);
  }
  filterEl.addEventListener('change', () => {
    state.set('ui.coderFilter', filterEl.value, { trackDirty: false });
    active.session?.refresh();
  });
  state.subscribe('coders', renderFilter);
  state.subscribe('project', renderFilter);

  // ── Recent changes ──
  const show = (v) => {
    if (v == null) return '<em>(empty)</em>';
    const t = typeof v === 'string' && /<[a-z][\s\S]*>/i.test(v) ? htmlToPlainText(v) : String(v);
    return escapeHtml(t.length > 400 ? `${t.slice(0, 400)}\u2026` : t);
  };
  function counts() {
    const s = active.session;
    if (!s) return 0;
    const me = s.view.canon(s.engine.user);
    return s.otherVersions().filter(o => o.current.u === me || o.others.some(x => x.u === me)).length;
  }
  function renderBadge() {
    const n = counts();
    changesBtn.dataset.count = n ? String(n) : '';
    changesBtn.title = n ? `Recent changes: ${n} edit${n === 1 ? '' : 's'} made at the same time as a teammate\u2019s` : 'Recent changes';
  }
  state.subscribe('codebook', renderBadge);
  state.subscribe('notes', renderBadge);
  state.subscribe('sources', renderBadge);

  function openChanges() {
    const s = active.session;
    if (!s) return;
    const versions = s.otherVersions();
    const deleted = s.recentlyDeleted();
    const notes = state.get('ui.historyNotes') || [];
    const name = (u) => escapeHtml(coderName(state, u));
    const modal = document.getElementById('modal-content');
    modal.innerHTML = `
      <div class="modal-header"><h2>Recent changes</h2><button class="modal-close" id="rc-close">&times;</button></div>
      <div class="modal-body refi-report">
        ${versions.length ? `<h4>Edited at the same time</h4>
          <p>When two people change the same thing before seeing each other\u2019s change, the later one is kept. The other version is here if you want it back.</p>
          ${versions.map((o, i) => `
            <div class="rc-item">
              <div><strong>${escapeHtml(o.label)}</strong> (${escapeHtml(o.field)})</div>
              <div class="rc-version"><span class="rc-who">Now, by ${name(o.current.u)}:</span> ${show(o.current.v)}</div>
              ${o.others.map((x, j) => `<div class="rc-version"><span class="rc-who">${name(x.u)}\u2019s version:</span> ${show(x.v)} <button class="btn btn-small rc-use" data-i="${i}" data-j="${j}">Use this version</button></div>`).join('')}
            </div>`).join('')}` : ''}
        ${deleted.length ? `<h4>Deleted in the last 30 days</h4>
          ${deleted.map((d, i) => `<div class="rc-item">${escapeHtml(d.label)} <span class="rc-who">deleted by ${name(d.by)}, ${escapeHtml(new Date(d.at).toLocaleString())}</span> <button class="btn btn-small rc-restore" data-i="${i}">Restore</button></div>`).join('')}` : ''}
        ${notes.length ? `<h4>Not undone</h4><ul class="refi-report-notes">${notes.map(n => `<li>${escapeHtml(n)}</li>`).join('')}</ul>` : ''}
        ${!versions.length && !deleted.length && !notes.length ? '<p>Nothing to show: no edits made at the same time as a teammate\u2019s, and nothing deleted lately.</p>' : ''}
      </div>
      <div class="modal-footer"><button class="btn btn-primary" id="rc-done">Done</button></div>`;
    state.set('ui.modal', 'recent-changes', { trackDirty: false });
    const close = () => state.set('ui.modal', null, { trackDirty: false });
    modal.querySelector('#rc-close').addEventListener('click', close);
    modal.querySelector('#rc-done').addEventListener('click', close);
    modal.querySelectorAll('.rc-use').forEach(b => b.addEventListener('click', () => {
      const o = versions[Number(b.dataset.i)];
      s.ops.useVersion(o.key, o.field, o.others[Number(b.dataset.j)].v);
      openChanges();
    }));
    modal.querySelectorAll('.rc-restore').forEach(b => b.addEventListener('click', () => {
      const d = deleted[Number(b.dataset.i)];
      s.ops.useVersion(d.key, 'deleted', false);
      openChanges();
    }));
  }
  changesBtn.addEventListener('click', openChanges);

  // The project may already be open when this starts: draw once now.
  renderPresence();
  renderFilter();
  renderBadge();
}
