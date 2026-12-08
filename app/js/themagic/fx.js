/**
 * The little moments: pops, ripples, sparks, a string snapping, strings
 * drawing on, the opening bloom, toasts. All use the Web Animations API on
 * properties that don't fight the position transform (`scale`, opacity,
 * stroke dashes), and all are skipped or softened with reduced motion.
 */

const SVG = 'http://www.w3.org/2000/svg';
const SPRING_OUT = 'cubic-bezier(.22,1.4,.36,1)';

const done = (anim, fn) => { if (anim) anim.onfinish = anim.oncancel = fn; else fn(); };

/** A chip or bubble pops (lands, ties on). */
export function pop(inner, reduced, big = false) {
  if (!inner?.animate) return;
  if (reduced) { inner.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 160 }); return; }
  inner.animate([{ scale: big ? '0.4' : '0.7' }, { scale: big ? '1.12' : '1.14', offset: 0.55 }, { scale: '1' }], { duration: big ? 560 : 420, easing: SPRING_OUT });
}

/** A gentle wobble: something that can't go here. */
export function shake(inner, reduced) {
  if (!inner?.animate || reduced) return;
  inner.animate([{ translate: '0 0' }, { translate: '-6px 0' }, { translate: '5px 0' }, { translate: '-3px 0' }, { translate: '0 0' }], { duration: 360, easing: 'ease-out' });
}

/** A ring spreads out of a bubble (something was added to it). */
export function ripple(inner, reduced) {
  if (!inner || reduced) return;
  const r = document.createElement('div');
  r.className = 'tm-ripple';
  inner.appendChild(r);
  done(r.animate([{ scale: '1', opacity: 0.55 }, { scale: '1.45', opacity: 0 }], { duration: 650, easing: 'cubic-bezier(.2,.7,.3,1)' }), () => r.remove());
}

/** A few sparks fly from a point (world coordinates, in the effects layer). */
export function sparks(fx, x, y, color, reduced, n = 7) {
  if (!fx || reduced) return;
  for (let i = 0; i < n; i++) {
    const c = document.createElementNS(SVG, 'circle');
    c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', String(2 + (i % 3) * 0.8));
    c.setAttribute('class', 'tm-spark');
    c.style.fill = color;
    fx.appendChild(c);
    const a = (i / n) * Math.PI * 2 + 0.4, d = 22 + (i % 3) * 10;
    done(c.animate([{ transform: 'translate(0,0)', opacity: 1 }, { transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d + 6}px)`, opacity: 0 }], { duration: 520 + (i % 3) * 90, easing: 'cubic-bezier(.1,.7,.3,1)' }), () => c.remove());
  }
}

/** A string snaps: its two halves recoil towards their ends and fade. */
export function snap(fx, d, color, reduced) {
  if (!fx || !d) return;
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  p.setAttribute('pathLength', '100');
  p.setAttribute('class', 'tm-string tm-snapping');
  p.style.stroke = color;
  fx.appendChild(p);
  if (reduced) { done(p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200 }), () => p.remove()); return; }
  done(p.animate([
    { strokeDasharray: '50 0 50', opacity: 1 },
    { strokeDasharray: '30 40 30', opacity: 0.9, offset: 0.25 },
    { strokeDasharray: '4 92 4', opacity: 0 },
  ], { duration: 460, easing: 'cubic-bezier(.2,.8,.2,1)' }), () => p.remove());
}

/** A string draws itself from the theme to the code. */
export function drawOn(path, reduced, delay = 0) {
  if (!path?.animate || reduced) return;
  path.animate([{ strokeDasharray: '0 100' }, { strokeDasharray: '100 0' }], { duration: 380, delay, easing: 'cubic-bezier(.3,.8,.3,1)', fill: 'backwards' });
}

/** Something leaves the map: shrink and fade, then remove. */
export function vanish(el, reduced) {
  const inner = el.firstElementChild || el;
  if (!inner.animate || reduced) { el.remove(); return; }
  el.style.pointerEvents = 'none';
  done(inner.animate([{ scale: '1', opacity: 1 }, { scale: '0.3', opacity: 0 }], { duration: 260, easing: 'ease-in' }), () => el.remove());
}

/** Folded into a collapsed bubble: it flies to the bubble and shrinks away (a quick fade with reduced motion). */
export function swallow(el, to, reduced) {
  const inner = el.firstElementChild || el;
  el.style.pointerEvents = 'none';
  if (!el.animate) { el.remove(); return; }
  if (reduced || !to) { done(inner.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }), () => el.remove()); return; }
  done(el.animate([{ transform: el.style.transform }, { transform: `translate3d(${to.x}px, ${to.y}px, 0)` }], { duration: 360, easing: 'cubic-bezier(.55,0,.8,.2)' }), () => el.remove());
  inner.animate([{ scale: '1', opacity: 1 }, { scale: '0.25', opacity: 0.15 }], { duration: 360, easing: 'ease-in', fill: 'forwards' });
}

/** The opening: bubbles bloom out from the middle, then strings draw out and chips pop. */
export function bloom(renderer, model, lay, reduced) {
  const count = model.themes.length + model.codes.filter(c => c.onMap).length;
  if (reduced || count > 250) return;
  let cx = 0, cy = 0, n = 0;
  for (const p of lay.themes.values()) { cx += p.x; cy += p.y; n++; }
  if (n) { cx /= n; cy /= n; }
  const delayOf = (p) => Math.min(520, Math.sqrt((p.x - cx) ** 2 + (p.y - cy) ** 2) * 0.35);
  for (const t of model.themes) {
    const inner = renderer.inner(`t:${t.id}`);
    const p = lay.themes.get(t.id);
    if (!inner || !p) continue;
    inner.animate([{ scale: '0', opacity: 0 }, { scale: '1.08', opacity: 1, offset: 0.6 }, { scale: '1', opacity: 1 }], { duration: 640, delay: delayOf(p), easing: SPRING_OUT, fill: 'backwards' });
  }
  for (const c of model.codes) {
    const inner = renderer.inner(`c:${c.id}`);
    const p = lay.codes.get(c.id);
    if (!inner || !p) continue;
    inner.animate([{ scale: '0', opacity: 0 }, { scale: '1.1', opacity: 1, offset: 0.6 }, { scale: '1', opacity: 1 }], { duration: 480, delay: 260 + delayOf(p), easing: SPRING_OUT, fill: 'backwards' });
  }
  for (const s of model.strings) {
    const p = renderer.strings.get(s.id);
    const q = lay.codes.get(s.codeId);
    if (p && q) drawOn(p, false, 200 + delayOf(q));
  }
  for (const b of model.branches) {
    const p = renderer.branches.get(b.id);
    const q = lay.themes.get(b.childId);
    if (p && q) drawOn(p, false, 120 + delayOf(q));
  }
}

/** A short message at the bottom of the map, with an optional action (Undo). */
export function toast(container, text, { action = null, onAction = null, ms = 8000 } = {}) {
  if (!container) return null;
  const el = document.createElement('div');
  el.className = 'tm-toast';
  el.setAttribute('role', 'status');
  const span = document.createElement('span');
  span.textContent = text;
  el.appendChild(span);
  if (action && onAction) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tm-toast-action';
    b.textContent = action;
    b.addEventListener('click', () => { onAction(); close(); });
    el.appendChild(b);
  }
  container.appendChild(el);
  while (container.children.length > 3) container.firstElementChild.remove();
  el.animate?.([{ translate: '0 12px', opacity: 0 }, { translate: '0 0', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
  let timer = setTimeout(close, ms);
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', () => { timer = setTimeout(close, 3000); });
  function close() {
    clearTimeout(timer);
    if (!el.isConnected) return;
    done(el.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 180 }), () => el.remove());
  }
  return { close };
}

/** Tell screen readers what just happened. */
export function announce(live, text) {
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = text; }, 30);
}
