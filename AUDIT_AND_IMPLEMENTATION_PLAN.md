# Clean Voice — Audit & Implementation Plan (Current State)

**Date:** 2026-08-03 — full rewrite of the stale 2025 audit (the previous version
described the old dashboard-era app and `/workspace` paths; it is superseded).
The 2025 version is preserved in git history.

**Scope:** every file in the repo read in full — all HTML/CSS/JS, docs,
SQL, and the Supabase edge function — plus targeted verification greps
(dsp.js symbols, auth.js constants, app.js export wiring, innerHTML usage,
dead-code references) and prior-session headless-Chrome smoke results.

---

## 1. Executive summary

The shipped product (root HTML/CSS/JS: `dsp.js`, `editor-engine.js`,
`audio-worker.js`, `auth.js`, `app.js`, `bulk-clean.js`, `hero-motion.js`,
`site-pages.js` + the root HTML pages and `app.css`/`studio.css`/`styles.css`)
is substantially healthier than the 2025 audit suggested:

- **Real DSP** with a Web Worker pipeline and synchronous `file://` fallback.
- **Honest feature representation** (WAV-only export, spectral gate described
  as spectral gate, not "AI denoiser", roadmap items not faked).
- **Good security seams**: `supabase-setup.sql` uses SECURITY DEFINER functions
  that derive `auth.uid()` internally, RLS, referral guards, and EXECUTE locked
  to `authenticated`; `dsp.js` ships an `esc()` XSS-escaping utility.
- **Demo-mode auth + usage limits** (free 6 cleanups/month, watch-ad +1,
  Pro/Studio unlimited) are fully functional client-side and wired into both
  the editor and bulk-clean export flows.

The main problems today are **dead/legacy weight, stale docs, a dead analytics
snippet, and UX/a11y polish gaps** — plus the fundamental honesty question of
shipping `DEMO_MODE=true` with a hardcoded Google Client ID as a "product".

---

## 2. Verified architecture (current)

| Layer | Files | Notes |
|---|---|---|
| DSP core | `dsp.js` (pure, no DOM) | Verified: `buildEditedBuffer` (xfadeMs), `normalizePeak`, `spectralNoiseReduction`, `encodeWav`, `STRENGTHS`, detection + mastering + `esc()`/`fmt()` |
| Worker pipeline | `audio-worker.js` | `importScripts('dsp.js')`, actions `clean`/`detect`/`noise`, posts 0–100 progress |
| Browser orchestration | `editor-engine.js` | `computeMonoPeaks`, `decodeFile`, `cleanAudioFile`, `analyzeFile`; sync fallback on `file://` |
| Editor logic | `app.js` (~1,791 lines) | Canvas editor, CV state (original/current/undo/redo), regions/markers/splitPoints, cvdb (IndexedDB), export gated by usage (lines 1134–1172, 1682–1685) |
| Batch | `bulk-clean.js` | Same pipeline per file, per-file usage gating, ZIP writer |
| Auth/usage | `auth.js` | `DEMO_MODE=true`, `GOOGLE_CLIENT_ID` hardcoded, `FREE_USES_PER_MONTH=6`, `AD_REWARD_USES=1`; `getUsage`/`incrementUsage`/`canUseFeature`/`watchAd`; Supabase off-ramp documented |
| Ads layer | `ads.js` | Provider pattern (demo/AdSense/AdMob); **not wired into shipped pages** (shipped flow = `auth.js watchAd`) |
| Human verification | `turnstile.js` | `TURNSTILE_SITE_KEY` empty → demo mode; **not rendered in any visible flow** |
| Marketing/hero | `index.html` + `hero-motion.js` | Real canvas waveform demo with honest stats |
| Projects | `site-pages.js` | Local metadata + editor round-trip via `editor.html?project=ID` |
| Legacy URLs | `dashboard.html`, `batch.html` | 13-line redirects (meta-refresh + `location.replace`) |
| Server seam | `supabase-setup.sql`, `supabase/functions/verify-turnstile/index.ts` | Verified good (see §4) |
| Legacy trees | `js/` (7 files), `css/design-system.css`, `music-detector/` | Not referenced by any shipped page (see §3.2) |

---

## 3. Findings by severity

### 3.1 High

1. **Demo-mode auth ships as the product.**
   `auth.js:37 DEMO_MODE = true`; `GOOGLE_CLIENT_ID` hardcoded (auth.js:30);
   `SUPABASE_URL`/`SUPABASE_ANON_KEY` never set. Every auth/usage check is
   client-side and trivially bypassable (edit localStorage / the JS). This is
   *by design* for demo mode, but a "premium, trustworthy" product cannot ship
   this without honest labeling. → Redesign must surface the plan honestly in
   the UI (plan badges, "demo mode" chip) and keep the Supabase/Stripe seams
   ready. Real credentials require the user's accounts.

2. **XSS surface in `innerHTML` rendering — must be verified escaping on every
   user-derived interpolation.** `app.js` uses `innerHTML` ~16× (regions
   line 891, markers 930, history 967, stats 872/879); `bulk-clean.js:13`
   builds the file list; `site-pages.js:59` renders project metadata. The
   project claims `esc()` everywhere (dsp.js:12 policy comment; README). The
   review gate must confirm **each** interpolation of user-controlled text
   (filenames, project names, region names) passes through `esc()`. A missed
   path = stored-file-name XSS.

3. **Legacy `js/core/auth.js` stores plaintext passwords in localStorage**
   (`cv_users_db`). It is dead code today (no page loads it), but it is a
   landmine: anyone enabling it later would silently ship a credential leak.
   → Archive or delete the `js/` tree.

4. **Hardcoded Google OAuth client ID is not domain-restricted.** It is
   usable from any page that embeds it. Acceptable for the public client ID
   only if the GCP console restricts authorized origins. → Document in
   README; restrict when real auth is enabled.

### 3.2 Medium

5. **`music-detector/` is broken and misleading.** ES6 modules import
   `tone`, `standard-node-audio-context`, `fft-js`, `web-audio-api` — none
   installed (no node_modules, no lockfile); `package.json` dependency names
   contain stray spaces (`" tone": "^14.7.1"`). Algorithm bugs:
   - `SpectralAnalyzer.analyzeSpectrum` builds an `OfflineAudioContext` graph
     but never calls `startRendering()`, so `getFloatFrequencyData` reads zeros.
   - `VoiceSeparator.identifyVocalCandidates` references `fftSize` out of scope.
   - `VoiceSeparator.createFilteredBuffer` accumulates filtered samples across
     channels without resetting (channel 1 adds into channel 0's output).
   - Mask index math in `createFilteredBuffer` mixes Hz and bin spaces.
   - `SpectralAnalyzer.calculateSpectralFlux` always returns 0 (no previousData).
   - `combineChannels` uses `channels.length` to bound a 2-element mix loop.
   - `music-detector.js` typo `analyzeMusicspectrum`.
   The "tests" (`test-*.js`) are browser-only skeletons that reference
   unimported globals and would throw if run. → Archive the whole directory
   (recommended) or delete. Real voice/music separation is a roadmap feature.

6. **Dead/legacy trees + broken ignore file.**
   - `js/` (main.js + 6 core files): a parallel modular prototype, superseded
     by root `dsp.js`/`editor-engine.js`/`auth.js`; grep confirms no page
     references it.
   - `css/design-system.css`: green (#4CAF50) Material variant; shipped pages
     use `app.css`/`studio.css`/`styles.css`; not referenced anywhere.
   - `.gitignore` line 1 is a stray ``` `` ``` markdown fence — an invalid
     ignore pattern that marks the file as sloppy (should be a clean comment).
   - `AUDIT_AND_IMPLEMENTATION_PLAN.md` (this file before this rewrite) was
     stale: it described the old dashboard's ~1700-line inline script (now a
     13-line redirect) and claimed `ads.js`/`turnstile.js`/`site-pages.js`
     were "referenced nowhere" — they are preserved by design per README.

7. **Two design systems coexist** (`styles.css` for marketing, `app.css` +
   `studio.css` for app). TODO.md acknowledges this; the redesign unifies on
   one token set (premium minimal).

8. **SIF/Insight snippet is dead analytics.** `window.si`/`window.siq`
   initializer exists in `index.html:8`, `faq.html:10`, `terms.html:10`,
   `pricing.html:10`, `privacy.html:10` — but there is no loader script and no
   event ever fires, so `window.siq` is pushed to and never read. → Remove
   everywhere, or wire a real provider.

9. **No committed automated test suite.** TODO.md claims extensive suites
   (editor 10/10, landing 12/12, bulk 16/16, projects 26/26, auth 32/32,
   ads 9/9, site integrity 195/195, DSP smoke 31, studio smoke headless-Chrome
   zero console errors) — but no `tests/` directory exists in the repo, so
   those claims are not reproducible from source. → Add a committed
   `tests/` harness during the redesign so "verified" is auditable.

10. **`turnstile.js` and `ads.js` are preserved but not wired into any shipped
    page** (turnstile demo mode renders nowhere; ads.js is smoke-tested only;
    the shipped rewarded-ad flow is `auth.js watchAd`). → Decide: wire into
    the paywall UX or archive; do not ship dead scripts with no reference.

### 3.3 Low / polish

11. `editor.html` contains **no** `<audio>` element (earlier suspicion was a
    false positive — only `index.html:224/262` demo players and
    `bulk-clean.js:17` blob previews use `<audio>`).
12. `profile.js`/`settings.js` are single-line minified DOM handlers — work,
    but inconsistent style vs. the rest of the codebase.
13. `dashboard.html`/`batch.html` use meta-refresh + `location.replace`
    (belt-and-braces) — fine for legacy URLs.
14. `hero-motion.js` is a ~30 KB rAF demo loop — confirm pause-on-tab-hidden
    (TODO claims it; verify).
15. A11y (from 2025 audit, still applicable): canvas waveform has no keyboard
    navigation; region colors are color-only indicators; modals lack focus
    traps; muted text contrast may fail WCAG AA; no skip-to-content link;
    some form labels not associated. → Address in redesign.
16. Filename sanitization on export should be verified (2025 audit flagged
    special chars breaking downloads).

---

## 4. What's genuinely good (keep, don't break)

- **dsp.js is real DSP** — verified symbols: `buildEditedBuffer` (crossfade,
  xfadeMs tunable), `normalizePeak`, `spectralNoiseReduction` (learned
  profile, amount/attack/release), `encodeWav`, `STRENGTHS`, `computeMonoPeaks`
  (editor-engine.js), silence/breath/noise detection, EQ/compressor/limiter.
  Pure functions shared main-thread/worker with sync fallback.
- **Honest product framing** — WAV-only export, "spectral gate, not AI
  denoiser", roadmap items marked rather than faked.
- **`supabase-setup.sql` is a model seam** — SECURITY DEFINER functions derive
  `auth.uid()` internally (caller can never set their own count/plan),
  RLS on both tables, self/double-referral rejected server-side, EXECUTE
  revoked from `anon`. `verify-turnstile` edge function validates the token
  server-side with the secret. This is production-grade scaffolding.
- **`esc()` XSS policy** (dsp.js:12) + README's security claims.
- **Studio layout** — clean three-column editor, DPR-capped canvas, bounded
  peak cache, undo/redo, keyboard shortcuts, worker progress.

---

## 5. Implementation plan (this phase: premium redesign)

Phase 0 — **Cleanup** (mechanical, low risk)
- Fix `.gitignore` (remove stray fence, tighten entries).
- Remove the dead SIF/Insight snippet from all 5 pages.
- Archive legacy trees (`js/`, `css/design-system.css`, `music-detector/`)
  to `archive/` (preserve history, keep the shipped repo clean) — or delete
  with explicit approval.
- Refresh README/TODO to match the final state.

Phase 1 — **Design-system unification** (premium minimal)
- One token set (`--cv-*`) shared by marketing + app pages; motion only on
  transform/opacity/clip-path/scale/translate (never layout properties).

Phase 2 — **Premium UI pass**
- index.html (hero, features, plans), editor.html (studio shell, empty
  states, panels), bulk-clean.html, pricing.html, auth/paywall modals —
  consistent nav, spacing, type scale, empty states, microcopy.

Phase 3 — **Demo + honesty**
- Keep the real canvas demo; add honest plan badges and a "demo mode" chip
  so free-limit → watch-ad → upgrade flow reads as intentional.

Phase 4 — **Free plan + rewarded-ad + Pro flows (polish what exists)**
- `auth.js` seams already present (`getUsage`, `canUseFeature`, `watchAd`,
  `subscribePro`, `grantExport`). Wire `ads.js` provider into `watchAd` when a
  real ad unit exists; keep demo provider otherwise. Ensure paywall modals
  are premium and honest.

Phase 5 — **Tests committed + verification**
- Add a committed Node `tests/` harness (DSP smoke, auth, site integrity);
  verify with tester/reviewer; run the app and check for console errors;
  website-verifier on the running site.

Phase 6 — **Ship**
- Git commit (repo root: `cleanvoice-final`, branch main) + push to
  `https://github.com/Mreshan1/clen-voice.git`.

## 6. Decisions requested

1. **music-detector/ + js/ + design-system.css**: archive or delete?
   Recommendation: archive (README's "kept so the work is not lost").
2. **Real monetization now or keep demo-mode?** Recommendation: keep
   demo-mode for this phase (requires the user's Supabase/Stripe/AdSense
   accounts), polish the seams, label honestly.
3. **Push confirmation**: final push targets `Mreshan1/clen-voice`
   (existing remote, branch main) — confirm before executing.
