# GuestMint — Deep Review + Masterpiece Build (8 Dec 2026)

Programme #14. Owner standard: deep review first (inventory, stranger walk
PC + mobile, the "YOUR OWN RESULT" test, competitor comparison), then the
six-axis masterpiece build. Continuous-run + depth rules applied.

**What GuestMint actually is** (verified in repo + live): a free, no-signup,
in-browser **remote podcast/interview recording studio** — WebRTC (PeerJS
cloud broker + Google STUN), each side records locally with MediaRecorder
(separate tracks), host keeps a lower-bitrate live backup of the guest,
in-browser DSP clean-up (silence tighten, noise gate, auto-level → WAV),
markers + show-notes export, saved setup/history (localStorage), recording
vault (IndexedDB, cap 10). Brand #00C853. Live: https://guestmint.pages.dev
(repo `imadu020/guestmint`, static, no build step). It is **not** a
guest-post/outreach tool; the review was run against the real product.

Baseline on arrival: tests 128/128 green; prior passes (design elevation,
logo programme, ads track with Smartlink-on-download) already in history.

---

## PHASE 1 — DEEP REVIEW

### a) Inventory (as live)
- `index.html` — the whole product, 4 screens in one page: Lobby (host
  create / guest join cards, saved-setup + history panel, lobby vault
  panel, proof row, feature band), Device check (preview, mic meter,
  camera/mic pickers, audio-only), In call (share box with room code +
  link + QR, status bar, 2 video tiles, live meters, per-mic live noise
  gate, mute/cam/marker/record/stop controls, chat, chapter markers),
  Studio (per-track cards: waveform, quality report measured from the
  track, clean-up controls, original/cleaned downloads; session notes;
  studio vault panel).
- `how-it-works/`, `for-podcasters/`, `privacy/` — prose pages;
  `404.html` (noindex).
- JS: `app.js` (882 lines, all UI + PeerJS + recording + studio),
  `dsp.js` (pure DSP + WAV encoder + quality analysis), `util.js` (room
  codes, time, show-notes + filename builders), `store.js` (localStorage
  setup/history), `vault.js` (IndexedDB vault + memory fallback),
  `live.js` (in-call meters + live gate), `ads.js` (Adsterra loader),
  vendored PeerJS + QRCode.
- The homepage JSON-LD `featureList` was checked item by item against the
  code: **every listed feature is genuinely implemented** — no phantom
  features.

### b) Stranger walk (headless Chromium, fake media, local server)
Flow probe **17/17 PASS**: lobby → distinctive host data ("Zztest
Hostalpha" / "Zztest Episode Qwix") → device check with live fake preview
→ call screen shows the episode title as heading and "Zztest Hostalpha
(you)" as the local tag; setup persisted to localStorage exactly; after
reload both fields pre-fill and the saved panel summarises the exact test
data; "Re-open this setup" reaches device check. Guest path: `?room=` link
pre-fills the code, guest name flows to the call-screen tag exactly.
Console errors were 100% sandbox tunnel artefacts (external resources),
zero site errors.
Dead-control / confusion findings:
- **"Stop & finish" was visible from the moment the call screen opened**
  (`enterCall` unconditionally un-hid it), before any recording existed;
  pressing it with no tracks silently reloaded to the lobby — an inviting
  call-ending button in front of a first-time user. → Fixed in Phase 2.
- No headphone/echo guidance anywhere in the flow (the #1 beginner
  failure in remote recording). → Fixed in Phase 2 (device-check tip).
- Sharing is link/code/QR only; hosts must compose their own invite
  message. → Fixed in Phase 2 ("Copy invite message").

### c) YOUR OWN RESULT test (release-blocking) — PASS
- **DSP (site's own `dsp.js`, Node)**: synthetic 44.1 kHz signal
  (2 s silence | 1 s 440 Hz @ −12 dB | 2 s silence | 0.5 s 880 Hz).
  Silence spans detected exactly [0–2 s], [3–5 s]. Cleaned outputs matched
  the independent keep-range prediction to the millisecond at every
  setting: strength 0 → 3.580 s (edges only, internal gap preserved
  exactly 2.00 s, peak untouched 0.2500); strength 0.5 → 2.305 s;
  strength 1.0 → 1.830 s; auto-level ON → peak 0.8854 (−1.06 dB, soft-limiter
  knee, no clipping); gate ON removed gap hiss 100% (RMS −58.7 dB → −180 dB)
  with tone RMS bit-identical; options OFF left peaks bit-true.
  `encodeWav` roundtrip byte-exact for the cleaned duration.
- **Show notes + file names (`util.js`/`store.js`)**: file names came out
  exactly from the user's own data
  (`zztest-episode-qwix_zztest-hostalpha-host_original.webm`,
  `…_zztest-guestbeta-guest_clean.wav`, `…-session_notes.txt`); show-notes
  text contained exactly the test title/names, markers sorted with true
  timestamps (`markerOffsetSec` 65 s → "1:05"), **no placeholder or sample
  data anywhere**. Store save/load roundtrip exact.
- **Markers UI** requires an active recording (button correctly disabled
  pre-connection); verified at util/store level — the WebRTC leg cannot
  run in the sandbox (see deferrals).
- Repo boot proof: 3/5 steps; the 2 failures are the documented sandbox
  limits (external-resource tunnel; PeerJS broker/WebRTC blocked) — not
  site bugs, identical on pre-change code.

### d) Competitor comparison (web-grounded, prices checked Dec 2026)
Riverside (free = 2 hrs of separate tracks **once**, watermark; Pro
$24–29/mo), Zencastr/Vibecastr (currently free incl. unlimited tracks +
transcription, but account + cloud, and Zencastr itself flags the
unlimited terms as limited-time), SquadCast/Descript (free 1 hr/mo,
watermark; from $16/mo), Cleanfeed (free = mixdown only, multitrack is
$12–36/mo, and **not** true local recording — host records the live feed),
Iris.fm (free ~1 hr/mo; from $9/mo), VDO.Ninja (free/P2P/no-signup but a
technical OBS tool, not a podcast studio), WesterAudio (free/no-account,
max 3 people, audio-only, unknown).
**GuestMint honestly wins on:** no signup for host *or* guest; no upload /
no server at all (every mainstream rival requires cloud upload); separate
local tracks not paywalled; clean-up included free; no hour caps, no
watermark; files stay the user's, in open formats.
**Ranked gaps:** (1) crash/disconnect recovery — partly covered by the
vault for *finished* tracks; mid-take loss is architectural (disclosed);
(2) transcription/live captions — not present (would need an on-device
model; deferred, not faked); (3) one-click **mixed export** for beginners
— **closed in Phase 2** (quick mix from the tracks on the host's device);
(4) green-room checks — device check already exists; headphone warning
added in Phase 2; (5) invite/scheduling helpers — invite message added in
Phase 2 (.ics/scheduling deferred); (6) multi-guest/producer — out of
scope by design (two-person rooms, stated honestly on the site);
(7) cloud backup/hosting — rejected on principle: it would break the
no-server promise that is the product.

### e) Audit findings (static, file:line evidence in the working notes)
1. 🔴 **Privacy page contradicted the site's own behaviour**: it presented
   an exhaustive-sounding third-party list (broker/STUN/Cloudflare) and
   "nothing on any server", while every page loads **Google Analytics 4**
   (G-GS6G2HCK48), **Adsterra** scripts (served via bauval.org, unnamed),
   **Google Fonts**, and downloads can open the **Smartlink** — none of it
   disclosed. The PeerJS/STUN/localStorage/IndexedDB disclosures were
   accurate; the failure was omission of the monetisation/analytics layer.
2. 🔴 **Smartlink undisclosed at the point of use**: pattern itself is
   correct (once per session, genuine downloads only, never blocks the
   file — verified at all 4 call sites), but no download button, studio
   text or privacy copy told the user a sponsor tab may open.
3. 🔴 **One Adsterra key serves all formats** in `ads.js` (728×90,
   300×250 ×2 slots, Native) — a key is normally issued per placement, so
   some units likely don't render as configured. Static code cannot prove
   which; **dashboard confirmation owed (owner/Adsterra sitting); keys
   left untouched**, per fleet precedent.
4. 🔴 **Zero CLS reserves** on any ad slot (`.ad-slot` had no height) —
   ~90–250 px of layout shift per filled slot.
5. 🟠 `how-it-works` honest-limits copy was pre-vault and stated the
   **opposite** of shipped behaviour ("close the tab… the track is gone").
6. 🟠 **Duplicate homepage JSON-LD**: a standalone WebApplication block
   plus a second @graph block with a SoftwareApplication for the same
   entity.
7. 🟠 **Unqualified quality claims** ("studio-clear", "at full quality")
   vs a MediaRecorder created with **no bitrate** (browser-default
   encoding). The honest in-repo model already existed on for-podcasters
   ("the best quality their browser offers").
8. 🟠 No Twitter cards on subpages; homepage Twitter set incomplete; all
   four meta descriptions 189–221 chars (guaranteed SERP truncation).
9. 🟠 Chat input focus invisible (`outline:none`, no replacement);
   `.btn.small` ~39–41 px tall; header nav links ~25 px hit height;
   `scroll-behavior:smooth` not disabled under `prefers-reduced-motion`.
10. 🟢 192/512 icons shipped but unreferenced — no web app manifest, no
    `theme-color`. GA + ad slot + a bare Sponsored paragraph served on
    `404.html`. Vault memory-fallback (no IndexedDB) silently degrades
    persistence while panel copy promises "kept in this browser".
11. ✅ Positives verified: **no invented metrics, ratings, testimonials or
    user counts anywhere**; proof row is product facts only; call screen
    carries no ad slot and nothing sits near the recording controls;
    leader slot suppressed ≤760 px; inputs ≥16 px (no iOS zoom);
    focus-visible ring; reduced-motion block present.

### Mobile probe (release-blocking section, Phase 1)
360×740, 390×844, 412×915, landscape 844×390 × all 4 pages + device-check
screen: **zero horizontal overflow in all 20 combinations**
(scrollWidth == clientWidth), primary `.btn` controls **0 sub-44 px**,
all text inputs/selects ≥16 px. Sub-44 px targets only among plain text
links (nav/footer/fleet) and `.btn.small` (~39–41 px) — addressed in
Phase 2 where they are controls.

---

## PHASE 2 — SIX-AXIS BUILD (what changed)

1. **INTERFACE** — the hero already opens with the working product (live
   lobby forms + session panel); this pass makes the product feel
   finished at its edges: installable (web app manifest + theme-color in
   brand green, using the shipped 192/512 icons), a **"Copy invite
   message"** button in the share box (pre-written guest invite with the
   room link + code), a **headphone tip** on the device check, and the
   studio gains a **Quick mix** card (below).
2. **ANIMATION** — one system kept and completed: existing transitions
   (meter width, hover states) all run on transform/opacity/width of
   meter fills with the site's single easing feel; the reduced-motion
   block now also disables smooth scrolling (`scroll-behavior:auto`), so
   the opt-out is total.
3. **WORKING** — every Phase-1 failure fixed:
   - Privacy page now discloses, in plain words: Google Analytics (page
     visits only, never recordings), Adsterra (and that its scripts load
     from its own domains), Google Fonts, and the Smartlink behaviour —
     and the "nothing on any server" claim is corrected to recordings.
   - Studio screen carries a plain point-of-use note: downloads are
     free; the first download in a session may also open a sponsor page
     in a new tab; the file always downloads normally.
   - "Stop & finish" now appears only once recording has started (or
     tracks exist) — it can no longer end a call that never recorded.
   - `how-it-works` limits copy corrected to the shipped vault behaviour.
   - Quality claims hedged to the truth everywhere (homepage meta/OG/
     JSON-LD, lobby notice, in-call notes, track note, for-podcasters):
     each device records its own mic directly, at the best quality the
     browser offers — never "studio-clear/full quality".
   - **Quick mix (new, competitor gap #3)**: `dsp.mixDown()` (pure,
     unit-tested) sums the tracks held on this device (host: own track +
     guest backup) into one mono WAV, peak-soft-limited; the studio
     shows the card only when 2+ tracks exist, labelled honestly — the
     backup follows the live connection, tracks are lined up from their
     starts, and the separate tracks remain the quality masters. The mix
     download uses the same settled Smartlink-on-download pattern.
   - Vault panels now say so when IndexedDB is unavailable and tracks
     are being kept for this page view only.
4. **MOBILE (release-blocking)** — `.btn.small` is now ≥44 px tall;
   header nav links gained vertical padding (≥44 px hit area); clean-up
   control labels are ≥44 px rows with 20 px checkboxes in brand accent;
   chat input focus is visible (brand inset ring via `:focus-within`);
   post-build mobile probe re-run (see Verification).
5. **SEO** — homepage structured data merged into **one** @graph
   (WebSite + WebApplication, no duplicate entity); all four meta
   descriptions rewritten to ≤160 chars; full Twitter card set
   (title/description/image) on every page; `og:image:width/height/alt`
   added (1200×630, real file); sitemap gained `lastmod`; manifest +
   theme-color on all pages. Canonicals/robots were already correct and
   are unchanged.
6. **ADS — BEST PLACES** — formats, placements and keys **unchanged**
   (settled): lobby page-top, studio slot, page-bottom + Native; nothing
   in or near the call screen. CLS reserves added per slot (page-top
   118 px, page-bottom/studio 278 px incl. label space) so filled ads no
   longer shove content. `404.html` no longer loads GA, the ad loader or
   the bare Sponsored paragraph. Smartlink pattern untouched (once per
   session, genuine downloads only, never blocking).

## Verification
- `npm test`: **136 passed, 0 failed** (128 baseline + 8 new `mixDown`
  checks: sample-exact summing, stereo→mono averaging, longest-track
  length, hot-sum limiting to the −1 dB target, empty-input safety).
- Post-build browser probe (headless Chromium, fake media, local server):
  **25/25 PASS** — lobby → device check → call screen flow intact with
  the same distinctive test data; headphone tip present; **"Stop &
  finish" hidden pre-recording**; invite-message button present; share
  code renders; manifest link + `theme-color #00C853` live in the DOM;
  **zero horizontal overflow in all 16 viewport×page combinations**
  (360/390/412/landscape × 4 pages); header nav hit height ≥44 px.
- Repo boot proof re-run: 3/5 steps, identical to baseline — the two
  failures are the documented sandbox limits (tunnel + PeerJS broker),
  unchanged by this build.
- All JSON-LD blocks on all pages parse as valid JSON (programmatic
  check); manifest parses; sitemap parses as XML; meta descriptions
  measured: 157 / 152 / 160 / 154 chars (all ≤160).
- Live verification after push: homepage + all subpages 200, new
  meta/manifest serving, `app.js` byte-compare vs repo (see final
  report).

## Honest deferrals / owner-owed
- **WebRTC media legs cannot be proven in this sandbox** (broker + UDP
  blocked; documented in README since launch). The full two-device call
  — and with it the in-call own-result path (record → studio → mix with
  real tracks) — remains **owner-device-owed**. Everything testable
  without a live peer (flow, DSP, names/notes, mix maths, mobile) is
  proven above.
- **Adsterra dashboard check owed**: one key serves all formats in
  `ads.js`; which units actually render/earn needs the dashboard (keys
  deliberately untouched — settled formats rule).
- Transcription/captions and multi-guest rooms are real competitor gaps
  deliberately **not** faked: transcription needs an on-device model
  programme; multi-guest contradicts the stated two-person design.
- Mobile verification is headless-Chromium (real layout engine) at the
  four viewports; a physical-device pass remains owner-owed, as with
  sibling sites in this programme.
