# GuestMint — Multi-Guest Session Rebuild (9 Dec 2026)

Owner's order (9 Dec 2026 ~12:27 PKT): make GuestMint more professional
and easy to understand, a masterpiece; keywords and SEO to attract an
audience; compare and enhance from competitors; ads; download or
upload the whole session; fix the chat (no scrolling to the bottom to
message); answer "why should people choose it?" — and make it host
MORE than one guest.

Baseline: commit c980499 (8 Dec deep review), tests 136/136, brand
#00C853, static site, PeerJS cloud broker + Google STUN, DSP engine
proven sample-exact (untouched by this rebuild).

## 1. Multi-guest: host + 5 guests = 6 people — VERIFIED

- The room cap is host + 5 guests (`MAX_GUESTS = 5`, `MAX_PEOPLE = 6`
  in assets/js/util.js). A seventh person's `hello` is answered with
  `{t:'room-full'}` and a plain on-screen explanation.
- Design: the host's browser is the roster authority. The host holds
  one data connection per guest and relays chat and markers; media is
  a full mesh — the host calls each guest, and each joining guest
  calls the guests who were already in the room (newcomer-calls rule,
  loop-free). Every participant keeps a SEPARATE local track; the
  host additionally records one clearly-labelled live backup per
  guest.
- Proof: `tools/mesh-proof.mjs` — six real Chromium pages (host + 5
  guests), production app.js unmodified, transport emulated (see §7
  for why). 52 checks, 0 failed:
  - 6 tiles and the full roster on host, first guest and last guest;
  - all 5 guest streams connected to the host before recording;
  - chat relayed guest→host→all guests and host→guest;
  - markers dropped from both a guest and the host, synced with
    recording-relative timestamps;
  - Record started every device; Stop landed everyone in the studio;
  - host studio held 6 tracks + mix + package cards;
  - **backup attribution**: each host backup was decoded and its
    dominant tone measured (Goertzel) — Guest One 380 Hz, Two 460,
    Three 540, Four 620, Five 700 — every backup is the right guest;
  - the 7th guest received the room-full message;
  - no site console errors on the host page.
- The site claims exactly "up to 6 people" everywhere. Nothing claims
  more.

## 2. The session-screen law — one fixed screen, chat docked

- Screen 3 was rebuilt as `.sess`: a 100dvh flex column — header
  (title, recording status, people line), stage (participant tiles)
  beside a docked side panel (chat, markers, noise gate), and a fixed
  controls bar (mute, camera, marker, record/stop, chat toggle).
- `body.in-session` hides the site header/footer/ads and locks page
  scroll (overflow hidden + fixed body); entering the screen scrolls
  instantly to 0, so the lock never lands mid-animation.
- Mobile (≤900px): the side panel becomes a bottom sheet above the
  controls bar; the recording label and controls stay visible with
  the sheet open; an unread badge counts missed chat.
- Journey proof (in the same harness): desktop host at 1440×900 and a
  mobile pair at 390×844 — `window.scrollY === 0` asserted before,
  during and after chatting while recording; recording state and
  controls measured inside the viewport with the chat sheet open;
  the guest's record button is host-controlled (disabled, labelled).

## 3. Whole-session package — download and reopen, byte-true

- New pure modules: `assets/js/zip.js` (ZIP writer/reader; CRC-32
  verified against the standard check value; DEFLATE read via
  DecompressionStream; path-traversal-safe names) and
  `assets/js/sessionpack.js` (manifest build/validate, chat log
  formatting, package build/open).
- A package is one ZIP: `session.json` (people, chat, markers,
  track index), `session-notes.txt`, `chat.txt`, `mix.wav`, and
  `tracks/` with every track held on this device. The card states
  plainly whose tracks a package can and cannot contain (the host's
  package holds the host's track + per-guest backups; each guest's
  main track lives on the guest's own device).
- Verification: every track blob was SHA-256-hashed in the host page;
  the downloaded ZIP was parsed in Node with the repo's own reader —
  all 6 track entries byte-identical to the studio tracks, manifest
  listing 6 people, both relayed chat messages and both markers
  present, mix.wav present. The package was then reopened from the
  lobby file input: studio rebuilt in package mode with all 6 tracks
  and the session chat rendered.
- The settled Smartlink fires on genuine downloads only (unchanged),
  including package downloads; `assets/js/ads.js` untouched; no ad
  slot exists inside the session screen.

## 4. Professional + easy

- Front door: one plain sentence and three steps (Start a session →
  send your guests the link → talk, then download every voice
  separately); proof stat now "6 people in one session".
- Guest join is link → name → mic/camera check → join, no account.
- Robustness fix found by the proof harness: a recorder that comes
  back empty (stalled pipeline) no longer strands the user on the
  call screen — the studio always opens after a recording ends, with
  an honest "your own track came back empty" notice card when that
  is what happened.
- Independent stranger walks (host desktop, guest mobile) were run
  by a separate verification worker; findings and fixes are recorded
  in §8.

## 5. Competitors — and the honest "why choose GuestMint"

Full research: `~/workspace/guestmint-research/COMPETITORS_KEYWORDS_9DEC.md`
(web-grounded, dated 9 Dec 2026). Headlines:

| Tool | Free reality (Dec 2026) | People | Uploads your audio? |
|---|---|---|---|
| Riverside | Free plan replaced by 14-day card-required trial in US/UK/CA/AU/EU; Pro $35/mo ($29 annual); where free shows: ~2h separate tracks one-off, 720p, watermark | up to 10 | Yes — cloud |
| Zencastr | Genuinely free: 6 people, separate tracks, 4K, WAV, transcription (some perks flagged limited-time) | 6 | Yes — cloud |
| SquadCast/Descript | Free = 1 media hr/mo, 720p, watermark; SquadCast no longer in active development | — | Yes — cloud |
| Cleanfeed | Free Lite: 2 guests max, mono, NO multitrack, host's browser records the live stream; Pro $12/mo personal / $36 business | 2 (free) | Live-stream recording |
| **GuestMint** | **Free, no account, no meter, no watermark, no trial** | **6** | **Never — no server exists** |

The wedge, stated on the site only where true: free + no account +
separate tracks + **nothing uploaded anywhere**. Honest gaps kept on
the site: no cloud backup (a guest who closes mid-take loses that
take; host backups + on-device vault are the stated safety nets), no
4K video, no transcription/AI clips, no hosting/streaming.

## 6. SEO — keyword map delivered and built

Researched map (12 pages prioritised P0/P1/P2) in the research file.
Built this pass (9 new pages, all with unique title/description,
canonical, OG/Twitter, WebPage + Breadcrumb JSON-LD; FAQ schema on
the remote-guests, separate-tracks and interview pages):

- P0: `/record-podcast-online-free/`, `/record-podcast-with-remote-guests/`,
  `/free-riverside-alternative/`, `/separate-track-recording/`,
  `/record-interview-remotely/`
- P1: `/record-podcast-with-multiple-guests/`, `/record-without-uploading/`,
  `/free-zencastr-alternative/`
- P2: `/guides/podcast-guest-checklist/` (also linked from
  for-podcasters, which the workflow now references)
- Existing pages updated for multi-guest + packages: homepage
  (guides section added for internal linking), `/how-it-works/`,
  `/for-podcasters/`. Sitemap: 13 URLs, lastmod 2026-12-09.
- Still mapped, not yet built (next wave): Zoom-alternative guide,
  SquadCast/Cleanfeed combined page, edit-separate-tracks guide.

## 7. Honest limits of the verification environment

This sandbox blocks UDP at OS level (a Node dgram ping to 127.0.0.1
times out; an in-page RTCPeerConnection pair never leaves ICE "new").
Real WebRTC therefore cannot run here at all. The mesh proof runs
the production app code over an emulated PeerJS transport
(`tools/fake-peer.js`, test-only, served in place of the vendored
PeerJS by route interception; remote streams are synthesised
in-page). Everything above the transport — roster, mesh call logic,
chat relay, recording, backups, studio, packages — is the shipped
code. **A real cross-device call over the public internet remains
owner-device-owed**, exactly as recorded in the 8 Dec pass: the first
real two-device (and six-device) call must be confirmed from Imad's
own devices. Two harness artefacts worth naming: headless Chromium
logs "AudioContext encountered an error from the audio device" with
dozens of contexts on a null device (filtered in the proof, not a
site error), and under the sandbox's 1.5 shared CPUs a short take
could starve a recorder to zero chunks — the product fix in §4 came
from that, and the proof uses realistic take lengths.

## 8. Independent verification

A separate worker walked the finished build as a stranger (report:
`~/workspace/guestmint-research/VERIFY_9DEC.md`). Results:

- **Host stranger walk (1440×900): PASS.** Unaided create → check →
  guest joins → record → chat during recording → marker → stop →
  studio; scrollY 0 throughout the session; studio held host track,
  guest backup (honestly labelled), mix and package cards. Minor
  notes: check-screen status is briefly blank on arrival; studio
  cards build asynchronously over a few seconds.
- **Guest stranger walk (390×844): PASS.** Cold join link, code
  pre-filled; name → check → join, no account; chat sheet during
  recording with recording label and controls bar visible, scrollY 0;
  guest studio held their own track.
- **Copy truth sweep: PASS after one fix.** All load-bearing claims
  verified true (cap, local recording, backups, host-relayed chat,
  reopenable ZIP, no server, PeerJS broker named, GA id on all 13
  pages, no ad slot inside the session screen). One FAIL found and
  fixed: how-it-works claimed voices/video "never pass through
  anyone's browser but their owners'" — wrong as written (every
  browser receives the others' live streams; that is the call, and
  how host backups exist). Rewritten to state the true design:
  direct browser-to-browser, never relayed onward, never uploaded.
  Three stale two-person phrases also fixed (homepage markers line,
  check-screen headphone tip, for-podcasters meta description).
- **Links + SEO: PASS.** 0 broken internal links repo-wide; sitemap
  lists exactly the 13 existing pages; every page has a unique
  title, description, matching canonical, full OG set, parseable
  JSON-LD.
- **Session package spot check: PASS.** A 2-person session package
  was downloaded and verified with the repo's own modules: all
  parts present, manifest listing both people, the chat message and
  the marker; reopening restored the studio with both tracks.

## 9. Tests, ads, privacy

- Unit tests: **172 passed, 0 failed** (`npm test`) — all 136
  original tests preserved and green, +36 new (roster helpers, ZIP
  round-trip/CRC, session-package manifest/chat/path rules).
- Mesh/journey proof: **52 passed, 0 failed** (`node tools/mesh-proof.mjs`).
- Ads: settled setup unchanged; nothing inside the session screen;
  guide pages carry the standard page-top/page-bottom slots.
- Privacy page re-audited against the new flows and corrected:
  mesh connections (participants can see each other's connection
  addresses), chat/markers relaying via the host's browser and
  appearing in the host's package, the host's per-guest backups,
  broker metadata (room codes), Smartlink covering package
  downloads, history naming all participants.

## 10. Ship record

- Commit **626ed5f** on `main` (23 files, +3,087/−257), pushed to
  github.com/imadu020/guestmint and verified with `ls-remote`
  (626ed5fea6cb6efb8974892966676f78cbdaed29).
- Live verification at https://guestmint.pages.dev: the new guide
  page `/record-podcast-online-free/` serves the new build, and the
  live sitemap lists all 13 URLs with lastmod 2026-12-09 — the new
  deployment is the one being served. (The text-fetch snapshot of
  the homepage itself lagged the deploy by a few minutes; the new
  pages and sitemap, which do not exist in the old build, were
  already live.)
