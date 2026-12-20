/* GuestMint studio — lobby, device check, multi-guest WebRTC call
   (PeerJS cloud broker; media flows peer-to-peer in a mesh), synced
   LOCAL recording on every device, in-session chat, markers, the
   post-session clean-up studio and whole-session packages.
   No GuestMint server holds recordings: a public PeerJS broker
   introduces browsers (connection metadata/IPs only); recordings
   stay local and are never uploaded.
   A room is one host + up to 5 guests. The host's browser is the
   room's authority: it keeps the roster, relays chat and markers,
   and starts/stops the recording on every device at once. */
import {
  makeRoomCode, parseRoomCode, formatRoomCode, peerIdForCode, fmtTime, markerOffsetSec,
  trackFilename, formatShowNotes, sanitizeMarkerLabel,
  MAX_GUESTS, MAX_PEOPLE, canAcceptGuest, upsertPerson, removePerson, findPerson, namesLine,
} from './util.js';
import { cleanTrack, encodeWav, waveformPeaks, analyzeTrackQuality, mixDown } from './dsp.js';
import { loadSetup, saveSetup, clearSetup, hasSetup, loadHistory, addHistoryEntry, clearHistory } from './store.js';
import { wireAudioChain, wireMeterOnly } from './live.js';
import { createIndexedDbBackend, createMemoryBackend, saveToVault, listVault, deleteFromVault } from './vault.js';
import { buildManifest, buildSessionPackage, openSessionPackage, packageFilename } from './sessionpack.js';

const Peer = window.Peer;
const $ = id => document.getElementById(id);

const S = {
  role: null,            // 'host' | 'guest'
  myName: '',
  myPeerId: null,
  showTitle: 'GuestMint Session',
  code: null,
  peer: null,
  hostConn: null,        // guest side only: the data connection to the host
  roomFull: false,       // guest side: the host refused us (room at MAX_PEOPLE)
  people: [],            // roster incl. self: {id, name, role}
  peers: new Map(),      // remote peerId -> {conn?, call, stream, meter, backupRec, backupChunks}
  tiles: new Map(),      // peerId (or 'self') -> {root, video, tag, waiting, meterFill}
  initialGuestIds: null, // guest side: ids present when I joined (I call them; later joiners call me)
  localStream: null,
  audioOnly: false,
  recording: false,
  recStartedAt: 0,       // performance.now() when recording started here
  enteredAt: 0,          // performance.now() when the call screen opened
  recTimer: null,
  qualityTimer: null,
  localRec: null, localChunks: [],
  markers: [],           // {sec, by, label}
  chatLog: [],           // {name, text, atSec} — atSec from recording start, -1 before recording
  chatUnread: 0,
  tracks: [],            // finished recordings for the studio screen
  sessionPeople: null,   // roster snapshot taken when recording started
  packageMode: false,    // studio is showing an opened session package
  meterCtx: null, meterRAF: null,
  callStream: null,      // local stream after the live gate chain (call + recorder hear this)
  liveCtx: null, localChain: null, liveTimer: null,
};

function showScreen(name) {
  for (const el of document.querySelectorAll('.screen')) el.classList.remove('active');
  $('screen-' + name).classList.add('active');
  document.body.classList.toggle('in-session', name === 'call');
  // Instant, not the page's smooth scroll: the session screen's
  // scroll lock must land at exactly 0, never mid-animation.
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
}
function setErr(id, msg) { const el = $(id); if (el) el.textContent = msg || ''; }
function personName(id, fallback = 'Guest') {
  const p = findPerson(S.people, id);
  return p ? p.name : fallback;
}

/* ---------------- Saved setup + history (this device only) ----------------
   The host's session setup (name, episode title, device-check choices)
   and a list of finished sessions live in this browser's localStorage.
   Nothing is uploaded — recordings stay on this device. */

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
  if (!name) return setErr('create-error', 'Please enter your name — your guests will see it.');
  S.role = 'host';
  S.myName = name;
  S.showTitle = $('show-title').value.trim() || 'GuestMint Session';
  S.code = makeRoomCode();
  // Remember the setup on this device so the next session is one click.
  persistSetup({ hostName: S.myName, showTitle: S.showTitle });
  enterCheck();
}
$('btn-create').addEventListener('click', startHostSession);

function joinSession() {
  const name = $('guest-name').value.trim();
  if (!name) return setErr('join-error', 'Please enter your name — your host will see it.');
  const code = parseRoomCode($('join-code').value);
  if (!code) return setErr('join-error', 'That code doesn’t look right. It is 6 letters/numbers, like ABC-234 — or paste the whole link.');
  S.role = 'guest';
  S.myName = name;
  S.code = code;
  enterCheck();
}
$('btn-join').addEventListener('click', joinSession);
for (const id of ['host-name', 'show-title']) {
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') startHostSession(); });
  $(id).addEventListener('input', () => setErr('create-error', ''));
}
for (const id of ['guest-name', 'join-code']) {
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') joinSession(); });
  $(id).addEventListener('input', () => setErr('join-error', ''));
}

/* A guest who opens the shared link lands with the code pre-filled. */
const urlCode = parseRoomCode(location.search);
if (urlCode) { $('join-code').value = formatRoomCode(urlCode); $('guest-name').focus(); }

/* Open a session package straight from the lobby — yesterday's
   recording, reopened in the studio without recording anything. */
$('pkg-file-lobby').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (f) handleOpenPackage(f, 'pkg-open-lobby-msg');
});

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
        $('check-novideo').innerHTML = 'Microphone blocked.<br>Allow mic access in the address bar, then try again.';
        $('check-novideo').classList.remove('hidden');
        $('check-status').textContent = 'Waiting for a working microphone — you cannot enter the room yet.';
        return;
      }
    } else {
      setErr('check-error', 'We couldn’t reach a microphone. Check the browser’s permission (the icon in the address bar) and try again.');
      $('check-novideo').innerHTML = 'Microphone blocked.<br>Allow mic access in the address bar, then try again.';
      $('check-novideo').classList.remove('hidden');
      $('check-status').textContent = 'Waiting for a working microphone — you cannot enter the room yet.';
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
   this before app.js loads — used by tools/*-proof.mjs to run the same
   code against a local broker when the sandbox proxy blocks the cloud. */
const PEER_OPTS = window.GM_PEER_OPTS || {
  host: '0.peerjs.com', port: 443, secure: true, path: '/',
  config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] },
  debug: 0,
};

/* Live meters + your own mic's optional noise gate. Your mic runs
   through a WebAudio chain (analyser for the meter, a gain node for
   the gate) and the call + your recorder hear the chain's output;
   incoming audio is only metered, never touched — each person's gate
   runs on their own device. If WebAudio is unavailable, the raw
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
        const myTile = S.tiles.get('self');
        if (myTile) myTile.meterFill.style.width = Math.min(100, m.peak * 160) + '%';
        $('gate-state').textContent = !$('gate-enabled').checked
          ? 'Gate off — everything passes (the default).'
          : (m.gateOpen ? 'Gate open — your voice is passing.' : 'Gate closed — quiet sounds are being hushed.');
      }
      for (const rec of S.peers.values()) {
        if (!rec.meter) continue;
        const r = rec.meter.tick();
        const tile = S.tiles.get(rec.id);
        if (tile) tile.meterFill.style.width = Math.min(100, r.peak * 160) + '%';
      }
    }, 90);
  } catch (e) { S.callStream = S.localStream; /* meters/gate are an enhancement, never a blocker */ }
}
$('gate-threshold').addEventListener('input', () => {
  $('gate-threshold-val').textContent = $('gate-threshold').value + ' dB';
});

/* ---------------- Tiles: one per person, reconciled with the roster -- */

function ensureTile(id, { name, self = false } = {}) {
  let tile = S.tiles.get(id);
  if (tile) {
    tile.tag.textContent = name;
    return tile;
  }
  const root = document.createElement('div');
  root.className = 'vtile';
  root.dataset.tile = id;
  const video = document.createElement('video');
  video.autoplay = true; video.playsInline = true;
  if (self) video.muted = true;
  const waiting = document.createElement('div');
  waiting.className = 'novideo';
  waiting.textContent = self ? '' : 'Waiting for them to connect…';
  if (self) waiting.classList.add('hidden');
  const meter = document.createElement('div');
  meter.className = 'tile-meter';
  const meterFill = document.createElement('div');
  meter.appendChild(meterFill);
  const tag = document.createElement('span');
  tag.className = 'tag';
  tag.textContent = name;
  root.append(video, waiting, meter, tag);
  $('tiles').appendChild(root);
  tile = { root, video, tag, waiting, meterFill };
  S.tiles.set(id, tile);
  return tile;
}

function renderTiles() {
  // Self first, then the roster order. Moving existing nodes keeps
  // their streams playing; tiles for people who left are removed.
  const selfTile = ensureTile('self', { name: `${S.myName} (you)`, self: true });
  if (selfTile.video.srcObject !== S.localStream) selfTile.video.srcObject = S.localStream;
  const keep = new Set(['self']);
  for (const p of S.people) {
    if (p.id === S.myPeerId) continue;
    keep.add(p.id);
    const tile = ensureTile(p.id, { name: p.name });
    $('tiles').appendChild(tile.root);
  }
  for (const [id, tile] of [...S.tiles]) {
    if (!keep.has(id)) { tile.root.remove(); S.tiles.delete(id); }
  }
  const n = S.people.length;
  $('tiles').dataset.count = String(Math.max(1, n));
  $('people-line').textContent = n <= 1
    ? 'Just you so far — share the invite and your guests will appear here.'
    : `In this session: ${S.people.map(p => p.id === S.myPeerId ? `${p.name} (you)` : p.name).join(' · ')}`;
}

function updatePeerState() {
  const connected = [...S.peers.values()].filter(r => r.stream).length;
  const guests = S.people.filter(p => p.role === 'guest').length;
  if (S.role === 'host') {
    $('peer-state').textContent = guests === 0
      ? 'Waiting for guests…'
      : `${connected} of ${guests} guest${guests === 1 ? '' : 's'} connected`;
  } else {
    $('peer-state').textContent = connected ? 'Connected' : 'Connecting…';
  }
  // The host can record once at least one guest's media is flowing.
  if (S.role === 'host' && !S.recording) $('btn-record').disabled = connected === 0;
}

/* ---------------- Entering the room ---------------- */

function enterCall() {
  showScreen('call');
  S.enteredAt = performance.now();
  setupLiveAudio();
  S.people = [];
  renderTiles();
  if (S.role === 'host') {
    $('call-heading').textContent = S.showTitle;
    $('call-sub').textContent = `You are the host. Share the invite below — up to ${MAX_GUESTS} guests can join, and everyone appears here.`;
    $('share-box').classList.remove('hidden');
    $('share-box').open = true;
    $('share-code').textContent = formatRoomCode(S.code);
    const link = `${location.origin}${location.pathname}?room=${S.code}`;
    $('share-link').textContent = link;
    try {
      const canvas = document.createElement('canvas');
      window.QRCode.toCanvas(canvas, link, { width: 168, margin: 1 }, err => { if (!err) $('qr-box').appendChild(canvas); });
    } catch (e) { /* QR is a bonus; the link and code are the essentials */ }
    $('btn-record').textContent = '● Start recording';
    $('rec-note').textContent = 'When you press Record, everyone in the room starts recording at the same time — each device records its own microphone directly, at the best quality the browser offers. You also keep a lower-quality live backup of each guest’s voice here, just in case.';
    connectAsHost();
  } else {
    $('call-heading').textContent = `Room ${formatRoomCode(S.code)}`;
    $('call-sub').textContent = 'You are the guest. Connecting you to your host…';
    $('share-box').classList.add('hidden');
    $('btn-record').textContent = 'Host controls recording';
    $('btn-record').disabled = true;
    $('rec-note').textContent = 'The host controls recording. Your voice and video are recorded on THIS device, directly from your mic and camera — at the end you’ll download your track here and send it to your host. Nothing is uploaded.';
    connectAsGuest();
  }
  // "Stop & finish" stays hidden until a recording actually starts (or
  // tracks exist): shown from page-open it invited a first-time user to
  // end a call that had never recorded anything.
}

function peerRec(id) {
  let rec = S.peers.get(id);
  if (!rec) {
    rec = { id, conn: null, call: null, stream: null, meter: null, backupRec: null, backupChunks: [] };
    S.peers.set(id, rec);
  }
  return rec;
}

/* One media call, whichever direction it was opened in. The stream it
   delivers belongs to exactly one person — that attribution is what
   keeps the tiles, the meters and the host's per-guest backups true. */
function wireCall(call, remoteId) {
  const rec = peerRec(remoteId);
  rec.call = call;
  call.on('stream', remote => {
    rec.stream = remote;
    try {
      if (S.liveCtx && remote.getAudioTracks().length) rec.meter = wireMeterOnly(S.liveCtx, remote);
    } catch (e) { /* a meter is a nicety */ }
    const tile = ensureTile(remoteId, { name: personName(remoteId) });
    tile.video.srcObject = remote;
    tile.waiting.classList.add('hidden');
    updatePeerState();
    startQualityPolling();
    maybeStartBackup(remoteId);
  });
  call.on('close', () => {
    rec.stream = null;
    rec.call = null;
    const tile = S.tiles.get(remoteId);
    if (tile) { tile.video.srcObject = null; tile.waiting.classList.remove('hidden'); }
    updatePeerState();
  });
  call.on('error', err => setErr('call-error', 'Call error: ' + (err && err.message ? err.message : err)));
}

function callPeer(remoteId) {
  if (!S.peer || !S.localStream) return;
  const rec = peerRec(remoteId);
  if (rec.call) return;
  try { wireCall(S.peer.call(remoteId, S.callStream || S.localStream), remoteId); }
  catch (e) { /* a failed call attempt surfaces via roster/state, never a crash */ }
}

/* ---------------- Host side ---------------- */

function broadcast(msg, exceptId = null) {
  for (const rec of S.peers.values()) {
    if (rec.id === exceptId) continue;
    if (rec.conn && rec.conn.open) { try { rec.conn.send(msg); } catch (e) {} }
  }
}

function broadcastRoster() {
  broadcast({ t: 'roster', people: S.people });
}

function setRoster(people, { initial = false } = {}) {
  const before = new Map(S.people.map(p => [p.id, p.name]));
  S.people = people;
  renderTiles();
  updatePeerState();
  // Join/leave system lines (display only — never in the packaged chat).
  for (const p of S.people) {
    if (!before.has(p.id) && p.id !== S.myPeerId && !initial) addChatSystem(`${p.name} joined the session.`);
  }
  for (const [id, name] of before) {
    if (id !== S.myPeerId && !findPerson(S.people, id)) addChatSystem(`${name} left the session.`);
  }
}

function connectAsHost() {
  $('conn-quality').textContent = 'Opening your room…';
  S.peer = new Peer(peerIdForCode(S.code), PEER_OPTS);
  S.peer.on('open', id => {
    S.myPeerId = id;
    setRoster([{ id, name: S.myName, role: 'host' }], { initial: true });
    $('conn-quality').textContent = 'Room open — waiting for guests to join.';
  });
  S.peer.on('connection', conn => wireGuestConn(conn));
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

function wireGuestConn(conn) {
  const rec = peerRec(conn.peer);
  rec.conn = conn;
  conn.on('data', msg => onGuestData(conn.peer, msg));
  conn.on('close', () => {
    const name = personName(conn.peer);
    stopBackup(conn.peer, true);
    const r = S.peers.get(conn.peer);
    if (r && r.call) { try { r.call.close(); } catch (e) {} }
    S.peers.delete(conn.peer);
    if (findPerson(S.people, conn.peer)) {
      setRoster(removePerson(S.people, conn.peer));
      broadcastRoster();
      $('peer-state').textContent = `${name} has left the room.`;
    }
  });
  conn.on('error', err => setErr('call-error', 'Connection hiccup: ' + (err && err.message ? err.message : err)));
}

function onGuestData(guestId, msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.t) {
    case 'hello': {
      const rec = peerRec(guestId);
      if (!findPerson(S.people, guestId) && !canAcceptGuest(S.people)) {
        try { rec.conn.send({ t: 'room-full', max: MAX_PEOPLE }); } catch (e) {}
        setTimeout(() => { try { rec.conn.close(); } catch (e) {} }, 400);
        return;
      }
      const name = String(msg.name || 'Guest').slice(0, 40);
      setRoster(upsertPerson(S.people, { id: guestId, name, role: 'guest' }));
      try {
        rec.conn.send({ t: 'welcome', name: S.myName, show: S.showTitle, people: S.people });
      } catch (e) {}
      broadcastRoster();
      // The host calls each guest back with media (the established
      // pattern), so the guest's stream lands on exactly one tile and
      // exactly one backup recorder here.
      callPeer(guestId);
      break;
    }
    case 'chat': {
      const entry = { name: String(msg.name || personName(guestId)), text: String(msg.text || ''), atSec: Number(msg.atSec) || -1 };
      addChatEntry(entry, false);
      broadcast({ t: 'chat', ...entry }, guestId);
      break;
    }
    case 'marker': {
      addMarker(Number(msg.at) || 0, String(msg.by || personName(guestId)), false, msg.label || '');
      broadcast({ t: 'marker', at: Number(msg.at) || 0, by: msg.by, label: msg.label || '' }, guestId);
      break;
    }
  }
}

/* ---------------- Guest side ---------------- */

function connectAsGuest() {
  $('conn-quality').textContent = 'Finding your host’s room…';
  S.peer = new Peer(PEER_OPTS);
  S.peer.on('open', id => {
    S.myPeerId = id;
    setRoster([{ id, name: S.myName, role: 'guest' }], { initial: true });
    const conn = S.peer.connect(peerIdForCode(S.code), { reliable: true });
    S.hostConn = conn;
    conn.on('data', onHostData);
    conn.on('open', () => conn.send({ t: 'hello', name: S.myName }));
    conn.on('close', () => {
      if (S.roomFull) return; // the room-full message already explained it
      $('peer-state').textContent = 'Host has left the room.';
      setErr('call-error', 'The host disconnected. If you recorded anything, press “Stop & finish” to get your tracks.');
    });
    conn.on('error', err => setErr('call-error', 'Connection hiccup: ' + (err && err.message ? err.message : err)));
  });
  // Media calls arrive from the host and from guests who were already
  // in the room when I joined (they never call me — I call them, see
  // onHostData 'welcome'). Answer everything with my stream.
  S.peer.on('call', call => {
    try { call.answer(S.callStream || S.localStream); } catch (e) {}
    wireCall(call, call.peer);
  });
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

function onHostData(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.t) {
    case 'welcome': {
      S.showTitle = msg.show || S.showTitle;
      $('call-heading').textContent = S.showTitle;
      $('call-sub').textContent = `You are the guest of ${msg.name || 'the host'}. Say hello!`;
      // Everyone already here (except the host, who calls me) gets a
      // media call FROM me — the newcomer-calls rule that builds the
      // mesh without duplicate calls.
      S.initialGuestIds = new Set((msg.people || []).filter(p => p.role === 'guest' && p.id !== S.myPeerId).map(p => p.id));
      setRoster(msg.people || [], { initial: true });
      for (const id of S.initialGuestIds) callPeer(id);
      break;
    }
    case 'roster': {
      setRoster(msg.people || []);
      // People who left take their media with them.
      const alive = new Set((msg.people || []).map(p => p.id));
      for (const [id, rec] of [...S.peers]) {
        if (!alive.has(id)) {
          if (rec.call) { try { rec.call.close(); } catch (e) {} }
          S.peers.delete(id);
        }
      }
      break;
    }
    case 'room-full':
      S.roomFull = true;
      $('peer-state').textContent = 'Room full.';
      setErr('call-error', `This room is full — GuestMint rooms hold up to ${MAX_PEOPLE} people (a host and ${MAX_GUESTS} guests). Ask the host to start a new room, or wait for a space.`);
      break;
    case 'rec-start':
      startLocalRecording();
      break;
    case 'rec-stop':
      stopLocalRecording();
      break;
    case 'chat':
      addChatEntry({ name: String(msg.name || 'Guest'), text: String(msg.text || ''), atSec: Number(msg.atSec) || -1 }, false);
      break;
    case 'marker':
      addMarker(Number(msg.at) || 0, String(msg.by || 'Guest'), false, msg.label || '');
      break;
  }
}

$('btn-copy-link').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('share-link').textContent); $('copy-msg').textContent = 'Link copied — send it to your guests.'; }
  catch (e) { $('copy-msg').textContent = 'Copy failed — long-press / right-click the link to copy it.'; }
});

$('btn-copy-invite').addEventListener('click', async () => {
  const link = $('share-link').textContent;
  const msg = `Hi! I'd like to record a conversation with you on GuestMint — it's free and there's nothing to install or sign up for.\n\nOpen this link in Chrome on your computer: ${link}\nIf it asks for a room code, it's ${formatRoomCode(S.code)}.\n\nUp to ${MAX_GUESTS} guests can join the same room. We each record on our own device, so every voice stays clear. See you there!`;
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
  if (!S.sessionPeople) S.sessionPeople = [...S.people];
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
  // Host: start a backup of every guest already streaming.
  for (const rec of S.peers.values()) maybeStartBackup(rec.id);
}

function maybeStartBackup(remoteId) {
  // HOST ONLY: a lower-bitrate recording of one guest's incoming
  // stream — one backup per guest, attributed to that guest. It is
  // the safety net, never the main track, and it is labelled so.
  if (S.role !== 'host' || !S.recording) return;
  const rec = S.peers.get(remoteId);
  if (!rec || !rec.stream || rec.backupRec) return;
  const mime = pickMime();
  rec.backupChunks = [];
  try {
    rec.backupRec = new MediaRecorder(rec.stream, {
      ...(mime ? { mimeType: mime } : {}),
      audioBitsPerSecond: 48000, videoBitsPerSecond: 300000,
    });
  } catch (e) { return; }
  rec.backupRec.ondataavailable = e => { if (e.data && e.data.size) rec.backupChunks.push(e.data); };
  rec.backupRec.onstop = () => {
    const chunks = rec.backupChunks;
    const mimeType = rec.backupRec ? rec.backupRec.mimeType : '';
    rec.backupRec = null;
    rec.backupChunks = [];
    if (chunks.length) {
      const name = personName(remoteId);
      const backupTrack = {
        title: `${name} — backup (live-stream copy)`,
        person: name, roleName: 'guest-backup',
        blob: new Blob(chunks, { type: mimeType || 'video/webm' }),
        ext: (mimeType || '').includes('mp4') ? 'mp4' : 'webm',
        note: 'Recorded from the live call stream on the host’s device, so it follows the connection quality. The guest’s own local recording is the good one — this is only a safety net.',
      };
      S.tracks.push(backupTrack);
      vaultSave(backupTrack);
    }
    maybeShowStudio();
  };
  rec.backupRec.start(1000);
}

function stopBackup(remoteId, finalize = false) {
  const rec = S.peers.get(remoteId);
  if (rec && rec.backupRec && rec.backupRec.state !== 'inactive') {
    try { rec.backupRec.stop(); } catch (e) { rec.backupRec = null; }
  } else if (rec && finalize) {
    rec.backupRec = null;
  }
}

function anyBackupActive() {
  for (const rec of S.peers.values()) if (rec.backupRec) return true;
  return false;
}

function stopLocalRecording() {
  for (const rec of S.peers.values()) stopBackup(rec.id);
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
  // A recording that ends with no data captured (a stalled recorder,
  // a muted-by-the-OS mic) must never strand the user on the call
  // screen: the studio still opens, with the gap stated plainly.
  if (wasRecording && !S.localChunks.length) S.localTrackEmpty = true;
  if (wasRecording) S.sessionEnded = true;
  if (wasRecording && S.localChunks.length) {
    // A real session just finished: log it in this device's history
    // (date, episode, the other people, and the length the on-screen
    // recording timer actually reached).
    addHistoryEntry(store, {
      at: Date.now(),
      showTitle: S.showTitle,
      otherName: namesLine(S.sessionPeople || S.people),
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
  if (anyBackupActive()) return; // a backup is still flushing
  if (!S.tracks.length && !S.sessionEnded) return;
  studioShown = true;
  buildStudio();
}

$('btn-record').addEventListener('click', () => {
  if (S.role !== 'host') return;
  broadcast({ t: 'rec-start' });
  startLocalRecording();
});

$('btn-stop').addEventListener('click', () => {
  if (S.recording) {
    if (S.role === 'host') broadcast({ t: 'rec-stop' });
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

/* ---------------- Chat + markers ----------------
   Chat lives docked beside the stage on desktop and in a toggle
   sheet on mobile — the recording screen never scrolls, so nobody
   leaves the recording to send a message. Host-relayed: a guest's
   message travels to the host's browser, which passes it to the
   other guests; media never relays, only these small text events. */

function chatClock() {
  return S.recording && S.recStartedAt ? (performance.now() - S.recStartedAt) / 1000 : -1;
}

function addChatEntry({ name, text, atSec }, mine) {
  S.chatLog.push({ name, text, atSec: Number.isFinite(atSec) ? atSec : -1 });
  const p = document.createElement('p');
  const b = document.createElement('span');
  b.className = 'who'; b.textContent = name + (mine ? ' (you)' : '') + ': ';
  p.appendChild(b);
  p.appendChild(document.createTextNode(text));
  $('chat-log').appendChild(p);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
  if (!mine) bumpChatBadge();
}

function addChatSystem(text) {
  const p = document.createElement('p');
  p.className = 'sys';
  p.textContent = text;
  $('chat-log').appendChild(p);
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
}

function bumpChatBadge() {
  const side = $('sess-side');
  if (side && side.classList.contains('open')) return;
  if (window.matchMedia && window.matchMedia('(min-width: 901px)').matches) return;
  S.chatUnread++;
  const badge = $('chat-badge');
  badge.textContent = String(S.chatUnread);
  badge.classList.remove('hidden');
}

$('btn-chat-toggle').addEventListener('click', () => {
  const side = $('sess-side');
  const open = side.classList.toggle('open');
  $('btn-chat-toggle').setAttribute('aria-expanded', String(open));
  if (open) {
    S.chatUnread = 0;
    $('chat-badge').classList.add('hidden');
    $('chat-log').scrollTop = $('chat-log').scrollHeight;
  }
});

$('chat-form').addEventListener('submit', e => {
  e.preventDefault();
  const text = $('chat-input').value.trim();
  if (!text) return;
  $('chat-input').value = '';
  const entry = { name: S.myName, text, atSec: chatClock() };
  addChatEntry(entry, true);
  const msg = { t: 'chat', ...entry };
  if (S.role === 'host') broadcast(msg);
  else if (S.hostConn && S.hostConn.open) { try { S.hostConn.send(msg); } catch (err) {} }
});

function addMarker(sec, by, broadcastIt, label = '') {
  S.markers.push({ sec, by, label: sanitizeMarkerLabel(label) });
  S.markers.sort((a, b) => a.sec - b.sec);
  renderMarkers();
  if (broadcastIt) {
    const msg = { t: 'marker', at: sec, by: S.myName, label: sanitizeMarkerLabel(label) };
    if (S.role === 'host') broadcast(msg);
    else if (S.hostConn && S.hostConn.open) { try { S.hostConn.send(msg); } catch (err) {} }
  }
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
      let pc = null;
      for (const rec of S.peers.values()) {
        if (rec.call && rec.call.peerConnection) { pc = rec.call.peerConnection; break; }
      }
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

function notesText() {
  const people = S.sessionPeople || S.people;
  return formatShowNotes({
    title: S.showTitle,
    when: new Date().toLocaleString(),
    names: people.map(p => p.name).join(' + ') || S.myName,
    markers: S.markers,
  });
}

async function buildStudio() {
  showScreen('studio');
  if (S.role === 'guest' && !S.packageMode) $('guest-send-note').classList.remove('hidden');
  else $('guest-send-note').classList.add('hidden');
  const people = S.sessionPeople || S.people;
  const names = people.map(p => p.name).join(', ');
  $('notes-summary').textContent = S.packageMode
    ? `${S.showTitle} — opened from a session package. People: ${names || '—'}. ${S.markers.length} marker${S.markers.length === 1 ? '' : 's'}.`
    : `${S.showTitle} — with ${names || S.myName}. ${S.markers.length} marker${S.markers.length === 1 ? '' : 's'}.`;
  const nm = $('notes-markers');
  nm.innerHTML = '';
  for (const m of S.markers) {
    const li = document.createElement('li');
    const s = document.createElement('span'); s.className = 'mt'; s.textContent = fmtTime(m.sec);
    li.appendChild(s);
    li.appendChild(document.createTextNode(` — ${m.label ? m.label + ' ' : ''}(${m.by})`));
    nm.appendChild(li);
  }
  renderChatCard();
  renderVaultPanels();
  const list = $('track-list');
  list.innerHTML = '';
  if (S.localTrackEmpty && !S.packageMode) {
    const warn = document.createElement('div');
    warn.className = 'card';
    const h = document.createElement('h3'); h.textContent = 'Your own track came back empty';
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'The recording on this device captured no audio this time — nothing was saved for your own voice. If other tracks appear below, they are safe. Next time, check the mic meter moves when you speak before pressing Record.';
    warn.appendChild(h); warn.appendChild(p);
    list.appendChild(warn);
  }
  for (const track of S.tracks) list.appendChild(await buildTrackCard(track));
  if (S.tracks.length >= 2) list.appendChild(buildMixCard());
  list.appendChild(buildPackageCard());
}

/* The session's chat, readable after the session (and inside the
   package). Shown only when something was actually said. */
function renderChatCard() {
  const card = $('studio-chat-card');
  const log = $('studio-chat-log');
  card.classList.toggle('hidden', !S.chatLog.length);
  log.innerHTML = '';
  for (const m of S.chatLog) {
    const p = document.createElement('p');
    const b = document.createElement('span');
    b.className = 'who'; b.textContent = `${m.name}: `;
    p.appendChild(b);
    p.appendChild(document.createTextNode(m.text));
    log.appendChild(p);
  }
}

/* Mix every track held on THIS device into one mono WAV blob.
   Shared by the Quick-mix card and the session-package builder, so
   the mix inside a package is the same mix the card offers. Throws
   when a track cannot be decoded here; callers decide how to say so. */
async function makeMixBlob() {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  try {
    const decodedTracks = [];
    for (const track of S.tracks) {
      const buf = await track.blob.arrayBuffer();
      const audioBuf = await ctx.decodeAudioData(buf);
      decodedTracks.push({
        sampleRate: audioBuf.sampleRate,
        channels: Array.from({ length: audioBuf.numberOfChannels }, (_, c) => audioBuf.getChannelData(c).slice()),
      });
    }
    const out = mixDown(decodedTracks);
    return {
      blob: new Blob([encodeWav(out.channels, out.sampleRate)], { type: 'audio/wav' }),
      seconds: out.channels[0].length / out.sampleRate,
    };
  } finally {
    ctx.close().catch(() => {});
  }
}

/* Quick mix: one combined WAV from the tracks held on THIS device.
   Labelled honestly — on the host it includes the guests' live
   backups (which follow the connection); the separate tracks are
   the quality masters, and each guest's own device holds their main
   track. */
function buildMixCard() {
  const card = document.createElement('div');
  card.className = 'track';
  card.innerHTML = `
    <h3>Quick mix — one file with every voice on this device</h3>
    <div class="meta">Just want one file to listen to or share? This mixes the tracks held on this device into a single mono WAV. Honest limits: a guest's side here is the live backup, so it follows the connection quality, and the tracks are lined up from their starts. For the real edit, use the separate tracks — they are the quality masters.</div>
    <p class="clean-result"></p>
    <div class="btn-row">
      <button class="btn small mix-run" style="flex:0 0 auto;">🎚 Mix all tracks (WAV)</button>
    </div>`;
  const result = card.querySelector('.clean-result');
  card.querySelector('.mix-run').addEventListener('click', async () => {
    const btn = card.querySelector('.mix-run');
    btn.disabled = true;
    result.textContent = 'Mixing…';
    try {
      const mix = await makeMixBlob();
      download(mix.blob, trackFilename({ show: S.showTitle, person: S.myName, role: 'session', kind: 'mix', ext: 'wav' }));
      result.textContent = `Mixed: ${fmtTime(mix.seconds)} — downloaded as one WAV.`;
    } catch (e) {
      result.textContent = 'This browser could not decode a track for mixing — the separate downloads still work.';
    }
    btn.disabled = false;
  });
  return card;
}

/* The whole-session package: one .zip with every track held on this
   device, the mix, the show notes and the chat — a file the user
   owns outright, openable here later (or anywhere) to get the
   tracks back. Honest scope, said on the card: a package holds the
   tracks THIS device recorded or backed up; each guest's own device
   holds their main track. */
function buildPackageCard() {
  const card = document.createElement('div');
  card.className = 'track';
  card.innerHTML = `
    <h3>Whole-session package (.zip)</h3>
    <div class="meta">One file with everything from this session: every track on this device, the quick mix, the show notes and the chat log, plus a small index (session.json) that lets GuestMint reopen the package later — use “Open a session package” on the home page or below. A package holds the tracks recorded or backed up on THIS device; each guest's main track lives on their own device, so collect theirs too for the complete set.</div>
    <p class="clean-result pkg-result"></p>
    <div class="btn-row">
      <button class="btn small pkg-download" style="flex:0 0 auto;">⬇ Download the whole session (.zip)</button>
      <label class="btn small secondary" style="flex:0 0 auto; cursor:pointer;">Open a session package
        <input type="file" class="pkg-file-studio" accept=".zip,application/zip" style="display:none">
      </label>
    </div>`;
  const result = card.querySelector('.pkg-result');
  card.querySelector('.pkg-download').addEventListener('click', async () => {
    const btn = card.querySelector('.pkg-download');
    btn.disabled = true;
    result.textContent = 'Building your package…';
    try {
      let mixBlob = null;
      let mixNote = '';
      if (S.tracks.length >= 2) {
        try { mixBlob = (await makeMixBlob()).blob; }
        catch (e) { mixNote = ' The quick mix could not be built in this browser, so the package carries the separate tracks without it.'; }
      }
      const people = (S.sessionPeople || S.people).map(p => ({ name: p.name, role: p.role }));
      const durationSec = S.tracks.length && S.recStartedAt && !S.packageMode
        ? Math.max(0, (performance.now() - S.recStartedAt) / 1000)
        : 0;
      const manifest = buildManifest({
        show: S.showTitle,
        recordedAt: Date.now(),
        durationSec,
        people: people.length ? people : [{ name: S.myName, role: S.role || 'host' }],
        markers: S.markers,
        chat: S.chatLog,
        tracks: S.tracks.map(t => ({
          filename: trackFilename({ show: S.showTitle, person: t.person, role: t.roleName, kind: 'original', ext: t.ext }),
          person: t.person, role: t.roleName, kind: t.roleName === 'guest-backup' ? 'backup' : 'original',
        })),
        hasMix: !!mixBlob,
      });
      const blob = await buildSessionPackage({
        manifest,
        notesText: notesText(),
        tracks: S.tracks.map(t => ({
          filename: trackFilename({ show: S.showTitle, person: t.person, role: t.roleName, kind: 'original', ext: t.ext }),
          blob: t.blob,
        })),
        mixBlob,
      });
      download(blob, packageFilename(S.showTitle));
      result.textContent = `Package downloaded — ${S.tracks.length} track${S.tracks.length === 1 ? '' : 's'}${mixBlob ? ', the mix' : ''}, notes and chat inside.${mixNote}`;
    } catch (e) {
      result.textContent = 'The package could not be built in this browser — the separate track downloads above still work.';
    }
    btn.disabled = false;
  });
  card.querySelector('.pkg-file-studio').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) handleOpenPackage(f, null, result);
  });
  return card;
}

/* Open a package file the user picked (lobby or studio): rebuild the
   studio from its manifest — tracks become ordinary track cards, so
   clean-up, downloads and re-packaging all work on them. */
async function handleOpenPackage(file, msgElId, resultEl) {
  const say = msg => {
    if (resultEl) resultEl.textContent = msg;
    if (msgElId) { const el = $(msgElId); if (el) el.textContent = msg; }
  };
  say('Opening your package…');
  try {
    const { manifest, files } = await openSessionPackage(file);
    S.packageMode = true;
    studioShown = true;
    S.showTitle = manifest.show || 'GuestMint Session';
    S.sessionPeople = (manifest.people || []).map(p => ({ id: '', name: p.name, role: p.role }));
    S.people = S.sessionPeople;
    S.markers = (manifest.markers || []).map(m => ({ sec: m.sec, by: m.by, label: m.label || '' }));
    S.chatLog = (manifest.chat || []).map(m => ({ name: m.name, text: m.text, atSec: m.atSec }));
    S.tracks = manifest.tracks.map(t => ({
      title: `${t.person} — ${t.kind === 'backup' ? 'backup (live-stream copy)' : 'main track'} (from package)`,
      person: t.person,
      roleName: t.kind === 'backup' ? 'guest-backup' : (t.role === 'host' ? 'host' : 'guest'),
      blob: files.get(t.file),
      ext: (t.file.split('.').pop() || 'webm').toLowerCase(),
      note: 'From a session package recorded with GuestMint. The bytes are exactly what was recorded — opening a package changes nothing.',
    }));
    say('');
    buildStudio();
  } catch (e) {
    say(e.message || 'That file could not be opened as a session package.');
  }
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
    download(track.blob, trackFilename({ show: S.showTitle, person: track.person, role: track.roleName, kind: 'original', ext: track.ext }));
  });
  card.querySelector('.cc-dl-clean').addEventListener('click', () => {
    if (cleaned) { download(cleaned.blob, trackFilename({ show: S.showTitle, person: track.person, role: track.roleName, kind: 'clean', ext: 'wav' })); }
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
  download(new Blob([notesText()], { type: 'text/plain' }), trackFilename({ show: S.showTitle, person: S.myName, role: 'session', kind: 'notes', ext: 'txt' }));
});
$('btn-again').addEventListener('click', () => { location.href = location.pathname; });

/* Warn before closing the tab while there are undownloaded tracks. */
window.addEventListener('beforeunload', e => {
  if (S.recording || (studioShown && S.tracks.length && !S.packageMode)) { e.preventDefault(); e.returnValue = ''; }
});
