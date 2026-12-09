/* GuestMint — the whole-session package: one .zip that carries a
   finished session away from the studio and brings it back.
   Contents (all produced on this device; nothing is uploaded):
     session.json      — the manifest below (people, markers, chat)
     session-notes.txt — the show-notes file, same as the .txt export
     chat.txt          — the in-session chat, readable on its own
     tracks/<file>     — every recorded track held on this device
     mix.wav           — the quick mix, when one was made (optional)
   The manifest is the index: it names each track file and whose it
   is, so opening a package can rebuild the studio view faithfully.
   Pure module (Blob only at the outer edges): unit-tested in Node. */
import { createZip, readZip, normaliseZipName } from './zip.js';
import { fmtTime, slugify } from './util.js';

export const SESSION_FORMAT = 'guestmint-session';
export const SESSION_VERSION = 1;
export const MANIFEST_NAME = 'session.json';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/* Where a track lives inside the package. The file name keeps the
   usual GuestMint naming (show_person-role_kind.ext) so a track pulled
   out of the package by hand is still self-describing. */
export function packageTrackPath(filename) {
  return 'tracks/' + normaliseZipName(String(filename || 'track.webm').split('/').pop());
}

/* Build the manifest object from plain session facts. Tracks passed
   in are descriptors ({filename, person, role, kind}) — the caller
   pairs them with their blobs when building the package itself. */
export function buildManifest({ show, recordedAt, durationSec, people, markers, chat, tracks, hasMix }) {
  return {
    format: SESSION_FORMAT,
    version: SESSION_VERSION,
    app: 'GuestMint',
    show: String(show || 'GuestMint Session'),
    recordedAt: new Date(recordedAt || Date.now()).toISOString(),
    durationSec: Math.max(0, Math.round(Number(durationSec) || 0)),
    people: (people || []).map(p => ({ name: String(p.name || 'Guest'), role: String(p.role || 'guest') })),
    markers: (markers || []).map(m => ({
      sec: Math.max(0, Number(m.sec) || 0),
      by: String(m.by || ''),
      label: String(m.label || ''),
    })).sort((a, b) => a.sec - b.sec),
    chat: (chat || []).map(m => ({
      name: String(m.name || ''),
      text: String(m.text || ''),
      // -1 is the "before recording started" sentinel (see formatChatLog);
      // real times clamp at 0, the sentinel survives.
      atSec: Math.max(-1, Number(m.atSec) || 0),
    })),
    tracks: (tracks || []).map(t => ({
      file: packageTrackPath(t.filename),
      person: String(t.person || 'Guest'),
      role: String(t.role || 'guest'),
      kind: String(t.kind || 'original'),
    })),
    mix: hasMix ? 'mix.wav' : null,
    notes: 'session-notes.txt',
  };
}

/* Validate a parsed manifest. Returns {ok, errors:[..]} — every
   problem named in plain words, because the opener shows them. */
export function validateManifest(m) {
  const errors = [];
  if (!m || typeof m !== 'object') return { ok: false, errors: ['session.json is not a session manifest.'] };
  if (m.format !== SESSION_FORMAT) errors.push('That package was not made by GuestMint (format tag missing or different).');
  if (Number(m.version) !== SESSION_VERSION) errors.push('That package uses a session format this version of GuestMint cannot open.');
  if (!Array.isArray(m.tracks) || !m.tracks.length) errors.push('The package lists no recorded tracks.');
  if (Array.isArray(m.tracks)) {
    for (const t of m.tracks) {
      if (!t || typeof t.file !== 'string' || !t.file.startsWith('tracks/')) {
        errors.push('A track entry in the manifest is malformed.');
        break;
      }
      try { normaliseZipName(t.file); } catch (e) { errors.push(e.message); break; }
    }
  }
  return { ok: errors.length === 0, errors };
}

/* The chat as a plain-text file, so it reads fine outside GuestMint. */
export function formatChatLog({ show, recordedAt, chat }) {
  const lines = [
    String(show || 'GuestMint Session') + ' — session chat',
    `Recorded ${recordedAt ? new Date(recordedAt).toLocaleString() : ''} with GuestMint`,
    '',
  ];
  const msgs = chat || [];
  if (!msgs.length) lines.push('(no chat messages)');
  // atSec counts from the moment recording started; a message sent
  // before anyone pressed Record has no such time and shows [--:--].
  for (const m of msgs) lines.push(`[${Number(m.atSec) >= 0 ? fmtTime(m.atSec) : '--:--'}] ${m.name}: ${m.text}`);
  return lines.join('\n');
}

/* The download name for the package itself, from the show title. */
export function packageFilename(show) {
  return slugify(show, 'guestmint-session') + '_session-package.zip';
}

/* Assemble the package. files: [{filename, blob}] for the tracks
   (plus, when present, the mix blob). Returns a Blob (type
   application/zip). All bytes are read on this device only. */
export async function buildSessionPackage({ manifest, notesText, tracks, mixBlob }) {
  const entries = [];
  entries.push({ name: MANIFEST_NAME, data: encoder.encode(JSON.stringify(manifest, null, 2)) });
  entries.push({ name: 'session-notes.txt', data: encoder.encode(String(notesText || '')) });
  entries.push({
    name: 'chat.txt',
    data: encoder.encode(formatChatLog({ show: manifest.show, recordedAt: manifest.recordedAt, chat: manifest.chat })),
  });
  for (const t of tracks || []) {
    const bytes = new Uint8Array(await t.blob.arrayBuffer());
    entries.push({ name: packageTrackPath(t.filename), data: bytes });
  }
  if (mixBlob) {
    entries.push({ name: 'mix.wav', data: new Uint8Array(await mixBlob.arrayBuffer()) });
  }
  const zipBytes = createZip(entries);
  return new Blob([zipBytes], { type: 'application/zip' });
}

/* Open a package the user picked: parse, validate, and hand back the
   manifest plus a Map of entry name → Blob (tracks keep their real
   media type guessed from the extension — the studio's decoder only
   needs the bytes). Throws an Error with a plain message on anything
   wrong, so the UI can say exactly what happened. */
export async function openSessionPackage(fileOrBlob) {
  const bytes = new Uint8Array(await fileOrBlob.arrayBuffer());
  let entries;
  try {
    entries = await readZip(bytes);
  } catch (e) {
    throw new Error(e.message || 'That file could not be read as a session package.');
  }
  const byName = new Map(entries.map(e => [e.name, e.data]));
  const manifestBytes = byName.get(MANIFEST_NAME);
  if (!manifestBytes) throw new Error('That ZIP has no session.json — it is not a GuestMint session package.');
  let manifest;
  try {
    manifest = JSON.parse(decoder.decode(manifestBytes));
  } catch (e) {
    throw new Error('The session.json inside that package is damaged.');
  }
  const { ok, errors } = validateManifest(manifest);
  if (!ok) throw new Error(errors[0]);
  const files = new Map();
  for (const [name, data] of byName) {
    files.set(name, new Blob([data], { type: guessMime(name) }));
  }
  for (const t of manifest.tracks) {
    if (!files.has(t.file)) throw new Error('The package is missing a track it lists: ' + t.file);
  }
  return { manifest, files };
}

export function guessMime(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  if (ext === 'webm') return 'video/webm';
  if (ext === 'mp4') return 'video/mp4';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'txt') return 'text/plain';
  if (ext === 'json') return 'application/json';
  return 'application/octet-stream';
}
