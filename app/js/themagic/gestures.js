/**
 * Pointer handling for the map: press, then (past 4px) drag a chip, drag a
 * bubble, draw a lasso (h.lassoWanted decides), or pan; a press that doesn't
 * move is a click. Wheel pans, and Ctrl/⌘ or a trackpad pinch zooms. A long
 * touch (our own timer: iOS sends no contextmenu) opens the menu on lift.
 *
 * Move and release listen on the document (not pointer capture), so a drag
 * carries on outside the map, onto the dock, and works with synthetic events
 * in tests.
 */
import { swallowNextClick } from './menus.js';

const THRESHOLD = 4;
const TOUCH_SLOP = 12; // after a long touch, a finger can wobble this much as it lifts and still get the menu
const MOD_SLOP = 12;   // a Shift/⌘/Ctrl click (to select) can wobble this much and still be a click
const LONG_PRESS_MS = 500;

export function attachGestures(stage, h) {
  let press = null; // { hit, sx, sy, started, pointerId, last }
  let pinch = null; // two fingers on the map: { pts: Map pointerId → point, last: { d, mid } }

  // Two fingers: pinch to zoom, move together to pan (a second finger landing ends a one-finger pan or lasso).
  const measure = (a, b) => ({ d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
  function startPinch(e) {
    const first = press.last, idA = press.pointerId;
    if (press.mode === 'lasso') h.lassoEnd(first, true);
    finish();
    pinch = { pts: new Map([[idA, first], [e.pointerId, local(e)]]) };
    pinch.last = measure(...pinch.pts.values());
    document.addEventListener('pointermove', pinchMove, true);
    document.addEventListener('pointerup', pinchEnd, true);
    document.addEventListener('pointercancel', pinchEnd, true);
  }
  function pinchMove(e) {
    if (!pinch?.pts.has(e.pointerId)) return;
    pinch.pts.set(e.pointerId, local(e));
    const m = measure(...pinch.pts.values());
    h.pinch?.(m.d / pinch.last.d, m.mid, m.mid.x - pinch.last.mid.x, m.mid.y - pinch.last.mid.y);
    pinch.last = m;
  }
  function pinchEnd(e) {
    if (!pinch?.pts.has(e?.pointerId)) return;
    document.removeEventListener('pointermove', pinchMove, true);
    document.removeEventListener('pointerup', pinchEnd, true);
    document.removeEventListener('pointercancel', pinchEnd, true);
    pinch = null;
  }

  const local = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, cx: e.clientX, cy: e.clientY }; };

  function onDown(e) {
    if (pinch) return;
    // A second finger while the first pans, lassoes or hasn't moved yet: a pinch (dragging an item, it's ignored).
    if (press && e.pointerType === 'touch' && press.pointerType === 'touch' && e.pointerId !== press.pointerId && press.mode !== 'drag') { e.preventDefault(); startPinch(e); return; }
    if (press) {
      // The same pointer pressing again means its release was missed (it happened outside the window): start afresh.
      if (e.pointerId == null || e.pointerId !== press.pointerId) return;
      onCancel();
    }
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('.tm-ui')) return; // toolbar, toasts, name fields
    const hit = h.hit(e.target);
    const p = local(e);
    const mods = { shift: e.shiftKey, alt: e.altKey, meta: e.metaKey || e.ctrlKey };
    press = { hit, sx: p.x, sy: p.y, started: false, mode: null, last: p, pointerId: e.pointerId, pointerType: e.pointerType, t: performance.now(), vx: 0, vy: 0, menu: null, mods, timer: null };
    if (e.pointerType === 'touch') {
      const pr = press;
      pr.timer = setTimeout(() => { if (press === pr && !pr.started && !pr.menu) { pr.menu = { clientX: p.cx, clientY: p.cy }; h.armed?.(pr.hit, true); } }, LONG_PRESS_MS);
    }
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onCancel, true);
    document.addEventListener('keydown', onKey, true);
    // No text selection while dragging or lassoing (a plain press on the empty map keeps focusing it).
    if ((hit.kind !== 'empty' && hit.kind !== 'string') || mods.shift || h.lassoWanted?.(hit, mods)) e.preventDefault();
  }

  function onMove(e) {
    if (!press || (press.pointerId != null && e.pointerId != null && e.pointerId !== press.pointerId)) return;
    const p = local(e);
    if (!press.started) {
      const slop = press.menu ? TOUCH_SLOP : press.mods.shift || press.mods.meta ? MOD_SLOP : THRESHOLD;
      if (Math.hypot(p.x - press.sx, p.y - press.sy) < slop) return;
      clearTimeout(press.timer);
      if (press.menu) { h.armed?.(press.hit, false); press.menu = null; } // sliding on: a drag after all
      press.started = true;
      const start = { x: press.sx, y: press.sy };
      if (h.lassoWanted?.(press.hit, press.mods)) { press.mode = 'lasso'; h.lassoStart(start, press.mods); }
      else {
        const wantsDrag = press.hit.kind === 'chip' || press.hit.kind === 'bubble';
        press.mode = wantsDrag && h.dragStart(press.hit, start, e, press.mods) ? 'drag' : 'pan';
      }
      if (press.mode === 'pan') stage.classList.add('tm-panning');
    }
    const now = performance.now();
    const dt = Math.max(1, now - press.t);
    press.vx = 0.7 * press.vx + 0.3 * ((p.x - press.last.x) / dt);
    press.vy = 0.7 * press.vy + 0.3 * ((p.y - press.last.y) / dt);
    press.t = now;
    if (press.mode === 'drag') h.dragMove(p, e);
    else if (press.mode === 'lasso') h.lassoMove(p, e);
    else h.pan(p.x - press.last.x, p.y - press.last.y);
    press.last = p;
  }

  function finish() {
    if (press?.menu) h.armed?.(press.hit, false);
    clearTimeout(press?.timer);
    document.removeEventListener('pointermove', onMove, true);
    document.removeEventListener('pointerup', onUp, true);
    document.removeEventListener('pointercancel', onCancel, true);
    document.removeEventListener('keydown', onKey, true);
    stage.classList.remove('tm-panning');
    press = null;
  }

  const other = (e) => press && press.pointerId != null && e?.pointerId != null && e.pointerId !== press.pointerId;

  function onUp(e) {
    if (!press || other(e)) return; // a second finger lifting doesn't end the first one's drag
    const p = local(e);
    const pr = press;
    finish();
    if (!pr.started) { if (pr.menu) { swallowNextClick(e.clientX, e.clientY); h.context(pr.hit, pr.menu); } else h.click(pr.hit, e); return; }
    if (pr.mode === 'drag') h.dragEnd(p, e, false);
    else if (pr.mode === 'lasso') h.lassoEnd(p, false);
    else h.panEnd(pr.vx * 16, pr.vy * 16);
  }

  function onCancel(e) {
    if (!press || other(e)) return;
    const pr = press;
    finish();
    if (pr.started && pr.mode === 'drag') h.dragEnd(pr.last, null, true);
    else if (pr.started && pr.mode === 'lasso') h.lassoEnd(pr.last, true);
  }

  function onKey(e) {
    if (e.key === 'Escape' && press) { e.preventDefault(); e.stopPropagation(); onCancel(); }
    else if (press?.mode === 'drag' && (e.key === 'Alt' || e.key === 'Shift')) h.dragModifiers?.(e);
  }

  function onWheel(e) {
    if (e.target.closest('.tm-ui')) return;
    e.preventDefault();
    const p = local(e);
    h.wheel(e, p.x, p.y);
  }

  stage.addEventListener('pointerdown', onDown);
  stage.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('dblclick', (e) => { if (!e.target.closest('.tm-ui')) h.dblclick(h.hit(e.target), local(e), e); });
  stage.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.tm-ui')) return;
    e.preventDefault();
    if (press?.started) return; // no menu in the middle of a drag
    // A long touch: the menu opens if the finger lifts without moving; sliding on drags as usual.
    if (press && press.pointerType === 'touch') { if (!press.menu) { press.menu = { clientX: e.clientX, clientY: e.clientY }; h.armed?.(press.hit, true); } return; }
    // A mouse press that hasn't moved is the menu itself (Ctrl+click on a Mac): no click after it.
    if (press) finish();
    h.context(h.hit(e.target), e);
  });

  return {
    get active() { return !!press?.started; },
    get mode() { return press?.started ? press.mode : null; },
    /** End whatever is in progress, as if cancelled (the window lost focus mid-drag). */
    cancel: () => { onCancel(); if (pinch) pinchEnd({ pointerId: [...pinch.pts.keys()][0] }); },
  };
}
