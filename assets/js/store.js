/* GuestMint — on-device persistence (pure, unit-tested in
   tests/run-tests.mjs). Everything here lives in the visitor's own
   browser localStorage: the host's saved session setup (name, episode
   title, device-check choices) and a history of finished sessions.
   Nothing is ever sent anywhere — there is no GuestMint server.
   Functions take a Storage-like object ({getItem,setItem,removeItem})
   so tests can pass a fake; every read/write is failure-tolerant
   (private mode, quota, corrupt JSON all degrade to "nothing saved"). */

export const SETUP_KEY = 'guestmint.setup.v1';
export const HISTORY_KEY = 'guestmint.history.v1';
export const HISTORY_LIMIT = 20;

/* The device-check ("pre-flight") state, in the app's own terms: which
   camera and microphone were picked, and whether the host chose
   "Continue without camera" (audio only). */
export function emptySetup() {
  return { hostName: '', showTitle: '', camId: '', micId: '', audioOnly: false };
}

function cleanStr(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/* Normalise anything found in storage into a safe setup object.
   Length caps match the lobby inputs (name 40, episode title 80). */
export function sanitizeSetup(raw) {
  if (!raw || typeof raw !== 'object') return emptySetup();
  return {
    hostName: cleanStr(raw.hostName, 40),
    showTitle: cleanStr(raw.showTitle, 80),
    camId: cleanStr(raw.camId, 200),
    micId: cleanStr(raw.micId, 200),
    audioOnly: raw.audioOnly === true,
  };
}

export function hasSetup(setup) {
  return !!(setup && (setup.hostName || setup.showTitle));
}

export function loadSetup(storage) {
  try {
    const raw = storage && storage.getItem(SETUP_KEY);
    return sanitizeSetup(raw ? JSON.parse(raw) : null);
  } catch (e) { return emptySetup(); }
}

/* Merge a patch into the saved setup and persist it. Returns the
   sanitized setup actually stored, or null if storage failed. */
export function saveSetup(storage, patch) {
  try {
    const next = sanitizeSetup({ ...loadSetup(storage), ...(patch || {}) });
    storage.setItem(SETUP_KEY, JSON.stringify(next));
    return next;
  } catch (e) { return null; }
}

export function clearSetup(storage) {
  try { storage.removeItem(SETUP_KEY); return true; } catch (e) { return false; }
}

/* One finished session, built only from data the app itself produced
   while recording: when it ended (ms epoch), the episode title, the
   other person's name, this side's role, and the recording's length
   in seconds (the same clock the on-screen timer showed). */
export function sanitizeHistoryEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const at = Number(raw.at);
  const durationSec = Number(raw.durationSec);
  if (!Number.isFinite(at) || at <= 0) return null;
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
  return {
    at,
    showTitle: cleanStr(raw.showTitle, 80) || 'GuestMint Session',
    otherName: cleanStr(raw.otherName, 40),
    role: raw.role === 'guest' ? 'guest' : 'host',
    durationSec,
  };
}

export function loadHistory(storage) {
  try {
    const raw = storage && storage.getItem(HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list.map(sanitizeHistoryEntry).filter(Boolean).slice(0, HISTORY_LIMIT);
  } catch (e) { return []; }
}

/* Prepend a finished session (newest first), capped at HISTORY_LIMIT.
   Returns the stored list; an invalid entry leaves the list unchanged. */
export function addHistoryEntry(storage, entry) {
  const clean = sanitizeHistoryEntry(entry);
  const list = loadHistory(storage);
  if (!clean) return list;
  const next = [clean, ...list].slice(0, HISTORY_LIMIT);
  try { storage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch (e) { /* keep in-memory list */ }
  return next;
}

export function clearHistory(storage) {
  try { storage.removeItem(HISTORY_KEY); return true; } catch (e) { return false; }
}
