/* GuestMint unit tests — pure logic only (util + dsp), run in Node.
   Run: npm test */
import {
  makeRoomCode, formatRoomCode, parseRoomCode, peerIdForCode,
  fmtTime, markerOffsetSec, slugify, trackFilename, CODE_ALPHABET,
} from '../assets/js/util.js';
import {
  detectSilenceSpans, planKeepRanges, cleanTrack, noiseGate,
  normalizeGain, applyGain, peakLevel, rmsLevel, encodeWav, waveformPeaks, dbToGain,
} from '../assets/js/dsp.js';
import {
  emptySetup, sanitizeSetup, hasSetup, loadSetup, saveSetup, clearSetup,
  sanitizeHistoryEntry, loadHistory, addHistoryEntry, clearHistory,
  SETUP_KEY, HISTORY_KEY, HISTORY_LIMIT,
} from '../assets/js/store.js';

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.log('  FAIL:', name); } }
function near(a, b, tol, name) { ok(Math.abs(a - b) <= tol, `${name} (got ${a}, want ~${b})`); }

/* ---------- util: room codes ---------- */
{
  // Deterministic rand: always picks the first alphabet char, then last…
  const seq = [0, 0.999, 0, 0.999, 0, 0.999];
  let i = 0;
  const code = makeRoomCode(() => seq[i++ % seq.length]);
  ok(code.length === 6, 'code length 6');
  ok(code[0] === CODE_ALPHABET[0] && code[1] === CODE_ALPHABET[CODE_ALPHABET.length - 1], 'code uses alphabet by rand');
  ok(!/[ILO01]/.test(makeRoomCode()), 'random code has no ambiguous chars');
  ok(formatRoomCode('ABC234') === 'ABC-234', 'formatRoomCode dashes');
  ok(parseRoomCode('ABC-234') === 'ABC234', 'parse dashed');
  ok(parseRoomCode('abc234') === 'ABC234', 'parse lowercase');
  ok(parseRoomCode('https://guestmint.pages.dev/?room=XYZ789') === 'XYZ789', 'parse from link');
  ok(parseRoomCode('ABC23') === null, 'reject short');
  ok(parseRoomCode('ABC230') === null, 'reject 0 (ambiguous)');
  ok(parseRoomCode('ABC23I') === null, 'reject I (ambiguous)');
  ok(parseRoomCode('') === null && parseRoomCode(null) === null, 'reject empty/null');
  ok(peerIdForCode('ABC234') === 'gm-abc234', 'peer id scheme');
}

/* ---------- util: time, markers, names ---------- */
{
  ok(fmtTime(0) === '0:00', 'fmt 0');
  ok(fmtTime(65) === '1:05', 'fmt 65');
  ok(fmtTime(600) === '10:00', 'fmt 600');
  ok(fmtTime(3661) === '1:01:01', 'fmt 3661');
  near(markerOffsetSec(1000, 3500), 2.5, 1e-9, 'marker offset');
  ok(markerOffsetSec(5000, 4000) === 0, 'marker offset clamps at 0');
  ok(slugify('The Morning Show — Ep 12!') === 'the-morning-show-ep-12', 'slugify');
  ok(slugify('') === 'session', 'slugify fallback');
  ok(trackFilename({ show: 'My Show', person: 'Sara', role: 'guest', kind: 'clean', ext: 'wav' }) === 'my-show_sara-guest_clean.wav', 'track filename');
  ok(trackFilename({ show: '', person: '', role: 'host', kind: 'original', ext: 'webm' }) === 'guestmint-session_guest-host_original.webm', 'track filename fallbacks');
}

/* ---------- dsp helpers ---------- */
const SR = 8000;
function tone(sec, amp = 0.5, freq = 440) {
  const n = Math.round(sec * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * freq * i / SR);
  return out;
}
function silence(sec) { return new Float32Array(Math.round(sec * SR)); }
function concat(...parts) {
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Float32Array(total);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

/* ---------- dsp: silence detection ---------- */
{
  const sig = concat(silence(1), tone(1), silence(1));
  const spans = detectSilenceSpans(sig, SR, { thresholdDb: -45, minSilenceSec: 0.6 });
  ok(spans.length === 2, `two silence spans (got ${spans.length})`);
  near(spans[0].start, 0, 0.05, 'span0 starts at 0');
  near(spans[0].end, 1, 0.06, 'span0 ends ~1s');
  near(spans[1].start, 2, 0.06, 'span1 starts ~2s');
  near(spans[1].end, 3, 0.06, 'span1 ends ~3s');
  const short = concat(silence(0.3), tone(1), silence(0.3));
  ok(detectSilenceSpans(short, SR, {}).length === 0, 'short silences ignored');
  ok(detectSilenceSpans(tone(2), SR, {}).length === 0, 'pure tone has no silence');
}

/* ---------- dsp: keep-range planning ---------- */
{
  const spans = [{ start: 0, end: 1 }, { start: 2, end: 3 }];
  const keep = planKeepRanges(spans, 3, { strength: 0.5, padSec: 0.08 });
  ok(keep.length === 1, 'edge trims merge into one keep range');
  near(keep[0].start, 0.92, 0.001, 'leading trim keeps pad');
  near(keep[0].end, 2.08, 0.001, 'trailing trim keeps pad');

  // Internal 4s gap, strength 1: trigger 0.7s, keep 0.25s of the pause.
  const keep2 = planKeepRanges([{ start: 1, end: 5 }], 6, { strength: 1 });
  ok(keep2.length === 2, 'internal gap splits keep ranges');
  const keptTotal = keep2.reduce((a, r) => a + (r.end - r.start), 0);
  near(keptTotal, 6 - (4 - 0.25), 0.001, 'gap tightened to 0.25s');

  // Strength 0: internal gaps untouched.
  const keep3 = planKeepRanges([{ start: 1, end: 5 }], 6, { strength: 0 });
  ok(keep3.length === 1 && keep3[0].end - keep3[0].start === 6, 'strength 0 keeps internal gap');

  // All-silent track: kept whole, never deleted to nothing.
  const keepAll = planKeepRanges([{ start: 0, end: 5 }], 5, { strength: 1 });
  ok(keepAll.length === 1 && keepAll[0].end === 5, 'all-silent kept whole');
}

/* ---------- dsp: gate / gain / wav ---------- */
{
  const noise = new Float32Array(SR).map(() => 0.004); // -48 dB hiss
  const gated = noiseGate(noise, SR, { thresholdDb: -40 });
  ok(rmsLevel(gated) < rmsLevel(noise) * 0.3, 'gate hushes low hiss');
  const loud = tone(0.5, 0.5);
  const gatedLoud = noiseGate(loud, SR, { thresholdDb: -40 });
  ok(rmsLevel(gatedLoud) > rmsLevel(loud) * 0.7, 'gate passes real signal');

  near(normalizeGain(tone(0.2, 0.25)), dbToGain(-1) / 0.25, 0.01, 'normalize gain maths');
  ok(normalizeGain(silence(0.2)) === 1, 'normalize silence = unity');
  const gained = applyGain(tone(0.1, 0.25), 2);
  near(peakLevel(gained), 0.5, 0.001, 'applyGain doubles peak');

  const wav = encodeWav([tone(0.1, 0.5), tone(0.1, 0.25)], SR);
  const str = Buffer.from(wav.slice(0, 4)).toString('ascii');
  ok(str === 'RIFF', 'wav RIFF header');
  ok(Buffer.from(wav.slice(8, 12)).toString('ascii') === 'WAVE', 'wav WAVE header');
  ok(wav.length === 44 + 0.1 * SR * 2 * 2, 'wav byte length (stereo 16-bit)');
  const view = new DataView(wav.buffer, wav.byteOffset);
  ok(view.getUint32(24, true) === SR, 'wav sample rate field');
  ok(view.getUint16(22, true) === 2, 'wav channel field');

  const peaks = waveformPeaks(tone(1, 0.5), 100);
  ok(peaks.length === 100 && peaks[50] > 0.45, 'waveform peaks');
}

/* ---------- dsp: full clean pipeline ---------- */
{
  // 0.5s silence, 1s quiet tone, 3s gap, 1s quiet tone, 0.5s silence = 6s.
  const sig = concat(silence(0.5), tone(1, 0.2), silence(3), tone(1, 0.2), silence(0.5));
  const out = cleanTrack([sig], SR, { strength: 0.8, autoLevel: true, gate: false });
  ok(out.secondsSaved > 2.5, `clean saves >2.5s of dead air (saved ${out.secondsSaved.toFixed(2)}s)`);
  const newDur = out.channels[0].length / SR;
  ok(newDur < 3.6 && newDur > 2.0, `cleaned duration sane (${newDur.toFixed(2)}s)`);
  const peak = peakLevel(out.channels[0]);
  ok(peak > 0.8 && peak <= 0.999, `auto-level lifts peak near -1dB without clipping (${peak.toFixed(3)})`);
  ok(rmsLevel(out.channels[0]) > 0.05, 'cleaned track is real audio, not silence');

  const untouched = cleanTrack([tone(1, 0.3)], SR, { strength: 0.5 });
  ok(untouched.secondsSaved === 0, 'no silence -> nothing saved');
}

/* ---------- store: saved setup (localStorage persistence) ---------- */
function fakeStorage() {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
  };
}
{
  const st = fakeStorage();
  ok(JSON.stringify(loadSetup(st)) === JSON.stringify(emptySetup()), 'setup: empty storage -> empty setup');
  ok(!hasSetup(loadSetup(st)), 'setup: empty setup hasSetup false');

  const saved = saveSetup(st, { hostName: '  Ali  ', showTitle: 'The Morning Show — Ep 12', camId: 'cam-1', micId: 'mic-2', audioOnly: true });
  ok(saved.hostName === 'Ali', 'setup: name trimmed on save');
  ok(saved.showTitle === 'The Morning Show — Ep 12', 'setup: title saved');
  ok(saved.camId === 'cam-1' && saved.micId === 'mic-2' && saved.audioOnly === true, 'setup: device-check choices saved');
  ok(hasSetup(loadSetup(st)), 'setup: round-trip hasSetup true');
  ok(loadSetup(st).micId === 'mic-2', 'setup: round-trip mic id');

  // Patch merges: saving device choices must not wipe the names.
  saveSetup(st, { audioOnly: false });
  const merged = loadSetup(st);
  ok(merged.hostName === 'Ali' && merged.audioOnly === false, 'setup: patch merges, keeps name');

  // Sanitising: over-long strings capped to the lobby input limits.
  const capped = sanitizeSetup({ hostName: 'x'.repeat(60), showTitle: 'y'.repeat(120) });
  ok(capped.hostName.length === 40 && capped.showTitle.length === 80, 'setup: caps match input maxlengths');
  ok(sanitizeSetup({ hostName: 42, audioOnly: 'yes' }).audioOnly === false, 'setup: non-bool audioOnly -> false');
  ok(sanitizeSetup(null).hostName === '' && sanitizeSetup('junk').showTitle === '', 'setup: junk -> empty setup');

  // Corrupt JSON in storage degrades to empty, never throws.
  st.setItem(SETUP_KEY, '{not json');
  ok(loadSetup(st).hostName === '', 'setup: corrupt JSON -> empty setup');

  saveSetup(st, { hostName: 'Ali' });
  ok(clearSetup(st) === true && !hasSetup(loadSetup(st)), 'setup: clear removes it');
  ok(loadSetup(null).hostName === '' && saveSetup(null, { hostName: 'A' }) === null, 'setup: null storage tolerated');
}

/* ---------- store: session history ---------- */
{
  const st = fakeStorage();
  ok(loadHistory(st).length === 0, 'history: empty storage -> empty list');

  const e1 = { at: 1700000000000, showTitle: 'Ep 1', otherName: 'Sara', role: 'host', durationSec: 125 };
  const list1 = addHistoryEntry(st, e1);
  ok(list1.length === 1 && list1[0].otherName === 'Sara' && list1[0].durationSec === 125, 'history: entry stored with guest + duration');
  ok(loadHistory(st).length === 1, 'history: persists to storage');

  const list2 = addHistoryEntry(st, { at: 1700000100000, showTitle: 'Ep 2', otherName: 'Omar', role: 'guest', durationSec: 60 });
  ok(list2.length === 2 && list2[0].showTitle === 'Ep 2', 'history: newest first');
  ok(list2[0].role === 'guest' && list2[1].role === 'host', 'history: roles kept');

  // Invalid entries (no real recording behind them) are refused.
  ok(addHistoryEntry(st, { at: 1700000200000, showTitle: 'X', durationSec: 0 }).length === 2, 'history: zero duration refused');
  ok(addHistoryEntry(st, { at: 0, showTitle: 'X', durationSec: 10 }).length === 2, 'history: missing date refused');
  ok(addHistoryEntry(st, { at: 1700000200000, showTitle: 'X', durationSec: NaN }).length === 2, 'history: NaN duration refused');
  ok(sanitizeHistoryEntry(null) === null && sanitizeHistoryEntry({}) === null, 'history: junk entry -> null');

  // Missing title falls back to the app's own default session name.
  ok(sanitizeHistoryEntry({ at: 5, durationSec: 3 }).showTitle === 'GuestMint Session', 'history: default title fallback');

  // Cap: list never grows past HISTORY_LIMIT, oldest drop off.
  const st2 = fakeStorage();
  for (let i = 0; i < HISTORY_LIMIT + 5; i++) {
    addHistoryEntry(st2, { at: 1700000000000 + i * 1000, showTitle: 'Ep ' + i, otherName: 'G', durationSec: 10 });
  }
  const capped = loadHistory(st2);
  ok(capped.length === HISTORY_LIMIT, 'history: capped at limit');
  ok(capped[0].showTitle === 'Ep ' + (HISTORY_LIMIT + 4), 'history: cap keeps newest');

  // Corrupt storage degrades to an empty list.
  st.setItem(HISTORY_KEY, '[{"at":"soon"}]');
  ok(loadHistory(st).length === 0, 'history: invalid stored entries dropped');
  st.setItem(HISTORY_KEY, '{oops');
  ok(loadHistory(st).length === 0, 'history: corrupt JSON -> empty list');

  ok(clearHistory(st) === true && loadHistory(st).length === 0, 'history: clear empties it');
}

console.log(`\nGuestMint tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
