/* GuestMint multi-guest mesh proof — host + 5 guests in six real
   Chromium pages, plus a room-full seventh and a mobile pair.
   Run: node tools/mesh-proof.mjs

   Transport: the sandbox blocks UDP at OS level (see fake-peer.js),
   so this harness serves tools/fake-peer.js in place of the vendored
   PeerJS and lets the pages signal over BroadcastChannel; each
   "remote stream" is a synthesised tone + canvas in the receiving
   page. Everything else — app.js, roster, mesh call logic, chat
   relay, recording, backups, studio, packages — is the production
   code, unmodified. Each participant page gets a distinct tone:
   host 300 Hz, guests 380/460/540/620/700 Hz, so the host's per-guest
   backup recordings can be attributed by measuring the decoded audio.

   Needs playwright-core + a full Chromium build (for webm/opus
   decode). Paths mirror the other fleet harnesses. */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

const req = createRequire('/home/hatch/workspace/realism-harness/package.json');
const { chromium } = req('playwright-core');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.xml': 'application/xml', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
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
await new Promise(r => server.listen(8978, r));
const BASE = 'http://127.0.0.1:8978';

const exe = path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const browser = await chromium.launch({
  executablePath: exe,
  args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});

const fakePeerSrc = await readFile(path.join(ROOT, 'tools/fake-peer.js'), 'utf8');

let pass = 0, fail = 0;
const step = (name, okCond, extra = '') => { okCond ? pass++ : fail++; console.log(`${okCond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };
const waitFor = async (fn, timeout = 30000, poll = 250) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await new Promise(r => setTimeout(r, poll)); }
  return false;
};

async function makeContext(viewport) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  await ctx.route('**/assets/js/vendor/peerjs.min.js', route => {
    route.fulfill({ status: 200, contentType: 'text/javascript', body: fakePeerSrc });
  });
  return ctx;
}

async function makePage(ctx, toneHz) {
  const page = await ctx.newPage();
  await page.addInitScript(hz => { window.GM_TONE_HZ = hz; }, toneHz);
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const loc = (m.location() && m.location().url) || '';
    if (loc.startsWith(BASE)) errors.push('console: ' + m.text());
  });
  page._gmErrors = errors;
  return page;
}

async function enterRoom(page, { name, code, host = false, title = '' }) {
  if (host) {
    await page.goto(BASE + '/');
    await page.fill('#host-name', name);
    await page.fill('#show-title', title);
    await page.click('#btn-create');
  } else {
    await page.goto(BASE + '/?room=' + code);
    await page.fill('#guest-name', name);
    await page.click('#btn-join');
  }
  await page.waitForSelector('#screen-check.active', { timeout: 10000 });
  await waitFor(() => page.$eval('#check-status', el => el.textContent.includes('working') || el.textContent.includes('Audio only')).catch(() => false), 10000);
  await page.click('#btn-enter');
  await page.waitForSelector('#screen-call.active', { timeout: 10000 });
}

const tilesCount = page => page.$$eval('#tiles .vtile', els => els.length).catch(() => 0);
const chatTexts = page => page.$$eval('#chat-log p', els => els.map(e => e.textContent)).catch(() => []);

/* ================= Phase A: desktop mesh, host + 5 guests ================= */
console.log('\n— Phase A: host + 5 guests, desktop —');
const ctxA = await makeContext({ width: 1440, height: 900 });
const host = await makePage(ctxA, 300);
await enterRoom(host, { name: 'Host Ali', title: 'Mesh Proof Show', host: true });
const code = (await host.$eval('#share-code', el => el.textContent)).replace(/[^A-Z0-9]/gi, '');
step('host room open with a code', /^[A-Z0-9]{6}$/.test(code), code);

const guestNames = ['Guest One', 'Guest Two', 'Guest Three', 'Guest Four', 'Guest Five'];
const guestTones = [380, 460, 540, 620, 700];
const guests = [];
for (let i = 0; i < 5; i++) {
  const g = await makePage(ctxA, guestTones[i]);
  await enterRoom(g, { name: guestNames[i], code });
  guests.push(g);
  console.log(`  guest ${i + 1} entered`);
}

step('host sees 6 tiles', await waitFor(async () => (await tilesCount(host)) === 6, 30000), `host tiles=${await tilesCount(host)}`);
step('first guest sees 6 tiles (full mesh)', await waitFor(async () => (await tilesCount(guests[0])) === 6), `g1 tiles=${await tilesCount(guests[0])}`);
step('last guest sees 6 tiles', await waitFor(async () => (await tilesCount(guests[4])) === 6), `g5 tiles=${await tilesCount(guests[4])}`);
const peopleLine = await host.$eval('#people-line', el => el.textContent);
step('host people line names everyone', guestNames.every(n => peopleLine.includes(n)) && peopleLine.includes('Host Ali'), peopleLine);
step('no page scroll on host call screen', await host.evaluate(() => window.scrollY === 0));
/* Tiles come from the roster; backups need the actual media streams.
   Wait until the host's stream-driven counter says everyone is in. */
step('all 5 guest streams connected to host', await waitFor(async () =>
  host.$eval('#peer-state', el => el.textContent.includes('5 of 5')).catch(() => false), 60000),
  await host.$eval('#peer-state', el => el.textContent));

/* Chat relay: guest -> host -> everyone */
await guests[2].fill('#chat-input', 'hello from guest three');
await guests[2].click('#chat-form button[type="submit"]');
step('guest3 chat reaches host', await waitFor(async () => (await chatTexts(host)).some(t => t.includes('hello from guest three'))));
step('guest3 chat relayed to guest1', await waitFor(async () => (await chatTexts(guests[0])).some(t => t.includes('hello from guest three'))));
step('guest3 chat relayed to guest5', await waitFor(async () => (await chatTexts(guests[4])).some(t => t.includes('hello from guest three'))));
await host.fill('#chat-input', 'host says hi');
await host.click('#chat-form button[type="submit"]');
step('host chat reaches guest2', await waitFor(async () => (await chatTexts(guests[1])).some(t => t.includes('host says hi'))));
step('scroll still 0 after chatting', await host.evaluate(() => window.scrollY === 0));

/* Recording: host starts for everyone */
step('record button enabled for host', await host.$eval('#btn-record', el => !el.disabled));
await host.click('#btn-record');
step('host recording state on', await waitFor(() => host.$eval('#rec-label', el => el.textContent.includes('Recording'))));
step('guest2 recording state on (synced)', await waitFor(() => guests[1].$eval('#rec-label', el => el.textContent.includes('Recording'))));
step('guest5 recording state on (synced)', await waitFor(() => guests[4].$eval('#rec-label', el => el.textContent.includes('Recording'))));

/* Markers from two sides */
await guests[1].fill('#marker-label', 'Guest two marker');
await guests[1].click('#btn-marker');
await host.fill('#marker-label', 'Host marker');
await host.click('#btn-marker');
await new Promise(r => setTimeout(r, 10000));

await host.click('#btn-stop');
step('host reaches studio', await waitFor(() => host.$eval('#screen-studio', el => el.classList.contains('active')), 30000));
step('guest2 reaches studio with own track', await waitFor(async () =>
  guests[1].$eval('#screen-studio', el => el.classList.contains('active')).catch(() => false), 30000));
step('guest5 reaches studio with own track', await waitFor(async () => {
  const active = await guests[4].$eval('#screen-studio', el => el.classList.contains('active')).catch(() => false);
  if (!active) return false;
  const titles = await guests[4].$$eval('#track-list .track > h3', els => els.map(e => e.textContent)).catch(() => []);
  return titles.some(t => t.includes('Guest Five') && t.includes('your track'));
}, 60000));
/* Studio cards append one by one (each awaits a decode); wait for
   the full set before counting or measuring anything. */
step('host studio finished building (8 cards)', await waitFor(async () =>
  (await host.$$('#track-list .track')).length === 8, 90000),
  `cards=${(await host.$$('#track-list .track')).length}`);

const cardTitles = await host.$$eval('#track-list .track > h3', els => els.map(e => e.textContent));
step('host studio: 6 tracks + mix + package cards', cardTitles.length === 8, cardTitles.join(' | '));
const backupTitles = cardTitles.filter(t => t.includes('backup'));
step('host studio: one backup per guest (5)', backupTitles.length === 5, backupTitles.join(' | '));

/* Attribution + byte hashes of every track, measured in the host page */
const measured = await host.evaluate(async () => {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  const goertzel = (samples, sr, freq) => {
    const w = 2 * Math.PI * freq / sr;
    const cw = Math.cos(w), coeff = 2 * cw;
    let s0 = 0, s1 = 0, s2 = 0;
    for (let i = 0; i < samples.length; i++) { s0 = samples[i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
    return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / samples.length;
  };
  const out = [];
  for (const card of document.querySelectorAll('#track-list .track')) {
    const v = card.querySelector('video.thumb');
    if (!v || !v.src) continue;
    const title = card.querySelector('h3').textContent;
    const buf = await (await fetch(v.src)).arrayBuffer();
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    const hash = [...new Uint8Array(hashBuf)].map(b => b.toString(16).padStart(2, '0')).join('');
    let freq = null, dur = 0, rms = 0;
    try {
      const audio = await ctx.decodeAudioData(buf.slice(0));
      dur = audio.duration;
      const ch = audio.getChannelData(0);
      let sum = 0; for (let i = 0; i < ch.length; i += 7) sum += ch[i] * ch[i];
      rms = Math.sqrt(sum / Math.ceil(ch.length / 7));
      const mid = ch.subarray(Math.floor(ch.length / 3), Math.floor(ch.length / 3) + audio.sampleRate);
      const cands = [300, 380, 460, 540, 620, 700];
      let best = -1, bestV = -1;
      for (const f of cands) { const val = goertzel(mid, audio.sampleRate, f); if (val > bestV) { bestV = val; best = f; } }
      freq = best;
    } catch (e) { /* decode failure recorded as null */ }
    out.push({ title, hash, freq, dur, rms });
  }
  ctx.close().catch(() => {});
  return out;
});
const toneFor = { 'Guest One': 380, 'Guest Two': 460, 'Guest Three': 540, 'Guest Four': 620, 'Guest Five': 700 };
let attributionOk = true;
for (const m of measured) {
  const g = Object.keys(toneFor).find(n => m.title.startsWith(n) && m.title.includes('backup'));
  if (g) {
    const okTone = m.freq === toneFor[g];
    if (!okTone) attributionOk = false;
    step(`backup attributed: ${g} -> ${toneFor[g]}Hz`, okTone, `measured ${m.freq}Hz, ${m.dur.toFixed(1)}s`);
  }
}
const ownTrack = measured.find(m => m.title.includes('your track'));
step('host own track recorded with real energy', !!ownTrack && ownTrack.dur > 3 && ownTrack.rms > 0.01, ownTrack ? `${ownTrack.dur.toFixed(1)}s rms=${ownTrack.rms.toFixed(3)}` : 'missing');

/* Whole-session package: download, verify bytes + contents */
const dlPromise = host.waitForEvent('download', { timeout: 30000 });
await host.click('.pkg-download');
const dl = await dlPromise;
const zipPath = '/tmp/gm-session-proof.zip';
await dl.saveAs(zipPath);
step('package downloaded', true, await dl.suggestedFilename());
const pkgResult = await host.$eval('.pkg-result', el => el.textContent);
step('package result line confirms tracks', /Package downloaded/.test(pkgResult), pkgResult);

const { readZip } = await import(path.join(ROOT, 'assets/js/zip.js'));
const { openSessionPackage } = await import(path.join(ROOT, 'assets/js/sessionpack.js'));
const zipBytes = await readFile(zipPath);
const entries = await readZip(new Uint8Array(zipBytes));
const entryNames = entries.map(e => e.name);
step('package has session.json + notes + chat + mix', ['session.json', 'session-notes.txt', 'chat.txt', 'mix.wav'].every(n => entryNames.includes(n)), entryNames.join(', '));
const trackEntries = entries.filter(e => e.name.startsWith('tracks/'));
step('package carries 6 track files', trackEntries.length === 6, `${trackEntries.length}`);
const pageHashes = new Set(measured.map(m => m.hash));
const zipHashes = new Set(trackEntries.map(e => createHash('sha256').update(e.data).digest('hex')));
step('package tracks byte-identical to studio tracks', [...zipHashes].every(h => pageHashes.has(h)) && zipHashes.size === 6);
const opened = await openSessionPackage(new Blob([zipBytes], { type: 'application/zip' }));
step('manifest: 6 people', opened.manifest.people.length === 6, opened.manifest.people.map(p => p.name).join(', '));
step('manifest: chat carried the relayed messages', opened.manifest.chat.some(m => m.text.includes('hello from guest three')) && opened.manifest.chat.some(m => m.text.includes('host says hi')));
step('manifest: markers from both sides', opened.manifest.markers.some(m => m.label === 'Guest two marker') && opened.manifest.markers.some(m => m.label === 'Host marker'), JSON.stringify(opened.manifest.markers));

/* Reopen the package from the lobby */
await host.setInputFiles('#pkg-file-lobby', zipPath);
step('package reopens into studio', await waitFor(() => host.$eval('#screen-studio', el => el.classList.contains('active'))));
step('reopened studio shows the 6 package tracks', await waitFor(async () => {
  const titles = await host.$$eval('#track-list .track > h3', els => els.map(e => e.textContent));
  return titles.filter(t => t.includes('from package')).length === 6;
}, 20000), (await host.$$eval('#track-list .track > h3', els => els.map(e => e.textContent))).join(' | '));
const studioChat = await host.$eval('#studio-chat-log', el => el.textContent).catch(() => '');
step('reopened studio shows the session chat', studioChat.includes('hello from guest three'));

/* Room full: a seventh person is refused honestly */
const seventh = await makePage(ctxA, 760);
await enterRoom(seventh, { name: 'Guest Six', code });
step('seventh guest gets the room-full message', await waitFor(async () =>
  seventh.$eval('#call-error', el => /full/i.test(el.textContent)).catch(() => false), 15000),
  await seventh.$eval('#call-error', el => el.textContent).catch(() => ''));

/* The "AudioContext encountered an error from the audio device"
   lines are a headless-Chromium artefact (dozens of contexts
   rendering to a null audio device under --mute-audio), not site
   errors — they carry no script location and appear with any
   WebAudio page in this environment. Everything else counts. */
const hostErrors = host._gmErrors.filter(e => !/Failed to load resource/.test(e) && !/AudioContext encountered an error from the audio device/.test(e));
step('no site console errors on host', hostErrors.length === 0, hostErrors.join(' ; '));

/* ================= Phase B: mobile session-screen law ================= */
console.log('\n— Phase B: mobile 390x844, chat sheet + recording —');
await ctxA.close(); // release the six desktop pages' CPU before the mobile pair
const ctxB = await makeContext({ width: 390, height: 844 });
const mHost = await makePage(ctxB, 300);
await enterRoom(mHost, { name: 'Mobile Host', title: 'Mobile Proof', host: true });
const mCode = (await mHost.$eval('#share-code', el => el.textContent)).replace(/[^A-Z0-9]/gi, '');
const mGuest = await makePage(ctxB, 380);
await enterRoom(mGuest, { name: 'Mobile Guest', code: mCode });
step('mobile: both tiles present', await waitFor(async () => (await tilesCount(mGuest)) === 2));
step('mobile: scrollY 0 in session', await mGuest.evaluate(() => window.scrollY === 0), 'scrollY=' + await mGuest.evaluate(() => window.scrollY));
step('mobile: guest record button is host-controlled (disabled)', await mGuest.$eval('#btn-record', el => el.disabled && /Host controls/.test(el.textContent)));
await mHost.click('#btn-record');
step('mobile: guest recording synced', await waitFor(() => mGuest.$eval('#rec-label', el => el.textContent.includes('Recording'))));
await mGuest.click('#btn-chat-toggle');
const sheetOpen = await mGuest.$eval('#sess-side', el => el.classList.contains('open'));
step('mobile: chat sheet opens in place', sheetOpen);
const recBox = await mGuest.$eval('#rec-label', el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
step('mobile: recording state visible with sheet open', recBox.top >= 0 && recBox.bottom <= 844, JSON.stringify(recBox));
const statusVisible = await mGuest.$eval('.sess-controls', el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= 845; });
step('mobile: controls bar visible with sheet open', statusVisible);
await mGuest.fill('#chat-input', 'mobile chat while recording');
await mGuest.click('#chat-form button[type="submit"]');
step('mobile: chat sent from sheet reaches host', await waitFor(async () => (await chatTexts(mHost)).some(t => t.includes('mobile chat while recording'))));
step('mobile: scrollY still 0 after sheet chat', await mGuest.evaluate(() => window.scrollY === 0));
await new Promise(r => setTimeout(r, 6000)); // let the take run a realistic length
await mHost.click('#btn-stop');
step('mobile: guest reaches studio', await waitFor(() => mGuest.$eval('#screen-studio', el => el.classList.contains('active')).catch(() => false), 30000),
  'rec-label=' + await mGuest.$eval('#rec-label', el => el.textContent).catch(() => '?') +
  ' errors=' + mGuest._gmErrors.join(' ; '));
step('mobile: guest studio holds the guest own track', await waitFor(async () => {
  const titles = await mGuest.$$eval('#track-list .track > h3', els => els.map(e => e.textContent)).catch(() => []);
  return titles.some(t => t.includes('Mobile Guest') && t.includes('your track'));
}, 30000));

await browser.close();
server.close();
console.log(`\nMesh proof: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
