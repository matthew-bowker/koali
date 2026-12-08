/**
 * Themagic's DOM: theme bubbles and code chips as HTML (crisp text, real
 * focus), strings and branches as SVG underneath. Every item is anchored at
 * its centre (`.tm-node` moved with translate3d) so pops can scale the inner
 * element without touching its position.
 *
 * The renderer only draws; index.js decides where things are.
 */
import { escapeHtml, safeColor } from '../utils/html-safety.js';
import { bubblePaint } from '../models/theme.js';

const SVG = 'http://www.w3.org/2000/svg';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function createRenderer({ layer, ink }) {
  const gBranches = ink.querySelector('.tm-branches');
  const gStrings = ink.querySelector('.tm-strings');
  const gHits = ink.querySelector('.tm-hits');
  const nodes = new Map();   // key ('t:id' | 'c:id') → { el, inner, sig }
  const strings = new Map(); // string id → path
  const hits = new Map();    // string id → a wide, invisible path over it (right-click a string)
  const branches = new Map();

  function bubbleHtml(t, folded) {
    const meta = [plural(t.codeIds.length, 'code', 'codes')];
    if (t.childIds.length) meta.push(plural(t.childIds.length, 'subtheme', 'subthemes'));
    const n = folded ? folded.codes + folded.subthemes : 0;
    return `<div class="tm-bubble-gloss"></div>
      <div class="tm-bubble-name">${escapeHtml(t.name)}</div>
      <div class="tm-bubble-meta">${escapeHtml(meta.join(' · '))}<br>${escapeHtml(plural(t.passages || 0, 'passage', 'passages'))}</div>
      <div class="tm-bubble-ring"></div>${n ? `<div class="tm-bubble-badge" aria-hidden="true">+${n}</div>` : ''}`;
  }
  const foldedText = (f) => [f.codes ? plural(f.codes, 'code', 'codes') : '', f.subthemes ? plural(f.subthemes, 'subtheme', 'subthemes') : ''].filter(Boolean).join(' and ');
  function chipHtml(c) {
    return `<span class="tm-chip-dot" style="background:${safeColor(c.color)}"></span><span class="tm-chip-name">${escapeHtml(c.name)}</span><span class="tm-chip-count">${c.count || ''}</span>`;
  }

  function makeNode(key, cls, attrs) {
    const el = document.createElement('div');
    el.className = 'tm-node';
    el.dataset.key = key;
    const inner = document.createElement('div');
    inner.className = cls;
    for (const [k, v] of Object.entries(attrs)) inner.setAttribute(k, v);
    el.appendChild(inner);
    layer.appendChild(el);
    return { el, inner, sig: '' };
  }

  function svgPath(cls, parent) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('class', cls);
    p.setAttribute('pathLength', '100');
    parent.appendChild(p);
    return p;
  }

  return {
    nodes, strings, branches, hits,
    /**
     * Make the DOM match the model (less what `view` hides: a person's
     * collapsed themes). Returns what appeared and disappeared, so the caller
     * can animate it.
     */
    sync(model, view = null) {
      const hidden = view?.hidden || new Set();
      const folded = (id) => (view?.collapsed?.has(id) ? view.inside.get(id) || { codes: 0, subthemes: 0 } : null);
      const added = { themes: [], codes: [], strings: [], branches: [] };
      const removed = { themes: [], codes: [], strings: [], branches: [] };
      const want = new Set();
      for (const t of model.themes) {
        const key = `t:${t.id}`;
        if (hidden.has(key)) continue;
        want.add(key);
        let n = nodes.get(key);
        if (!n) {
          n = makeNode(key, 'tm-bubble', { tabindex: '-1', role: 'button', 'data-theme-id': t.id });
          nodes.set(key, n);
          added.themes.push(t.id);
        }
        const color = safeColor(t.color, '#8B5CF6');
        const f = folded(t.id);
        const sig = `${t.name}|${color}|${t.r}|${t.codeIds.length}|${t.childIds.length}|${t.passages}|${t.depth}|${f ? `${f.codes}/${f.subthemes}` : ''}`;
        if (!n.toggle) {
          // Collapse/expand: a small button on the bubble (the keyboard and screen readers use C and the menus).
          n.toggle = document.createElement('button');
          n.toggle.type = 'button';
          n.toggle.className = 'tm-collapse-btn tm-ui';
          n.toggle.tabIndex = -1;
          n.toggle.setAttribute('aria-hidden', 'true');
          n.toggle.dataset.themeId = t.id;
          n.el.appendChild(n.toggle);
        }
        if (n.sig !== sig) {
          n.sig = sig;
          n.el.classList.toggle('tm-collapsed', !!f);
          n.el.classList.toggle('tm-can-collapse', !!(t.codeIds.length || t.childIds.length));
          n.toggle.textContent = f ? '+' : '\u2212';
          n.toggle.title = f ? `Expand \u201C${t.name}\u201D` : `Collapse \u201C${t.name}\u201D`;
          n.toggle.style.setProperty('--r', `${t.r}px`);
          n.inner.innerHTML = bubbleHtml(t, f);
          const paint = bubblePaint(color);
          n.inner.style.setProperty('--c', color);
          n.inner.style.setProperty('--fill', paint.fill);
          n.inner.style.setProperty('--ink', paint.ink);
          n.inner.style.width = n.inner.style.height = `${2 * t.r}px`;
          n.inner.style.margin = `${-t.r}px 0 0 ${-t.r}px`;
          n.inner.classList.toggle('tm-sub', t.depth > 0);
          n.inner.setAttribute('aria-label', `Theme ${t.name}: ${plural(t.codeIds.length, 'code', 'codes')}, ${plural(t.passages || 0, 'passage', 'passages')}${t.childIds.length ? `, ${plural(t.childIds.length, 'subtheme', 'subthemes')}` : ''}${f ? `; collapsed${foldedText(f) ? `, ${foldedText(f)} hidden` : ''}; press C to expand` : ''}`);
        }
      }
      for (const c of model.codes) {
        if (!c.onMap) continue;
        const key = `c:${c.id}`;
        if (hidden.has(key)) continue;
        want.add(key);
        let n = nodes.get(key);
        if (!n) {
          n = makeNode(key, 'tm-chip', { tabindex: '-1', role: 'button', 'data-code-id': c.id });
          nodes.set(key, n);
          added.codes.push(c.id);
        }
        const sig = `${c.name}|${c.color}|${c.count}|${c.w}|${c.themeIds.length}`;
        if (n.sig !== sig) {
          n.sig = sig;
          n.inner.innerHTML = chipHtml(c);
          n.inner.style.width = `${c.w}px`;
          n.inner.style.height = `${c.h}px`;
          n.inner.style.margin = `${-c.h / 2}px 0 0 ${-c.w / 2}px`;
          n.inner.title = c.name;
          n.inner.setAttribute('aria-label', `Code ${c.name}: ${plural(c.count || 0, 'passage', 'passages')}${c.themeIds.length ? `, in ${plural(c.themeIds.length, 'theme', 'themes')}` : ', not in a theme'}`);
        }
        n.inner.classList.toggle('tm-loose', !c.themeIds.length);
      }
      for (const [key, n] of nodes) {
        if (want.has(key)) continue;
        nodes.delete(key);
        (key.startsWith('t:') ? removed.themes : removed.codes).push({ id: key.slice(2), el: n.el });
      }
      const wantS = new Set();
      for (const s of model.strings) {
        if (hidden.has(`c:${s.codeId}`) || (hidden.has(`t:${s.themeId}`) && !view?.insideStrings.has(s.id))) continue;
        wantS.add(s.id);
        strings.get(s.id)?.classList.toggle('tm-string-inside', !!view?.insideStrings.has(s.id));
        if (strings.has(s.id)) continue;
        const p = svgPath('tm-string', gStrings);
        p.dataset.theme = s.themeId; p.dataset.code = s.codeId;
        p.classList.toggle('tm-string-inside', !!view?.insideStrings.has(s.id));
        strings.set(s.id, p);
        const h = document.createElementNS(SVG, 'path');
        h.setAttribute('class', 'tm-string-hit');
        h.dataset.theme = s.themeId; h.dataset.code = s.codeId;
        gHits.appendChild(h);
        hits.set(s.id, h);
        added.strings.push(s.id);
      }
      for (const [id, p] of strings) {
        if (wantS.has(id)) continue;
        strings.delete(id);
        hits.get(id)?.remove(); hits.delete(id);
        removed.strings.push({ id, el: p });
      }
      const wantB = new Set();
      for (const b of model.branches) {
        if (hidden.has(`t:${b.childId}`)) continue;
        wantB.add(b.id);
        if (branches.has(b.id)) continue;
        const p = svgPath('tm-branch', gBranches);
        p.dataset.theme = b.childId; p.dataset.parent = b.parentId;
        branches.set(b.id, p);
        added.branches.push(b.id);
      }
      for (const [id, p] of branches) if (!wantB.has(id)) { branches.delete(id); removed.branches.push({ id, el: p }); }
      // Colours follow the theme (strings) and the parent (branches).
      for (const s of model.strings) { const p = strings.get(s.id); if (p) p.style.stroke = safeColor(model.themeById.get(s.themeId)?.color, '#8B5CF6'); }
      for (const b of model.branches) { const p = branches.get(b.id); if (p) p.style.stroke = safeColor(model.themeById.get(b.parentId)?.color, '#8B5CF6'); }
      return { added, removed };
    },
    move(key, x, y) {
      const n = nodes.get(key);
      if (n) n.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    },
    inner: (key) => nodes.get(key)?.inner || null,
    clear() {
      for (const n of nodes.values()) n.el.remove();
      for (const p of strings.values()) p.remove();
      for (const p of hits.values()) p.remove();
      for (const p of branches.values()) p.remove();
      nodes.clear(); strings.clear(); hits.clear(); branches.clear();
    },
  };
}
