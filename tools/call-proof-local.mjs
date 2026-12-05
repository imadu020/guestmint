/* GuestMint two-tab call proof against a LOCAL PeerJS broker.
   Why this exists: the sandbox's egress proxy refuses Chromium's tunnel
   to the production broker (0.peerjs.com) — proven in boot-proof.mjs —
   so the full call flow is proven here against a local broker instead,
   running the app's real code unchanged except window.GM_PEER_OPTS
   (the documented override hook in app.js). The production cloud path
   still needs a real-device test on an unrestricted network.
   SANDBOX FINDING (5 Dec 2026): in the build sandbox, even a raw
   same-page RTCPeerConnection pair never leaves iceConnectionState
   "new" (UDP peer traffic is blocked there), so the media/data legs
   cannot complete in that environment no matter the broker. On a
   normal network this script exercises the whole flow end to end.
   In the sandbox, expect: room open + code pre-fill + previews to
   pass, and the stream/chat/record steps to time out at the ICE leg.
   Needs the `peer` server package:  npm root used below is /tmp/gm-broker.
   Run: node tools/call-proof-local.mjs */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const req = createRequire('/tmp/sm-net/package.json');
const { chromium } = req('playwright-core');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.xml': 'application/xml' };
const server = http.createServer(async (rq, res) => {
  try {
    let p = decodeURIComponent(new URL(rq.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => server.listen(8976, r));
const BASE = 'http://127.0.0.1:8976';

/* Local PeerJS broker on :9000 */
const broker = spawn('node', ['-e',
  "const { PeerServer } = require('/tmp/gm-broker/node_modules/peer'); PeerServer({ port: 9000, path: '/' }); console.log('broker up');",
], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(r => broker.stdout.on('data', d => { if (String(d).includes('broker up')) r(); }));
console.log('local broker listening on :9000');

const exe = path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell');
const browser = await chromium.launch({
  executablePath: exe,
  args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const OVERRIDE = `window.GM_PEER_OPTS = { host: '127.0.0.1', port: 9000, secure: false, path: '/', config: { iceServers: [] }, debug: 0 };`;

let pass = 0, fail = 0;
const step = (name, okCond, extra = '') => { okCond ? pass++ : fail++; console.log(`${okCond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };
const waitFor = async (fn, timeout = 25000, poll = 300) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await new Promise(r => setTimeout(r, poll)); }
  return false;
};

/* Host */
const ctxA = await browser.newContext({ permissions: ['camera', 'microphone'] });
await ctxA.addInitScript(OVERRIDE);
const host = await ctxA.newPage();
const hostErrors = [];
host.on('pageerror', e => hostErrors.push(e.message));
host.on('console', m => { if (m.type() === 'error') hostErrors.push(m.text()); });
await host.goto(BASE + '/', { waitUntil: 'load' });
await host.fill('#host-name', 'Host Ali');
await host.fill('#show-title', 'Proof Show Ep 1');
await host.click('#btn-create');
await waitFor(() => host.$eval('#screen-check', el => el.classList.contains('active')).catch(() => false), 8000);
const hostPreview = await waitFor(() => host.evaluate(() => {
  const v = document.getElementById('check-video');
  return v && v.srcObject && v.srcObject.getTracks().length > 0;
}).catch(() => false), 10000);
step('host preview live before entering', hostPreview);
await host.click('#btn-enter');
const roomOpen = await waitFor(() => host.evaluate(() =>
  document.getElementById('conn-quality').textContent.includes('Room open')).catch(() => false));
const code = (await host.$eval('#share-code', el => el.textContent.trim()).catch(() => '')).replace('-', '');
step('host room open (local broker)', roomOpen, 'code ' + code);

/* Guest */
const ctxB = await browser.newContext({ permissions: ['camera', 'microphone'] });
await ctxB.addInitScript(OVERRIDE);
const guest = await ctxB.newPage();
const guestErrors = [];
guest.on('pageerror', e => guestErrors.push(e.message));
guest.on('console', m => { if (m.type() === 'error') guestErrors.push(m.text()); });
await guest.goto(BASE + '/?room=' + code, { waitUntil: 'load' });
const prefilled = await guest.$eval('#join-code', el => el.value.replace('-', ''));
step('guest link pre-fills the code', prefilled === code, prefilled);
await guest.fill('#guest-name', 'Guest Sara');
await guest.click('#btn-join');
await waitFor(() => guest.$eval('#screen-check', el => el.classList.contains('active')).catch(() => false), 8000);
const guestPreview = await waitFor(() => guest.evaluate(() => {
  const v = document.getElementById('check-video');
  return v && v.srcObject && v.srcObject.getTracks().length > 0;
}).catch(() => false), 10000);
step('guest preview live before entering', guestPreview);
await guest.click('#btn-enter');

const hostConn = await waitFor(() => host.evaluate(() =>
  document.getElementById('peer-state').textContent === 'Connected' &&
  !!document.getElementById('video-remote').srcObject).catch(() => false), 30000);
const guestConn = await waitFor(() => guest.evaluate(() =>
  document.getElementById('peer-state').textContent === 'Connected' &&
  !!document.getElementById('video-remote').srcObject).catch(() => false), 15000);
step('host receives guest stream', hostConn);
step('guest receives host stream', guestConn);

/* Chat both ways */
await host.fill('#chat-input', 'hello from host');
await host.click('#chat-form button[type="submit"]');
const chatAtGuest = await waitFor(() => guest.evaluate(() =>
  document.getElementById('chat-log').textContent.includes('hello from host')).catch(() => false), 8000);
step('chat host -> guest', chatAtGuest);

/* Synced recording from the host's one press */
await host.click('#btn-record');
const hostRec = await waitFor(() => host.evaluate(() =>
  document.getElementById('rec-label').textContent.includes('Recording')).catch(() => false), 10000);
const guestRec = await waitFor(() => guest.evaluate(() =>
  document.getElementById('rec-label').textContent.includes('Recording')).catch(() => false), 10000);
step('host recording', hostRec);
step('guest recording (synced by data channel)', guestRec);

/* Marker from the guest shows on the host */
await guest.evaluate(() => document.getElementById('btn-marker').click());
const markerAtHost = await waitFor(() => host.evaluate(() =>
  document.getElementById('marker-list').textContent.includes('Guest Sara')).catch(() => false), 8000);
step('guest marker reaches host list', markerAtHost);

await host.waitForTimeout(2500);
await host.click('#btn-stop');
const hostStudio = await waitFor(() => host.evaluate(() =>
  document.getElementById('screen-studio').classList.contains('active') &&
  document.querySelectorAll('#track-list .track').length >= 1).catch(() => false), 25000);
const guestStudio = await waitFor(() => guest.evaluate(() =>
  document.getElementById('screen-studio').classList.contains('active') &&
  document.querySelectorAll('#track-list .track').length >= 1).catch(() => false), 25000);
step('host studio shows tracks', hostStudio);
step('guest studio shows own track', guestStudio);
const hostTrackCount = await host.evaluate(() => document.querySelectorAll('#track-list .track').length).catch(() => 0);
step('host holds guest backup track too', hostTrackCount >= 2, hostTrackCount + ' tracks');
const guestNote = await guest.evaluate(() => !document.getElementById('guest-send-note').classList.contains('hidden')).catch(() => false);
step('guest sees the send-your-track note', guestNote);

/* Clean-up runs on the host's own track */
const cleanResult = await (async () => {
  const btn = await host.$('#track-list .track .cc-run');
  if (!btn) return false;
  await btn.click();
  return waitFor(() => host.evaluate(() =>
    document.querySelector('#track-list .track .cc-result').textContent.includes('Cleaned')).catch(() => false), 15000);
})();
step('clean-up produces a result on a real track', cleanResult);
const cleanEnabled = await host.evaluate(() =>
  !document.querySelector('#track-list .track .cc-dl-clean').disabled).catch(() => false);
step('cleaned WAV download enabled', cleanEnabled);

step('zero host errors', hostErrors.length === 0, hostErrors.join(' | ').slice(0, 300));
step('zero guest errors', guestErrors.length === 0, guestErrors.join(' | ').slice(0, 300));

await browser.close();
broker.kill();
server.close();
console.log(`\nLocal-broker call proof: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
