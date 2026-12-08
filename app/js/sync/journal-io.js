/**
 * Reading and writing the shared folder's sync files for one open project:
 *   koali/baseline/*.json            read once
 *   koali/coders/<device>/head.json  this device writes its own; reads everyone's
 *   koali/coders/<device>/sealed-n   immutable older parts of a journal, read once
 *   koali/presence/<device>.json     who's here
 *
 * Every parseable journal under coders/ is merged, including cloud
 * "conflicted copies": merging only keeps the newest value of each field, so
 * an extra copy can add information but never take any away.
 */
import { getDir, list, readText, stat, writeFile, writePath } from './fs.js';
import { parseJournal, parseBaseline, serializeJournal } from './schema.js';
import { aheadBy } from './hlc.js';
import { uuid } from '../utils/uuid.js';

export const SEAL_BYTES = 256 * 1024;
const FULL_RESCAN_MS = 60000;
const SKEW_NOTICE_MS = 60 * 60 * 1000;

export function createJournalIO({ root, engine, now = () => Date.now(), onEvent = () => {}, sealBytes = SEAL_BYTES }) {
  const seen = new Map();      // path → { lastModified, size }
  const sealedRead = new Set(); // sealed paths already merged
  const presence = new Map();  // device → { userId, name, at }
  const status = { unreadable: new Set(), torn: new Set(), lastPoll: 0, lastFlush: 0, newer: false };
  let known = null;             // { writer, seq } of our head as we last adopted or wrote it
  let ownHeadProblem = false;   // our head exists but couldn't be read at open: never overwrite it
  let lastFullScan = 0;
  let writes = 0;               // local journal changes, to know whether a flush caught everything
  engine.onChange((ev) => { if (ev.local) writes++; });

  const ownDir = () => `koali/coders/${engine.device}`;

  async function readBaselines() {
    const dir = await getDir(root, 'koali/baseline');
    for (const [name, handle] of await list(dir)) {
      if (handle.kind !== 'file' || !name.endsWith('.json')) continue;
      const path = `koali/baseline/${name}`;
      if (sealedRead.has(path)) continue;
      try {
        const r = await readText(dir, name);
        const p = r && parseBaseline(r.text);
        if (p?.ok) { engine.mergeFile(p.baseline.entities, { device: 'baseline' }); sealedRead.add(path); status.unreadable.delete(path); }
        else if (p?.reason === 'newer') markNewer();
        else status.torn.add(path);
      } catch { status.unreadable.add(path); }
    }
  }

  function markNewer() {
    if (!status.newer) { status.newer = true; engine.setReadOnly('newer-version'); onEvent({ type: 'newer-version' }); }
  }

  /** Pick up where this device's last session left off. */
  async function openOwn() {
    ownHeadProblem = false;
    const dir = await getDir(root, ownDir());
    if (!dir) return;
    let r;
    try { r = await readText(dir, 'head.json'); } catch { ownHeadProblem = true; return; } // e.g. not downloaded yet
    if (!r) return;
    const p = parseJournal(r.text);
    if (!p.ok) { if (p.reason === 'newer') markNewer(); else ownHeadProblem = true; return; }
    if (p.journal.projectId && p.journal.projectId !== engine.projectId) { ownHeadProblem = true; return; }
    engine.adoptOwn(p.journal);
    known = { writer: p.journal.writer, seq: p.journal.seq };
  }

  function mergeJournal(path, j, deviceFromPath) {
    const device = j.device || deviceFromPath;
    engine.mergeFile(j.entities, { device, user: j.user, seq: j.seq, written: j.written });
    // A teammate's computer clock far ahead makes their changes look newer than they are.
    let maxAhead = 0;
    for (const fields of Object.values(j.entities)) for (const [n, t] of Object.entries(fields)) if (n !== '_i' && n !== '_ic') maxAhead = Math.max(maxAhead, aheadBy(t[1], now()));
    if (maxAhead > SKEW_NOTICE_MS) onEvent({ type: 'clock-skew', device, user: j.user, aheadMs: maxAhead });
  }

  /** Read whatever changed since the last poll. Returns the number of files merged. */
  async function poll({ full = false } = {}) {
    const t = now();
    const fullScan = full || t - lastFullScan > FULL_RESCAN_MS;
    if (fullScan) lastFullScan = t;
    let merged = 0;
    await readBaselines(); // any that weren't readable before (still downloading)
    const codersDir = await getDir(root, 'koali/coders');
    for (const [devName, devHandle] of await list(codersDir)) {
      if (devHandle.kind !== 'directory') continue;
      for (const [name, fh] of await list(devHandle)) {
        if (fh.kind !== 'file' || !/\.json$/i.test(name)) continue;
        const path = `koali/coders/${devName}/${name}`;
        const own = devName === engine.device && name === 'head.json';
        if (own) continue; // we are its only writer and hold it in memory
        if (sealedRead.has(path)) continue;
        const st = await stat(fh);
        if (!st) { status.unreadable.add(path); continue; }
        const prev = seen.get(path);
        if (!fullScan && prev && prev.lastModified === st.lastModified && prev.size === st.size) continue;
        let text;
        try { text = await st.file.text(); } catch { status.unreadable.add(path); continue; }
        status.unreadable.delete(path);
        const p = parseJournal(text);
        if (!p.ok) {
          if (p.reason === 'newer') markNewer();
          else if (p.reason === 'torn') status.torn.add(path); // keep the last good copy we merged
          continue;
        }
        status.torn.delete(path);
        seen.set(path, { lastModified: st.lastModified, size: st.size });
        mergeJournal(path, p.journal, devName);
        if (/^sealed-\d+\.json$/.test(name)) sealedRead.add(path);
        merged++;
      }
    }
    await readPresence();
    status.lastPoll = now();
    return merged;
  }

  async function readPresence() {
    const dir = await getDir(root, 'koali/presence');
    for (const [name, fh] of await list(dir)) {
      if (fh.kind !== 'file' || !name.endsWith('.json')) continue;
      const device = name.slice(0, -5);
      if (device === engine.device) continue;
      try {
        const st = await stat(fh);
        if (!st) continue;
        const info = JSON.parse(await st.file.text());
        if (info && typeof info.at === 'string') presence.set(device, { userId: info.userId || null, name: info.name || null, at: info.at });
      } catch { /* a heartbeat mid-write; next poll */ }
    }
  }

  /**
   * Save this device's journal if it changed. We only ever overwrite a head
   * we've read or written ourselves: if another session has written it since
   * (two machines with the same device id, e.g. a copied browser profile), or
   * it exists but can't be read, this session continues as a new device.
   */
  async function flush() {
    if (engine.readOnly || !engine.journal.dirty) return false;
    const startWrites = writes;
    let dir = await getDir(root, ownDir(), { create: true });
    let foreign = ownHeadProblem;
    if (!foreign) {
      let r = null;
      try { r = await readText(dir, 'head.json'); } catch { foreign = true; }
      if (r) {
        const p = parseJournal(r.text);
        if (!p.ok) foreign = true;
        else {
          const ours = p.journal.writer === engine.journal.writer;
          const asAdopted = known && p.journal.writer === known.writer && p.journal.seq === known.seq;
          if (!ours && !asAdopted) {
            foreign = true;
            engine.mergeFile(p.journal.entities, { device: p.journal.device, user: p.journal.user, seq: p.journal.seq });
          }
        }
      }
    }
    if (foreign) {
      engine.fork(uuid(), uuid());
      ownHeadProblem = false;
      known = null;
      onEvent({ type: 'forked', device: engine.device });
      dir = await getDir(root, ownDir(), { create: true });
    }
    let text = engine.journal.serialize();
    if (text.length > sealBytes) {
      // Seal the current fields as an immutable part (never reusing a part's
      // name), then keep in the head only what was written meanwhile.
      const taken = (await list(dir)).map(([n]) => /^sealed-(\d+)\.json$/.exec(n)).filter(Boolean).map(m => Number(m[1]));
      const n = Math.max(engine.journal.sealed, ...taken, 0) + 1;
      const snapshot = engine.journal.snapshot();
      const sealedText = serializeJournal({
        projectId: engine.projectId, device: engine.device, writer: engine.journal.writer, user: engine.user,
        seq: engine.journal.seq, sealed: n, entities: snapshot,
      });
      await writeFile(dir, `sealed-${n}.json`, sealedText);
      const back = await readText(dir, `sealed-${n}.json`);
      if (!back || !parseJournal(back.text).ok) throw new Error('Koali couldn\u2019t verify a saved part of your work. It will try again.');
      sealedRead.add(`${ownDir()}/sealed-${n}.json`);
      engine.journal.sealed_(n, snapshot);
      text = engine.journal.serialize();
    }
    await writeFile(dir, 'head.json', text);
    known = { writer: engine.journal.writer, seq: engine.journal.seq };
    if (writes === startWrites) engine.journal.markClean();
    status.lastFlush = now();
    return true;
  }

  async function heartbeat(name) {
    await writePath(root, `koali/presence/${engine.device}.json`, JSON.stringify({ device: engine.device, userId: engine.user, name: name || null, at: new Date(now()).toISOString() }));
  }

  return {
    readBaselines, openOwn, poll, flush, heartbeat,
    /** Baselines listed but not (yet) readable: the project isn't complete here. */
    baselinesPending: () => [...status.unreadable, ...status.torn].filter(p => p.startsWith('koali/baseline/')),
    presence: () => presence,
    status,
    /** Devices seen in the last `ms`, other than this one. */
    here(ms = 120000) {
      const out = [];
      for (const [device, info] of presence) if (now() - Date.parse(info.at) < ms) out.push({ device, ...info });
      return out;
    },
  };
}
