/**
 * Motion: every item on the map has a displayed position that springs towards
 * its target. Targets are recomputed each frame from the displayed position of
 * whatever carries the item (a code follows its themes, a subtheme its
 * parent), so when a theme moves its codes lag behind and swing into place.
 *
 * Strings sag when slack and pluck (a quick damped wobble) when tied on.
 * One animation-frame loop runs only while something moves.
 */

const STIFF = 190, DAMP = 21;          // a lively spring with a little overshoot
const STIFF_FAST = 900, DAMP_FAST = 60; // reduced motion: there at once, no wobble

export function createSprings({ reduced = () => false } = {}) {
  const items = new Map(); // key → { x, y, vx, vy, tx, ty }

  return {
    has: (key) => items.has(key),
    get: (key) => items.get(key),
    /** Start an item at a position (no animation). */
    place(key, x, y) { items.set(key, { x, y, vx: 0, vy: 0, tx: x, ty: y }); },
    remove(key) { items.delete(key); },
    target(key, x, y) {
      const it = items.get(key);
      if (!it) { items.set(key, { x, y, vx: 0, vy: 0, tx: x, ty: y }); return; }
      it.tx = x; it.ty = y;
    },
    /** Jump an item to where it's going (and stop it). */
    settle(key) { const it = items.get(key); if (it) { it.x = it.tx; it.y = it.ty; it.vx = it.vy = 0; } },
    /** Drive an item directly (being dragged): no spring. */
    hold(key, x, y) {
      const it = items.get(key);
      if (!it) { items.set(key, { x, y, vx: 0, vy: 0, tx: x, ty: y }); return; }
      it.vx = 0; it.vy = 0; it.x = x; it.y = y; it.tx = x; it.ty = y;
    },
    /** Advance every spring by dt seconds. Returns the keys that moved. */
    step(dt) {
      const moved = [];
      const fast = reduced();
      const k = fast ? STIFF_FAST : STIFF, c = fast ? DAMP_FAST : DAMP;
      const h = Math.min(dt, 1 / 30);
      for (const [key, it] of items) {
        const dx = it.tx - it.x, dy = it.ty - it.y;
        if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 && Math.abs(it.vx) < 0.05 && Math.abs(it.vy) < 0.05) {
          if (dx || dy) { it.x = it.tx; it.y = it.ty; it.vx = it.vy = 0; moved.push(key); }
          continue;
        }
        // Two half steps (semi-implicit Euler) keep stiff springs stable at low frame rates.
        for (let s = 0; s < 2; s++) {
          const hh = h / 2;
          it.vx += (k * (it.tx - it.x) - c * it.vx) * hh;
          it.vy += (k * (it.ty - it.y) - c * it.vy) * hh;
          it.x += it.vx * hh;
          it.y += it.vy * hh;
        }
        moved.push(key);
      }
      return moved;
    },
    /** Whether anything is still moving. */
    busy() {
      for (const it of items.values()) {
        if (Math.abs(it.tx - it.x) > 0.05 || Math.abs(it.ty - it.y) > 0.05 || Math.abs(it.vx) > 0.05 || Math.abs(it.vy) > 0.05) return true;
      }
      return false;
    },
    keys: () => items.keys(),
    clear: () => items.clear(),
  };
}

/**
 * How far a string sags (world px), from its rest length and current length,
 * plus a pluck: a wobble that dies away over about half a second.
 */
export function sag(rest, length, pluck = null, now = 0) {
  const slack = Math.max(0, rest - length);
  // A short string barely droops (a long loop under a nearby chip looks like a mess).
  let s = Math.min(40, slack * 0.5, length * 0.28);
  if (pluck) {
    const t = (now - pluck.t0) / 1000;
    if (t >= 0 && t < 0.9) s += pluck.amp * Math.min(1, length / 90) * Math.exp(-t * 6) * Math.cos(t * 2 * Math.PI * 6);
  }
  return s;
}

/** A string from a to b, hanging by `s` (a quadratic curve bowed downwards). */
export function stringPath(a, b, s) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 + s * 2;
  return `M${a.x.toFixed(1)} ${a.y.toFixed(1)}Q${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

/** A loop that calls `frame(dt, now)` every animation frame until it returns false. */
export function createLoop(frame) {
  let raf = 0, last = 0;
  const tick = (now) => {
    const dt = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    raf = 0;
    let more = false;
    try { more = frame(dt, now) !== false; }
    catch (e) { console.error('Themagic frame failed:', e); more = true; } // keep going: the next frame is usually fine
    // One frame pending at most: a wake() from inside this frame may have asked for it already.
    if (more) { if (!raf) raf = requestAnimationFrame(tick); } else if (!raf) last = 0;
  };
  return {
    wake() { if (!raf) raf = requestAnimationFrame(tick); },
    stop() { if (raf) cancelAnimationFrame(raf); raf = 0; last = 0; },
    get running() { return !!raf; },
  };
}
