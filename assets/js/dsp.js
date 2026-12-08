/* GuestMint — pure audio DSP for the post-session clean-up.
   Everything here works on plain Float32Array channel data, so the
   exact code that cleans a real recording is unit-tested in Node on
   synthetic signals (tests/run-tests.mjs). No DOM, no AudioContext. */

export function dbToGain(db) { return Math.pow(10, db / 20); }
export function gainToDb(g) { return 20 * Math.log10(Math.max(g, 1e-9)); }

export function peakLevel(data) {
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

export function rmsLevel(data) {
  if (!data.length) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / data.length);
}

/* Frame the signal and return one RMS value per frame. */
export function frameRms(data, frameSize) {
  const frames = Math.ceil(data.length / frameSize);
  const out = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const start = f * frameSize;
    const end = Math.min(data.length, start + frameSize);
    let sum = 0;
    for (let i = start; i < end; i++) sum += data[i] * data[i];
    out[f] = Math.sqrt(sum / Math.max(1, end - start));
  }
  return out;
}

/* Find silent spans (in seconds). A span counts as silence when its
   frame RMS stays under the threshold for at least minSilenceSec. */
export function detectSilenceSpans(data, sampleRate, opts = {}) {
  const threshold = dbToGain(opts.thresholdDb ?? -45);
  const frameSec = opts.frameSec ?? 0.02;
  const minSilenceSec = opts.minSilenceSec ?? 0.6;
  const frameSize = Math.max(1, Math.round(sampleRate * frameSec));
  const frames = frameRms(data, frameSize);
  const spans = [];
  let runStart = -1;
  for (let f = 0; f <= frames.length; f++) {
    const silent = f < frames.length && frames[f] < threshold;
    if (silent && runStart < 0) runStart = f;
    if (!silent && runStart >= 0) {
      const startSec = runStart * frameSec;
      const endSec = f * frameSec;
      if (endSec - startSec >= minSilenceSec) spans.push({ start: startSec, end: endSec });
      runStart = -1;
    }
  }
  return spans;
}

/* Turn silence spans into the ranges of audio to KEEP.
   - Leading/trailing silence is trimmed (a small pad of room tone stays).
   - Long internal gaps are tightened: the stronger the setting, the
     shorter a pause is allowed to remain.
   strength 0 = edges only; strength 1 = tightest tightening. */
export function planKeepRanges(spans, durationSec, opts = {}) {
  const strength = Math.min(1, Math.max(0, opts.strength ?? 0.5));
  const pad = opts.padSec ?? 0.08;
  const gapTrigger = 3.0 - strength * 2.3;   // 3.0s -> 0.7s
  const gapKeep = 1.2 - strength * 0.95;     // 1.2s -> 0.25s
  const cuts = []; // {start, end} to REMOVE
  for (const span of spans) {
    const isEdgeStart = span.start <= 0.001;
    const isEdgeEnd = span.end >= durationSec - 0.05;
    if (isEdgeStart && isEdgeEnd) {
      // The whole track is silent: keep it whole (nothing to save).
      return [{ start: 0, end: durationSec }];
    }
    if (isEdgeStart) {
      cuts.push({ start: 0, end: Math.max(0, span.end - pad) });
    } else if (isEdgeEnd) {
      cuts.push({ start: Math.min(durationSec, span.start + pad), end: durationSec });
    } else if (strength > 0 && span.end - span.start > gapTrigger) {
      // Keep gapKeep seconds of the pause (split across both ends of
      // the cut) and remove the middle.
      cuts.push({ start: span.start + gapKeep / 2, end: span.end - gapKeep / 2 });
    }
  }
  cuts.sort((a, b) => a.start - b.start);
  const keep = [];
  let cursor = 0;
  for (const cut of cuts) {
    if (cut.start > cursor) keep.push({ start: cursor, end: Math.min(cut.start, durationSec) });
    cursor = Math.max(cursor, cut.end);
  }
  if (cursor < durationSec) keep.push({ start: cursor, end: durationSec });
  return keep.length ? keep : [{ start: 0, end: durationSec }];
}

/* Concatenate the keep ranges of every channel, with a short linear
   crossfade at each join so cuts do not click. */
export function applyKeepRanges(channels, sampleRate, ranges, fadeSec = 0.005) {
  const fade = Math.max(1, Math.round(sampleRate * fadeSec));
  let total = 0;
  const slices = ranges.map(r => {
    const a = Math.max(0, Math.round(r.start * sampleRate));
    const b = Math.min(channels[0].length, Math.round(r.end * sampleRate));
    total += Math.max(0, b - a);
    return { a, b };
  });
  return channels.map(ch => {
    const out = new Float32Array(total);
    let pos = 0;
    for (const { a, b } of slices) {
      const len = b - a;
      if (len <= 0) continue;
      out.set(ch.subarray(a, b), pos);
      // Fade the first samples of each joined slice (except the first).
      if (pos > 0) {
        const n = Math.min(fade, len);
        for (let i = 0; i < n; i++) out[pos + i] *= i / n;
      }
      pos += len;
    }
    return out;
  });
}

/* Simple noise gate: samples under the threshold are faded to zero,
   with a hold so the gate does not chatter mid-word. Returns a copy. */
export function noiseGate(data, sampleRate, opts = {}) {
  const threshold = dbToGain(opts.thresholdDb ?? -50);
  const frameSize = Math.max(1, Math.round(sampleRate * 0.01)); // 10ms frames
  const holdFrames = Math.max(0, Math.round((opts.holdSec ?? 0.15) / 0.01));
  const frames = frameRms(data, frameSize);
  const out = new Float32Array(data.length);
  let hold = 0;
  let gain = 0;
  for (let f = 0; f < frames.length; f++) {
    if (frames[f] >= threshold) hold = holdFrames;
    else if (hold > 0) hold--;
    const target = (frames[f] >= threshold || hold > 0) ? 1 : 0;
    const start = f * frameSize;
    const end = Math.min(data.length, start + frameSize);
    for (let i = start; i < end; i++) {
      gain += (target - gain) * 0.2; // smooth ~per-sample approach
      out[i] = data[i] * gain;
    }
  }
  return out;
}

/* Gain needed to bring the peak to targetDb (never below unity unless
   the track is already louder than the target). */
export function normalizeGain(data, targetDb = -1) {
  const peak = peakLevel(data);
  if (peak <= 0) return 1;
  const target = dbToGain(targetDb);
  return target / peak;
}

export function applyGain(data, gain) {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] * gain;
  return out;
}

/* Gentle soft-clip limiter: leaves quiet audio untouched, rounds off
   peaks above the knee so a normalised track cannot clip harshly. */
export function softLimit(data, knee = 0.85) {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const a = Math.abs(x);
    if (a <= knee) { out[i] = x; continue; }
    const over = a - knee;
    const squashed = knee + over / (1 + over * 4);
    out[i] = Math.sign(x) * Math.min(squashed, 0.999);
  }
  return out;
}

/* Post-session quality report, measured from the actual recorded
   samples (channel 0): how many samples sit at full scale (clipping —
   the waveform hit the ceiling and the top was cut off), the longest
   silent/dropout span (frame RMS under the threshold), and the real
   duration. Pure maths on the decoded buffer, unit-tested on
   synthetic buffers with planted clipping and silence. */
export function analyzeTrackQuality(data, sampleRate, opts = {}) {
  const clipLevel = opts.clipLevel ?? 0.999;
  let clippingCount = 0;
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > peak) peak = a;
    if (a >= clipLevel) clippingCount++;
  }
  const threshold = dbToGain(opts.silenceThresholdDb ?? -50);
  const frameSec = opts.frameSec ?? 0.02;
  const frameSize = Math.max(1, Math.round(sampleRate * frameSec));
  const frames = frameRms(data, frameSize);
  let longest = 0, longestStart = 0, runStart = -1, runLen = 0;
  for (let f = 0; f <= frames.length; f++) {
    const silent = f < frames.length && frames[f] < threshold;
    if (silent) {
      if (runStart < 0) { runStart = f; runLen = 0; }
      runLen++;
    } else {
      if (runStart >= 0 && runLen > longest) { longest = runLen; longestStart = runStart; }
      runStart = -1; runLen = 0;
    }
  }
  return {
    durationSec: sampleRate > 0 ? data.length / sampleRate : 0,
    clippingCount,
    peak,
    longestSilenceSec: longest * frameSec,
    longestSilenceStartSec: longestStart * frameSec,
  };
}

/* The full clean-up pipeline, in the order the UI describes:
   gate (optional) -> silence trim/tighten -> auto-level (normalize +
   gentle limiting). Works per channel; silence is judged on ch 0. */
export function cleanTrack(channels, sampleRate, opts = {}) {
  let chans = channels.map(c => new Float32Array(c));
  if (opts.gate) chans = chans.map(c => noiseGate(c, sampleRate, opts.gateOpts));
  const durationSec = chans[0].length / sampleRate;
  const spans = detectSilenceSpans(chans[0], sampleRate, opts.silenceOpts);
  const ranges = planKeepRanges(spans, durationSec, { strength: opts.strength ?? 0.5 });
  chans = applyKeepRanges(chans, sampleRate, ranges);
  if (opts.autoLevel !== false) {
    const peak = Math.max(...chans.map(peakLevel));
    const g = peak > 0 ? dbToGain(-1) / peak : 1;
    chans = chans.map(c => softLimit(applyGain(c, g)));
  }
  const newDuration = chans[0].length / sampleRate;
  return { channels: chans, secondsSaved: Math.max(0, durationSec - newDuration), ranges };
}

/* Mix several decoded tracks into one mono track — the studio's
   "quick mix" for a first-time user who just wants one file. Each
   track is averaged to mono and summed sample-by-sample from its own
   start (callers decode every track with one AudioContext, so sample
   rates match). If the sum would exceed the target peak it is gained
   down and soft-limited, never hard-clipped. Pure maths, unit-tested. */
export function mixDown(tracks, opts = {}) {
  const sampleRate = tracks.length ? tracks[0].sampleRate : 0;
  let len = 0;
  for (const t of tracks) {
    if (t.channels && t.channels[0]) len = Math.max(len, t.channels[0].length);
  }
  const mono = new Float32Array(len);
  for (const t of tracks) {
    if (!t.channels || !t.channels.length) continue;
    const n = t.channels.length;
    const L = t.channels[0].length;
    for (let i = 0; i < L; i++) {
      let s = 0;
      for (let c = 0; c < n; c++) s += t.channels[c][i];
      mono[i] += s / n;
    }
  }
  const peak = peakLevel(mono);
  const target = dbToGain(opts.targetDb ?? -1);
  const channels = [peak > target ? softLimit(applyGain(mono, target / peak)) : mono];
  return { channels, sampleRate };
}

/* Standard 16-bit PCM WAV encoder (interleaved). */
export function encodeWav(channels, sampleRate) {
  const numCh = channels.length;
  const frames = channels[0].length;
  const bytesPerSample = 2;
  const blockAlign = numCh * bytesPerSample;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let off = 44;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < numCh; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][f]));
      view.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      off += 2;
    }
  }
  return new Uint8Array(buffer);
}

/* Peak buckets for drawing a waveform. */
export function waveformPeaks(data, buckets) {
  const out = new Float32Array(buckets);
  const per = Math.max(1, Math.floor(data.length / buckets));
  for (let b = 0; b < buckets; b++) {
    const start = b * per;
    const end = Math.min(data.length, start + per);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
    out[b] = peak;
  }
  return out;
}
