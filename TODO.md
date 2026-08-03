# Clean Voice — Status & Roadmap

## Current state (verified)

Everything listed below works in the browser, no build step or backend.

- **Audio engine** (`dsp.js`): silence detection, adaptive breath detection,
  noise gate, **spectral noise reduction (learned noise profile, amount/
  attack/release)**, voice EQ + tone stack, compressor/limiter, peak
  normalization, volume/fades, crossfaded cutting, WAV encode. Shared by main
  thread + Web Worker with a sync fallback.
- **Studio editor** (`editor.html` + `app.js` + `studio.css`): three-column
  studio layout (tool panels / waveform / inspector), bottom panels
  (Detection / Regions / Markers / History / Statistics / Log), load audio,
  detect/remove silence and breaths, reduce noise, mastering, select/cut/
  split/markers, undo/redo, zoom, playhead, keyboard shortcuts, WAV-only
  export gated by auth + usage limits.
- **Landing demo** (`index.html`): real waveform with colored regions,
  animated cleanup, honest stats, before/after playback.
- **Bulk clean** (`bulk-clean.html` + `bulk-clean.js`): per-file DSP pipeline,
  unified usage gating (per-file limit enforcement), previews, dependency-free
  ZIP download. `batch.html` redirects here.
- **Projects** (`projects.html` + `site-pages.js`): local metadata
  (name/notes/settings/timestamps), save-back from the editor,
  rename/delete/export/import, opened via `editor.html?project=ID`.
- **Auth** (`auth.js`): demo-mode Google sign-in, free plan (6 cleanups/month),
  watch-ad (+1), Pro/Studio unlimited, referral codes, JWT claim validation.
  `DEMO_MODE` flips off when Supabase credentials are added. Also exposes
  `subscribePro()` / `cancelPro()` / `isPro()` / `grantExport()` as payment
  seams.
- **Security**: XSS escaping on all user-generated text, RLS + SECURITY
  DEFINER usage/referral functions in `supabase-setup.sql`.

## Verified test suites (Node, in `tests/` style scripts)

- Editor operations: 10/10 (silence cut, breath detect+cut, noise gate,
  mastering, WAV encode, peak buckets, split-point cut, full pipeline)
- Landing demo flow: 12/12
- Bulk clean e2e: 16/16 (real DSP clean, per-file limit gating, login gate,
  pro unlimited, ZIP validity) + ZIP structure: 13/13
- Projects round-trip (list page ↔ editor): 26/26
- Auth: 32/32 (incl. `subscribePro`/`cancelPro`/`isPro`/`grantExport`)
- Worker pipeline sim: passing
- `ads.js` rewarded-ad provider layer: 9/9
- Site integrity (links/assets/script parse/id coverage): 195/195
- DSP smoke (this session): 31 checks — silence detection, spectral reduction
  preserves speech / cuts hiss, mastering peaks ~0.95, trim/encode byte-exact,
  `estimateNoiseProfile` → 1024-bin magnitude profile, `null` on silence
- Studio editor smoke (this session): headless-Chrome boot with zero console
  errors; 51 wired IDs all exist in `editor.html`; 100% CSS class coverage
  (86 HTML classes + dynamic inspector classes); geometry check confirms a
  clean three-column layout with no overlap/overflow

## Merged from origin/main (PRs #3/#4)

A parallel branch added `ads.js`, `js/core/*`, `js/main.js`,
`css/design-system.css`, `music-detector/*`, `AUDIT_AND_IMPLEMENTATION_PLAN.md`
and `.gitignore`. Those files are preserved in the repo but are NOT wired into
the shipped pages (their dashboard rewrite targeted the old engine API and
added MP3 export, which contradicts the WAV-only decision; it also duplicated
`editor.html`). The useful additive bits were ported: `buildEditedBuffer`'s
crossfade is now tunable (`xfadeMs`, default 35ms) and `auth.js` gained the
subscription seams above. `music-detector`'s tests are browser-only skeletons
that don't run in Node; treat the module as exploratory.

## Known gaps / roadmap

- **Export formats**: WAV only. MP3/FLAC and spectral repair are intentionally
  not faked; marked as roadmap in the UI.
- **Filler-word removal** ("um"/"uh"): needs real transcription.
- **Noise reduction** is spectral subtraction/gating (learned profile), not a
  machine-learning denoiser.
- **Loudness** is peak normalization, not EBU R128/LUFS.
- **Real monetization**: Supabase auth, Stripe, AdSense, Turnstile are
  structured but require accounts/keys to activate (see README).
- **`styles.css` vs `app.css`**: two design systems coexist — marketing pages
  use `styles.css`, app pages use `app.css`. Unifying into one stylesheet is a
  cleanup opportunity but is not currently blocking.
- **`profile.js` / `settings.js`**: verify they stay in sync with `auth.js`
  after the usage-API unification (covered by the auth test suite).

## Conventions

- Keep separate pages, vanilla JS, no framework, no build step.
- Test after every feature (Node suites above); commit small meaningful
  changes; verify the push before declaring done.
