# GuestMint — Enhancement + SEO/Query Pass, 11 Dec 2026

Live: https://guestmint.pages.dev · Repo branch: `main`
Ads: settled, untouched (`assets/js/ads.js` byte-unchanged; new pages reuse the
standard page-top/page-bottom slots every subpage already carries; no ad code in
the in-call screen). Halal: clean (recording tool, no screened category).
Claims honesty: host + 5 guests = **6 people exactly** everywhere
(`MAX_GUESTS=5`, `MAX_PEOPLE=6` in `assets/js/util.js`, room-full refusal in
`app.js`); real cross-device WebRTC remains owner-device-owed.

## Keyword / query research (evidence, checked 11 Dec 2026)

Target queries from the brief — *record podcast online free*, *remote podcast
recording*, *record interview online* — already have dedicated pages
(`/record-podcast-online-free/`, `/record-podcast-with-remote-guests/`,
`/record-interview-remotely/`). Research this pass found three uncovered
intents and confirmed the competitive frame:

- Competitor roundups consistently rank Riverside (local 4K, separate tracks,
  free = 2 one-off multitrack hours, 720p, watermark; Pro $24/mo annual),
  Zencastr (free, 6 participants, 4K, separate tracks, cloud upload + account),
  Descript/SquadCast, StreamYard and Cleanfeed (audio-only; Lite free for
  2 guests with **one mixed file**, multitrack only on paid Pro, up to
  32 guests). Sources:
  https://tunedmic.com/blog/remote-podcast-recording ·
  https://serpastra.com/blog/best-online-podcast-recording-software ·
  https://www.serplark.com/blog/best-remote-podcast-recording-software/ ·
  https://www.aeolists.com/blog/best-online-podcast-recording-software/ ·
  https://tryslicemedia.com/podcast-tools/best/best-remote-podcast-recording-software
- Cleanfeed specifics (Lite free/unlimited time/2 guests/mixed; Pro multitrack
  to 32; published Pro prices conflict across Dec-2026 summaries — $12–$36 by
  plan type — so the new page asserts no price, only "paid Pro"):
  https://toolradar.com/tools/cleanfeed/pricing ·
  https://tryslicemedia.com/podcast-tools/cleanfeed ·
  https://www.aeolists.com/blog/best-podcast-software-for-guest-interviews/
- *Double-ender recording* is a named, searched method with dedicated guides
  at competitors; GuestMint only mentioned it inside the separate-tracks page:
  https://www.iris.fm/blog/double-ender-recording ·
  https://podsplice.com/double-ender-podcast ·
  https://cutroom.editorialdeskmedia.com/guides/local-recording-remote-interviews-explained
- Troubleshooting intent (echo / wrong mic / guest problems) has dedicated
  competitor guides and is the natural how-to/video lane:
  https://www.iris.fm/blog/how-to-fix-echo-in-remote-podcast-recordings ·
  https://blueboxdigital.com/remote-podcast-audio-troubleshooting/ ·
  https://www.buzzsprout.com/blog/record-podcast-remotely ·
  https://www.obsbot.com/blog/podcast/how-to-record-a-podcast-remotely-with-guests

### Gaps closed this pass (3 new genuine pages)
1. `/free-cleanfeed-alternative/` — the missing third competitor comparison;
   honest where Cleanfeed wins (32-guest Pro, broadcast routing,
   host-collected files), dated, FAQ schema.
2. `/double-ender-recording/` — manual clap-sync method step-by-step +
   automated browser version, drift/sync notes, HowTo + FAQ schema.
3. `/guides/remote-podcast-troubleshooting/` — echo, wrong mic, guest can't
   join/hear, crackly call vs recording, missing track, levels; FAQ schema.

### Top how-to queries for the video lane (plain-search-query titles)
1. "how to record a podcast with remote guests for free" (screen-record:
   create room → send link → guest joins → record → download separate tracks)
2. "how to fix echo in a remote podcast recording" (headphones before/after)
3. "double ender recording explained" (clap sync demo vs automated)
4. "record a podcast online free no sign up" (full session, prove downloads)
5. "free Riverside alternative" / "free Cleanfeed alternative separate tracks"
6. "podcast guest instructions what to send your guest" (checklist walkthrough)

## On-page audit — findings and fixes
- **Titles/meta:** 6 titles were 72–81 chars and 9 descriptions 172–215 chars
  (truncation territory). All trimmed; every page now title ≤66, description
  ≤157, applied consistently across `<title>`, OG, Twitter and JSON-LD.
- **OG/Twitter:** `og:site_name` and `twitter:image:alt` were missing
  sitewide — added to all 16 pages (og:image 1200×630 + alt already present).
- **Canonical/H1/H2/alt:** already correct — one H1 per page, self-canonical
  on all 16, logo img has alt + dimensions; no other images.
- **Schema:** WebPage + BreadcrumbList everywhere; FAQPage on the 2 existing
  Q&A pages; new pages add FAQPage (all 3) and HowTo (double-ender). All
  JSON-LD parses.
- **Internal linking:** homepage guide grid gained the 3 new pages + the
  previously unlinked guest checklist (12 cards); every footer now links
  Record free + Troubleshooting; new pages cross-link comparisons/guides.
- **Sitemap/robots:** sitemap rebuilt exact — 16 URLs = 16 indexable pages on
  disk, lastmod 2026-12-11; robots.txt already correct (allow all + sitemap).
  404 already `noindex, follow` with studio recovery link.
- **Speed:** PeerJS + QRCode vendor scripts on the homepage now `defer`
  (document order preserved ahead of the module app); fonts already
  `display=swap` with preconnect; ad slots already CLS-reserved; subpages
  ship no app JS. CSS 23KB, OG 32KB.
- **Mobile:** existing 640px header wrap / nav scroll / grid collapse
  untouched; new pages use the same prose template; leader ad hidden ≤760px
  as before.

## Claims-honesty fixes (exact wording)
- Badge "100% in your browser · nothing uploaded" overstated it (a broker
  introduces browsers; the live call travels peer-to-peer). Now:
  **"Recordings stay on your device · never uploaded"** on every page.
- Footer "nothing is uploaded anywhere" → "recordings … are never uploaded
  to a server" + "no GuestMint server" (privacy page already disclosed
  broker/STUN/GA/ads; wording now matches it everywhere).
- Homepage stat "0 Uploads — recordings never pass through a server" →
  "0 Uploads of recordings to a server — there isn't one"; feature card
  "Nothing uploaded, ever" → "Recordings never uploaded".
- Session screen verified in code + markup: fixed screen, docked chat,
  markers, gate, controls; no ad slot inside `#screen-call`; room-full
  message states 6 people (host + 5 guests). Untouched this pass.

## Verification
- `npm test`: 172 passed, 0 failed.
- Local serve: `/`, all 3 new pages, sitemap, robots → 200.
- Internal-link sweep: 0 broken; sitemap == pages on disk (16/16);
  all JSON-LD parses; ads.js diff empty.
- Commit `ed7fc25` pushed to `main` (ls-remote verified); Cloudflare Pages
  auto-deployed; live-verified 200 + new titles/badge on `/`,
  `/free-cleanfeed-alternative/`, `/double-ender-recording/`,
  `/guides/remote-podcast-troubleshooting/`; live sitemap = 16 URLs.
- IndexNow: 16 URLs submitted, HTTP 200.

## Deferrals (parked, not blockers)
- Real cross-device WebRTC session (host + guests on separate devices) —
  owner-device-owed, unchanged. Headless boot-proof could not run in this
  environment (`playwright-core` not installed); session-screen code was
  not modified this pass.
- Cleanfeed Pro price deliberately unasserted (sources conflict $12–$36);
  re-check vendor page before ever quoting it.
- No GSC query data yet (websites-account login parked fleet-wide); this
  pass is keyword/competitor-evidence driven, to be re-aimed when GSC lands.
