/* GuestMint — the recording recovery vault (on-device only).
   When a session finishes, each finished track blob is ALSO kept in
   this browser's IndexedDB, so it is still here — listed in the
   "Recordings on this device" panel — after the studio screen is
   closed, until the user downloads it or deletes it. Nothing is
   uploaded: IndexedDB never leaves this device.
   Honest scope: this keeps FINISHED tracks (a recording that was
   stopped and assembled). It does not claim to recover a recording
   from a tab that crashed mid-take — those chunks never became a
   finished track.
   The store logic takes a small async backend ({put,getAll,remove})
   so tests drive it with an in-memory stub; the browser backend below
   is a thin IndexedDB adapter over the same interface. */

export const VAULT_DB = 'guestmint-vault';
export const VAULT_STORE = 'tracks';
export const VAULT_LIMIT = 10;

let idCounter = 0;
/* Stable, sortable-enough ids without any server: time + counter. */
export function makeVaultId(now = Date.now()) {
  idCounter = (idCounter + 1) % 100000;
  return `t${now.toString(36)}-${idCounter.toString(36)}`;
}

function cleanStr(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/* Normalise a finished track into a vault record. The blob is kept
   as-is (IndexedDB stores Blobs natively); a record without a real
   blob (with a numeric size) is refused — the vault never lists a
   track that is not actually there. */
export function sanitizeVaultRecord(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const blob = raw.blob;
  if (!blob || typeof blob.size !== 'number' || !(blob.size > 0)) return null;
  const savedAt = Number(raw.savedAt);
  return {
    id: cleanStr(raw.id, 64) || makeVaultId(now),
    title: cleanStr(raw.title, 120) || 'GuestMint track',
    person: cleanStr(raw.person, 40),
    roleName: cleanStr(raw.roleName, 40) || 'track',
    filename: cleanStr(raw.filename, 160),
    ext: cleanStr(raw.ext, 10) || 'webm',
    mime: cleanStr(raw.mime, 80) || blob.type || '',
    size: blob.size,
    savedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : now,
    blob,
  };
}

/* Save a finished track, then enforce the cap (newest kept). Returns
   the stored record, or null when the track/backend refused. */
export async function saveToVault(backend, raw, now = Date.now()) {
  const rec = sanitizeVaultRecord(raw, now);
  if (!rec || !backend) return null;
  try {
    await backend.put(rec);
    const all = await listVault(backend);
    for (const extra of all.slice(VAULT_LIMIT)) {
      try { await backend.remove(extra.id); } catch (e) { /* cap is best-effort */ }
    }
    return rec;
  } catch (e) { return null; }
}

/* All vault records, newest first. Corrupt/foreign rows are dropped. */
export async function listVault(backend) {
  if (!backend) return [];
  try {
    const rows = await backend.getAll();
    if (!Array.isArray(rows)) return [];
    return rows.map(r => sanitizeVaultRecord(r)).filter(Boolean)
      .sort((a, b) => b.savedAt - a.savedAt);
  } catch (e) { return []; }
}

export async function deleteFromVault(backend, id) {
  if (!backend || !id) return false;
  try { await backend.remove(id); return true; } catch (e) { return false; }
}

/* In-memory backend with the same interface — used by the unit tests
   as the storage stub, and as a graceful fallback if IndexedDB is
   unavailable (the vault then lasts only for this page view, and the
   UI wording never promises more than the panel shows). */
export function createMemoryBackend() {
  const m = new Map();
  return {
    async put(rec) { m.set(rec.id, rec); },
    async getAll() { return [...m.values()]; },
    async remove(id) { m.delete(id); },
  };
}

/* The real browser backend: one object store, keyed by record id. */
export function createIndexedDbBackend(indexedDBFactory) {
  const idb = indexedDBFactory || (typeof indexedDB !== 'undefined' ? indexedDB : null);
  if (!idb) return null;
  const open = () => new Promise((resolve, reject) => {
    const req = idb.open(VAULT_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(VAULT_STORE)) req.result.createObjectStore(VAULT_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const withStore = async (mode, fn) => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(VAULT_STORE, mode);
        const out = fn(tx.objectStore(VAULT_STORE));
        tx.oncomplete = () => resolve(out && out._value);
        tx.onerror = () => reject(tx.error);
        if (out && typeof out === 'object' && 'onsuccess' in out) {
          out.onsuccess = () => { out._value = out.result; };
          out.onerror = () => reject(out.error);
        }
      });
    } finally { db.close(); }
  };
  return {
    put: rec => withStore('readwrite', store => { store.put(rec); }),
    getAll: () => withStore('readonly', store => store.getAll()),
    remove: id => withStore('readwrite', store => { store.delete(id); }),
  };
}
