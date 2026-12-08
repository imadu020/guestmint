/* GuestMint studio — lobby, device check, WebRTC call (PeerJS cloud
   broker, media flows peer-to-peer), synced LOCAL recording on both
   sides, chat, markers, and the post-session clean-up studio.
   There is no GuestMint server: nothing is uploaded anywhere. */
import { makeRoomCode, parseRoomCode, formatRoomCode, peerIdForCode, fmtTime, markerOffsetSec, trackFilename, formatShowNotes, sanitizeMarkerLabel } from './util.js';
import { cleanTrack, encodeWav, waveformPeaks, analyzeTrackQuality, mixDown } from './dsp.js';
import { loadSetup, saveSetup, clearSetup, hasSetup, loadHistory, addHistoryEntry, clearHistory } from './store.js';
import { wireAudioChain, wireMeterOnly } from './live.js';
import { createIndexedDbBackend, createMemoryBackend, saveToVault, listVault, deleteFromVault } from './vault.js';

const Peer = window.Peer;
const $ = id => document.getElementById(id);

const S = {
  role: null,            // 'host' | 'guest'
  myName: '',
  peerName: '',
  showTitle: 'GuestMint Session',
  code: null,
  peer: null,
  conn: null,
  call: null,
  localStream: null,
  remoteStream: null,
  audioOnly: false,
  connected: false,
  recording: false,
  recStartedAt: 0,       // performance.now() when recording started here
  recTimer: null,
  qualityTimer: null,
  localRec: null, localChunks: [],
  backupRec: null, backupChunks: [],
  markers: [],           // {sec, by}
  tracks: [],            // finished recordings for the studio screen
  meterCtx: null, meterRAF: null,
  callStream: null,      // local stream after the live gate chain (call + recorder hear this)
  liveCtx: null, localChain: null, remoteMeter: null, liveTimer: null,
};

function showScreen(name) {
  for (const el of document.querySelectorAll('.screen')) el.classList.remove('active');
  $('screen-' + name).classList.add('active');
  window.scrollTo(0, 0);
}
function setErr(id, msg) { const el = $(id); if (el) el.textContent = msg || ''; }

/* ---------------- Saved setup + history (this device only) ----------------
   The host's session setup (name, episode title, device-check choices)
   and a list of finished sessions live in this browser's localStorage.
   Nothing is uploaded — GuestMint has no server to upload to. */

const store = (() => { try { return window.localStorage; } catch (e) { return null; } })();
let savedSetup = loadSetup(store);
let devicesRestored = false;   // saved camera/mic re-applied once per visit

function persistSetup(patch) {
  const next = saveSetup(store, patch);
  if (next) savedSetup = next;
}

function renderSavedPanel() {
  const history = loadHistory(store);
  const setup = hasSetup(savedSetup);
  $('saved-panel').classList.toggle('hidden', !setup && !history.length);
  $('saved-setup-box').classList.toggle('hidden', !setup);
  $('saved-history-box').classList.toggle('hidden', !history.length);
  if (setup) {
    const bits = [];
    if (savedSetup.hostName) bits.push(`Host: ${savedSetup.hostName}`);
    if (savedSetup.showTitle) bits.push(`Episode: ${savedSetup.showTitle}`);
    if (savedSetup.audioOnly) bits.push('audio only (no camera)');
    $('saved-setup-summary').textContent = bits.join(' · ');
    // Pre-fill the lobby form too, so editing is one small change away.
    if (savedSetup.hostName && !$('host-name').value) $('host-name').value = savedSetup.hostName;
    if (savedSetup.showTitle && !$('show-title').value) $('show-title').value = savedSetup.showTitle;
  }
  const ul = $('history-list');
  ul.innerHTML = '';
  for (const h of history) {
    const li = document.createElement('li');
    const s = document.createElement('span'); s.className = 'mt';
    s.textContent = new Date(h.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    li.appendChild(s);
    const who = h.otherName ? ` with ${h.otherName}` : '';
    li.appendChild(document.createTextNode(` — ${h.showTitle}${who} · ${fmtTime(h.durationSec)}`));
    ul.appendChild(li);
  }
}

$('btn-reopen').addEventListener('click', () => {
  if (savedSetup.hostName) $('host-name').value = savedSetup.hostName;
  if (savedSetup.showTitle) $('show-title').value = savedSetup.showTitle;
  startHostSession();
});
$('btn-forget-setup').addEventListener('click', () => {
  clearSetup(store);
  savedSetup = loadSetup(store);
  renderSavedPanel();
});
$('btn-clear-history').addEventListener('click', () => {
  clearHistory(store);
  renderSavedPanel();
});
renderSavedPanel();

/* ---------------- Recording vault (this device only, IndexedDB) ------
   Finished tracks are also kept in this browser's IndexedDB until the
   user downloads or deletes them. Fallback: an in-memory store for
   this page view only, if IndexedDB is unavailable. */
const idbVaultBackend = createIndexedDbBackend();
const vaultPersistent = !!idbVaultBackend;
const vaultBackend = idbVaultBackend || createMemoryBackend();

async function renderVaultPanels() {
  const items = await listVault(vaultBackend);
  for (const suffix of ['lobby', 'studio']) {
    const panel = $('vault-panel-' + suffix);
    const list = $('vault-list-' + suffix);
    if (!panel || !list) continue;
    panel.classList.toggle('hidden', !items.length);
    // If IndexedDB was unavailable the vault is memory-only: say so in
    // the panel instead of promising tracks are "kept in this browser".
    let note = panel.querySelector('.vault-fallback-note');
    if (!vaultPersistent && items.length) {
      if (!note) {
        note = document.createElement('p');
        note.className = 'vault-fallback-note';
        note.style.cssText = 'color:var(--danger); font-weight:700;';
        panel.insertBefore(note, list);
      }
      note.textContent = 'Note: this browser refused persistent storage, so these tracks are kept for this page view only — download them now.';
    } else if (note) { note.remove(); }
    list.innerHTML = '';
    for (const item of items) {
      const li = document.createElement('li');
      const s = document.createElement('span'); s.className = 'mt';
      s.textContent = new Date(item.savedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
      li.appendChild(s);
      li.appendChild(document.createTextNode(` — ${item.title} · ${(item.size / 1024 / 1024).toFixed(2)} MB `));
      const dl = document.createElement('button');
      dl.className = 'btn small secondary'; dl.textContent = '⬇ Download';
      dl.addEventListener('click', () => {
        smartlinkOnce();
        download(item.blob, item.filename || trackFilename({ show: item.title, person: item.person, role: item.roleName, kind: 'original', ext: item.ext }));
      });
      const del = document.createElement('button');
      del.className = 'btn small secondary'; del.textContent = 'Delete';
      del.addEventListener('click', async () => { await deleteFromVault(vaultBackend, item.id); renderVaultPanels(); });
      li.appendChild(dl); li.appendChild(document.createTextNode(' ')); li.appendChild(del);
      list.appendChild(li);
    }
  }
}
renderVaultPanels();

async function vaultSave(track) {
  await saveToVault(vaultBackend, {
    title: track.title, person: track.person, roleName: track.roleName,
    filename: trackFilename({ show: S.showTitle, person: track.person, role: track.roleName, kind: 'original', ext: track.ext }),
    ext: track.ext, blob: track.blob,
  });
  renderVaultPanels();
}

/* ---------------- Lobby ---------------- */

function startHostSession() {
  const name = $('host-name').value.trim();
  if (!name) return setErr('create-error', 'Please enter your name — your guest will see it.');
  S.role = 'host';
  S.myName = name;
  S.showTitle = $('show-title').value.trim() || 'GuestMint Session';
  S.code = makeRoomCode();
  // Remember the setup on this device so the next session is one click.
  persistSetup({ hostName: S.myName, showTitle: S.showTitle });
  enterCheck();
}
$('btn-create').addEventListener('click', startHostSession);

$('btn-join').addEventListener('click', () => {
  const name = $('guest-name').value.trim();
  if (!name) return setErr('join-error', 'Please enter your name — your host will see it.');
  const code = parseRoomCode($('join-code').value);
  if (!code) return setErr('join-error', 'That code doesn’t look right. It is 6 letters/numbers, like ABC-234 — or paste the whole link.');
  S.role = 'guest';
  S.myName = name;
  S.code = code;
  enterCheck();
});

/* A guest who opens the shared link lands with the code pre-filled. */
const urlCode = parseRoomCode(location.search);
if (urlCode) { $('join-code').value = formatRoomCode(urlCode); $('guest-name').focus(); }

/* ---------------- Device check ---------------- */

async function startPreview() {
  stopPreviewTracks();
  setErr('check-error', '');
  const camId = $('sel-cam').value;
  const micId = $('sel-mic').value;
  const video = S.audioOnly ? false : (camId ? { deviceId: { exact: camId } } : true);
  const audio = micId ? { deviceId: { exact: micId } } : true;
  try {
    S.localStream = await navigator.mediaDevices.getUserMedia({ video, audio });
  } catch (e) {
    if (!S.audioOnly) {
      // No camera (or camera denied): fall back to audio-only.
      try {
        S.localStream = await navigator.mediaDevices.getUserMedia({ video: false, audio });
        S.audioOnly = true;
      } catch (e2) {
        setErr('check-error', 'We couldn’t reach a microphone. Check the browser’s permission (the icon in the address bar) and try again — a recording studio needs a mic.');
        return;
      }
    } else {
      setErr('check-error', 'We couldn’t reach a microphone. Check the browser’s permission (the icon in the address bar) and try again.');
      return;
    }
  }
  const v = $('check-video');
  v.srcObject = S.localStream;
  const hasVideo = S.localStream.getVideoTracks().length > 0;
  $('check-novideo').classList.toggle('hidden', hasVideo);
  $('check-status').textContent = hasVideo ? 'Camera and mic are working.' : 'Audio only — no camera will be recorded.';
  await fillDeviceLists();
  // First preview of the visit: if this device has a saved camera/mic
  // choice and it differs from what just started, re-open with it.
  if (!devicesRestored) {
    devicesRestored = true;
    const wantCam = S.audioOnly ? '' : savedSetup.camId;
    const wantMic = savedSetup.micId;
    const camOk = !wantCam || [...$('sel-cam').options].some(o => o.value === wantCam);
    const micOk = !wantMic || [...$('sel-mic').options].some(o => o.value === wantMic);
    if (camOk && wantCam) $('sel-cam').value = wantCam;
    if (micOk && wantMic) $('sel-mic').value = wantMic;
    if ((camOk && wantCam && wantCam !== camId) || (micOk && wantMic && wantMic !== micId)) {
      startPreview();
      return;
    }
  }
  startMeter();
}

function stopPreviewTracks() {
  if (S.localStream) { S.localStream.getTracks().forEach(t => t.stop()); S.localStream = null; }
}

async function fillDeviceLists() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const fill = (sel, kind, label) => {
      const cur = sel.value;
      const list = devs.filter(d => d.kind === kind);
      sel.innerHTML = '';
      list.forEach((d, i) => {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || `${label} ${i + 1}`;
        sel.appendChild(o);
      });
      if (cur) sel.value = cur;
      if (!list.length) { const o = document.createElement('option'); o.textContent = `No ${label.toLowerCase()} found`; sel.appendChild(o); }
    };
    fill($('sel-cam'), 'videoinput', 'Camera');
    fill($('sel-mic'), 'audioinput', 'Microphone');
  } catch (e) { /* pickers stay empty; default devices are used */ }
}

function startMeter() {
  stopMeter();
  if (!S.localStream || !S.localStream.getAudioTracks().length) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    S.meterCtx = ctx;
    const src = ctx.createMediaStreamSource(S.localStream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.frequencyBinCount);
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128) / 128);
      $('check-meter').style.width = Math.min(100, peak * 160) + '%';
      S.meterRAF = requestAnimationFrame(tick);
    };
    tick();
  } catch (e) { /* meter is a nicety, not a requirement */ }
}
function stopMeter() {
  if (S.meterRAF) cancelAnimationFrame(S.meterRAF);
  if (S.meterCtx) { S.meterCtx.close().catch(() => {}); S.meterCtx = null; }
}

function enterCheck() {
  showScreen('check');
  // Restore the device-check choices saved on this device (if any).
  if (savedSetup.audioOnly) S.audioOnly = true;
  $('check-heading').textContent = S.role === 'host' ? 'Check your camera and mic' : `Joining ${formatRoomCode(S.code)} — check your camera and mic`;
  if (!navigator.mediaDevices || !window.isSecureContext) {
    setErr('check-error', 'This browser can’t open the camera/mic here. GuestMint needs a secure (https) page in a modern browser — Chrome on desktop works best.');
    return;
  }
  startPreview();
}

$('sel-cam').addEventListener('change', () => { S.audioOnly = false; startPreview(); });
$('sel-mic').addEventListener('change', startPreview);
$('btn-audio-only').addEventListener('click', () => { S.audioOnly = true; startPreview(); });
$('btn-enter').addEventListener('click', () => {
  if (!S.localStream) return setErr('check-error', 'Still waiting for a working mic — see the message above.');
  // Remember the device-check choices on this device for next time.
  persistSetup({ camId: $('sel-cam').value || '', micId: $('sel-mic').value || '', audioOnly: S.audioOnly });
  stopMeter();
  enterCall();
});

/* ---------------- Call (PeerJS) ---------------- */

/* Default: the free PeerJS Cloud broker. window.GM_PEER_OPTS may override
   this before app.js loads — used by tools/boot-proof.mjs to run the same
   code against a local broker when the sandbox proxy blocks the cloud. */
const PEER_OPTS = window.GM_PEER_OPTS || {
  host: '0.peerjs.com', port: 443, secure: true, path: '/',
  config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] },
  debug: 0,
};

/* Live meters + your own mic's optional noise gate. Your mic runs
   through a WebAudio chain (analyser for the meter, a gain node for
   the gate) and the call + your recorder hear the chain's output;
   your guest's incoming audio is only metered, never touched — their
   gate runs on their device. If WebAudio is unavailable, the raw
   stream is used exactly as before. */
function setupLiveAudio() {
  S.callStream = S.localStream;
  try {
    if (!S.localStream || !S.localStream.getAudioTracks().length) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    S.liveCtx = ctx;
    S.localChain = wireAudioChain(ctx, S.localStream);
    const out = new MediaStream();
    for (const t of S.localStream.getVideoTracks()) out.addTrack(t);
    out.addTrack(S.localChain.stream.getAudioTracks()[0]);
    S.callStream = out;
    clearInterval(S.liveTimer);
    S.liveTimer = setInterval(() => {
      if (S.localChain) {
        const m = S.localChain.tick({
          enabled: $('gate-enabled').checked,
          thresholdDb: Number($('gate-threshold').value),
        });
        $('meter-local').style.width = Math.min(100, m.peak * 160) + '%';
        $('gate-state').textContent = !$('gate-enabled').checked
          ? 'Gate off — everything passes (the default).'
          : (m.gateOpen ? 'Gate open — your voice is passing.' : 'Gate closed — quiet sounds are being hushed.');
      }
      if (S.remoteMeter) {
        const r = S.remoteMeter.tick();
        $('meter-remote').style.width = Math.min(100, r.peak * 160) + '%';
      }
    }, 90);
  } catch (e) { S.callStream = S.localStream; /* meters/gate are an enhancement, never a blocker */ }
}
$('gate-threshold').addEventListener('input', () => {
  $('gate-threshold-val').textContent = $('gate-threshold').value + ' dB';
});

function enterCall() {
  showScreen('call');
  setupLiveAudio();
  $('video-local').srcObject = S.localStream;
  $('tag-local').textContent = `${S.myName} (you)`;
  $('tag-remote').textContent = 'Waiting…';
  if (S.role === 'host') {
    $('call-heading').textContent = S.showTitle;
    $('call-sub').textContent = 'You are the host. Share the invite below — when your guest joins, you’ll see them here.';
    $('share-box').classList.remove('hidden');
    $('share-code').textContent = formatRoomCode(S.code);
    const link = `${location.origin}${location.pathname}?room=${S.code}`;
    $('share-link').textContent = link;
    try {
      const canvas = document.createElement('canvas');
      window.QRCode.toCanvas(canvas, link, { width: 168, margin: 1 }, err => { if (!err) $('qr-box').appendChild(canvas); });
    } catch (e) { /* QR is a bonus; the link and code are the essentials */ }
    $('btn-record').textContent = '● Start recording';
    $('rec-note').textContent = 'When you press Record, both sides start recording locally — each device records its own microphone directly, at the best quality the browser offers. You also keep a lower-quality live backup of your guest’s voice here, just in case.';
    connectAsHost();
  } else {
    $('call-heading').textContent = `Room ${formatRoomCode(S.code)}`;
    $('call-sub').textContent = 'You are the guest. Connecting you to your host…';
    $('btn-record').textContent = 'Host controls recording';
    $('rec-note').textContent = 'The host controls recording. Your voice and video are recorded on THIS device, directly from your mic and camera — at the end you’ll download your track here and send it to your host. Nothing is uploaded.';
    connectAsGuest();
  }
  // "Stop & finish" stays hidden until a recording actually starts (or
  // tracks exist): shown from page-open it invited a first-time user to
  // end a call that had never recorded anything.
}

function wireConn(conn) {
  S.conn = conn;
  conn.on('data', onData);
  conn.on('close', () => {
    $('peer-state').textContent = S.role === 'host' ? 'Guest has left the room.' : 'Host has left the room.';
    setErr('call-error', 'The other side disconnected. If you recorded anything, press “Stop & finish” to get your tracks.');
  });
  conn.on('error', err => setErr('call-error', 'Connection hiccup: ' + (err && err.message ? err.message : err)));
}

function wireCall(call) {
  S.call = call;
  call.on('stream', remote => {
    S.remoteStream = remote;
    try {
      if (S.liveCtx && remote.getAudioTracks().length) S.remoteMeter = wireMeterOnly(S.liveCtx, remote);
    } catch (e) { /* remote meter is a nicety */ }
    $('video-remote').srcObject = remote;
    $('remote-waiting').classList.add('hidden');
    $('tag-remote').textContent = S.peerName || 'Guest';
    S.connected = true;
    $('peer-state').textContent = 'Connected';
    if (S.role === 'host') $('btn-record').disabled = false;
    $('btn-marker').disabled = !S.recording;
    startQualityPolling();
    maybeStartBackup();
  });
  call.on('close', () => { $('peer-state').textContent = 'Call ended.'; });
  call.on('error', err => setErr('call-error', 'Call error: ' + (err && err.message ? err.message : err)));
}

function connectAsHost() {
  $('conn-quality').textContent = 'Opening your room…';
  S.peer = new Peer(peerIdForCode(S.code), PEER_OPTS);
  S.peer.on('open', () => { $('conn-quality').textContent = 'Room open — waiting for your guest to join.'; });
  S.peer.on('connection', conn => {
    wireConn(conn);
    conn.on('open', () => conn.send({ t: 'welcome', name: S.myName, show: S.showTitle }));
  });
  S.peer.on('error', err => {
    if (err.type === 'unavailable-id') {
      // Code collision with another live room: quietly pick a new code.
      S.code = makeRoomCode();
      $('share-code').textContent = formatRoomCode(S.code);
      const link = `${location.origin}${location.pathname}?room=${S.code}`;
      $('share-link').textContent = link;
      try { S.peer.destroy(); } catch (e) {}
      connectAsHost();
    } else if (err.type === 'network' || err.type === 'server-error') {
      setErr('call-error', 'Could not reach the connection service. Check your internet and refresh to try again.');
    } else {
      setErr('call-error', 'Connection error: ' + err.type);
    }
  });
}

function connectAsGuest() {
  $('conn-quality').textContent = 'Finding your host’s room…';
  S.peer = new Peer(PEER_OPTS);
  S.peer.on('open', () => {
    const conn = S.peer.connect(peerIdForCode(S.code), { reliable: true });
    wireConn(conn);
    conn.on('open', () => conn.send({ t: 'hello', name: S.myName }));
  });
  S.peer.on('call', call => wireCall(call));
  S.peer.on('error', err => {
    if (err.type === 'peer-unavailable') {
      setErr('call-error', 'We couldn’t find that room. Check the code — and ask your host to keep their room tab open, then refresh this page.');
    } else if (err.type === 'network' || err.type === 'server-error') {
      setErr('call-error', 'Could not reach the connection service. Check your internet and refresh to try again.');
    } else {
      setErr('call-error', 'Connection error: ' + err.type);
    }
  });
}

function onData(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.t) {
    case 'hello': // host receives
      S.peerName = msg.name || 'Guest';
      $('tag-remote').textContent = S.peerName;
      $('conn-quality').textContent = `${S.peerName} is here — starting the call…`;
      // S.conn.peer is the guest's own peer id — call them back on it.
      if (S.localStream && !S.call) wireCall(S.peer.call(S.conn.peer, S.callStream || S.localStream));
      break;
    case 'welcome': // guest receives
      S.peerName = msg.name || 'Host';
      S.showTitle = msg.show || S.showTitle;
      $('call-heading').textContent = S.showTitle;
      $('call-sub').textContent = `You are the guest of ${S.peerName}. Say hello!`;
      break;
    case 'rec-start':
      startLocalRecording();
      break;
    case 'rec-stop':
      stopLocalRecording();
      break;
    case 'chat':
      addChat(msg.name || 'Guest', msg.text || '');
      break;
    case 'marker':
      addMarker(msg.at || 0, msg.by || 'Guest', false, msg.label || '');
      break;
  }
}

$('btn-copy-link').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('share-link').textContent); $('copy-msg').textContent = 'Link copied — send it to your guest.'; }
  catch (e) { $('copy-msg').textContent = 'Copy failed — long-press / right-click the link to copy it.'; }
});

$('btn-copy-invite').addEventListener('click', async () => {
  const link = $('share-link').textContent;
  const msg = `Hi! I'd like to record a conversation with you on GuestMint — it's free and there's nothing to install or sign up for.\n\nOpen this link in Chrome on your computer: ${link}\nIf it asks for a room code, it's ${formatRoomCode(S.code)}.\n\nWe each record on our own device, so both voices stay clear. See you there!`;
  try { await navigator.clipboard.writeText(msg); $('copy-msg').textContent = 'Invite message copied — paste it into WhatsApp, email, anywhere.'; }
  catch (e) { $('copy-msg').textContent = 'Copy failed — copy the link above and send it with your own message.'; }
});

/* ---------------- Recording ---------------- */

function pickMime() {
  const candidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
  for (const c of candidates) if (window.MediaRecorder && MediaRecorder.isTypeSupported(c)) return c;
  return '';
}

function startLocalRecording() {
  if (S.recording || !S.localStream) return;
  const mime = pickMime();
  S.localChunks = [];
  try {
    S.localRec = new MediaRecorder(S.callStream || S.localStream, mime ? { mimeType: mime } : undefined);
  } catch (e) { setErr('call-error', 'This browser could not start recording: ' + e.message); return; }
  S.localRec.ondataavailable = e => { if (e.data && e.data.size) S.localChunks.push(e.data); };
  S.localRec.onstop = finishLocalTrack;
  S.localRec.start(1000);
  S.recording = true;
  $('btn-stop').classList.remove('hidden');
  S.recStartedAt = performance.now();
  $('rec-dot').classList.add('on');
  $('rec-label').textContent = 'Recording — on this device';
  $('btn-record').classList.add('hidden');
  $('btn-marker').disabled = false;
  clearInterval(S.recTimer);
  S.recTimer = setInterval(() => { $('rec-time').textContent = fmtTime((performance.now() - S.recStartedAt) / 1000); }, 250);
  maybeStartBackup();
}

function maybeStartBackup() {
  // HOST ONLY: a lower-bitrate recording of the guest's incoming stream.
  // It is the safety net, never the main track — and it is labelled so.
  if (S.role !== 'host' || !S.recording || !S.remoteStream || S.backupRec) return;
  const mime = pickMime();
  S.backupChunks = [];
  try {
    S.backupRec = new MediaRecorder(S.remoteStream, {
      ...(mime ? { mimeType: mime } : {}),
      audioBitsPerSecond: 48000, videoBitsPerSecond: 300000,
    });
  } catch (e) { return; }
  S.backupRec.ondataavailable = e => { if (e.data && e.data.size) S.backupChunks.push(e.data); };
  S.backupRec.onstop = () => {
    if (S.backupChunks.length) {
      const backupTrack = {
        title: `${S.peerName || 'Guest'} — backup (live-stream copy)`,
        person: S.peerName || 'Guest', roleName: 'guest-backup',
        blob: new Blob(S.backupChunks, { type: S.backupRec.mimeType || 'video/webm' }),
        ext: (S.backupRec.mimeType || '').includes('mp4') ? 'mp4' : 'webm',
        note: 'Recorded from the live call stream on the host’s device, so it follows the connection quality. The guest’s own local recording is the good one — this is only a safety net.',
      };
      S.tracks.push(backupTrack);
      vaultSave(backupTrack);
    }
    S.backupRec = null;
    maybeShowStudio();
  };
  S.backupRec.start(1000);
}

function stopLocalRecording() {
  if (S.backupRec && S.backupRec.state !== 'inactive') S.backupRec.stop();
  if (S.localRec && S.localRec.state !== 'inactive') { S.localRec.stop(); }
  else finishLocalTrack();
}

function finishLocalTrack() {
  const wasRecording = S.recording;
  S.recording = false;
  clearInterval(S.recTimer);
  $('rec-dot').classList.remove('on');
  $('rec-label').textContent = 'Recording stopped';
  $('btn-marker').disabled = true;
  if (wasRecording && S.localChunks.length) {
    // A real session just finished: log it in this device's history
    // (date, episode, the other person, and the length the on-screen
    // recording timer actually reached).
    addHistoryEntry(store, {
      at: Date.now(),
      showTitle: S.showTitle,
      otherName: S.peerName,
      role: S.role,
      durationSec: (performance.now() - S.recStartedAt) / 1000,
    });
    const mime = (S.localRec && S.localRec.mimeType) || 'video/webm';
    const myTrack = {
      title: `${S.myName} — your track (${S.role})`,
      person: S.myName, roleName: S.role,
      blob: new Blob(S.localChunks, { type: mime }),
      ext: mime.includes('mp4') ? 'mp4' : 'webm',
      note: 'Recorded locally on this device, straight from the microphone — this is the main track.',
    };
    S.tracks.push(myTrack);
    vaultSave(myTrack);
  }
  S.localChunks = [];
  maybeShowStudio();
}

let studioShown = false;
function maybeShowStudio() {
  if (studioShown) return;
  if (S.recording) return;
  if (S.backupRec) return; // backup still flushing
  if (!S.tracks.length) return;
  studioShown = true;
  buildStudio();
}

$('btn-record').addEventListener('click', () => {
  if (S.role !== 'host') return;
  if (S.conn && S.conn.open) S.conn.send({ t: 'rec-start' });
  startLocalRecording();
});

$('btn-stop').addEventListener('click', () => {
  if (S.recording) {
    if (S.role === 'host' && S.conn && S.conn.open) S.conn.send({ t: 'rec-stop' });
    stopLocalRecording();
  } else if (S.tracks.length) {
    maybeShowStudio();
  } else {
    // Nothing recorded: still finish gracefully back at the lobby.
    location.href = location.pathname;
  }
});

/* Mute / camera toggles act on the LOCAL stream only. */
$('btn-mute').addEventListener('click', () => {
  const t = S.localStream && S.localStream.getAudioTracks()[0];
  if (!t) return;
  t.enabled = !t.enabled;
  $('btn-mute').textContent = t.enabled ? '🎙 Mic on' : '🔇 Mic muted';
});
$('btn-cam').addEventListener('click', () => {
  const t = S.localStream && S.localStream.getVideoTracks()[0];
  if (!t) return;
  t.enabled = !t.enabled;
  $('btn-cam').textContent = t.enabled ? '📷 Camera on' : '🚫 Camera off';
});

/* ---------------- Chat + markers ---------------- */

function addChat(who, text) {
  const p = document.createElement('p');
  const b = document.createElement('span');
  b.className = 'who'; b.textContent = who + ': ';
  p.appendChild(b);
  p.appendChild(document.createTextNode(text));
  $('chat-log').appendChild(p);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
}
$('chat-form').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('chat-input').value.trim();
  if (!text) return;
  $('chat-input').value = '';
  addChat(S.myName + ' (you)', text);
  if (S.conn && S.conn.open) S.conn.send({ t: 'chat', name: S.myName, text });
});

function addMarker(sec, by, broadcast, label = '') {
  S.markers.push({ sec, by, label: sanitizeMarkerLabel(label) });
  S.markers.sort((a, b) => a.sec - b.sec);
  renderMarkers();
  if (broadcast && S.conn && S.conn.open) S.conn.send({ t: 'marker', at: sec, by: S.myName, label: sanitizeMarkerLabel(label) });
}
function renderMarkers() {
  const ul = $('marker-list');
  ul.innerHTML = '';
  if (!S.markers.length) { ul.innerHTML = '<li style="color:var(--muted)">No markers yet.</li>'; return; }
  for (const m of S.markers) {
    const li = document.createElement('li');
    const s = document.createElement('span'); s.className = 'mt'; s.textContent = fmtTime(m.sec);
    li.appendChild(s);
    li.appendChild(document.createTextNode(` — ${m.label ? m.label + ' ' : ''}(marked by ${m.by})`));
    ul.appendChild(li);
  }
}
function pressMarker() {
  if (!S.recording) return;
  const label = sanitizeMarkerLabel($('marker-label').value);
  $('marker-label').value = '';
  addMarker(markerOffsetSec(S.recStartedAt, performance.now()), S.myName, true, label);
}
$('btn-marker').addEventListener('click', pressMarker);
document.addEventListener('keydown', e => {
  // Typing an "m" in chat or in the label box must not drop a marker.
  if (/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || '')) return;
  if ((e.key === 'm' || e.key === 'M') && $('screen-call').classList.contains('active') && S.recording) pressMarker();
});

/* ---------------- Connection quality ---------------- */

function startQualityPolling() {
  clearInterval(S.qualityTimer);
  S.qualityTimer = setInterval(async () => {
    try {
      const pc = S.call && S.call.peerConnection;
      if (!pc) return;
      const stats = await pc.getStats();
      let rtt = null, jitter = null;
      stats.forEach(r => {
        if (r.type === 'remote-inbound-rtp' && r.roundTripTime != null) { rtt = r.roundTripTime; jitter = r.jitter; }
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && rtt == null && r.currentRoundTripTime != null) rtt = r.currentRoundTripTime;
      });
      if (rtt == null) return;
      const label = rtt < 0.15 ? 'Good' : rtt < 0.35 ? 'Fair' : 'Weak';
      $('conn-quality').textContent = `Call quality: ${label} (${Math.round(rtt * 1000)} ms${jitter != null ? `, jitter ${Math.round(jitter * 1000)} ms` : ''}) — remember: the recordings are local, so call quality never affects them.`;
    } catch (e) { /* stats are best-effort */ }
  }, 2500);
}

/* ---------------- Post-session studio ---------------- */

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

/* Adsterra Smartlink — the site's real Smartlink URL, the same one the
   footer carries as its labelled "Sponsored" link. On a genuine
   recorded-track download the download proceeds normally and the
   Smartlink also opens once per browser session (sessionStorage gate)
   in a new tab. It never blocks, delays or replaces the download. */
const SMARTLINK_URL = 'https://arwf.org/4/2ce1ce7ed4287aa7296ef089b6a4412c';
function smartlinkOnce() {
  try {
    if (sessionStorage.getItem('gm-smartlink-opened')) return;
    sessionStorage.setItem('gm-smartlink-opened', '1');
    window.open(SMARTLINK_URL, '_blank', 'noopener');
  } catch (e) { /* an ad must never break a download */ }
}

function drawWave(canvas, peaks) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width = canvas.clientWidth || 600;
  const H = canvas.height = 74;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#00C853';
  const n = peaks.length;
  const bw = Math.max(1, W / n);
  for (let i = 0; i < n; i++) {
    const h = Math.max(2, peaks[i] * (H - 6));
    ctx.fillRect(i * bw, (H - h) / 2, Math.max(1, bw - 0.5), h);
  }
}

async function buildStudio() {
  showScreen('studio');
  if (S.role === 'guest') $('guest-send-note').classList.remove('hidden');
  $('notes-summary').textContent = `${S.showTitle} — with ${S.myName}${S.peerName ? ' and ' + S.peerName : ''}. ${S.markers.length} marker${S.markers.length === 1 ? '' : 's'}.`;
  const nm = $('notes-markers');
  nm.innerHTML = '';
  for (const m of S.markers) {
    const li = document.createElement('li');
    const s = document.createElement('span'); s.className = 'mt'; s.textContent = fmtTime(m.sec);
    li.appendChild(s);
    li.appendChild(document.createTextNode(` — ${m.label ? m.label + ' ' : ''}(${m.by})`));
    nm.appendChild(li);
  }
  renderVaultPanels();
  const list = $('track-list');
  list.innerHTML = '';
  for (const track of S.tracks) list.appendChild(await buildTrackCard(track));
  if (S.tracks.length >= 2) list.appendChild(buildMixCard());
}

/* Quick mix: one combined WAV from the tracks held on THIS device
   (for the host: their own track + the guest backup). Labelled
   honestly — the backup follows the live connection and the tracks
   are lined up from their starts; the separate tracks above are the
   quality masters. */
function buildMixCard() {
  const card = document.createElement('div');
  card.className = 'track';
  card.innerHTML = `
    <h3>Quick mix — one file with both voices</h3>
    <div class="meta">Just want one file to listen to or share? This mixes the tracks on this device into a single mono WAV. Honest limits: your guest's side here is the live backup, so it follows the connection quality, and the tracks are lined up from their starts. For the real edit, use the separate tracks above — they are the quality masters.</div>
    <p class="clean-result"></p>
    <div class="btn-row">
      <button class="btn small mix-run" style="flex:0 0 auto;">🎚 Mix both tracks (WAV)</button>
    </div>`;
  const result = card.querySelector('.clean-result');
  card.querySelector('.mix-run').addEventListener('click', async () => {
    const btn = card.querySelector('.mix-run');
    btn.disabled = true;
    result.textContent = 'Mixing…';
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC();
      const decodedTracks = [];
      for (const track of S.tracks) {
        const buf = await track.blob.arrayBuffer();
        const audioBuf = await ctx.decodeAudioData(buf);
        decodedTracks.push({
          sampleRate: audioBuf.sampleRate,
          channels: Array.from({ length: audioBuf.numberOfChannels }, (_, c) => audioBuf.getChannelData(c).slice()),
        });
      }
      ctx.close().catch(() => {});
      const out = mixDown(decodedTracks);
      const blob = new Blob([encodeWav(out.channels, out.sampleRate)], { type: 'audio/wav' });
      smartlinkOnce();
      download(blob, trackFilename({ show: S.showTitle, person: S.myName, role: 'session', kind: 'mix', ext: 'wav' }));
      result.textContent = `Mixed: ${fmtTime(out.channels[0].length / out.sampleRate)} — downloaded as one WAV.`;
    } catch (e) {
      result.textContent = 'This browser could not decode a track for mixing — the separate downloads above still work.';
    }
    btn.disabled = false;
  });
  return card;
}

async function buildTrackCard(track) {
  const card = document.createElement('div');
  card.className = 'track';
  const url = URL.createObjectURL(track.blob);
  card.innerHTML = `
    <h3></h3>
    <div class="meta"></div>
    <canvas class="wave"></canvas>
    <video class="thumb" controls src="${url}" style="max-height:220px; background:#0c120d; border-radius:8px;"></video>
    <div class="clean-controls">
      <label><input type="checkbox" class="cc-level" checked> Auto-level (steady volume)</label>
      <label><input type="checkbox" class="cc-gate"> Noise gate (hush background hiss)</label>
      <label>Silence tightening <input type="range" class="cc-strength" min="0" max="100" value="50"> <span class="cc-strength-val">50%</span></label>
      <button class="btn small cc-run" style="flex:0 0 auto;">✨ Clean this track</button>
    </div>
    <div class="quality-report cc-quality"></div>
    <p class="clean-result cc-result"></p>
    <div class="btn-row">
      <button class="btn small secondary cc-dl-orig">⬇ Original (${track.ext.toUpperCase()})</button>
      <button class="btn small cc-dl-clean" disabled>⬇ Cleaned (WAV)</button>
    </div>`;
  card.querySelector('h3').textContent = track.title;
  card.querySelector('.meta').textContent = `${track.note} Size so far: ${(track.blob.size / 1024 / 1024).toFixed(2)} MB.`;

  let decoded = null;   // {channels, sampleRate}
  let cleaned = null;   // {blob}
  const result = card.querySelector('.cc-result');
  const wave = card.querySelector('canvas.wave');

  try {
    const buf = await track.blob.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const audioBuf = await ctx.decodeAudioData(buf);
    decoded = {
      sampleRate: audioBuf.sampleRate,
      channels: Array.from({ length: audioBuf.numberOfChannels }, (_, c) => audioBuf.getChannelData(c).slice()),
    };
    drawWave(wave, waveformPeaks(decoded.channels[0], 220));
    card.querySelector('.meta').textContent =
      `${track.note} Length: ${fmtTime(audioBuf.duration)} · ${(track.blob.size / 1024 / 1024).toFixed(2)} MB.`;
    // Quality report: measured here, on this device, from the actual
    // recorded samples of this track — not estimated, not uploaded.
    const q = analyzeTrackQuality(decoded.channels[0], decoded.sampleRate, {});
    const qEl = card.querySelector('.cc-quality');
    const qh = document.createElement('h4'); qh.textContent = 'Quality report — measured from this recording';
    qEl.appendChild(qh);
    const qul = document.createElement('ul');
    const clipLine = q.clippingCount > 0
      ? `Clipping: ${q.clippingCount.toLocaleString()} sample${q.clippingCount === 1 ? '' : 's'} hit full scale — those moments were recorded too loud and will sound distorted. Next time, move a little back from the mic or lower its level.`
      : 'Clipping: none — no sample hit full scale, so nothing was recorded too loud.';
    const silLine = q.longestSilenceSec >= 0.5
      ? `Longest silent / dropout span: ${q.longestSilenceSec.toFixed(1)}s, starting at ${fmtTime(q.longestSilenceStartSec)} — check there for a pause, a mute, or a dropped moment.`
      : 'Longest silent / dropout span: under half a second — no long gaps found.';
    for (const text of [clipLine, silLine, `Duration measured from the track itself: ${fmtTime(q.durationSec)}.`]) {
      const li = document.createElement('li'); li.textContent = text; qul.appendChild(li);
    }
    qEl.appendChild(qul);
    const qp = document.createElement('p'); qp.className = 'quality-note';
    qp.textContent = 'Measured on this device from the recorded track itself. Silence can be a natural pause — this report flags what to check, it does not judge the conversation.';
    qEl.appendChild(qp);
    ctx.close().catch(() => {});
  } catch (e) {
    result.textContent = 'This browser could not decode the recording for clean-up — the original download below still works perfectly.';
    card.querySelector('.cc-run').disabled = true;
  }

  card.querySelector('.cc-strength').addEventListener('input', e => {
    card.querySelector('.cc-strength-val').textContent = e.target.value + '%';
  });
  card.querySelector('.cc-dl-orig').addEventListener('click', () => {
    smartlinkOnce();
    download(track.blob, trackFilename({ show: S.showTitle, person: track.person, role: track.roleName, kind: 'original', ext: track.ext }));
  });
  card.querySelector('.cc-dl-clean').addEventListener('click', () => {
    if (cleaned) { smartlinkOnce(); download(cleaned.blob, trackFilename({ show: S.showTitle, person: track.person, role: track.roleName, kind: 'clean', ext: 'wav' })); }
  });
  card.querySelector('.cc-run').addEventListener('click', () => {
    if (!decoded) return;
    const out = cleanTrack(decoded.channels, decoded.sampleRate, {
      strength: Number(card.querySelector('.cc-strength').value) / 100,
      autoLevel: card.querySelector('.cc-level').checked,
      gate: card.querySelector('.cc-gate').checked,
    });
    cleaned = { blob: new Blob([encodeWav(out.channels, decoded.sampleRate)], { type: 'audio/wav' }) };
    drawWave(wave, waveformPeaks(out.channels[0], 220));
    const before = decoded.channels[0].length / decoded.sampleRate;
    const after = out.channels[0].length / decoded.sampleRate;
    result.textContent = out.secondsSaved > 0.05
      ? `Cleaned: ${fmtTime(before)} → ${fmtTime(after)} — ${out.secondsSaved.toFixed(1)}s of dead air removed. Download the WAV below.`
      : `Cleaned: levels steadied, no long silences found to trim (${fmtTime(after)}). Download the WAV below.`;
    card.querySelector('.cc-dl-clean').disabled = false;
  });
  return card;
}

$('btn-download-notes').addEventListener('click', () => {
  // The show-notes .txt is a genuine download like the track downloads:
  // same once-per-session Smartlink pattern as the WAV/track downloads.
  smartlinkOnce();
  const text = formatShowNotes({
    title: S.showTitle,
    when: new Date().toLocaleString(),
    names: `${S.myName}${S.peerName ? ' + ' + S.peerName : ''}`,
    markers: S.markers,
  });
  download(new Blob([text], { type: 'text/plain' }), trackFilename({ show: S.showTitle, person: S.myName, role: 'session', kind: 'notes', ext: 'txt' }));
});
$('btn-again').addEventListener('click', () => { location.href = location.pathname; });

/* Warn before closing the tab while there are undownloaded tracks. */
window.addEventListener('beforeunload', e => {
  if (S.recording || (studioShown && S.tracks.length)) { e.preventDefault(); e.returnValue = ''; }
});
