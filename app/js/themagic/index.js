/**
 * Themagic: build themes on a map where codes hang on strings.
 *
 * This file wires the pieces together: the model and layout (pure), motion
 * (springs), the DOM (render.js), pointer and keyboard gestures, the dock, the
 * inspector and menus. Every change goes through one `ops.editMap` call per
 * gesture (one undo step), after teammates' waiting changes are brought in, so
 * a drop is always decided on the latest data.
 */
import { buildModel, familyOf, pathName } from './model.js';
import { layout, settle, storedPos, restOutside, bounds, clearSpot } from './placement.js';
import { codeDrop, themeDrop, restLength, branchBreak, themeUnder, bubbleUnder, RULES } from './rules.js';
import { createSprings, createLoop, sag, stringPath } from './motion.js';
import { toWorld, toScreen, zoomAt, panBy, fit, wheel, centreOn, lerpCamera } from './camera.js';
import { createRenderer } from './render.js';
import { attachGestures } from './gestures.js';
import * as fx from './fx.js';
import { createDock } from './dock.js';
import { createInspector } from './inspector.js';
import { openMenu, pickTheme } from './menus.js';
import { rectEdgeToward, rectPush, dist, bubbleRadius, chipWidth, CHIP_H } from './geometry.js';
import { exportMapImage } from './export-image.js';
import { active } from '../project/active.js';
import { storeGet, storeSet } from '../sync/identity.js';
import { nextThemeColor } from '../models/theme.js';
import { uuid } from '../utils/uuid.js';
import { safeColor, escapeHtml } from '../utils/html-safety.js';
import { openPassage } from '../utils/navigate.js';

const q = (s) => `“${s}”`;

const SKELETON = `
<div class="tm-root">
  <aside class="tm-dock" aria-label="Codes"></aside>
  <div class="tm-stage" tabindex="0" role="application" aria-roledescription="thematic map"
       aria-label="Themagic map. Arrow keys move between themes and codes; Space picks one up, Enter puts it down; A adds a code to a theme.">
    <div class="tm-world">
      <svg class="tm-ink" aria-hidden="true" width="1" height="1">
        <g class="tm-branches"></g><g class="tm-strings"></g><g class="tm-hits"></g>
        <g class="tm-preview"><path class="tm-ghost-string"></path></g>
        <g class="tm-fx"></g>
      </svg>
      <div class="tm-layer"></div>
    </div>
    <div class="tm-toolbar tm-ui" role="toolbar" aria-label="Map">
      <button type="button" data-act="new-theme" title="Make a new theme (or double-click the map)">+ Theme</button>
      <span class="tm-tb-sep"></span>
      <button type="button" data-act="zoom-out" title="Zoom out" aria-label="Zoom out">−</button>
      <button type="button" data-act="fit" class="tm-zoom" title="Fit the whole map">100%</button>
      <button type="button" data-act="zoom-in" title="Zoom in" aria-label="Zoom in">+</button>
      <span class="tm-tb-sep"></span>
      <button type="button" data-act="arrange" title="Lay the map out tidily (you can undo it)">Arrange</button>
      <button type="button" data-act="image" title="Save the map as an image">Image</button>
      <button type="button" data-act="help" title="How Themagic works" aria-label="How Themagic works">?</button>
      <span class="tm-lock hidden" title="This tab can’t change the project">Read-only</span>
    </div>
    <div class="tm-label tm-ui hidden" aria-hidden="true"></div>
    <div class="tm-empty hidden"><div><strong>Your thematic map</strong><p>Drag a code from the left onto the map to begin, or double-click anywhere to start a theme.</p></div></div>
    <div class="tm-hint tm-ui hidden" role="note">
      <strong>Codes on strings</strong>
      <ul>
        <li>Drag codes from the left onto the map.</li>
        <li>Drop a code on a theme to <b>tie it on</b> (it keeps its other themes); right-click a string to <b>untie</b> it.</li>
        <li>Drop one loose code on another to <b>start a theme</b>.</li>
        <li>Rest a theme inside another to make it a <b>subtheme</b>.</li>
        <li>Right-click anything for more; every change can be undone.</li>
      </ul>
      <button type="button" class="btn btn-small btn-primary tm-hint-ok">Got it</button>
    </div>
    <div class="tm-toasts tm-ui"></div>
    <div class="tm-live sr-only" aria-live="polite"></div>
  </div>
  <aside class="tm-inspector tm-ui hidden" aria-label="Details"></aside>
</div>`;

export function initThemagic(state) {
  const host = document.getElementById('themagic');
  if (!host) return null;
  host.innerHTML = SKELETON;
  const root = host.querySelector('.tm-root');
  const stage = root.querySelector('.tm-stage');
  const world = root.querySelector('.tm-world');
  const ink = root.querySelector('.tm-ink');
  const layer = root.querySelector('.tm-layer');
  const fxLayer = ink.querySelector('.tm-fx');
  const ghost = ink.querySelector('.tm-ghost-string');
  const labelEl = root.querySelector('.tm-label');
  const toasts = root.querySelector('.tm-toasts');
  const live = root.querySelector('.tm-live');
  const hintEl = root.querySelector('.tm-hint');
  const emptyEl = root.querySelector('.tm-empty');
  const lockEl = root.querySelector('.tm-lock');
  const dockEl = root.querySelector('.tm-dock');

  // ── Reduced motion: a class (so CSS and tests can see it) ──
  const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const syncReduced = () => root.classList.toggle('tm-reduced', !!mq?.matches || window.__koaliReducedMotion === true);
  syncReduced();
  mq?.addEventListener?.('change', syncReduced);
  const reduced = () => root.classList.contains('tm-reduced');

  const session = () => active.session;
  const readOnly = () => !!session()?.readOnly;
  const hold = () => session()?.hold?.() || (() => {});

  const renderer = createRenderer({ layer, ink });
  const springs = createSprings({ reduced });
  const loop = createLoop(frame);

  let model = null, lay = null;
  let cam = { x: 0, y: 0, k: 1 };
  let camVel = null, flight = null;
  let projectId = null, firstPaint = true;
  let drag = null;           // the gesture in progress
  let lastDrop = 0;
  let hoverKey = null, focusLock = null;
  const plucks = new Map();  // string id → { amp, t0 }
  const pins = new Map();    // key → world position to hold until the next rebuild (a drop being saved)
  const spawn = new Map();   // key → where a new item should appear from
  let pending = null;        // a new theme being named
  let dockDragging = false;  // a code being dragged in from the dock
  let queued = false;

  const visible = () => state.get('ui.activeTab') === 'themagic' && document.getElementById('tab-themagic')?.classList.contains('active');
  const disp = (key) => springs.get(key) || null;
  const themesDisplay = () => model.themes.map(t => ({ id: t.id, r: t.r, codeIds: t.codeIds, p: disp(`t:${t.id}`) || lay.themes.get(t.id) })).filter(t => t.p);
  const nameOf = (id) => model?.themeById.get(id)?.name || 'Theme';
  // Far out, chips are drawn as 18px dots: strings end at the dot.
  const far = () => cam.k < 0.55;
  const chipW = (c) => (far() ? Math.min(18, c.w) : c.w);
  const chipH = (c) => (far() ? Math.min(18, c.h) : c.h);
  const say = (text) => fx.announce(live, text);

  // ── Data → map ──
  function schedule() {
    if (!visible()) return;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; rebuild(); });
  }

  function rebuild() {
    if (!visible() || !session()) return;
    const pid = state.get('project.projectId') || null;
    if (pid !== projectId) resetForProject(pid);
    model = buildModel({
      codes: state.get('codebook.codes') || [],
      themes: state.get('themes.themes') || [],
      themeMap: state.get('themeMap'),
      codings: state.get('codings') || {},
    });
    lay = layout(model);
    pins.clear();
    // If the item with keyboard focus is about to go (taken off the map, deleted, removed by a teammate), note where it was.
    const focusGone = layer.contains(document.activeElement) ? document.activeElement.closest('.tm-node')?.dataset.key || null : null;
    const focusAt = focusGone ? disp(focusGone) : null;
    const { added, removed } = renderer.sync(model);
    const now = performance.now();
    for (const id of added.themes) {
      const key = `t:${id}`;
      const p = spawn.get(key) || lay.themes.get(id);
      springs.place(key, p.x, p.y);
      renderer.move(key, p.x, p.y);
      if (!firstPaint) fx.pop(renderer.inner(key), reduced(), true);
    }
    for (const id of added.codes) {
      const key = `c:${id}`;
      const p = spawn.get(key) || lay.codes.get(id);
      springs.place(key, p.x, p.y);
      renderer.move(key, p.x, p.y);
      if (!firstPaint) fx.pop(renderer.inner(key), reduced());
    }
    spawn.clear();
    for (const r of [...removed.themes, ...removed.codes]) {
      springs.remove(`${removed.themes.includes(r) ? 't' : 'c'}:${r.id}`);
      r.el.inert = true; // fading out: no focus, no keys
      fx.vanish(r.el, reduced());
    }
    if (focusGone && !renderer.nodes.has(focusGone)) {
      // Keyboard users keep their place: the nearest item left takes focus (or the map itself).
      let best = null, bestD = Infinity;
      if (focusAt) for (const [k] of renderer.nodes) { const it = springs.get(k); const d = it ? dist(it, focusAt) : Infinity; if (d < bestD) { bestD = d; best = k; } }
      (best && renderer.inner(best) || stage).focus({ preventScroll: true });
    }
    for (const s of removed.strings) s.el.remove();
    for (const b of removed.branches) b.el.remove();
    if (!firstPaint) {
      for (const id of added.strings) { plucks.set(id, { amp: 16, t0: now }); fx.drawOn(renderer.strings.get(id), reduced()); }
      for (const id of added.branches) fx.drawOn(renderer.branches.get(id), reduced());
    }
    if (firstPaint) {
      firstPaint = false;
      const saved = loadCamera();
      if (saved) cam = saved;
      else fitAll(false);
      applyCamera();
      computeTargets();
      for (const key of springs.keys()) springs.settle(key);
      for (const [key] of renderer.nodes) { const it = springs.get(key); if (it) renderer.move(key, it.x, it.y); }
      drawStrings(now);
      fx.bloom(renderer, model, lay, reduced());
      maybeHint();
    }
    dock.update(model);
    inspector.update(model);
    emptyEl.classList.toggle('hidden', model.themes.length > 0 || model.codes.some(c => c.onMap));
    updateReadOnly();
    applyFocus();
    if (drag) {
      // A teammate (or an undo) changed things mid-drag: drop a gesture whose item is gone, else re-check what a drop would do.
      const gone = drag.kind === 'code' ? !model.codeById.get(drag.id)?.onMap : !model.themeById.has(drag.id);
      if (gone) { cancelDrag(); fx.toast(toasts, 'What you were moving was just removed.'); }
      else preview(performance.now());
    }
    loop.wake();
  }

  function resetForProject(pid) {
    if (drag) cancelDrag();
    renderer.clear();
    springs.clear();
    plucks.clear(); pins.clear(); spawn.clear();
    inspector.close();
    pending?.cancel?.();
    focusLock = null; hoverKey = null;
    projectId = pid;
    firstPaint = true;
  }

  // ── Where everything should be this frame ──
  function computeTargets() {
    for (const t of model.themesByDepth) {
      const key = `t:${t.id}`;
      if (drag?.kind === 'theme' && drag.id === t.id) continue;
      if (pins.has(key)) { const p = pins.get(key); springs.target(key, p.x, p.y); continue; }
      let p = lay.themes.get(t.id);
      if (!p) continue;
      if (t.parentId) {
        // A subtheme follows where its parent is shown (so it swings when the parent moves).
        const pd = disp(`t:${t.parentId}`), pl = lay.themes.get(t.parentId);
        if (pd && pl) p = { x: pd.x + p.x - pl.x, y: pd.y + p.y - pl.y };
      }
      springs.target(key, p.x, p.y);
    }
    const dragged = drag?.kind === 'code' ? drag.id : null;
    const dragRect = dragged ? { p: disp(`c:${dragged}`), c: model.codeById.get(dragged) } : null;
    for (const c of model.codes) {
      if (!c.onMap || c.id === dragged) continue;
      const key = `c:${c.id}`;
      if (pins.has(key)) { const p = pins.get(key); springs.target(key, p.x, p.y); continue; }
      let p = lay.codes.get(c.id);
      if (!p) continue;
      if (c.themeIds.length) {
        // Follow the themes as they're shown: the lag is the swing on the string.
        let dx = 0, dy = 0, n = 0;
        for (const tid of c.themeIds) {
          const td = disp(`t:${tid}`), tl = lay.themes.get(tid);
          if (td && tl) { dx += td.x - tl.x; dy += td.y - tl.y; n++; }
        }
        if (n) p = { x: p.x + dx / n, y: p.y + dy / n };
      }
      // Make room for a chip being dragged over.
      if (dragRect?.p && drag.partnerCand !== c.id) {
        const v = rectPush(dragRect.p, dragRect.c.w, dragRect.c.h, p, c.w, c.h, 10);
        if (v) p = { x: p.x + v.x, y: p.y + v.y };
      }
      springs.target(key, p.x, p.y);
    }
  }

  function frame(dt, now) {
    if (!model || !visible()) return false;
    let camMoving = false;
    if (flight) {
      const t = Math.min(1, (now - flight.t0) / flight.ms);
      const e = 1 - Math.pow(1 - t, 3);
      cam = lerpCamera(flight.from, flight.to, e);
      if (t >= 1) flight = null;
      applyCamera();
      camMoving = true;
    } else if (camVel) {
      cam = panBy(cam, camVel.x, camVel.y);
      camVel = { x: camVel.x * 0.9, y: camVel.y * 0.9 };
      if (Math.abs(camVel.x) + Math.abs(camVel.y) < 0.3) camVel = null;
      applyCamera();
      camMoving = true;
    }
    if (drag?.edge) { const e = drag.edge; cam = panBy(cam, e.x, e.y); applyCamera(); dragMoveAt(drag.screen); camMoving = true; }
    if (drag && !drag.keyboard) updateDwell(now);
    computeTargets();
    const moved = springs.step(dt);
    for (const key of moved) { const it = springs.get(key); renderer.move(key, it.x, it.y); }
    let plucking = false;
    for (const [id, p] of plucks) { if (now - p.t0 > 900) plucks.delete(id); else plucking = true; }
    if (moved.length || plucking || drag || camMoving) drawStrings(now);
    // A keyboard pick-up only needs frames while something moves; a pointer drag needs them for resting (dwell).
    return springs.busy() || plucking || camMoving || (!!drag && !drag.keyboard);
  }

  function drawStrings(now) {
    for (const s of model.strings) {
      const path = renderer.strings.get(s.id);
      const t = model.themeById.get(s.themeId), c = model.codeById.get(s.codeId);
      const tp = disp(`t:${s.themeId}`), cp = disp(`c:${s.codeId}`);
      if (!path || !tp || !cp) continue;
      const d = dist(tp, cp) || 1;
      const a = { x: tp.x + (cp.x - tp.x) / d * t.r, y: tp.y + (cp.y - tp.y) / d * t.r };
      const b = rectEdgeToward(cp, chipW(c), chipH(c), tp);
      const L = dist(a, b), rest = restLength(t);
      const shape = stringPath(a, b, sag(rest, L, plucks.get(s.id), now));
      path.setAttribute('d', shape);
      renderer.hits.get(s.id)?.setAttribute('d', shape);
      path.style.strokeWidth = String(Math.max(0.8, Math.min(2.2, 2.2 * rest / Math.max(L, 1))));
      const snapping = drag?.kind === 'code' && drag.id === s.codeId && drag.result?.untie?.includes(s.themeId);
      path.classList.toggle('tm-breaking', !!snapping);
    }
    for (const b of model.branches) {
      const path = renderer.branches.get(b.id);
      const P = model.themeById.get(b.parentId), C = model.themeById.get(b.childId);
      const pp = disp(`t:${b.parentId}`), cp = disp(`t:${b.childId}`);
      if (!path || !pp || !cp) continue;
      const d = dist(pp, cp) || 1;
      const a = { x: pp.x + (cp.x - pp.x) / d * P.r, y: pp.y + (cp.y - pp.y) / d * P.r };
      const e = { x: cp.x - (cp.x - pp.x) / d * C.r, y: cp.y - (cp.y - pp.y) / d * C.r };
      path.setAttribute('d', stringPath(a, e, 0.5 * sag(RULES.branchRest, dist(a, e))));
      const snapping = drag?.kind === 'theme' && drag.id === b.childId && drag.result?.unnest;
      path.classList.toggle('tm-breaking', !!snapping);
    }
    // The dotted string that reaches out from a theme you're about to drop on.
    const tie = drag?.kind === 'code' ? drag.result?.tie : null;
    const t = tie && model.themeById.get(tie), tp = tie && disp(`t:${tie}`), cp = tie && disp(`c:${drag.id}`), c = tie && model.codeById.get(drag.id);
    if (t && tp && cp && c) {
      const d = dist(tp, cp) || 1;
      const a = { x: tp.x + (cp.x - tp.x) / d * t.r, y: tp.y + (cp.y - tp.y) / d * t.r };
      ghost.setAttribute('d', stringPath(a, rectEdgeToward(cp, chipW(c), chipH(c), tp), 6));
      ghost.style.stroke = safeColor(t.color, '#8B5CF6');
      ghost.style.display = '';
    } else ghost.style.display = 'none';
  }

  // ── Camera ──
  let camSaveTimer = null;
  function applyCamera() {
    world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`;
    stage.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
    stage.style.backgroundSize = `${26 * cam.k}px ${26 * cam.k}px`;
    stage.style.setProperty('--k', String(cam.k));
    stage.classList.toggle('tm-far', cam.k < 0.55);
    root.querySelector('.tm-zoom').textContent = `${Math.round(cam.k * 100)}%`;
    if (pending) pending.place();
    clearTimeout(camSaveTimer);
    camSaveTimer = setTimeout(() => { if (projectId) storeSet(`koali-themagic-cam:${projectId}`, JSON.stringify({ x: Math.round(cam.x), y: Math.round(cam.y), k: +cam.k.toFixed(3) })); }, 400);
  }
  function loadCamera() {
    try {
      const c = JSON.parse(storeGet(`koali-themagic-cam:${projectId}`) || 'null');
      return c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.k) ? c : null;
    } catch { return null; }
  }
  const viewSize = () => ({ w: stage.clientWidth || 800, h: stage.clientHeight || 600 });
  function flyTo(to, ms = 520) {
    if (reduced()) { cam = to; applyCamera(); return; }
    flight = { from: { ...cam }, to, t0: performance.now(), ms };
    camVel = null;
    loop.wake();
  }
  function fitAll(animate = true) {
    const b = model ? bounds(model, lay) : null;
    const { w, h } = viewSize();
    const to = b ? fit(b, w, h, 80) : { x: w / 2, y: h / 2, k: 1 };
    if (animate) flyTo(to); else cam = to;
  }
  const centreWorld = () => { const { w, h } = viewSize(); return toWorld(cam, w / 2, h / 2); };

  // ── Hover and focus: light up a family, dim the rest ──
  function litSet(key) {
    const lit = new Set();
    if (!key || !model) return null;
    if (key.startsWith('t:')) {
      const fam = familyOf(model, key.slice(2));
      for (const id of fam) {
        lit.add(`t:${id}`);
        for (const c of model.themeById.get(id).codeIds) lit.add(`c:${c}`);
      }
      const p = model.themeById.get(key.slice(2))?.parentId;
      if (p) lit.add(`t:${p}`);
    } else {
      const c = model.codeById.get(key.slice(2));
      if (!c || !c.themeIds.length) return null; // a loose code: nothing to light up
      lit.add(key);
      for (const t of c.themeIds) lit.add(`t:${t}`);
    }
    return lit;
  }
  function applyFocus() {
    const key = drag ? null : hoverKey || focusLock;
    const lit = litSet(key);
    stage.classList.toggle('tm-dim', !!lit);
    for (const [k, n] of renderer.nodes) n.el.classList.toggle('tm-lit', !!lit?.has(k));
    for (const s of model?.strings || []) renderer.strings.get(s.id)?.classList.toggle('tm-lit', !!lit && lit.has(`t:${s.themeId}`) && lit.has(`c:${s.codeId}`));
    for (const b of model?.branches || []) renderer.branches.get(b.id)?.classList.toggle('tm-lit', !!lit && lit.has(`t:${b.childId}`) && lit.has(`t:${b.parentId}`));
  }
  // Hover lights up after a moment, so sweeping the mouse across the map doesn't flicker.
  let hoverTimer = null;
  stage.addEventListener('pointerover', (e) => {
    if (drag) return;
    const n = e.target.closest('.tm-node');
    const key = n?.dataset.key || null;
    if (key === hoverKey) return;
    clearTimeout(hoverTimer);
    if (!key) { hoverKey = null; applyFocus(); return; }
    hoverTimer = setTimeout(() => { if (!drag) { hoverKey = key; applyFocus(); } }, 140);
  });
  stage.addEventListener('pointerleave', () => { clearTimeout(hoverTimer); if (hoverKey) { hoverKey = null; applyFocus(); } });
  // A string under the pointer lights up (right-click it to untie).
  let hoverString = null;
  stage.addEventListener('pointerover', (e) => {
    const h = e.target.closest?.('.tm-string-hit');
    const id = h && !drag ? `${h.dataset.theme}|${h.dataset.code}` : null;
    if (id === hoverString) return;
    if (hoverString) renderer.strings.get(hoverString)?.classList.remove('tm-string-hover');
    hoverString = id;
    if (id) renderer.strings.get(id)?.classList.add('tm-string-hover');
  });

  // ── Saving a gesture ──
  /** Fix automatically placed things in place (housekeeping, not an undo step), so they never jump. */
  function freeze(themeIds, skipCodes = new Set()) {
    const affected = new Set(themeIds);
    const ctx = ctxNow();
    const moves = [];
    // Written as `apos`: a place anyone sets (`pos`) always wins over it, whatever the timing.
    for (const t of model.themes) if (lay.auto.themes.has(t.id)) moves.push({ kind: 'theme', id: t.id, auto: true, pos: storedPos('theme', t.id, lay.themes.get(t.id), ctx) });
    for (const c of model.codes) {
      if (!c.onMap || skipCodes.has(c.id) || !lay.auto.codes.has(c.id) || !c.themeIds.some(t => affected.has(t))) continue;
      moves.push({ kind: 'code', id: c.id, auto: true, pos: storedPos('code', c.id, lay.codes.get(c.id), ctx) });
    }
    if (moves.length) session()?.ops.editMap({ moves, label: 'Fix the map layout', noUndo: true });
  }
  /**
   * A chip moved out of the way of a drop: saved as Koali's placement, naming
   * the place it moves (that place's clock), so a teammate who places the chip
   * meanwhile still wins.
   */
  function nudge(id, p, ctx) {
    const pos = storedPos('code', id, p, ctx);
    const r = session()?.engine.store.field(`code:${id}`, 'pos');
    if (r?.h && r.v && typeof r.v === 'object') pos.over = r.h;
    return { kind: 'code', id, auto: true, pos };
  }
  const ctxNow = (themePos = lay.themes) => ({
    themePos,
    parentOf: new Map(model.themes.map(t => [t.id, t.parentId])),
    themesOf: new Map(model.codes.map(c => [c.id, c.themeIds])),
  });

  /** Commit one gesture; say what happened (and offer Undo when the analysis changed). */
  function commit(change, { toastText = null, announceText = null, freezeThemes = [], skipCodes = new Set() } = {}) {
    const s = session();
    if (!s) return null;
    freshen();
    freeze(freezeThemes, skipCodes);
    const r = s.ops.editMap(change);
    if (!r) return null;
    if (r.dropped.length) {
      const gone = r.dropped.some(d => d.reason === 'gone');
      fx.toast(toasts, gone ? 'Some of that couldn’t be done: a teammate has just removed something it used.' : r.dropped.some(d => d.reason === 'loop') ? 'A theme can’t go inside its own subtheme.' : 'Some of that couldn’t be done.');
    }
    if (r.rec && toastText) {
      const rec = r.rec;
      fx.toast(toasts, toastText, { action: 'Undo', onAction: () => undoIfLatest(rec) });
    }
    if (r.rec) say(announceText || toastText || change.label || 'Done');
    return r;
  }
  function undoIfLatest(rec) {
    const h = session()?.history;
    if (!h) return;
    if (h.last !== rec) { fx.toast(toasts, 'Not undone: you’ve changed something else since. Use Ctrl+Z to step back.'); return; }
    const r = h.undo();
    if (r) say(`Undone: ${r.label}`);
  }

  // ── Dragging on the map ──
  function hitOf(el) {
    const tie = el.closest?.('.tm-string-hit');
    if (tie) return { kind: 'string', themeId: tie.dataset.theme, codeId: tie.dataset.code };
    const chip = el.closest?.('.tm-chip');
    if (chip) return { kind: 'chip', id: chip.dataset.codeId };
    const b = el.closest?.('.tm-bubble');
    if (b && b.dataset.themeId) return { kind: 'bubble', id: b.dataset.themeId };
    return { kind: 'empty' };
  }

  function beginDrag(hit, startLocal, mods, keyboard = false) {
    if (readOnly() || !model || pending) return false;
    if (keyboard && (gestures.active || (drag && !drag.keyboard) || dockDragging)) return false; // the mouse has it
    if (drag) cancelDrag();
    const w = keyboard ? null : toWorld(cam, startLocal.x, startLocal.y);
    if (hit.kind === 'chip') {
      const c = model.codeById.get(hit.id);
      const cp = disp(`c:${hit.id}`);
      if (!c || !cp) return false;
      drag = {
        kind: 'code', id: c.id, keyboard, from: { ...cp }, at: { ...cp }, grab: w ? { x: w.x - cp.x, y: w.y - cp.y } : { x: 0, y: 0 },
        pointer: w || { ...cp }, mods: { alt: !!mods?.altKey, shift: !!mods?.shiftKey },
        partner: null, partnerCand: null, partnerSince: 0, result: null, release: hold(), screen: startLocal, lastAt: { ...cp }, tilt: 0,
      };
    } else if (hit.kind === 'bubble') {
      const t = model.themeById.get(hit.id);
      const tp = disp(`t:${hit.id}`);
      if (!t || !tp) return false;
      const parent = t.parentId ? { id: t.parentId, r: model.themeById.get(t.parentId).r, p: disp(`t:${t.parentId}`) } : null;
      drag = {
        kind: 'theme', id: t.id, keyboard, from: { ...tp }, at: { ...tp }, grab: w ? { x: w.x - tp.x, y: w.y - tp.y } : { x: 0, y: 0 },
        pointer: w || { ...tp }, family: new Set(familyOf(model, t.id)), parent,
        branchInReach: parent ? dist(parent.p, tp) - parent.r - t.r <= branchBreak(parent) : false,
        nestCand: null, nestSince: 0, nestOn: null, mods: { alt: !!mods?.altKey, shift: !!mods?.shiftKey }, result: null, release: hold(), screen: startLocal,
      };
    } else return false;
    document.body.classList.add('tm-gesture');
    stage.classList.add('tm-dragging');
    const n = renderer.nodes.get(`${drag.kind === 'code' ? 'c' : 't'}:${drag.id}`);
    n?.el.classList.add('tm-held');
    hoverKey = null; applyFocus();
    hintEl.classList.add('hidden');
    loop.wake();
    return true;
  }

  /** The pointer moved to `local` (map-relative screen point). */
  function dragMoveAt(local, mods) {
    if (!drag) return;
    drag.screen = local;
    if (mods) drag.mods = { alt: !!mods.altKey, shift: !!mods.shiftKey };
    const w = toWorld(cam, local.x, local.y);
    drag.pointer = w;
    drag.at = { x: w.x - drag.grab.x, y: w.y - drag.grab.y };
    preview(performance.now());
  }

  /** Work out (and show) what letting go here would do. */
  function preview(now) {
    const d = drag;
    if (!d) return;
    const key = `${d.kind === 'code' ? 'c' : 't'}:${d.id}`;
    let shown = d.at;
    const overDock = !d.keyboard && d.client && isOverDock(d.client);
    if (d.kind === 'code') {
      const c = model.codeById.get(d.id);
      if (!c) return;
      d.result = codeDrop({ code: c, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), shift: d.mods.shift, partner: d.partner, nameOf });
      if (overDock) d.result = { tie: null, untie: [], snapped: [], newThemeWith: null, outcome: 'dock', label: c.themeIds.length ? 'Right-click it to take it out of its themes first' : 'Take it off the map' };
      // A slight magnetic pull towards the theme it would tie to.
      if (d.result.tie && !reduced()) {
        const tp = disp(`t:${d.result.tie}`);
        if (tp) { const k = Math.min(10, dist(tp, d.at) * 0.06) / (dist(tp, d.at) || 1); shown = { x: d.at.x + (tp.x - d.at.x) * k, y: d.at.y + (tp.y - d.at.y) * k }; }
      }
      // Tilt with speed, like a card in the hand.
      const inner = renderer.inner(key);
      if (inner && !reduced()) {
        const vx = d.at.x - (d.lastAt?.x ?? d.at.x);
        d.tilt = d.tilt * 0.75 + Math.max(-9, Math.min(9, vx * 0.6)) * 0.25;
        inner.style.rotate = `${d.tilt.toFixed(2)}deg`;
      }
      d.lastAt = { ...d.at };
      for (const t of model.themes) renderer.nodes.get(`t:${t.id}`)?.el.classList.toggle('tm-target', t.id === d.result.tie);
      for (const [k, n] of renderer.nodes) n.el.classList.toggle('tm-merge', k === `c:${d.partnerCand}` && !!d.partnerCand);
      for (const [k, n] of renderer.nodes) n.el.classList.toggle('tm-merge-ready', k === `c:${d.partner}` && !!d.partner);
    } else {
      const t = model.themeById.get(d.id);
      if (!t) return;
      const parent = t.parentId ? { id: t.parentId, r: model.themeById.get(t.parentId).r, p: disp(`t:${t.parentId}`) } : null;
      d.result = themeDrop({ theme: t, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), family: d.family, parent, branchInReach: d.branchInReach, nestOn: d.nestOn, alt: d.mods.alt, nameOf });
      for (const x of model.themes) {
        const el = renderer.nodes.get(`t:${x.id}`)?.el;
        el?.classList.toggle('tm-nest', x.id === d.nestCand && !d.family.has(x.id) && !d.nestOn);
        el?.classList.toggle('tm-target', x.id === d.nestOn);
      }
    }
    springs.hold(key, shown.x, shown.y);
    renderer.move(key, shown.x, shown.y);
    const label = d.result?.label || '';
    labelEl.textContent = label;
    labelEl.classList.toggle('hidden', !label);
    labelEl.classList.toggle('tm-label-warn', ['untie', 'refused', 'dock', 'unnest'].includes(d.result?.outcome));
    const sp = d.keyboard ? toScreen(cam, d.at.x, d.at.y) : d.screen;
    labelEl.style.transform = `translate(${Math.round(sp.x + 16)}px, ${Math.round(sp.y + 20)}px)`;
    loop.wake(); // strings, the reaching string and neighbours follow (a keyboard pick-up lets the loop sleep between keys)
  }

  /** Resting on something (a loose chip, a bubble) for a moment changes what a drop does. */
  function updateDwell(now) {
    const d = drag;
    if (d.kind === 'code') {
      const c = model.codeById.get(d.id);
      let cand = null;
      if (c && !c.themeIds.length) {
        for (const o of model.codes) {
          if (o.id === d.id || !o.onMap || o.themeIds.length) continue;
          const p = disp(`c:${o.id}`);
          if (p && Math.abs(p.x - d.pointer.x) <= o.w / 2 + 4 && Math.abs(p.y - d.pointer.y) <= o.h / 2 + 4) { cand = o.id; break; }
        }
      }
      if (cand !== d.partnerCand) { d.partnerCand = cand; d.partnerSince = now; d.partner = null; preview(now); }
      else if (cand && !d.partner && now - d.partnerSince >= RULES.mergeDwellMs) { d.partner = cand; preview(now); }
    } else {
      const under = bubbleUnder(themesDisplay(), d.pointer, new Set([d.id]));
      const cand = under && !d.family.has(under.id) && under.id !== model.themeById.get(d.id)?.parentId ? under.id : null;
      if (cand !== d.nestCand) { d.nestCand = cand; d.nestSince = now; d.nestOn = null; preview(now); }
      else if (cand && !d.nestOn && now - d.nestSince >= RULES.nestDwellMs) { d.nestOn = cand; preview(now); }
    }
  }

  function clearDragLook() {
    document.body.classList.remove('tm-gesture');
    stage.classList.remove('tm-dragging');
    labelEl.classList.add('hidden');
    ghost.style.display = 'none';
    for (const n of renderer.nodes.values()) n.el.classList.remove('tm-held', 'tm-target', 'tm-merge', 'tm-merge-ready', 'tm-nest');
    dockEl.classList.remove('tm-dock-drop');
  }

  function cancelDrag() {
    const d = drag;
    if (!d) return;
    drag = null;
    clearDragLook();
    const inner = renderer.inner(`${d.kind === 'code' ? 'c' : 't'}:${d.id}`);
    if (inner) inner.style.rotate = '';
    d.release?.();
    loop.wake();
  }

  function endDrag() {
    const d = drag;
    if (!d) return;
    drag = null;
    lastDrop = performance.now();
    clearDragLook();
    const inner = renderer.inner(`${d.kind === 'code' ? 'c' : 't'}:${d.id}`);
    if (inner) inner.style.rotate = '';
    try {
      // Decide on the latest data: bring in teammates' waiting changes first.
      const s = session();
      if (s?.waiting) { s.refreshNow(); rebuildNow(); }
      if (d.kind === 'code') dropCode(d);
      else dropTheme(d);
    } finally {
      d.release?.();
      loop.wake();
    }
  }

  function rebuildNow() { queued = false; rebuild(); }
  /** Bring in teammates' waiting changes before working anything out (a held-back view could overwrite them). */
  function freshen() { const s = session(); if (s?.waiting) { s.refreshNow(); rebuildNow(); } }

  /** Where a chip comes to rest: never inside a bubble. */
  function outsideBubbles(p, c, prefer = null) {
    let out = p;
    const order = prefer ? [model.themeById.get(prefer), ...model.themes.filter(t => t.id !== prefer)] : model.themes;
    for (const t of order) {
      if (!t) continue;
      const tp = lay.themes.get(t.id);
      if (!tp) continue;
      if (dist(tp, out) < t.r + Math.min(c.w, c.h) / 2 + 6) out = restOutside(tp, t.r, out, c.w, c.h);
    }
    return out;
  }

  function dropCode(d) {
    const c = model.codeById.get(d.id);
    if (!c) { fx.toast(toasts, 'That code was just removed by a teammate.'); return; }
    if (!d.keyboard && d.client && isOverDock(d.client)) {
      if (c.themeIds.length) { fx.toast(toasts, `${q(c.name)} is in ${c.themeIds.length === 1 ? 'a theme' : `${c.themeIds.length} themes`}. Right-click it to take it out first.`); return; }
      commit({ moves: [{ kind: 'code', id: c.id, pos: null }], label: `Take ${q(c.name)} off the map` }, { announceText: `${c.name} taken off the map` });
      return;
    }
    const r = codeDrop({ code: c, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), shift: d.mods.shift, partner: d.partner, nameOf });
    // The theme it was about to go into has just been removed (a teammate): say so, change nothing.
    const meant = d.result?.tie;
    if (meant && !model.themeById.has(meant)) { fx.toast(toasts, 'That theme was just removed by a teammate, so the code wasn\u2019t added to it.'); return; }
    if (r.outcome === 'new-theme' && r.newThemeWith) { startNewTheme({ codes: [c.id, r.newThemeWith], dropAt: { id: c.id, p: d.at } }); return; }
    const themesAfter = new Set(c.themeIds);
    for (const u of r.untie) themesAfter.delete(u);
    if (r.tie) themesAfter.add(r.tie);
    let final = d.at;
    if (r.tie) final = restOutside(lay.themes.get(r.tie), model.themeById.get(r.tie).r, d.at, c.w, c.h);
    final = outsideBubbles(final, c, r.tie);
    const codes = new Map(lay.codes);
    codes.set(c.id, final);
    const st = settle(model, { themes: lay.themes, codes }, { fixedCodes: new Set([c.id]) });
    const ctx = ctxNow();
    ctx.themesOf.set(c.id, [...themesAfter].sort());
    const moves = [{ kind: 'code', id: c.id, pos: storedPos('code', c.id, final, ctx) }];
    for (const [id, p] of st.codes) moves.push(nudge(id, p, ctx));
    // Snapped strings break visibly now.
    for (const tid of r.untie) {
      const p = renderer.strings.get(`${tid}|${c.id}`);
      if (p) { fx.snap(fxLayer, p.getAttribute('d'), safeColor(model.themeById.get(tid)?.color), reduced()); p.style.opacity = '0'; }
      const cp = disp(`c:${c.id}`);
      if (cp) fx.sparks(fxLayer, cp.x, cp.y, safeColor(model.themeById.get(tid)?.color), reduced(), 5);
    }
    pins.set(`c:${c.id}`, final);
    for (const [id, p] of st.codes) pins.set(`c:${id}`, p);
    const changed = !!r.tie || r.untie.length > 0;
    const label = changed ? r.label : `Move ${q(c.name)}`;
    const res = commit({ ties: r.tie ? [{ themeId: r.tie, codeId: c.id }] : [], unties: r.untie.map(t => ({ themeId: t, codeId: c.id })), moves, label },
      { toastText: changed ? doneText(r, c) : null, freezeThemes: [...c.themeIds, ...(r.tie ? [r.tie] : [])], skipCodes: new Set([c.id, ...st.codes.keys()]) });
    if (res?.rec && r.tie) {
      rebuildNow();
      fx.pop(renderer.inner(`c:${c.id}`), reduced());
      fx.ripple(renderer.inner(`t:${r.tie}`), reduced());
      fx.sparks(fxLayer, final.x, final.y, safeColor(model.themeById.get(r.tie)?.color), reduced());
    }
  }
  const doneText = (r, c) => {
    if (r.outcome === 'move') return `Moved ${q(c.name)} to ${q(nameOf(r.tie))}`;
    if (r.outcome === 'add') return `Added ${q(c.name)} to ${q(nameOf(r.tie))}`;
    return r.label;
  };

  function dropTheme(d) {
    const t = model.themeById.get(d.id);
    if (!t) { fx.toast(toasts, 'That theme was just removed by a teammate.'); return; }
    const parent = t.parentId ? { id: t.parentId, r: model.themeById.get(t.parentId).r, p: disp(`t:${t.parentId}`) } : null;
    const r = themeDrop({ theme: t, from: d.from, at: d.at, pointer: d.pointer, themes: themesDisplay(), family: d.family, parent, branchInReach: d.branchInReach, nestOn: d.nestOn, alt: d.mods.alt, nameOf });
    if (r.outcome === 'refused') { fx.shake(renderer.inner(`t:${t.id}`), reduced()); fx.toast(toasts, r.label); return; }
    let parentAfter = t.parentId;
    if (r.nest) parentAfter = r.nest;
    if (r.unnest) parentAfter = null;
    let final = d.at;
    if (r.nest) {
      const pl = lay.themes.get(r.nest), P = model.themeById.get(r.nest);
      const rr = bubbleRadius(t.name, t.codeIds.length, P.depth + 1);
      let dx = d.at.x - pl.x, dy = d.at.y - pl.y;
      const dd = Math.sqrt(dx * dx + dy * dy);
      if (dd < 1) { dx = 0; dy = 1; } else { dx /= dd; dy /= dd; }
      const gap = P.r + rr + RULES.branchRest;
      final = { x: pl.x + dx * gap, y: pl.y + dy * gap };
    }
    // The whole family moves with it.
    const from = lay.themes.get(t.id);
    const dx = final.x - from.x, dy = final.y - from.y;
    const themes = new Map(lay.themes);
    for (const id of d.family) { const p = lay.themes.get(id); if (p) themes.set(id, { x: p.x + dx, y: p.y + dy }); }
    const codes = new Map(lay.codes);
    for (const c of model.codes) {
      if (!c.onMap || !c.themeIds.length) continue;
      const inFam = c.themeIds.filter(x => d.family.has(x)).length;
      if (!inFam) continue;
      const p = lay.codes.get(c.id);
      const k = inFam / c.themeIds.length; // a code shared with an outside theme moves part of the way
      codes.set(c.id, { x: p.x + dx * k, y: p.y + dy * k });
    }
    const st = settle(model, { themes, codes }, { movedThemes: d.family });
    for (const [id, p] of st.themes) themes.set(id, p);
    const finalPos = themes.get(t.id);
    const ctx = ctxNow(themes);
    ctx.parentOf.set(t.id, parentAfter);
    const moves = [{ kind: 'theme', id: t.id, pos: storedPos('theme', t.id, finalPos, ctx) }];
    for (const [id, p] of st.codes) moves.push(nudge(id, p, ctx));
    const parents = r.nest || r.unnest ? [{ themeId: t.id, parentId: parentAfter }] : [];
    if (r.unnest) {
      const p = renderer.branches.get(`${t.parentId}>${t.id}`);
      if (p) { fx.snap(fxLayer, p.getAttribute('d'), safeColor(model.themeById.get(t.parentId)?.color), reduced()); p.style.opacity = '0'; }
    }
    for (const id of d.family) { const p = themes.get(id); if (p) pins.set(`t:${id}`, p); }
    const label = r.nest ? `Make ${q(t.name)} a subtheme of ${q(nameOf(r.nest))}` : r.unnest ? `Move ${q(t.name)} to the top level` : `Move ${q(t.name)}`;
    const res = commit({ moves, parents, label }, {
      toastText: r.nest || r.unnest ? label.replace(/^Make/, 'Made').replace(/^Move/, 'Moved') : null,
      freezeThemes: [...d.family, ...(t.parentId ? [t.parentId] : []), ...(r.nest ? [r.nest] : [])],
      skipCodes: new Set(st.codes.keys()),
    });
    if (res?.rec && r.nest) { rebuildNow(); fx.pop(renderer.inner(`t:${t.id}`), reduced()); fx.ripple(renderer.inner(`t:${r.nest}`), reduced()); }
  }

  // ── New themes ──
  /**
   * Start a theme: a bubble appears with a name field. Enter makes it (one
   * undo step, with any codes tied on); Esc or an empty name cancels.
   */
  function startNewTheme({ at = null, codes = [], parentId = null, dropAt = null } = {}) {
    if (readOnly()) { fx.toast(toasts, 'This tab is read-only.'); return; }
    pending?.cancel();
    const id = uuid();
    const color = parentId ? safeColor(model.themeById.get(parentId)?.color, null) || nextThemeColor(state.get('themes.themes') || []) : nextThemeColor(state.get('themes.themes') || []);
    // Where: given, or between the codes, or below the parent.
    let p = at;
    const codePos = new Map(codes.map(cid => [cid, dropAt?.id === cid ? dropAt.p : (disp(`c:${cid}`) || lay.codes.get(cid))]));
    if (!p && codes.length) {
      let x = 0, y = 0;
      for (const q2 of codePos.values()) { x += q2.x; y += q2.y; }
      p = { x: x / codes.length, y: y / codes.length - 90 };
    }
    // Never on top of another bubble (a subtheme: round its parent, clear of its brothers and sisters).
    const others = () => model.themes.map(t => ({ p: lay.themes.get(t.id), r: t.r })).filter(o => o.p);
    const aroundOf = (rr) => (parentId && lay.themes.get(parentId) ? { p: lay.themes.get(parentId), dist: model.themeById.get(parentId).r + rr + RULES.branchRest } : null);
    const depthOf = () => (parentId ? model.themeById.get(parentId).depth + 1 : 0);
    if (!p && parentId) { const pp = lay.themes.get(parentId); p = { x: pp.x, y: pp.y + 1 }; }
    if (!p) p = centreWorld();
    const r = bubbleRadius('', codes.length, depthOf());
    p = clearSpot(p, r, others(), { around: aroundOf(r) });
    if (dropAt) pins.set(`c:${dropAt.id}`, dropAt.p);
    const node = document.createElement('div');
    node.className = 'tm-node tm-provisional';
    node.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
    node.innerHTML = `<div class="tm-bubble" style="--c:${color};width:${2 * r}px;height:${2 * r}px;margin:${-r}px 0 0 ${-r}px"><div class="tm-bubble-gloss"></div></div>`;
    layer.appendChild(node);
    fx.pop(node.firstElementChild, reduced(), true);
    const field = document.createElement('div');
    field.className = 'tm-name-field tm-ui';
    field.innerHTML = `<input type="text" maxlength="200" placeholder="Name this theme" aria-label="Name for the new theme" /><span>Enter to make it · Esc to cancel</span>`;
    stage.appendChild(field);
    const input = field.querySelector('input');
    const release = hold();
    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      const name = input.value.trim();
      field.remove();
      release();
      pending = null;
      if (dropAt) pins.delete(`c:${dropAt.id}`);
      if (!save || !name) { fx.vanish(node, reduced()); loop.wake(); return; }
      node.remove();
      freshen();
      // A teammate may have removed one of its codes, or its parent, while it was being named.
      const live = codes.filter(cid => model.codeById.has(cid));
      if (live.length < codes.length) fx.toast(toasts, 'A teammate has just removed one of its codes, so that one wasn\u2019t added.');
      if (parentId && !model.themeById.has(parentId)) parentId = null;
      const rr = bubbleRadius(name, live.length, depthOf());
      const at2 = clearSpot(p, rr, others(), { around: aroundOf(rr) });
      const creates = [{ id, name, color, parentId }];
      const themePos = new Map(lay.themes);
      themePos.set(id, at2);
      const parentOf = new Map(model.themes.map(t => [t.id, t.parentId]));
      parentOf.set(id, parentId);
      const themesOf = new Map(model.codes.map(c => [c.id, c.themeIds]));
      for (const cid of live) themesOf.set(cid, [...(model.codeById.get(cid)?.themeIds || []), id].sort());
      const ctx = { themePos, parentOf, themesOf };
      const moves = [{ kind: 'theme', id, pos: storedPos('theme', id, at2, ctx) }];
      for (const cid of live) {
        const c = model.codeById.get(cid);
        const cp = outsideBubbles(codePos.get(cid), c);
        // Keep the codes below the new bubble rather than on it.
        const placed = dist(cp, at2) < rr + 30 ? restOutside(at2, rr, cp, c.w, c.h) : cp;
        moves.push({ kind: 'code', id: cid, pos: storedPos('code', cid, placed, ctx) });
        pins.set(`c:${cid}`, placed);
      }
      spawn.set(`t:${id}`, p);
      const res = commit({ creates, ties: live.map(cid => ({ themeId: id, codeId: cid })), moves, label: `Create theme ${q(name)}` },
        { toastText: `Made the theme ${q(name)}`, freezeThemes: parentId ? [parentId] : [], skipCodes: new Set(live) });
      if (!res?.rec) fx.vanish(node, reduced());
      stage.focus({ preventScroll: true });
    };
    pending = {
      cancel: () => finish(false),
      place() {
        const s = toScreen(cam, p.x, p.y);
        field.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y + r * cam.k + 12)}px)`;
      },
    };
    pending.place();
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    // Leaving the window (to look something up) keeps the field open.
    input.addEventListener('blur', () => setTimeout(() => { if (document.hasFocus()) finish(!!input.value.trim()); }, 0));
    setTimeout(() => input.focus(), 0);
    loop.wake();
  }

  /** Rename a bubble in place. */
  function renameInPlace(themeId) {
    const t = model?.themeById.get(themeId);
    if (!t || readOnly()) return;
    const p = disp(`t:${themeId}`) || lay.themes.get(themeId);
    const field = document.createElement('div');
    field.className = 'tm-name-field tm-ui';
    field.innerHTML = '<input type="text" maxlength="200" aria-label="Theme name" /><span>Enter to save · Esc to cancel</span>';
    stage.appendChild(field);
    const input = field.querySelector('input');
    input.value = t.name;
    const s = toScreen(cam, p.x, p.y);
    field.style.transform = `translate(${Math.round(s.x)}px, ${Math.round(s.y - 18)}px)`;
    const release = hold();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      field.remove();
      release();
      const v = input.value.trim();
      if (save && v && v !== t.name) session()?.ops.updateTheme(themeId, { name: v });
      stage.focus({ preventScroll: true });
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
    input.addEventListener('blur', () => setTimeout(() => { if (document.hasFocus()) finish(true); }, 0));
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }

  // ── Adding, moving and removing without dragging (menus, inspector, keyboard) ──
  /** A free spot for a code just outside a theme, starting from the side it's on, clear of `taken`. */
  function placeNear(themeId, c, taken) {
    const tp = lay.themes.get(themeId), t = model.themeById.get(themeId);
    const cur = disp(`c:${c.id}`);
    let a = cur && c.onMap ? Math.atan2(cur.y - tp.y, cur.x - tp.x) : 0.5;
    for (let ring = 0; ring < 8; ring++) {
      for (let k = 0; k < 26; k++) {
        const ang = a + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.24;
        const toward = { x: tp.x + Math.cos(ang), y: tp.y + Math.sin(ang) };
        let p = restOutside(tp, t.r, toward, c.w, c.h);
        if (ring) p = { x: p.x + Math.cos(ang) * ring * 40, y: p.y + Math.sin(ang) * ring * 40 };
        if (!taken.some(([q2, o]) => rectPush(q2, o.w, o.h, p, c.w, c.h, 6))) return p;
      }
    }
    return restOutside(tp, t.r, { x: tp.x + Math.cos(a), y: tp.y + Math.sin(a) }, c.w, c.h);
  }
  function tieCodes(themeId, codeIds, { move = false } = {}) {
    if (readOnly()) return;
    freshen();
    const t = model.themeById.get(themeId);
    const list = codeIds.map(id => model.codeById.get(id)).filter(Boolean);
    if (!t || !list.length) return;
    const ctx = ctxNow();
    const codes = new Map(lay.codes);
    const ties = [], unties = [];
    const batch = new Set(list.map(c => c.id));
    const taken = model.codes.filter(o => o.onMap && !batch.has(o.id) && lay.codes.get(o.id)).map(o => [lay.codes.get(o.id), o]);
    const changing = [];
    for (const c of list) {
      const after = new Set(c.themeIds);
      if (move) for (const x of c.themeIds) if (x !== themeId) { unties.push({ themeId: x, codeId: c.id }); after.delete(x); }
      if (!c.themeIds.includes(themeId)) { ties.push({ themeId, codeId: c.id }); after.add(themeId); }
      ctx.themesOf.set(c.id, [...after].sort());
      // Already just in this theme: it stays where it was put.
      if (after.size === c.themeIds.length && c.themeIds.every(x => after.has(x))) { if (lay.codes.get(c.id)) taken.push([lay.codes.get(c.id), c]); continue; }
      changing.push(c);
      const p = outsideBubbles(placeNear(themeId, c, taken), c, themeId);
      codes.set(c.id, p);
      taken.push([p, c]);
    }
    if (!ties.length && !unties.length) { fx.toast(toasts, `Already in ${q(t.name)}`); return; }
    const fixed = new Set(changing.map(c => c.id));
    const st = settle(model, { themes: lay.themes, codes }, { fixedCodes: fixed });
    for (const [id, p] of st.codes) codes.set(id, p);
    const moves = [...[...fixed].map(id => ({ kind: 'code', id, pos: storedPos('code', id, codes.get(id), ctx) })), ...[...st.codes.keys()].map(id => nudge(id, codes.get(id), ctx))];
    for (const id of fixed) if (!model.codeById.get(id).onMap) spawn.set(`c:${id}`, lay.themes.get(themeId));
    const names = list.length === 1 ? q(list[0].name) : `${list.length} codes`;
    const label = `${move ? 'Move' : 'Add'} ${names} ${move ? 'to' : 'to'} ${q(t.name)}`;
    const res = commit({ ties, unties, moves, label }, { toastText: label.replace(/^Move/, 'Moved').replace(/^Add/, 'Added'), freezeThemes: [themeId, ...list.flatMap(c => c.themeIds)], skipCodes: new Set(moves.map(m => m.id)) });
    if (res?.rec) { rebuildNow(); fx.ripple(renderer.inner(`t:${themeId}`), reduced()); for (const c of changing) fx.pop(renderer.inner(`c:${c.id}`), reduced()); }
  }
  function untieCode(themeId, codeId) {
    if (readOnly()) return;
    freshen();
    const c = model.codeById.get(codeId), t = model.themeById.get(themeId);
    if (!c || !t || !c.themeIds.includes(themeId)) return;
    const ctx = ctxNow();
    const after = c.themeIds.filter(x => x !== themeId);
    ctx.themesOf.set(codeId, after);
    let p = disp(`c:${codeId}`) || lay.codes.get(codeId);
    if (!after.length) p = { x: p.x + 60, y: p.y + 40 }; // drifts a little away as it comes loose
    const sp = renderer.strings.get(`${themeId}|${codeId}`);
    if (sp) fx.snap(fxLayer, sp.getAttribute('d'), safeColor(t.color), reduced());
    pins.set(`c:${codeId}`, p);
    commit({ unties: [{ themeId, codeId }], moves: [{ kind: 'code', id: codeId, pos: storedPos('code', codeId, p, ctx) }], label: `Take ${q(c.name)} out of ${q(t.name)}` },
      { toastText: `Took ${q(c.name)} out of ${q(t.name)}`, freezeThemes: c.themeIds, skipCodes: new Set([codeId]) });
  }
  function untieAll(codeId) {

    freshen();    const c = model.codeById.get(codeId);
    if (!c || readOnly() || !c.themeIds.length) return;
    const ctx = ctxNow();
    ctx.themesOf.set(codeId, []);
    const p = disp(`c:${codeId}`) || lay.codes.get(codeId);
    pins.set(`c:${codeId}`, p);
    for (const tid of c.themeIds) { const sp = renderer.strings.get(`${tid}|${codeId}`); if (sp) fx.snap(fxLayer, sp.getAttribute('d'), safeColor(model.themeById.get(tid)?.color), reduced()); }
    commit({ unties: c.themeIds.map(themeId => ({ themeId, codeId })), moves: [{ kind: 'code', id: codeId, pos: storedPos('code', codeId, p, ctx) }], label: `Take ${q(c.name)} out of all its themes` },
      { toastText: `Took ${q(c.name)} out of all its themes`, freezeThemes: c.themeIds, skipCodes: new Set([codeId]) });
  }
  function takeOffMap(codeId) {

    freshen();    const c = model.codeById.get(codeId);
    if (!c || readOnly()) return;
    if (c.themeIds.length) { fx.toast(toasts, `${q(c.name)} is in a theme. Take it out of its themes first.`); return; }
    commit({ moves: [{ kind: 'code', id: codeId, pos: null }], label: `Take ${q(c.name)} off the map` }, { announceText: `${c.name} taken off the map` });
  }
  function setParent(themeId, parentId) {

    freshen();    const t = model.themeById.get(themeId);
    if (!t || readOnly() || (t.parentId || null) === (parentId || null)) return false;
    if (parentId && !model.themeById.has(parentId)) { fx.toast(toasts, 'That theme was just removed by a teammate.'); return false; }
    if (parentId && familyOf(model, themeId).includes(parentId)) { fx.toast(toasts, 'A theme can\u2019t go inside its own subtheme.'); return false; }
    const ctx = ctxNow();
    ctx.parentOf.set(themeId, parentId || null);
    let p = lay.themes.get(themeId);
    if (parentId) {
      // Round its new parent, on the side it's on, clear of every other bubble.
      const pl = lay.themes.get(parentId), P = model.themeById.get(parentId);
      const fam = new Set(familyOf(model, themeId));
      const others = model.themes.filter(x => !fam.has(x.id)).map(x => ({ p: lay.themes.get(x.id), r: x.r })).filter(o => o.p);
      const rr = bubbleRadius(t.name, t.codeIds.length, P.depth + 1);
      p = clearSpot(p && dist(p, pl) > 1 ? p : { x: pl.x, y: pl.y + 1 }, rr, others, { around: { p: pl, dist: P.r + rr + RULES.branchRest } });
    }
    const label = parentId ? `Make ${q(t.name)} a subtheme of ${q(nameOf(parentId))}` : `Move ${q(t.name)} to the top level`;
    const res = commit({ parents: [{ themeId, parentId: parentId || null }], moves: [{ kind: 'theme', id: themeId, pos: storedPos('theme', themeId, p, ctx) }], label },
      { toastText: label.replace(/^Make/, 'Made').replace(/^Move/, 'Moved'), freezeThemes: [themeId, ...(parentId ? [parentId] : []), ...(t.parentId ? [t.parentId] : [])] });
    return !!res?.rec && !res.dropped.length;
  }
  async function deleteThemeAsk(themeId) {

    freshen();    const t = model.themeById.get(themeId);
    if (!t || readOnly()) return;
    const family = familyOf(model, themeId);
    let withSubthemes = false;
    if (family.length > 1) {
      const n = family.length - 1;
      const up = t.parentId ? `move ${n === 1 ? 'it' : 'them'} up into ${q(nameOf(t.parentId))}` : `keep ${n === 1 ? 'it as a theme' : 'them as themes'} of ${n === 1 ? 'its' : 'their'} own`;
      withSubthemes = confirm(`${q(t.name)} has ${n === 1 ? 'a subtheme' : `${n} subthemes`}. Delete ${n === 1 ? 'it' : 'them'} too?\n\nOK: delete ${n === 1 ? 'it' : 'them'} too. Cancel: ${up}.`);
    }
    let moves = null;
    if (!withSubthemes && t.childIds.length) {
      // Kept subthemes move up a level and stay where they're shown.
      const ctx = ctxNow();
      for (const c of t.childIds) ctx.parentOf.set(c, t.parentId || null);
      moves = t.childIds.filter(c => lay.themes.get(c)).map(c => ({ kind: 'theme', id: c, pos: storedPos('theme', c, lay.themes.get(c), ctx) }));
    }
    const r = session()?.ops.deleteTheme(themeId, { withSubthemes, moves });
    if (r) {
      const label = `Deleted ${q(t.name)}${withSubthemes ? ' and its subthemes' : ''}`;
      fx.toast(toasts, label, { action: 'Undo', onAction: () => undoIfLatest(r) });
      say(label);
    }
  }
  const themeChoices = (exclude = new Set()) => model.themesByDepth
    .slice().sort((a, b) => pathName(model, a.id).localeCompare(pathName(model, b.id)))
    .filter(t => !exclude.has(t.id))
    .map(t => ({ id: t.id, name: t.name, path: pathName(model, t.id), color: t.color, depth: t.depth }));
  async function pickAndTie(codeIds, { move = false, x, y }) {
    const list = codeIds.map(id => model.codeById.get(id)).filter(Boolean);
    if (!list.length || readOnly()) return;
    const exclude = move ? new Set() : new Set(list.length === 1 ? list[0].themeIds : []);
    const id = await pickTheme({ title: move ? `Move ${list.length === 1 ? q(list[0].name) : `${list.length} codes`} to…` : `Add ${list.length === 1 ? q(list[0].name) : `${list.length} codes`} to…`, themes: themeChoices(exclude), x, y, hold });
    if (id) tieCodes(id, codeIds, { move });
  }
  async function pickParent(themeId, { x, y }) {
    if (readOnly()) return;
    const fam = new Set(familyOf(model, themeId));
    const id = await pickTheme({ title: `Make ${q(nameOf(themeId))} a subtheme of…`, themes: themeChoices(fam), x, y, hold, allowNone: model.themeById.get(themeId)?.parentId ? 'Top level (not a subtheme)' : null });
    if (id === null) return;
    setParent(themeId, id || null);
  }

  // ── Menus ──
  function menuFor(hit, x, y) {
    const ro = readOnly();
    if (hit.kind === 'chip') {
      const c = model.codeById.get(hit.id);
      if (!c) return;
      const items = [{ label: 'Inspect', run: () => inspector.show('code', c.id) }];
      if (!ro) {
        items.push({ sep: true }, { label: 'Add to theme…', run: () => pickAndTie([c.id], { x, y }) });
        if (c.themeIds.length) items.push({ label: 'Move to theme…', run: () => pickAndTie([c.id], { move: true, x, y }) });
        for (const tid of c.themeIds) items.push({ label: `Remove from ${q(nameOf(tid))}`, run: () => untieCode(tid, c.id) });
        if (c.themeIds.length > 1) items.push({ label: 'Remove from all themes', run: () => untieAll(c.id) });
        if (!c.themeIds.length) items.push({ label: 'Take off the map', run: () => takeOffMap(c.id) });
      }
      openMenu(items, x, y, { returnFocus: renderer.inner(`c:${c.id}`) });
    } else if (hit.kind === 'string') {
      // Right-click a string: untie that code from that theme.
      const c = model.codeById.get(hit.codeId), t = model.themeById.get(hit.themeId);
      if (!c || !t || !c.themeIds.includes(t.id)) return;
      const items = [];
      if (!ro) items.push({ label: `Remove ${q(c.name)} from ${q(t.name)}`, danger: true, run: () => untieCode(t.id, c.id) }, { sep: true });
      items.push({ label: `Inspect ${q(c.name)}`, run: () => inspector.show('code', c.id) }, { label: `Inspect ${q(t.name)}`, run: () => inspector.show('theme', t.id) });
      openMenu(items, x, y, { returnFocus: renderer.inner(`c:${c.id}`) });
    } else if (hit.kind === 'bubble') {
      const t = model.themeById.get(hit.id);
      if (!t) return;
      const items = [{ label: 'Inspect', run: () => inspector.show('theme', t.id) }];
      if (!ro) {
        items.push({ sep: true },
          { label: 'Rename', run: () => renameInPlace(t.id) },
          { label: 'Add subtheme', run: () => startNewTheme({ parentId: t.id }) },
          { label: 'Make subtheme of…', run: () => pickParent(t.id, { x, y }) });
        if (t.parentId) items.push({ label: 'Move to top level', run: () => setParent(t.id, null) });
        items.push({ sep: true }, { label: 'Delete theme', danger: true, run: () => deleteThemeAsk(t.id) });
      }
      openMenu(items, x, y, { returnFocus: renderer.inner(`t:${t.id}`) });
    } else {
      const local = { x: x - stage.getBoundingClientRect().left, y: y - stage.getBoundingClientRect().top };
      const items = [];
      if (!ro) items.push({ label: 'New theme here', run: () => startNewTheme({ at: toWorld(cam, local.x, local.y) }) }, { label: 'Arrange the map', run: arrange });
      items.push({ label: 'Fit the whole map', run: () => fitAll() });
      openMenu(items, x, y, { returnFocus: stage });
    }
  }

  // ── The dock ──
  const isOverDock = (client) => { const r = dockEl.getBoundingClientRect(); return client.x >= r.left && client.x <= r.right && client.y >= r.top && client.y <= r.bottom; };
  const isOverStage = (client) => { const r = stage.getBoundingClientRect(); return client.x >= r.left && client.x <= r.right && client.y >= r.top && client.y <= r.bottom; };

  function dockDrag(ids, startEvent) {
    if (readOnly()) { fx.toast(toasts, 'This tab is read-only.'); return; }
    const list = ids.map(id => model?.codeById.get(id)).filter(Boolean);
    if (!list.length) return;
    const ghostEl = document.createElement('div');
    ghostEl.className = 'tm-dock-ghost';
    ghostEl.innerHTML = list.slice(0, 3).map(c => `<div class="tm-chip" style="width:${c.w}px;height:${c.h}px"><span class="tm-chip-dot" style="background:${safeColor(c.color)}"></span><span class="tm-chip-name">${escapeHtml(c.name)}</span></div>`).join('') + (list.length > 3 ? `<div class="tm-dock-more">+${list.length - 3}</div>` : '');
    document.body.appendChild(ghostEl);
    const release = hold();
    document.body.classList.add('tm-gesture');
    dockDragging = true;
    document.getElementById('context-menu')?.classList.add('hidden');
    // No menu in the middle of the drag (it would stay open after the drop, holding teammates' changes back).
    const noMenu = (e) => { e.preventDefault(); e.stopPropagation(); };
    document.addEventListener('contextmenu', noMenu, true);
    let hover = null;
    const pid = startEvent?.pointerId;
    const mine = (e) => pid == null || e?.pointerId == null || e.pointerId === pid;
    const move = (e) => {
      if (!mine(e)) return;
      ghostEl.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
      const over = isOverStage({ x: e.clientX, y: e.clientY });
      ghostEl.classList.toggle('tm-over-map', over);
      if (!over || !model) { labelEl.classList.add('hidden'); hover = null; for (const n of renderer.nodes.values()) n.el.classList.remove('tm-target'); return; }
      const r = stage.getBoundingClientRect();
      const local = { x: e.clientX - r.left, y: e.clientY - r.top };
      const w = toWorld(cam, local.x, local.y);
      hover = themeUnder(themesDisplay(), w);
      for (const t of model.themes) renderer.nodes.get(`t:${t.id}`)?.el.classList.toggle('tm-target', t.id === hover?.id);
      let text;
      if (hover) text = list.every(c => c.themeIds.includes(hover.id)) ? `Already in ${q(nameOf(hover.id))}` : `Add to ${q(nameOf(hover.id))}`;
      else text = list.some(c => !c.onMap) ? 'Put on the map' : 'Already on the map';
      labelEl.textContent = text;
      labelEl.classList.remove('hidden', 'tm-label-warn');
      labelEl.style.transform = `translate(${Math.round(local.x + 16)}px, ${Math.round(local.y + 20)}px)`;
    };
    let ended = false;
    const up = (e) => {
      if (ended || (e && !mine(e))) return;
      ended = true;
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('keydown', esc, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
      document.removeEventListener('contextmenu', noMenu, true);
      dockDragging = false;
      document.body.classList.remove('tm-gesture');
      ghostEl.remove();
      labelEl.classList.add('hidden');
      for (const n of renderer.nodes.values()) n.el.classList.remove('tm-target');
      try {
        if (!e || !isOverStage({ x: e.clientX, y: e.clientY }) || !model) return;
        const s = session();
        if (s?.waiting) { s.refreshNow(); rebuildNow(); }
        const r = stage.getBoundingClientRect();
        const w = toWorld(cam, e.clientX - r.left, e.clientY - r.top);
        hover = themeUnder(themesDisplay(), w);
        if (hover) {
          for (const c of list) spawn.set(`c:${c.id}`, w);
          tieCodes(hover.id, list.map(c => c.id));
          return;
        }
        const off = list.filter(c => !c.onMap);
        if (!off.length) { flyToCode(list[0].id); return; }
        const codes = new Map(lay.codes);
        const ctx = ctxNow();
        const moves = [];
        off.forEach((c, i) => {
          const p = outsideBubbles({ x: w.x + (i % 2) * (c.w + 14) - (off.length > 1 ? c.w / 2 : 0), y: w.y + Math.floor(i / 2) * (CHIP_H + 12) }, c);
          codes.set(c.id, p);
          spawn.set(`c:${c.id}`, w);
        });
        const st = settle(model, { themes: lay.themes, codes }, { fixedCodes: new Set(off.map(c => c.id)) });
        for (const c of off) moves.push({ kind: 'code', id: c.id, pos: storedPos('code', c.id, codes.get(c.id), ctx) });
        for (const [id, p] of st.codes) moves.push(nudge(id, p, ctx));
        commit({ moves, label: off.length === 1 ? `Put ${q(off[0].name)} on the map` : `Put ${off.length} codes on the map` }, { announceText: `${off.length === 1 ? off[0].name : `${off.length} codes`} on the map`, skipCodes: new Set(moves.map(m => m.id)) });
        dock.clearSelection();
      } finally { release(); }
    };
    const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); up(null); } };
    const cancel = (e) => { if (e?.type !== 'pointercancel' || mine(e)) up(null); };
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    move(startEvent);
  }

  function flyToCode(codeId) {
    const c = model?.codeById.get(codeId);
    if (!c?.onMap) return;
    const p = disp(`c:${codeId}`) || lay.codes.get(codeId);
    const { w, h } = viewSize();
    flyTo(centreOn({ ...cam, k: Math.max(cam.k, 0.8) }, p, w, h));
    setTimeout(() => fx.shake(renderer.inner(`c:${codeId}`), reduced()), reduced() ? 0 : 480);
  }

  const dock = createDock(dockEl, {
    onDragStart: dockDrag,
    onActivate: (id, { keyboard } = {}) => {
      const c = model?.codeById.get(id);
      if (!c) return;
      if (c.onMap) { flyToCode(id); if (keyboard) renderer.inner(`c:${id}`)?.focus({ preventScroll: true }); }
      else if (keyboard) pickAndTie([id], { x: dockEl.getBoundingClientRect().right, y: 120 });
    },
    onContext: (id, e) => {
      const c = model?.codeById.get(id);
      if (!c) return;
      const items = [];
      if (!readOnly()) items.push({ label: 'Add to theme…', run: () => pickAndTie(dock.selected.includes(id) ? dock.selected : [id], { x: e.clientX, y: e.clientY }) });
      if (c.onMap) items.push({ label: 'Show on the map', run: () => flyToCode(id) });
      items.push({ label: 'Inspect', run: () => inspector.show('code', id) });
      openMenu(items, e.clientX, e.clientY);
    },
  });

  // ── The inspector ──
  const movedBy = (kind, id) => {
    const s = session();
    const f = s?.engine.store.field(`${kind}:${id}`, 'pos');
    if (!f?.u) return null;
    const v = s.view;
    const who = v.canon(f.u);
    if (who === v.canon(s.engine.user)) return null;
    return (state.get('coders') || []).find(c => c.id === who)?.name || 'a teammate';
  };
  const inspector = createInspector(root.querySelector('.tm-inspector'), {
    state, readOnly, hold, movedBy,
    actions: {
      rename: (kind, id, name) => (kind === 'theme' ? session()?.ops.updateTheme(id, { name }) : session()?.ops.updateCode(id, { name })),
      describe: (kind, id, description) => (kind === 'theme' ? session()?.ops.updateTheme(id, { description }) : session()?.ops.updateCode(id, { description })),
      recolour: (kind, id, color) => (kind === 'theme' ? session()?.ops.updateTheme(id, { color }) : session()?.ops.updateCode(id, { color })),
      setParent: (id, parentId) => setParent(id, parentId),
      untie: (themeId, codeId) => untieCode(themeId, codeId),
      pickTheme: (codeId, anchor) => { const r = anchor.getBoundingClientRect(); pickAndTie([codeId], { x: r.left, y: r.bottom + 4 }); },
      openPassage: ({ sourceId, segmentId, codeId }) => openPassage(state, { sourceId, segmentId, codeId }),
      focusItem: (kind, id) => { focusLock = `${kind === 'theme' ? 't' : 'c'}:${id}`; applyFocus(); },
      closed: () => { focusLock = null; applyFocus(); },
    },
  });

  // ── Toolbar ──
  function arrange() {
    if (readOnly() || !model) return;
    freshen();
    const fresh = layout(model, { held: false });
    const ctx = { themePos: fresh.themes, parentOf: new Map(model.themes.map(t => [t.id, t.parentId])), themesOf: new Map(model.codes.map(c => [c.id, c.themeIds])) };
    const moves = [];
    for (const t of model.themes) moves.push({ kind: 'theme', id: t.id, pos: storedPos('theme', t.id, fresh.themes.get(t.id), ctx) });
    for (const c of model.codes) if (c.onMap && !c.loose) moves.push({ kind: 'code', id: c.id, pos: storedPos('code', c.id, fresh.codes.get(c.id), ctx) });
    const r = commit({ moves, label: 'Arrange the map' }, { toastText: 'Arranged the map' });
    if (r?.rec) setTimeout(() => fitAll(), reduced() ? 0 : 120);
  }
  root.querySelector('.tm-toolbar').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const { w, h } = viewSize();
    switch (b.dataset.act) {
      case 'new-theme': startNewTheme({ at: centreWorld() }); break;
      case 'zoom-in': flyTo(zoomAt(cam, 1.25, w / 2, h / 2), 220); break;
      case 'zoom-out': flyTo(zoomAt(cam, 0.8, w / 2, h / 2), 220); break;
      case 'fit': fitAll(); break;
      case 'arrange': arrange(); break;
      case 'image': if (model) {
        const a = toWorld(cam, 0, 0), z = toWorld(cam, w, h);
        exportMapImage({ state, model, lay, project: state.get('project'), toast: (t) => fx.toast(toasts, t), view: { x0: a.x, y0: a.y, x1: z.x, y1: z.y } });
      } break;
      case 'help': hintEl.classList.toggle('hidden'); placeHint(); break;
      default:
    }
  });
  hintEl.querySelector('.tm-hint-ok').addEventListener('click', () => { hintEl.classList.add('hidden'); storeSet('koali-themagic-hint', '1'); });
  function maybeHint() { if (!storeGet('koali-themagic-hint')) { hintEl.classList.remove('hidden'); placeHint(); } }
  /** The hint card sits just below the toolbar, however many rows the toolbar takes. */
  function placeHint() {
    if (hintEl.classList.contains('hidden')) return;
    const tb = root.querySelector('.tm-toolbar');
    hintEl.style.top = `${tb.offsetTop + tb.offsetHeight + 10}px`;
  }
  function updateReadOnly() {
    const ro = readOnly();
    lockEl.classList.toggle('hidden', !ro);
    root.classList.toggle('tm-readonly', ro);
    for (const act of ['new-theme', 'arrange']) root.querySelector(`[data-act="${act}"]`).disabled = ro;
  }

  // ── Gestures ──
  const gestures = attachGestures(stage, {
    hit: hitOf,
    dragStart: (hit, start, e) => beginDrag(hit, start, e),
    dragMove: (local, e) => { if (drag) { drag.client = { x: e.clientX, y: e.clientY }; drag.edge = isOverStage(drag.client) ? edgePan(local) : null; dockEl.classList.toggle('tm-dock-drop', drag.kind === 'code' && isOverDock(drag.client)); } dragMoveAt(local, e); },
    dragEnd: (local, e, cancelled) => { if (!drag) return; if (cancelled) { cancelDrag(); return; } if (e) drag.client = { x: e.clientX, y: e.clientY }; drag.edge = null; dragMoveAt(local, e); endDrag(); },
    dragModifiers: (e) => { if (drag) { drag.mods = { alt: e.altKey, shift: e.shiftKey }; preview(performance.now()); } },
    pan: (dx, dy) => { flight = null; camVel = null; cam = panBy(cam, dx, dy); applyCamera(); },
    panEnd: (vx, vy) => { if (!reduced() && Math.abs(vx) + Math.abs(vy) > 2) { camVel = { x: vx, y: vy }; loop.wake(); } },
    wheel: (e, sx, sy) => { flight = null; camVel = null; cam = wheel(cam, e, sx, sy); applyCamera(); },
    click: (hit) => {
      if (hit.kind === 'chip') inspector.show('code', hit.id);
      else if (hit.kind === 'bubble') inspector.show('theme', hit.id);
      else { inspector.close(); focusLock = null; applyFocus(); }
    },
    dblclick: (hit, local) => {
      if (hit.kind === 'empty') startNewTheme({ at: toWorld(cam, local.x, local.y) });
      else if (hit.kind === 'bubble') renameInPlace(hit.id);
    },
    context: (hit, e) => menuFor(hit, e.clientX, e.clientY),
    armed: (hit, on) => {
      const key = hit.kind === 'chip' ? `c:${hit.id}` : hit.kind === 'bubble' ? `t:${hit.id}` : null;
      (key ? renderer.nodes.get(key)?.el : stage)?.classList.toggle('tm-menu-armed', on);
    },
  });
  function edgePan(local) {
    const { w, h } = viewSize();
    const m = 36, s = 9;
    // Over the dock itself there's no panning (dragMove only asks while over the map).
    const x = local.x < m ? s : local.x > w - m ? -s : 0;
    const y = local.y < m ? s : local.y > h - m ? -s : 0;
    return x || y ? { x, y } : null;
  }

  // ── Keyboard ──
  let sayTimer = null;
  const focusedKey = () => document.activeElement?.closest?.('.tm-node')?.dataset.key || null;
  function nearestInDirection(fromKey, dx, dy) {
    const from = disp(fromKey);
    if (!from) return null;
    let best = null, bestScore = Infinity;
    for (const [k] of renderer.nodes) {
      if (k === fromKey) continue;
      const p = disp(k);
      if (!p) continue;
      const vx = p.x - from.x, vy = p.y - from.y;
      const along = vx * dx + vy * dy;
      if (along <= 4) continue;
      const across = Math.abs(vx * dy - vy * dx);
      const score = along + 2.5 * across;
      if (score < bestScore) { bestScore = score; best = k; }
    }
    return best;
  }
  function focusKey(key) {
    const inner = renderer.inner(key);
    if (!inner) return;
    inner.focus({ preventScroll: true });
    const p = disp(key);
    const { w, h } = viewSize();
    const s = toScreen(cam, p.x, p.y);
    if (s.x < 60 || s.y < 60 || s.x > w - 60 || s.y > h - 60) flyTo(centreOn(cam, p, w, h), 260);
  }
  // A keyboard pick-up ends (cancelled) if focus leaves the map or the mouse is used.
  stage.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (drag?.keyboard && !(to === stage || to?.closest?.('.tm-node'))) cancelDrag(); // e.g. Tab into the toolbar
  });
  document.addEventListener('pointerdown', () => { if (drag?.keyboard) cancelDrag(); }, true);
  stage.addEventListener('keydown', (e) => {
    if (e.target.closest('.tm-ui') || e.metaKey || e.ctrlKey) return;
    if (gestures.active || (drag && !drag.keyboard) || dockDragging) return; // the mouse has it (Space mustn't take the drag over)
    const key = focusedKey();
    if (key && !renderer.inner(key)) { e.preventDefault(); return; } // fading out
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (drag?.keyboard) {
      if (arrows[e.key]) {
        e.preventDefault();
        const [dx, dy] = arrows[e.key];
        const step = e.shiftKey ? 64 : 16;
        drag.at = { x: drag.at.x + dx * step, y: drag.at.y + dy * step };
        drag.pointer = { ...drag.at };
        drag.mods = { alt: e.altKey, shift: false };
        // Keyboard: resting isn't a thing, so being inside a bubble/on a chip counts at once.
        if (drag.kind === 'theme') { const u = bubbleUnder(themesDisplay(), drag.pointer, new Set([drag.id])); drag.nestCand = u?.id || null; drag.nestOn = u && !drag.family.has(u.id) ? u.id : null; }
        else { drag.partner = null; }
        preview(performance.now());
        clearTimeout(sayTimer);
        sayTimer = setTimeout(() => { if (drag?.keyboard) say(drag.result?.label || 'Moving'); }, 350);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); endDrag(); focusKey(key || ''); return; }
      if (e.key === 'Escape') { e.preventDefault(); cancelDrag(); return; }
      return;
    }
    if (arrows[e.key]) {
      e.preventDefault();
      const [dx, dy] = arrows[e.key];
      if (!key) { const first = model?.themes[0] ? `t:${model.themes[0].id}` : [...renderer.nodes.keys()][0]; if (first) focusKey(first); return; }
      const next = nearestInDirection(key, dx, dy);
      if (next) focusKey(next);
      return;
    }
    if (!key) {
      if (e.key === '+' || e.key === '=') { const { w, h } = viewSize(); flyTo(zoomAt(cam, 1.25, w / 2, h / 2), 200); }
      else if (e.key === '-') { const { w, h } = viewSize(); flyTo(zoomAt(cam, 0.8, w / 2, h / 2), 200); }
      else if (e.key === '0') fitAll();
      else if (e.key === '/') { e.preventDefault(); dock.focusSearch(); }
      return;
    }
    const kind = key.startsWith('t:') ? 'bubble' : 'chip';
    const id = key.slice(2);
    const r = renderer.inner(key).getBoundingClientRect();
    if (e.key === ' ') { e.preventDefault(); if (beginDrag({ kind, id }, null, e, true)) { say(`Picked up ${kind === 'chip' ? model.codeById.get(id)?.name : nameOf(id)}. Arrow keys move it; Enter puts it down; Escape cancels.`); preview(performance.now()); } }
    else if (e.key === 'Enter') { e.preventDefault(); if (kind === 'bubble') renameInPlace(id); else inspector.show('code', id); }
    else if (e.key === 'F2' && kind === 'bubble') { e.preventDefault(); renameInPlace(id); }
    else if ((e.key === 'a' || e.key === 'A') && kind === 'chip') { e.preventDefault(); pickAndTie([id], { x: r.right, y: r.top }); }
    else if ((e.key === 'm' || e.key === 'M') && kind === 'chip') { e.preventDefault(); pickAndTie([id], { move: true, x: r.right, y: r.top }); }
    else if ((e.key === 'p' || e.key === 'P') && kind === 'bubble') { e.preventDefault(); pickParent(id, { x: r.right, y: r.top }); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && kind === 'chip') { e.preventDefault(); takeOffMap(id); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); menuFor({ kind, id }, r.right, r.top); }
    else if (e.key === 'Escape') { inspector.close(); focusLock = null; applyFocus(); }
  });

  // ── State ──
  for (const p of ['codebook.codes', 'themes', 'themeMap', 'codings', 'sources.manifest']) state.subscribe(p, schedule);
  state.subscribe('ui.activeTab', (t) => { if (t === 'themagic') { schedule(); } else { gestures.cancel(); if (drag) cancelDrag(); pending?.cancel(); } });
  state.subscribe('ui.sync', () => { if (model) updateReadOnly(); });
  state.subscribe('project', () => { const pid = state.get('project.projectId') || null; if (pid !== projectId && visible()) schedule(); });
  window.addEventListener('resize', () => { if (visible()) { applyCamera(); placeHint(); } });
  // The toolbar wraps when the map narrows (the inspector opening, say): the hint follows.
  if (window.ResizeObserver) new ResizeObserver(() => placeHint()).observe(root.querySelector('.tm-toolbar'));
  // Leaving the window mid-drag: the release happens elsewhere, so end the gesture here (or the next one is swallowed).
  window.addEventListener('blur', () => { gestures.cancel(); if (drag) cancelDrag(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { gestures.cancel(); if (drag) cancelDrag(); } });

  const api = {
    /** For tests: finish every animation at once. */
    finishAnimations() {
      flight = null; camVel = null;
      if (model) { computeTargets(); for (const k of springs.keys()) springs.settle(k); for (const [k] of renderer.nodes) { const it = springs.get(k); if (it) renderer.move(k, it.x, it.y); } drawStrings(performance.now()); }
      plucks.clear();
      for (const el of root.querySelectorAll('*')) for (const a of el.getAnimations?.() || []) { try { a.finish(); } catch { /* a looping animation */ } }
    },
    get model() { return model; },
    get layout() { return lay; },
    get camera() { return { ...cam }; },
    setCamera(c) { cam = { ...c }; applyCamera(); },
    displayOf: (key) => { const it = disp(key); return it ? { x: it.x, y: it.y } : null; },
    screenOf: (key) => { const it = disp(key); if (!it) return null; const s = toScreen(cam, it.x, it.y); const r = stage.getBoundingClientRect(); return { x: r.left + s.x, y: r.top + s.y }; },
    rebuild: rebuildNow,
    get dragging() { return !!drag; },
  };
  return api;
}
