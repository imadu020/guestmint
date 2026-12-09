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
import {
  levelFromBytes, levelToDb, gateTargetGain, smoothGain, wireAudioChain, wireMeterOnly,
} from '../assets/js/live.js';
import { analyzeTrackQuality, mixDown } from '../assets/js/dsp.js';
import { sanitizeMarkerLabel, formatShowNotes } from '../assets/js/util.js';
import {
  sanitizeVaultRecord, saveToVault, listVault, deleteFromVault,
  createMemoryBackend, VAULT_LIMIT,
} from '../assets/js/vault.js';
import {
  MAX_GUESTS, MAX_PEOPLE, guestCount, canAcceptGuest, upsertPerson,
  removePerson, findPerson, namesLine,
} from '../assets/js/util.js';
import { crc32, createZip, readZip, normaliseZipName, dosDateTime } from '../assets/js/zip.js';
import {
  SESSION_FORMAT, buildManifest, validateManifest, formatChatLog,
  packageTrackPath, packageFilename, buildSessionPackage, openSessionPackage,
} from '../assets/js/sessionpack.js';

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

/* ---------- live: meter + noise-gate maths on synthetic audio ---------- */
{
  const silentBytes = new Uint8Array(256).fill(128);
  const s = levelFromBytes(silentBytes);
  ok(s.peak === 0 && s.rms === 0, 'live: digital silence measures 0');
  const loudBytes = new Uint8Array(256);
  for (let i = 0; i < loudBytes.length; i++) loudBytes[i] = i % 2 ? 255 : 1; // full-scale square
  const l = levelFromBytes(loudBytes);
  ok(l.peak > 0.98 && l.rms > 0.98, 'live: full-scale signal measures ~1');
  ok(levelFromBytes(new Uint8Array(0)).rms === 0, 'live: empty buffer -> 0');
  near(levelToDb(0.5), -6.02, 0.01, 'live: 0.5 -> -6dB');
  ok(levelToDb(0) === -Infinity, 'live: 0 -> -inf dB');

  ok(gateTargetGain({ enabled: false, levelDb: -80, thresholdDb: -45 }) === 1, 'gate: OFF by default passes everything');
  ok(gateTargetGain({ enabled: true, levelDb: -30, thresholdDb: -45 }) === 1, 'gate: voice above threshold passes');
  ok(gateTargetGain({ enabled: true, levelDb: -60, thresholdDb: -45 }) === 0, 'gate: hiss below threshold is closed out');
  ok(gateTargetGain({ enabled: true, levelDb: -45, thresholdDb: -45 }) === 1, 'gate: exactly at threshold passes');
  near(smoothGain(1, 0), 0.75, 1e-9, 'gate: gain fades one step toward target');
  ok(smoothGain(0.1, 0) === 0 && smoothGain(0.9, 1) === 1, 'gate: smoothing clamps at target');
}

/* ---------- live: node wiring on a stub AudioContext ---------- */
function stubNode(name) {
  return { name, connections: [], gain: { value: 1 }, fftSize: 0,
    connect(to) { this.connections.push(to.name); },
    getByteTimeDomainData(buf) { buf.fill(128); } };
}
function stubCtx() {
  const nodes = {};
  return { nodes,
    createMediaStreamSource: () => (nodes.source = stubNode('source')),
    createAnalyser: () => (nodes.analyser = stubNode('analyser')),
    createGain: () => (nodes.gate = stubNode('gate')),
    createMediaStreamDestination: () => { const d = stubNode('destination'); d.stream = { fake: true }; nodes.destination = d; return d; } };
}
{
  const ctx = stubCtx();
  const chain = wireAudioChain(ctx, { fakeStream: true });
  ok(ctx.nodes.source.connections.includes('analyser'), 'wiring: source taps the meter analyser');
  ok(ctx.nodes.source.connections.includes('gate'), 'wiring: source feeds the gate');
  ok(ctx.nodes.gate.connections.includes('destination'), 'wiring: gate feeds the destination stream');
  ok(chain.stream === ctx.nodes.destination.stream, 'wiring: chain exposes the destination stream');
  // Silent synthetic input + gate on -> gain fades shut; gate off -> stays open.
  const t1 = chain.tick({ enabled: true, thresholdDb: -45 });
  ok(t1.rms === 0 && t1.gain < 1, 'wiring: tick measures silence and starts closing the gate');
  chain.tick({ enabled: true, thresholdDb: -45 }); chain.tick({ enabled: true, thresholdDb: -45 }); chain.tick({ enabled: true, thresholdDb: -45 });
  ok(ctx.nodes.gate.gain.value === 0, 'wiring: gate fully closed after fades on silence');
  const tOff = chain.tick({ enabled: false, thresholdDb: -45 });
  ok(tOff.gain > 0, 'wiring: gate off re-opens the path');

  const ctx2 = stubCtx();
  const meter = wireMeterOnly(ctx2, { fakeStream: true });
  ok(ctx2.nodes.source.connections.length === 1 && ctx2.nodes.source.connections[0] === 'analyser', 'wiring: remote meter taps analyser only, signal untouched');
  ok(meter.tick().rms === 0, 'wiring: remote meter reads silence');
}

/* ---------- markers: labels + show-notes export format ---------- */
{
  ok(sanitizeMarkerLabel('  big   claim here ') === 'big claim here', 'marker label: whitespace collapsed');
  ok(sanitizeMarkerLabel('x'.repeat(200)).length === 120, 'marker label: capped at 120');
  const notes = formatShowNotes({
    title: 'My Show — Ep 3', when: '7 Dec 2026', names: 'Ali + Sara',
    markers: [
      { sec: 125, by: 'Ali', label: 'The big claim' },
      { sec: 5, by: 'Sara', label: '' },
      { sec: 65, by: 'Ali' },
    ],
  });
  const lines = notes.split('\n');
  ok(lines[0] === 'My Show — Ep 3', 'notes: title line');
  ok(lines.includes('Chapter markers:'), 'notes: markers heading');
  ok(lines.includes('  0:05 — (marked by Sara)'), 'notes: unlabelled marker line, sorted first');
  ok(lines.includes('  1:05 — (marked by Ali)'), 'notes: marker without label field');
  ok(lines.includes('  2:05 — The big claim (marked by Ali)'), 'notes: labelled marker line with timestamp');
  ok(notes.indexOf('0:05') < notes.indexOf('2:05'), 'notes: markers exported in recording order');
  ok(formatShowNotes({ title: 'T', when: '', names: '', markers: [] }).includes('  (none)'), 'notes: empty markers stated honestly');
}

/* ---------- quality report: maths on synthetic buffers ---------- */
{
  // 1s tone, 2s silence, 1s tone with exactly 100 planted full-scale samples.
  const clipped = tone(1, 0.5);
  for (let i = 100; i < 200; i++) clipped[i] = 1.0;
  const sig = concat(tone(1, 0.5), silence(2), clipped);
  const q = analyzeTrackQuality(sig, SR, {});
  near(q.durationSec, 4, 0.001, 'quality: duration from real samples');
  ok(q.clippingCount === 100, `quality: planted clipping counted exactly (got ${q.clippingCount})`);
  near(q.longestSilenceSec, 2, 0.05, 'quality: longest silence span measured');
  near(q.longestSilenceStartSec, 1, 0.05, 'quality: longest silence located');
  near(q.peak, 1, 1e-9, 'quality: peak at full scale');
  const clean = analyzeTrackQuality(tone(2, 0.4), SR, {});
  ok(clean.clippingCount === 0 && clean.longestSilenceSec === 0, 'quality: clean tone reports zero clipping and no silence');
  const quiet = analyzeTrackQuality(silence(1.5), SR, {});
  near(quiet.longestSilenceSec, 1.5, 0.05, 'quality: all-silent track is one long span');
}

/* ---------- vault: save / list / delete in a storage stub ---------- */
{
  const backend = createMemoryBackend();
  const blobA = new Blob(['aaaa'], { type: 'video/webm' });
  const blobB = new Blob(['bbbbbb'], { type: 'video/webm' });
  ok(sanitizeVaultRecord({ title: 'No blob' }) === null, 'vault: record without a blob refused');
  ok(sanitizeVaultRecord({ blob: { size: 0 } }) === null, 'vault: empty blob refused');
  ok(sanitizeVaultRecord(null) === null, 'vault: junk refused');

  const r1 = await saveToVault(backend, { title: 'Ali — your track (host)', person: 'Ali', roleName: 'host', ext: 'webm', blob: blobA }, 1700000000000);
  ok(!!r1 && r1.size === 4 && r1.savedAt === 1700000000000, 'vault: finished track saved with size + date');
  const r2 = await saveToVault(backend, { title: 'Sara — backup', person: 'Sara', roleName: 'guest-backup', ext: 'webm', blob: blobB }, 1700000100000);
  let list = await listVault(backend);
  ok(list.length === 2 && list[0].id === r2.id, 'vault: list is newest first');
  ok(list[1].blob === blobA, 'vault: the actual blob is what comes back');

  ok(await deleteFromVault(backend, r1.id) === true, 'vault: delete reports success');
  list = await listVault(backend);
  ok(list.length === 1 && list[0].id === r2.id, 'vault: deleted track is gone from the list');
  ok(await deleteFromVault(backend, '') === false, 'vault: delete without id refused');

  // Cap: the vault never grows past VAULT_LIMIT; oldest are dropped.
  const b2 = createMemoryBackend();
  for (let i = 0; i < VAULT_LIMIT + 3; i++) {
    await saveToVault(b2, { title: 'T' + i, blob: new Blob(['x']) }, 1700000000000 + i * 1000);
  }
  const capped = await listVault(b2);
  ok(capped.length === VAULT_LIMIT && capped[0].title === 'T' + (VAULT_LIMIT + 2), 'vault: capped at limit, newest kept');

  ok((await listVault(null)).length === 0 && (await saveToVault(null, { blob: blobA })) === null, 'vault: missing backend degrades quietly');
}

/* ---------- dsp: mixDown (quick mix) ---------- */
{
  const SR = 44100;
  const a = new Float32Array(SR).fill(0.2);            // 1s @ 0.2
  const b = new Float32Array(SR * 2).fill(0.1);        // 2s @ 0.1
  const mix = mixDown([
    { channels: [a], sampleRate: SR },
    { channels: [b], sampleRate: SR },
  ]);
  ok(mix.sampleRate === SR, 'mix: sample rate carried through');
  ok(mix.channels.length === 1 && mix.channels[0].length === SR * 2, 'mix: length = longest track');
  near(mix.channels[0][0], 0.3, 1e-6, 'mix: overlapping samples sum');
  near(mix.channels[0][SR + 10], 0.1, 1e-6, 'mix: tail is the longer track alone');

  // Stereo track is averaged to mono before summing.
  const st = mixDown([{ channels: [new Float32Array(4).fill(0.4), new Float32Array(4).fill(0.2)], sampleRate: SR }]);
  near(st.channels[0][0], 0.3, 1e-6, 'mix: stereo averaged to mono');

  // A sum that would clip is gained down to the −1 dB target, never over.
  const hot = mixDown([
    { channels: [new Float32Array(8).fill(0.9)], sampleRate: SR },
    { channels: [new Float32Array(8).fill(0.9)], sampleRate: SR },
  ]);
  ok(peakLevel(hot.channels[0]) <= dbToGain(-1) + 1e-6, 'mix: hot sum limited to target peak');
  ok(hot.channels[0][0] > 0.8, 'mix: limiting is gentle, signal stays loud');

  const empty = mixDown([]);
  ok(empty.channels[0].length === 0 && empty.sampleRate === 0, 'mix: no tracks -> empty mix');
}

/* ---------- multi-guest roster: cap, join/leave maths ---------- */
{
  ok(MAX_PEOPLE === 6 && MAX_GUESTS === 5, 'roster: room is host + 5 guests');
  let people = [{ id: 'h', name: 'Host', role: 'host' }];
  ok(canAcceptGuest(people) === true, 'roster: empty room accepts a guest');
  for (let i = 1; i <= 5; i++) people = upsertPerson(people, { id: 'g' + i, name: 'Guest' + i, role: 'guest' });
  ok(people.length === 6 && guestCount(people) === 5, 'roster: five guests join');
  ok(canAcceptGuest(people) === false, 'roster: the sixth guest is refused');
  ok(people[0].role === 'host', 'roster: host always sorts first');
  // A reconnecting guest refreshes their entry instead of duplicating.
  people = upsertPerson(people, { id: 'g3', name: 'Guest Three', role: 'guest' });
  ok(people.length === 6 && findPerson(people, 'g3').name === 'Guest Three', 'roster: reconnect upserts, no duplicate');
  people = removePerson(people, 'g3');
  ok(people.length === 5 && findPerson(people, 'g3') === null, 'roster: leaving removes exactly that person');
  ok(canAcceptGuest(people) === true, 'roster: a freed seat can be filled again');
  ok(namesLine([{ id: 'h', name: 'Ali', role: 'host' }, { id: 'a', name: 'Sara', role: 'guest' }, { id: 'b', name: 'Omar', role: 'guest' }]) === 'Sara and Omar', 'roster: names line skips the host and joins plainly');
  ok(namesLine([{ id: 'h', name: 'Ali', role: 'host' }]) === '', 'roster: no guests -> empty names line');
}

/* ---------- zip: writer/reader roundtrip + integrity ---------- */
{
  // CRC-32 known vector ("123456789" -> 0xCBF43926, the standard check value).
  const vec = new TextEncoder().encode('123456789');
  ok(crc32(vec) === 0xcbf43926, 'zip: crc32 matches the standard check value');
  const a = new TextEncoder().encode('first file contents');
  const b = new Uint8Array([0, 1, 2, 250, 251, 255, 0, 99]);
  const zip = createZip([
    { name: 'one.txt', data: a, date: new Date(2026, 11, 9, 10, 30, 0) },
    { name: 'dir/two.bin', data: b },
  ]);
  ok(zip[0] === 0x50 && zip[1] === 0x4b, 'zip: archive starts with PK signature');
  const back = await readZip(zip);
  ok(back.length === 2 && back[0].name === 'one.txt' && back[1].name === 'dir/two.bin', 'zip: entries roundtrip with names');
  ok(new TextDecoder().decode(back[0].data) === 'first file contents', 'zip: text entry byte-exact');
  ok(back[1].data.length === b.length && back[1].data.every((v, i) => v === b[i]), 'zip: binary entry byte-exact');
  // A single flipped byte must fail the integrity check, not pass silently.
  const corrupt = new Uint8Array(zip);
  corrupt[40] ^= 0xff;
  let threw = false;
  try { await readZip(corrupt); } catch (e) { threw = true; }
  ok(threw, 'zip: corrupted entry is rejected');
  let dupThrew = false;
  try { createZip([{ name: 'x', data: a }, { name: 'x', data: a }]); } catch (e) { dupThrew = true; }
  ok(dupThrew, 'zip: duplicate entry names refused');
  let travThrew = false;
  try { createZip([{ name: '../evil.txt', data: a }]); } catch (e) { travThrew = true; }
  ok(travThrew, 'zip: path traversal names refused');
  ok(normaliseZipName('a\\b\\c.txt') === 'a/b/c.txt', 'zip: backslashes normalised');
  const dt = dosDateTime(new Date(2026, 11, 9, 10, 30, 0));
  ok(dt.dosDate === ((2026 - 1980) << 9) | (12 << 5) | 9 && dt.dosTime === (10 << 11) | (30 << 5), 'zip: DOS date/time encoding');
  let notZip = false;
  try { await readZip(new TextEncoder().encode('this is not a zip at all........')); } catch (e) { notZip = true; }
  ok(notZip, 'zip: a non-zip file is rejected with a plain error');
}

/* ---------- session package: manifest, build, reopen ---------- */
{
  const manifest = buildManifest({
    show: 'Panel Show — Ep 1', recordedAt: 1796800000000, durationSec: 3661,
    people: [{ name: 'Ali', role: 'host' }, { name: 'Sara', role: 'guest' }, { name: 'Omar', role: 'guest' }],
    markers: [{ sec: 65, by: 'Sara', label: 'Big claim' }, { sec: 5, by: 'Ali', label: '' }],
    chat: [{ name: 'Sara', text: 'hello all', atSec: 12 }, { name: 'Ali', text: 'early note', atSec: -1 }],
    tracks: [
      { filename: 'panel-show_ali-host_original.webm', person: 'Ali', role: 'host', kind: 'original' },
      { filename: 'panel-show_sara-guest-backup_original.webm', person: 'Sara', role: 'guest-backup', kind: 'backup' },
    ],
    hasMix: true,
  });
  ok(manifest.format === SESSION_FORMAT && manifest.mix === 'mix.wav', 'package: manifest carries format + mix pointer');
  ok(manifest.markers[0].sec === 5 && manifest.markers[1].sec === 65, 'package: markers sorted by time');
  ok(manifest.tracks[0].file === 'tracks/panel-show_ali-host_original.webm', 'package: track paths live under tracks/');
  ok(validateManifest(manifest).ok === true, 'package: own manifest validates');
  ok(validateManifest({ format: 'something-else', version: 1, tracks: [{ file: 'tracks/x.webm' }] }).ok === false, 'package: foreign manifest refused');
  ok(validateManifest({ ...manifest, tracks: [] }).ok === false, 'package: manifest with no tracks refused');
  ok(packageTrackPath('a/b/c.webm') === 'tracks/c.webm', 'package: track path strips directories');
  ok(packageFilename('My Great Show!') === 'my-great-show_session-package.zip', 'package: download filename from show title');
  const chatTxt = formatChatLog({ show: 'S', recordedAt: 1796800000000, chat: manifest.chat });
  ok(chatTxt.includes('[0:12] Sara: hello all'), 'package: chat log stamps recording-relative times');
  ok(chatTxt.includes('[--:--] Ali: early note'), 'package: pre-recording chat shows no fake time');

  // Full build -> reopen roundtrip with real blobs (Node has Blob).
  const trackBlob = new Blob([new Uint8Array([7, 7, 7, 1, 2, 3])], { type: 'video/webm' });
  const mixBlob = new Blob([new Uint8Array([5, 5])], { type: 'audio/wav' });
  const pkg = await buildSessionPackage({
    manifest,
    notesText: 'the show notes',
    tracks: [
      { filename: 'panel-show_ali-host_original.webm', blob: trackBlob },
      { filename: 'panel-show_sara-guest-backup_original.webm', blob: trackBlob },
    ],
    mixBlob,
  });
  const opened = await openSessionPackage(pkg);
  ok(opened.manifest.show === 'Panel Show — Ep 1', 'package: reopened manifest keeps the show');
  ok(opened.files.get('tracks/panel-show_ali-host_original.webm').size === 6, 'package: track bytes survive the roundtrip');
  ok(opened.files.has('mix.wav') && opened.files.has('session-notes.txt') && opened.files.has('chat.txt'), 'package: mix, notes and chat all inside');
  const trackBytes = new Uint8Array(await opened.files.get('tracks/panel-show_ali-host_original.webm').arrayBuffer());
  ok(trackBytes[0] === 7 && trackBytes[5] === 3, 'package: track content byte-exact after roundtrip');
  let missingThrew = false;
  const broken = buildManifest({ show: 'X', people: [], markers: [], chat: [], tracks: [{ filename: 'ghost.webm', person: 'G', role: 'guest', kind: 'original' }], hasMix: false });
  const brokenPkg = await buildSessionPackage({ manifest: broken, notesText: '', tracks: [] });
  try { await openSessionPackage(brokenPkg); } catch (e) { missingThrew = /missing a track/.test(e.message); }
  ok(missingThrew, 'package: a package missing a listed track is refused plainly');
}

console.log(`\nGuestMint tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
