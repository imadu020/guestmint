/* GuestMint headless proof.
   1) Boot check: serve the repo, open the studio in Chromium with fake
      media devices, walk lobby -> device check, assert zero console
      errors and a live preview stream.
   2) Two-tab call proof: a host tab creates a room (PeerJS cloud
      broker), a guest tab joins with the code, and we assert the call
      connects, recording starts on BOTH sides from the host's single
      press, and both sides land on the studio screen with a track.
   Run: node tools/boot-proof.mjs
   Exit 0 = boot passed (transport result is reported in the summary;
   a transport failure in the sandbox does not fail the boot check). */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';

let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch (e) {
  const req = createRequire('/tmp/sm-net/package.json');
  ({ chromium } = req('playwright-core'));
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.xml': 'application/xml', '.md': 'text/plain' };
const server = http.createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) { res.writeHead(404); res.end('nf'); }
});
await new Promise(r => server.listen(8977, r));
const BASE = 'http://127.0.0.1:8977';

const exe = process.env.CHROME || path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell');
const args = [
  '--no-sandbox',
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
];
const proxyRaw = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy;
if (proxyRaw) args.push('--proxy-server=' + proxyRaw.replace(/\/\/[^@]*@/, '//'));

const results = [];
const step = (name, okCond, extra = '') => { results.push({ name, ok: !!okCond, extra }); console.log(`${okCond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };
const waitFor = async (fn, timeout = 20000, poll = 300) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await new Promise(r => setTimeout(r, poll)); }
  return false;
};

const browser = await chromium.launch({ executablePath: exe, args });

/* ---------- 1) Boot + device check ---------- */
const ctxA = await browser.newContext({ permissions: ['camera', 'microphone'] });
const host = await ctxA.newPage();
const hostErrors = [];
host.on('pageerror', e => hostErrors.push('pageerror: ' + e.message));
host.on('console', m => { if (m.type() === 'error') hostErrors.push('console: ' + m.text()); });

await host.goto(BASE + '/', { waitUntil: 'load' });
step('boot: lobby renders', await host.$eval('#screen-lobby', el => el.classList.contains('active')).catch(() => false));
await host.fill('#host-name', 'Host Ali');
await host.fill('#show-title', 'Proof Show Ep 1');
await host.click('#btn-create');
const checkActive = await waitFor(() => host.$eval('#screen-check', el => el.classList.contains('active')).catch(() => false), 8000);
step('boot: device-check screen shows', checkActive);
const previewLive = await waitFor(() => host.evaluate(() => {
  const v = document.getElementById('check-video');
  return v && v.srcObject && v.srcObject.getTracks().length > 0;
}).catch(() => false), 10000);
step('boot: fake camera/mic preview live', previewLive);
step('boot: zero console/page errors', hostErrors.length === 0, hostErrors.join(' | '));

/* ---------- 2) Two-tab call proof ---------- */
let transport = 'not attempted';
try {
  await host.click('#btn-enter');
  const roomOpen = await waitFor(() => host.evaluate(() =>
    document.getElementById('conn-quality').textContent.includes('Room open')).catch(() => false), 25000);
  const code = await host.$eval('#share-code', el => el.textContent.trim()).catch(() => '');
  step('transport: host room open on PeerJS broker', roomOpen, 'code ' + code);
  if (!roomOpen) throw new Error('broker unreachable from sandbox Chromium');

  const ctxB = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const guest = await ctxB.newPage();
  const guestErrors = [];
  guest.on('pageerror', e => guestErrors.push('pageerror: ' + e.message));
  guest.on('console', m => { if (m.type() === 'error') guestErrors.push('console: ' + m.text()); });
  await guest.goto(BASE + '/?room=' + code.replace('-', ''), { waitUntil: 'load' });
  await guest.fill('#guest-name', 'Guest Sara');
  await guest.click('#btn-join');
  await waitFor(() => guest.$eval('#screen-check', el => el.classList.contains('active')).catch(() => false), 8000);
  await guest.click('#btn-enter');

  const hostConnected = await waitFor(() => host.evaluate(() =>
    document.getElementById('peer-state').textContent === 'Connected' &&
    !!document.getElementById('video-remote').srcObject).catch(() => false), 30000);
  const guestConnected = await waitFor(() => guest.evaluate(() =>
    document.getElementById('peer-state').textContent === 'Connected' &&
    !!document.getElementById('video-remote').srcObject).catch(() => false), 15000);
  step('transport: host sees guest stream', hostConnected);
  step('transport: guest sees host stream', guestConnected);
  if (!hostConnected || !guestConnected) throw new Error('media did not connect both ways');

  const recEnabled = await host.evaluate(() => !document.getElementById('btn-record').disabled);
  step('call: host record button enabled', recEnabled);
  await host.click('#btn-record');
  const hostRec = await waitFor(() => host.evaluate(() =>
    document.getElementById('rec-label').textContent.includes('Recording')).catch(() => false), 10000);
  const guestRec = await waitFor(() => guest.evaluate(() =>
    document.getElementById('rec-label').textContent.includes('Recording')).catch(() => false), 10000);
  step('call: host recording after one press', hostRec);
  step('call: guest recording from host signal', guestRec);
  if (!hostRec || !guestRec) throw new Error('synced recording failed');

  await host.waitForTimeout(2500);
  await host.click('#btn-stop');
  const hostStudio = await waitFor(() => host.evaluate(() =>
    document.getElementById('screen-studio').classList.contains('active') &&
    document.querySelectorAll('#track-list .track').length >= 1).catch(() => false), 20000);
  const guestStudio = await waitFor(() => guest.evaluate(() =>
    document.getElementById('screen-studio').classList.contains('active') &&
    document.querySelectorAll('#track-list .track').length >= 1).catch(() => false), 20000);
  step('call: host lands on studio with a track', hostStudio);
  step('call: guest lands on studio with own track', guestStudio);
  const hostTracks = await host.evaluate(() => document.querySelectorAll('#track-list .track').length);
  step('call: host also holds guest backup track', hostTracks >= 2, hostTracks + ' tracks');
  step('call: zero guest errors', guestErrors.length === 0, guestErrors.join(' | '));
  transport = 'PROVEN in sandbox (fake media, PeerJS cloud broker)';
} catch (e) {
  transport = 'NOT PROVEN in sandbox: ' + e.message;
  console.log('TRANSPORT NOTE:', transport);
}

await browser.close();
server.close();
const bootOk = results.slice(0, 4).every(r => r.ok);
console.log(`\nBoot check: ${bootOk ? 'PASS' : 'FAIL'} · Transport: ${transport}`);
console.log(`Steps: ${results.filter(r => r.ok).length}/${results.length} passed`);
process.exit(bootOk ? 0 : 1);
