/* GuestMint — pure helpers (unit-tested in tests/run-tests.mjs).
   No DOM, no network: room codes, time formatting, file names. */

/* Unambiguous alphabet: no I, L, O, 0 or 1, so a code read aloud or
   typed from a phone screen never gets confused. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

export function makeRoomCode(rand = Math.random) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)];
  }
  return code;
}

/* Display form: ABC-234 (a dash in the middle, purely cosmetic). */
export function formatRoomCode(code) {
  const c = String(code || '').toUpperCase();
  return c.length === CODE_LENGTH ? c.slice(0, 3) + '-' + c.slice(3) : c;
}

/* Accepts a bare code ("abc234", "ABC-234"), a pasted join link
   ("https://guestmint.pages.dev/?room=ABC234") or a link fragment.
   Returns the normalised 6-char code, or null when it is not one. */
export function parseRoomCode(input) {
  if (input == null) return null;
  let s = String(input).trim();
  if (!s) return null;
  const linkMatch = s.match(/[?&#](?:room|code)=([A-Za-z0-9-]+)/);
  if (linkMatch) s = linkMatch[1];
  s = s.toUpperCase().replace(/[\s-]+/g, '');
  if (s.length !== CODE_LENGTH) return null;
  for (const ch of s) if (!CODE_ALPHABET.includes(ch)) return null;
  return s;
}

/* PeerJS peer id for the host of a room. The guest uses a random id. */
export function peerIdForCode(code) {
  return 'gm-' + String(code).toLowerCase();
}

/* 0 -> "0:00", 65 -> "1:05", 3661 -> "1:01:01" */
export function fmtTime(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(r).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/* Marker maths: a marker pressed at performance-clock time `nowMs` in a
   recording that started at `startMs` sits at this many seconds in. */
export function markerOffsetSec(startMs, nowMs) {
  return Math.max(0, (nowMs - startMs) / 1000);
}

/* A marker's optional label: free text the host typed before pressing
   M, capped so a pasted paragraph cannot bloat the show notes. */
export function sanitizeMarkerLabel(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/* The show-notes text file exported after a session: the chapter
   markers with their timestamps and optional labels, in recording
   order. Pure string building so the exact format is unit-tested. */
export function formatShowNotes({ title, when, names, markers }) {
  const lines = [
    String(title || 'GuestMint Session'),
    `Recorded with GuestMint — ${when || ''}`,
    `Host/guest: ${names || ''}`,
    '',
    'Chapter markers:',
  ];
  const sorted = [...(markers || [])].sort((a, b) => (a.sec || 0) - (b.sec || 0));
  if (!sorted.length) lines.push('  (none)');
  for (const m of sorted) {
    const label = sanitizeMarkerLabel(m.label);
    lines.push(`  ${fmtTime(m.sec)} — ${label ? `${label} ` : ''}(marked by ${m.by || 'Host'})`);
  }
  lines.push(
    '',
    'Reminder: each person’s main track was recorded on their own device.',
    'The host also holds lower-quality live backups of the guests’ voices.',
  );
  return lines.join('\n');
}

/* ---------- Multi-guest rooms: the roster ----------
   A room is the host plus up to MAX_GUESTS guests. The roster is a
   plain array of {id, name, role} in join order (host first); the
   host's browser is the authority and broadcasts it. These helpers
   are pure so the cap and the join/leave maths are unit-tested. */
export const MAX_GUESTS = 5;
export const MAX_PEOPLE = MAX_GUESTS + 1; // host + guests

export function guestCount(people) {
  return (people || []).filter(p => p && p.role === 'guest').length;
}

/* Can one more guest be accepted into this roster? */
export function canAcceptGuest(people, maxGuests = MAX_GUESTS) {
  return guestCount(people) < maxGuests;
}

/* Insert a person, or refresh the entry with the same id (a guest who
   reconnects keeps one tile, not two). Returns a new array; the input
   is not mutated. The host always sorts first, then join order. */
export function upsertPerson(people, person) {
  const list = Array.isArray(people) ? people.filter(p => p && p.id !== person.id) : [];
  list.push({ id: person.id, name: String(person.name || 'Guest'), role: person.role === 'host' ? 'host' : 'guest' });
  list.sort((a, b) => (a.role === 'host' ? 0 : 1) - (b.role === 'host' ? 0 : 1));
  return list;
}

export function removePerson(people, id) {
  return (people || []).filter(p => p && p.id !== id);
}

export function findPerson(people, id) {
  return (people || []).find(p => p && p.id === id) || null;
}

/* "Sara, Omar and Aisha" — for history lines and package manifests. */
export function namesLine(people, { excludeRole = 'host' } = {}) {
  const names = (people || []).filter(p => p && p.role !== excludeRole).map(p => p.name);
  if (!names.length) return '';
  if (names.length === 1) return names[0];
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

export function slugify(text, fallback = 'session') {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || fallback;
}

/* Download file names carry the show + person, e.g.
   "my-show_ali-host_original.webm", "my-show_sara-guest_clean.wav" */
export function trackFilename({ show, person, role, kind, ext }) {
  const parts = [slugify(show, 'guestmint-session'), `${slugify(person, 'guest')}-${slugify(role, 'track')}`];
  if (kind) parts.push(slugify(kind, ''));
  return parts.filter(Boolean).join('_') + '.' + ext;
}
