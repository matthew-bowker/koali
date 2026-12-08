/**
 * Coders in this project (in Settings): names everyone sees, joining two
 * identities of one person, the lead, and independent coding. Plus the
 * "Which of these is you?" question on a browser new to a project.
 */
import { active } from '../project/active.js';
import { coderName } from '../utils/coders.js';
import { escapeHtml } from '../utils/html-safety.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function renderCodersPanel(state, slot) {
  const s = active.session;
  if (!slot || !s) return;
  const project = state.get('project') || {};
  const coders = state.get('coders') || [];
  const me = s.view.canon(s.engine.user);
  const lead = s.view.canon(project.lead);
  const isLead = me === lead;
  slot.innerHTML = `
    <h3 style="margin-bottom:6px;">Coders in this project</h3>
    <p style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">Everyone sees these names. If one person shows up twice (for example after using another computer), set \u201CSame person as\u201D.</p>
    <div class="coders-list">
      ${coders.map(c => `
        <div class="coder-row" data-id="${escapeHtml(c.id)}">
          <input type="text" class="coder-name" value="${escapeHtml(c.name || '')}" placeholder="${escapeHtml(coderName(state, c.id))}" />
          <span class="coder-meta">${c.id === me ? 'you \u00B7 ' : ''}${c.id === lead ? 'lead \u00B7 ' : ''}${plural(c.segments, 'coded passage', 'coded passages')}</span>
          ${c.id !== me ? `<select class="coder-same"><option value="">Same person as\u2026</option>${coders.filter(o => o.id !== c.id).map(o => `<option value="${escapeHtml(o.id)}">${escapeHtml(coderName(state, o.id))}</option>`).join('')}</select>` : ''}
          ${c.aliases?.length ? `<div class="coder-aliases">Joined with: ${c.aliases.map(a => `<span class="coder-alias">${escapeHtml(coderName(state, a))} <button class="btn-link coder-separate" data-alias="${escapeHtml(a)}" title="Show this coder separately again">Separate</button></span>`).join(', ')}</div>` : ''}
        </div>`).join('')}
    </div>
    <p class="coders-me"><button class="btn btn-small" id="coders-change-me">Change who I am in this project</button></p>
    <div class="coders-lead">
      <p><strong>Lead:</strong> ${escapeHtml(lead ? coderName(state, lead) : 'nobody yet')}${isLead ? ' (you)' : ''}. The lead turns independent coding on and off.</p>
      ${isLead ? '' : '<button class="btn btn-small" id="coders-take-lead">Make me the lead</button>'}
    </div>
    <label class="coders-independent ${isLead ? '' : 'disabled'}">
      <input type="checkbox" id="coders-independent" ${project.independentCoding ? 'checked' : ''} ${isLead ? '' : 'disabled'} />
      <span><strong>Independent coding.</strong> While it\u2019s on, each coder sees only their own coded passages, so you can compare coders fairly in the IRR tab; only the lead sees everyone\u2019s. It works by agreement: the files are in a shared folder, so anyone could look at them.</span>
    </label>`;
  slot.querySelectorAll('.coder-row').forEach(row => {
    const id = row.dataset.id;
    const input = row.querySelector('.coder-name');
    input.addEventListener('change', () => s.ops.setUserName(id, input.value.trim()));
    row.querySelector('.coder-same')?.addEventListener('change', (e) => {
      const other = e.target.value;
      if (!other) return;
      if (confirm(`Treat \u201C${coderName(state, id)}\u201D and \u201C${coderName(state, other)}\u201D as the same person? Their coded passages will be shown under one name.`)) s.ops.setSameAs(id, other);
      renderCodersPanel(state, slot);
    });
  });
  slot.querySelectorAll('.coder-separate').forEach(b => b.addEventListener('click', () => {
    s.ops.setSameAs(b.dataset.alias, null);
    renderCodersPanel(state, slot);
  }));
  slot.querySelector('#coders-change-me')?.addEventListener('click', async () => {
    const others = coders.filter(c => c.id !== me);
    const globalId = state.get('user')?.id;
    const chosen = await pickIdentity(state, others, state.get('user'), {
      title: 'Who are you in this project?',
      intro: 'Pick the coder you are. New coding is saved under that name from now on; what you\u2019ve already coded stays as it is (use \u201CSame person as\u201D to join two coders).',
      newLabel: me === s.view.canon(globalId) ? 'Keep being me' : 'Me, as myself on this browser',
      cancellable: true,
    });
    if (chosen === undefined) { renderCodersPanel(state, slot); return; } // cancelled
    s.setIdentity(chosen || globalId || s.engine.user);
    renderCodersPanel(state, slot);
  });
  slot.querySelector('#coders-take-lead')?.addEventListener('click', () => {
    if (!confirm('Become the lead of this project? Everyone will see that you took over, and you\u2019ll control independent coding.')) return;
    s.ops.takeLead();
    renderCodersPanel(state, slot);
  });
  slot.querySelector('#coders-independent')?.addEventListener('change', (e) => {
    s.ops.setIndependentCoding(e.target.checked);
    renderCodersPanel(state, slot);
  });
}

/**
 * First time this browser opens a project that already has coders: which one
 * are you? Resolves to a coder id, or null for "I'm new to this project"
 * (or undefined if `cancellable` and cancelled). It can't be clicked away.
 */
export function pickIdentity(state, coders, user, { title, intro, newLabel, cancellable = false } = {}) {
  return new Promise((resolve) => {
    const modal = document.getElementById('modal-content');
    const label = (c) => c.name ? escapeHtml(c.name) : `${escapeHtml(coderName(state, c.id))} \u00B7 ${plural(c.segments, 'coded passage', 'coded passages')}`;
    const newText = newLabel ? escapeHtml(newLabel) : `I\u2019m new to this project${user?.displayName ? ` (as ${escapeHtml(user.displayName)})` : ''}`;
    modal.innerHTML = `
      <div class="modal-header"><h2>${escapeHtml(title || 'Which of these is you?')}</h2></div>
      <div class="modal-body refi-report">
        <p>${intro ? escapeHtml(intro) : 'This is the first time you\u2019ve opened this project on this browser. If you\u2019ve worked on it before (on another computer, or in another browser), pick yourself so your coding stays under one name.'}</p>
        <div class="identity-list">
          ${coders.map((c, i) => `<label class="identity-option"><input type="radio" name="identity" value="${i}" /> ${label(c)}</label>`).join('')}
          <label class="identity-option"><input type="radio" name="identity" value="new" checked /> ${newText}</label>
        </div>
      </div>
      <div class="modal-footer">${cancellable ? '<button class="btn" id="identity-cancel">Cancel</button>' : ''}<button class="btn btn-primary" id="identity-ok">Continue</button></div>`;
    state.set('ui.modalLocked', true, { trackDirty: false });
    state.set('ui.modal', 'identity', { trackDirty: false });
    const done = (value) => {
      state.set('ui.modalLocked', false, { trackDirty: false });
      state.set('ui.modal', null, { trackDirty: false });
      resolve(value);
    };
    modal.querySelector('#identity-cancel')?.addEventListener('click', () => done(undefined));
    modal.querySelector('#identity-ok').addEventListener('click', () => {
      const v = modal.querySelector('input[name="identity"]:checked')?.value;
      done(v && v !== 'new' ? coders[Number(v)].id : null);
    });
  });
}
