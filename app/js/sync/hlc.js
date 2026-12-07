/**
 * Hybrid logical clocks for per-field "last writer wins".
 *
 * A clock is "<ms:13>:<counter:4>:<deviceId>", compared as a plain string:
 * time first, then a counter for writes in the same millisecond, then the
 * device as a tiebreak. Every local write gets a clock strictly greater than
 * the device's previous write AND the value it is replacing, so your edit
 * always beats what you can see even when a teammate's computer clock is fast.
 */

/** Clock of baseline snapshots (conversion, import): any real edit beats it. */
export const BASELINE_HLC = '0000000000000:0000:baseline';

const MAX_COUNTER = 9999;

export function formatHlc(ms, counter, device) {
  return `${String(ms).padStart(13, '0')}:${String(counter).padStart(4, '0')}:${device}`;
}

/** { ms, counter, device } or null for anything that isn't a clock. */
export function parseHlc(h) {
  if (typeof h !== 'string') return null;
  const m = /^(\d{13}):(\d{4}):(.+)$/.exec(h);
  return m ? { ms: Number(m[1]), counter: Number(m[2]), device: m[3] } : null;
}

export const isHlc = (h) => parseHlc(h) !== null;

/** Milliseconds a clock is ahead of `now` (negative when behind). */
export function aheadBy(h, now = Date.now()) {
  const p = parseHlc(h);
  return p ? p.ms - now : 0;
}

/**
 * A clock source for one device. `next(...floors)` returns a clock greater
 * than every floor given (e.g. the field's current winner) and than anything
 * this clock has handed out before.
 */
export function createClock(device, now = () => Date.now()) {
  let lastMs = 0, lastCounter = -1;
  return {
    device,
    next(...floors) {
      let ms = Math.max(now(), lastMs);
      let counter = ms === lastMs ? lastCounter + 1 : 0;
      for (const f of floors) {
        const p = parseHlc(f);
        if (!p) continue;
        if (p.ms > ms) { ms = p.ms; counter = p.counter + 1; }
        else if (p.ms === ms && p.counter >= counter) counter = p.counter + 1;
      }
      if (counter > MAX_COUNTER) { ms += 1; counter = 0; }
      lastMs = ms; lastCounter = counter;
      return formatHlc(ms, counter, device);
    },
    /** Let the clock know about a clock seen elsewhere (keeps later local writes ahead of it). */
    observe(h) {
      const p = parseHlc(h);
      if (!p) return;
      if (p.ms > lastMs || (p.ms === lastMs && p.counter > lastCounter)) { lastMs = p.ms; lastCounter = p.counter; }
    },
  };
}
