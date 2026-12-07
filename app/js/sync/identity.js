/**
 * Who and where: this browser's device id, and which coder you are in a
 * project. Tests can run two "computers" in one browser by naming their
 * iframes `koali-test:{"device":…,"user":…,"ns":…}`; `ns` keeps their local
 * storage, caches and locks apart.
 */
import { uuid } from '../utils/uuid.js';

function overrides() {
  try {
    if (typeof window !== 'undefined' && typeof window.name === 'string' && window.name.startsWith('koali-test:')) return JSON.parse(window.name.slice(11));
  } catch { /* not a test frame */ }
  return {};
}

export const namespace = () => overrides().ns || '';

/** localStorage, kept apart per test "computer" (no difference in normal use). */
export const storeGet = (key) => ls(key);
export const storeSet = (key, value) => { ls(key, value); };

function ls(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(namespace() + key);
    if (value === null) localStorage.removeItem(namespace() + key);
    else localStorage.setItem(namespace() + key, value);
  } catch { return null; }
  return value;
}

/** This browser's device id (made once and remembered). */
export function deviceId() {
  const o = overrides();
  if (o.device) return o.device;
  let d = ls('koali-device');
  if (!d) { d = uuid(); ls('koali-device', d); }
  return d;
}

/**
 * Keep using `id` as this browser's device id from now on: after another
 * computer turned out to share this browser's id (a copied profile), this one
 * moved to a new id, and it should stay there rather than collide again.
 */
export function saveDeviceId(id) {
  if (overrides().device || !id) return;
  ls('koali-device', id);
}

/** Your coder id in a project: one you picked for it here, else your Koali identity. */
export function userFor(projectId, globalUser) {
  const o = overrides();
  if (o.user) return o.user;
  return ls(`koali-identity:${projectId}`) || globalUser?.id || null;
}

export function rememberIdentity(projectId, userId) { ls(`koali-identity:${projectId}`, userId); }
export function hasChosenIdentity(projectId) { return !!overrides().user || !!ls(`koali-identity:${projectId}`); }
