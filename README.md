# GuestMint

Free remote podcast / interview recording studio that runs entirely in the
browser. Studio #4 of the STUDIO programme (after CutMint, SoundMint, ToonMint).

**Live:** https://guestmint.pages.dev (Cloudflare Pages, static, no build step)
**Hard colour:** `#00C853` (vivid green) on a white canvas — verified unused
across the fleet (CutMint #00BFA5, SoundMint #C51162, ToonMint #FF3D00,
PhotoMint #AEEA00, and all earlier properties).

## How it works

- **No server of ours.** The call is WebRTC peer-to-peer. A free public
  broker (PeerJS Cloud, `0.peerjs.com`) only introduces the two browsers;
  Google STUN helps them find a path. Media never passes through a server.
- **Separate local tracks.** Each side records its *own* mic/camera with
  MediaRecorder at the best available bitrate. The host presses Record and a
  data-channel signal starts both recorders together.
- **Honest track delivery.** With no server, the guest's track downloads in
  the *guest's* browser; the site tells them plainly to send the file to the
  host. The host additionally keeps a lower-bitrate recording of the guest's
  incoming stream, labelled everywhere as the *backup*.
- **Clean-up studio.** After the session, tracks are decoded in-browser and
  cleaned with the pure DSP in `assets/js/dsp.js`: silence trim/tightening
  (strength slider), noise gate, auto-level (normalize + soft limiting).
  Cleaned audio downloads as WAV; originals download untouched.
- **Show tools.** Episode title + names flow into download file names;
  timestamped markers (button or `M` key) are collected from both sides and
  exported in a session-notes `.txt`.
- **Saved on this device only.** The host's session setup (name, episode
  title, device-check camera/mic choices incl. audio-only) persists in
  browser localStorage (`assets/js/store.js`) so a returning host re-opens
  a session in one click, and every finished recording appends to a local
  history list (date, episode, other person's name, recorded length —
  newest first, capped at 20). Nothing is uploaded; both lists can be
  erased from the homepage panel, and the privacy page discloses them.

## Layout

- `index.html` — the studio (lobby → device check → call → clean-up)
- `assets/js/util.js` — room codes, time + marker maths, file names (pure)
- `assets/js/dsp.js` — silence/gate/level DSP + WAV encoder (pure)
- `assets/js/app.js` — UI, PeerJS wiring, recording, studio rendering
- `assets/js/vendor/` — vendored PeerJS + QRCode (see LICENCES.md)
- `how-it-works/`, `for-podcasters/`, `privacy/`, `404.html`
- `tests/run-tests.mjs` — Node unit tests (`npm test`)
- `tools/boot-proof.mjs` — headless Chromium boot + two-tab call proof

Guides include the echo-fix guide (`guides/fix-echo-remote-podcast-recording/`,
18 Dec 2026): symptom picker for speaker leak / bleed / double join / room
reverb / already-recorded echo, plus a copy-paste guest headphone message.
Live: https://guestmint.pages.dev/guides/fix-echo-remote-podcast-recording/

## IndexNow

Key file `2d728c090981ab734f9ceefce0028029.txt` in the repo root
(key: `2d728c090981ab734f9ceefce0028029`). Resubmit the sitemap URLs at
Pages go-live, per the fleet pattern.

GA (G-GS6G2HCK48) and Adsterra (site 6255153) are live; the privacy page
discloses both, plus Google Fonts and the once-per-session Smartlink that
may open on a genuine download. The site is installable (web app
manifest, theme colour #00C853). The 8 Dec 2026 masterpiece pass
(REVIEW_8DEC.md) added the studio Quick Mix (pure `mixDown` in dsp.js),
the copy-invite-message button, the device-check headphone tip, CLS
reserves on all ad slots, and 44px touch discipline.

## Verification status (5 Dec 2026)

- Unit tests: 136/136 (`npm test`, as of the 8 Dec 2026 pass) — room codes, marker/time maths, silence
  detection + tightening on synthetic signals, gate/gain/WAV correctness,
  full clean pipeline (dead air removed, peak lifted to −1 dB, no clipping),
  plus the store suite: setup save/load/merge/caps/corrupt-JSON tolerance
  and history add/order/cap/invalid-entry refusal. The saved-setup +
  history panel was also verified headlessly (seeded localStorage →
  panel renders, form pre-fills, Re-open reaches the device check, zero
  page errors). The boot proof's "zero console errors" step currently
  fails in the sandbox on external-resource tunnel errors
  (ERR_TUNNEL_CONNECTION_FAILED) — confirmed identical on the pre-change
  code, so it is the sandbox network, not the site.
- Headless boot: lobby → device check with fake media renders with zero
  console errors (`tools/boot-proof.mjs`).
- Signalling: a host room opens and a guest peer registers against a local
  PeerJS broker (`tools/call-proof-local.mjs`).
- **Not provable in the build sandbox:** the WebRTC media/data legs. The
  sandbox proxy blocks Chromium's tunnel to the production broker, and its
  network blocks UDP peer traffic entirely (a raw same-page
  RTCPeerConnection pair never leaves ICE state "new" there). The call
  code follows the fleet's proven Aether Vale PeerJS pattern, but the
  first full two-device call is Imad's real-device test.
