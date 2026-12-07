/* GuestMint — live in-call audio: level metering + an optional noise
   gate for YOUR OWN microphone, built on WebAudio.
   The pure maths (levels, gate decisions, gain smoothing) and the node
   wiring both live here and are unit-tested in Node: the wiring takes
   any AudioContext-shaped object, so tests drive it with a stub whose
   nodes record their connections, and the maths runs on synthetic
   byte data shaped exactly like AnalyserNode output.
   Privacy note: the gate processes your mic BEFORE it is sent to your
   guest and before your local recorder hears it — on this device only.
   Nothing about this changes where audio goes. */

/* Peak + RMS level (0..1) from AnalyserNode byte time-domain data,
   where 128 is silence. */
export function levelFromBytes(buf) {
  if (!buf || !buf.length) return { peak: 0, rms: 0 };
  let peak = 0, sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sum += v * v;
  }
  return { peak, rms: Math.sqrt(sum / buf.length) };
}

export function levelToDb(level) {
  return level > 0 ? 20 * Math.log10(level) : -Infinity;
}

/* The gate's decision for one meter tick: open (gain target 1) when the
   gate is off — the default — or when your level is at/above the
   threshold you set; closed (target 0) when it is on and you are
   quieter than the threshold. */
export function gateTargetGain({ enabled, levelDb, thresholdDb }) {
  if (!enabled) return 1;
  return levelDb >= thresholdDb ? 1 : 0;
}

/* Move a gain value toward its target by a fixed step, so the gate
   fades in/out over a few ticks instead of clicking. */
export function smoothGain(current, target, step = 0.25) {
  const c = Number.isFinite(current) ? current : target;
  if (c < target) return Math.min(target, c + step);
  if (c > target) return Math.max(target, c - step);
  return c;
}

/* Wire one participant's stream for metering:
     source ──► analyser            (meter only; signal untouched)
     source ──► gate (GainNode) ──► destination (a MediaStreamDestination)
   The destination's stream carries the (possibly gated) audio; the
   caller combines it with the camera track for the call + recorder.
   With no gate the gain simply stays at 1 — a straight pass-through. */
export function wireAudioChain(ctx, stream) {
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  const gate = ctx.createGain();
  gate.gain.value = 1;
  const destination = ctx.createMediaStreamDestination();
  source.connect(analyser);
  source.connect(gate);
  gate.connect(destination);
  const buf = new Uint8Array(analyser.fftSize);
  return {
    source, analyser, gate, destination,
    stream: destination.stream,
    /* One meter tick: read the analyser, update the gate gain from the
       current settings, and return the measured level for the UI bar. */
    tick(settings = {}) {
      analyser.getByteTimeDomainData(buf);
      const level = levelFromBytes(buf);
      const target = gateTargetGain({
        enabled: !!settings.enabled,
        levelDb: levelToDb(level.rms),
        thresholdDb: settings.thresholdDb ?? -45,
      });
      gate.gain.value = smoothGain(gate.gain.value, target, settings.step ?? 0.25);
      return { ...level, gateOpen: gate.gain.value > 0.5, gain: gate.gain.value };
    },
  };
}

/* Meter-only wiring for the OTHER participant: an analyser tapped off
   their incoming stream. Their audio itself is never touched — their
   own device runs their gate, not yours. */
export function wireMeterOnly(ctx, stream) {
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);
  return {
    source, analyser,
    tick() {
      analyser.getByteTimeDomainData(buf);
      return levelFromBytes(buf);
    },
  };
}
