import { uuid } from '../utils/uuid.js';
import { csvEscape } from '../utils/csv.js';

export const CODE_COLORS = [
  '#E63946', '#457B9D', '#2A9D8F', '#E9C46A', '#F4A261',
  '#264653', '#6A4C93', '#1982C4', '#8AC926', '#FF595E',
  '#FFCA3A', '#6A0572', '#AB83A1', '#F15BB5', '#00BBF9',
  '#00F5D4', '#9B5DE5', '#FEE440', '#F72585', '#4CC9F0'
];

/**
 * The palette colour used least among `used` (ties: palette order), so new
 * items get varied colours however often the page is reloaded.
 */
export function leastUsedColor(palette, used = []) {
  const counts = new Map(palette.map(c => [c, 0]));
  for (const c of used) {
    const k = typeof c === 'string' ? c.trim().toUpperCase() : null;
    if (k && counts.has(k)) counts.set(k, counts.get(k) + 1);
  }
  let best = palette[0];
  for (const c of palette) if (counts.get(c) < counts.get(best)) best = c;
  return best;
}

/** A colour for a new code: the least used among `existingCodes` (the project's codes). */
export function nextColor(existingCodes = []) {
  return leastUsedColor(CODE_COLORS, existingCodes.map(c => c?.color));
}

export function createCode(name, description, color, parentId, userId) {
  const now = new Date().toISOString();
  return {
    id: uuid(),
    name: name || 'New Code',
    description: description || '',
    color: color || nextColor(),
    parentId: parentId || null,
    created: now,
    createdBy: userId,
    modified: now,
    modifiedBy: userId,
    children: [],
    deleted: false
  };
}

export function addCodeToList(codes, newCode) {
  const updated = [...codes, newCode];
  if (newCode.parentId) {
    const parent = updated.find(c => c.id === newCode.parentId);
    if (parent && !parent.children.includes(newCode.id)) {
      parent.children = [...parent.children, newCode.id];
    }
  }
  return updated;
}

export function updateCode(codes, codeId, changes, userId) {
  return codes.map(c => {
    if (c.id === codeId) {
      return { ...c, ...changes, modified: new Date().toISOString(), modifiedBy: userId };
    }
    return c;
  });
}

export function deleteCode(codes, codeId) {
  // Mark as deleted, remove from parent's children
  let updated = codes.map(c => {
    if (c.id === codeId) return { ...c, deleted: true };
    if (c.children.includes(codeId)) {
      return { ...c, children: c.children.filter(id => id !== codeId) };
    }
    return c;
  });
  // Also mark child codes as deleted (recursive)
  const toDelete = [codeId];
  let found = true;
  while (found) {
    found = false;
    for (const c of updated) {
      if (!c.deleted && toDelete.includes(c.parentId)) {
        toDelete.push(c.id);
        found = true;
      }
    }
  }
  return updated.map(c => toDelete.includes(c.id) ? { ...c, deleted: true } : c);
}

/** True if `id` is `ancestorId` itself or sits anywhere below it (cycle-safe). */
export function isSelfOrDescendant(codes, ancestorId, id) {
  const byId = new Map(codes.map(c => [c.id, c]));
  const seen = new Set();
  for (let cur = id; cur != null && !seen.has(cur); cur = byId.get(cur)?.parentId) {
    if (cur === ancestorId) return true;
    seen.add(cur);
  }
  return false;
}

/** Recompute every code's children[] from parentId, so the two can never disagree. */
function withChildrenFromParents(codes) {
  const kids = new Map();
  for (const c of codes) if (!c.deleted && c.parentId != null) {
    if (!kids.has(c.parentId)) kids.set(c.parentId, []);
    kids.get(c.parentId).push(c.id);
  }
  return codes.map(c => {
    const next = kids.get(c.id) || [];
    const prev = c.children || [];
    return prev.length === next.length && prev.every((id, i) => id === next[i]) ? c : { ...c, children: next };
  });
}

/**
 * Move a code under a new parent (null = top level). Moving a code into itself
 * or one of its own sub-codes would make a loop, so that returns the codes unchanged.
 */
export function moveCode(codes, codeId, newParentId) {
  if (newParentId != null && isSelfOrDescendant(codes, codeId, newParentId)) return codes;
  return withChildrenFromParents(codes.map(c => (c.id === codeId ? { ...c, parentId: newParentId || null } : c)));
}

/**
 * Merge one code into another: the source is retired and its sub-codes move to
 * the target. If the target is one of the source's own sub-codes, the sub-code
 * on the path to it moves up to the source's parent instead, so no loop forms.
 */
export function mergeCodes(codes, sourceCodeId, targetCodeId) {
  const source = codes.find(c => c.id === sourceCodeId);
  const sourceParent = source ? source.parentId ?? null : null;
  const updated = codes.map(c => {
    if (c.id === sourceCodeId) return { ...c, deleted: true };
    if (c.parentId === sourceCodeId) {
      const onPathToTarget = isSelfOrDescendant(codes, c.id, targetCodeId);
      return { ...c, parentId: onPathToTarget ? sourceParent : targetCodeId };
    }
    return c;
  });
  return { codes: withChildrenFromParents(updated), remapping: { [sourceCodeId]: targetCodeId } };
}

/**
 * Active codes as a tree. A code is shown at the top level if its parent is
 * missing or deleted, or if it is itself part of a loop (possible in data from
 * older versions); codes below it keep their place under it.
 */
export function codesToTree(codes) {
  const active = codes.filter(c => !c.deleted);
  const byId = new Map(active.map(c => [c.id, c]));
  const inLoop = (c) => {
    const seen = new Set();
    for (let cur = byId.get(c.parentId); cur; cur = byId.get(cur.parentId)) {
      if (cur.id === c.id) return true;
      if (seen.has(cur.id)) return false; // leads into a loop it isn't part of
      seen.add(cur.id);
    }
    return false;
  };
  const effectiveParent = (c) => (c.parentId != null && byId.has(c.parentId) && !inLoop(c) ? c.parentId : null);
  const childrenOf = new Map();
  for (const c of active) {
    const p = effectiveParent(c);
    if (!childrenOf.has(p)) childrenOf.set(p, []);
    childrenOf.get(p).push(c);
  }
  function buildNode(code) {
    return { ...code, childNodes: (childrenOf.get(code.id) || []).map(buildNode) };
  }
  return (childrenOf.get(null) || []).map(buildNode);
}

export function codesToCSV(codes, segmentCounts = {}) {
  const header = 'Code ID,Code Name,Parent,Description,Color,Created,Created By,Segment Count';
  const rows = codes.filter(c => !c.deleted).map(c => {
    const parent = c.parentId ? (codes.find(p => p.id === c.parentId)?.name || '') : '';
    const count = segmentCounts[c.id] || 0;
    return [c.id, csvEscape(c.name), csvEscape(parent), csvEscape(c.description), c.color, c.created, c.createdBy, count].join(',');
  });
  return [header, ...rows].join('\n');
}

