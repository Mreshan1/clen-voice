# Clean Voice

A browser-only voice-over cleanup tool. Silence and breath removal, noise
reduction, mastering, a multi-track-style editor, batch processing with ZIP
download, and local project metadata — all in vanilla HTML/CSS/JS with the Web
Audio API. No build step, no framework, no backend required.

## Quick start

Open `index.html` in a browser, or serve the folder with any static file
server (`npx serve .`, `python -m http.server`, Vercel, etc.). Everything runs
on the device; audio files are never uploaded.

## Pages

| Page | What it does |
| --- | --- |
| `index.html` | Landing page with a live try-it demo (waveform + colored silence/breath/noise regions, animated cleanup, honest stats) |
| `editor.html` | The studio editor: menubar + toolbar + tool panels + waveform canvas + inspector + bottom panels + status bar. Load audio, detect/remove silence and breaths, reduce noise (spectral, learned profile), mastering (EQ, voice character, compressor/limiter, normalize), select/cut/split/markers, undo/redo, zoom, playback, export WAV |
| `bulk-clean.html` | Batch clean many files with the same DSP pipeline; per-file results, "Download all" or "Download ZIP" (self-contained ZIP writer, no dependencies) |
| `projects.html` | Local project metadata: save/open/rename/export/import, linked to the editor via `editor.html?project=ID` |
| `pricing.html` | Free / Pro / Studio plans |
| `profile.html`, `settings.html`, `billing.html` | Account and settings pages |
| `login.html` | Sign in (demo-mode auth) |
| `faq.html`, `privacy.html`, `terms.html` | Static pages |
| `dashboard.html`, `batch.html` | Legacy URLs that redirect to `editor.html` / `bulk-clean.html` |

## What actually works, with zero setup

- **Real DSP** (`dsp.js`): silence detection, adaptive breath detection,
  noise gating, **spectral noise reduction with a learned noise profile**,
  voice EQ + tone stack (warmth/presence/brightness), compressor/limiter,
  peak normalization, volume/fades, crossfaded region cutting, WAV encoding.
  Pure functions, shared by the main thread and a Web Worker
  (`audio-worker.js`) with a synchronous fallback when workers are blocked
  (e.g. `file://`).
- **Studio editor** (`editor.html` + `app.js` + `studio.css`): a professional
  three-column studio layout (tools / waveform / inspector) with bottom
  panels and status bar; full waveform editing with cached peaks (bounded
  memory, DPR-capped canvas), undo/redo, keyboard shortcuts, and honest
  WAV-only export.
- **Batch clean** (`bulk-clean.js`): the same pipeline per file, gated by the
  unified usage limits, with per-file previews and a dependency-free ZIP
  download.
- **Demo-mode auth** (`auth.js`): simulates Google sign-in and tracks the free
  plan (6 cleanups/month), watch-an-ad (+1), Pro (unlimited), and Studio
  plans in `localStorage`. `DEMO_MODE` is on until real credentials are added,
  so the whole free-limit → paywall flow can be tested today.
- **Projects** (`site-pages.js` + editor integration): local metadata with
  settings snapshots that round-trip between the projects page and the editor.

## Honest notes on the audio features

- **"Voice character"** (warmth/presence/brightness) is a tone-stack EQ curve,
  and **"Normalize"** is peak normalization — not broadcast-style LUFS loudness
  matching.
- **"Reduce noise"** is a genuine spectral gate: it learns a noise profile
  (from your selection, or the quietest parts of the file) and attenuates
  those frequencies with adjustable amount/attack/release. It is spectral
  subtraction/gating, not an AI denoiser.
- Breath removal detects and cuts audible breaths; filler-word removal
  ("um"/"uh") is not automatic (needs real transcription) — the manual cut
  tool is the practical stand-in.
- Export is **WAV only**. MP3/FLAC export and spectral repair are marked as
  roadmap items rather than faked.

## Going from demo-mode to a real product

All of these are genuinely stubbed: they need accounts and services you create
yourself. The code is structured so each can be swapped in without rewriting
the app.

1. **Real auth + server-tracked usage (Supabase)** — `supabase-setup.sql`
   creates `profiles` and `usage` tables with row-level security, a
   SECURITY DEFINER `increment_usage()` that derives `auth.uid()` internally
   (users can never set their own count), and a self-referral/single-use
   guarded referral system. Fill `SUPABASE_URL` / `SUPABASE_ANON_KEY` in
   `auth.js`; `DEMO_MODE` turns off automatically.
2. **Human verification (Cloudflare Turnstile)** — `turnstile.js` holds the
   public site key; keep the secret server-side (`supabase/functions/verify-turnstile`).
3. **Payments (Stripe)** — `pricing.html` documents the `subscribe()` flow
   (Checkout Session + webhook flipping `is_subscriber`).
4. **Rewarded ads** — AdSense H5 rewarded units; grant bonus usage only from
   the ad's "reward earned" callback, routed through a server function.

## File map

```
index.html                landing + live demo
editor.html, app.js, studio.css  studio UI + logic (three-column studio layout)
bulk-clean.html/js        batch cleaning + ZIP download
projects.html, site-pages.js  local project metadata
login.html, auth.js       demo-mode auth + usage limits (Supabase off-ramp)
pricing.html              plans + Stripe TODOs
dsp.js                    pure DSP (detection, cutting, mastering, WAV encode)
editor-engine.js          decode/worker orchestration + high-level clean API
audio-worker.js           Web Worker pipeline with progress
turnstile.js              human-verification widget (demo fallback)
app.css                   app design system (editor, bulk, projects, ...)
styles.css                marketing pages design system
supabase-setup.sql        RLS + usage/referral functions
supabase/functions/verify-turnstile/  server-side Turnstile check
```

## Modules merged from the repo's parallel branch (preserved, not wired in)

These files came in via a merge of `origin/main` (PRs #3/#4) and are kept so
the work is not lost, but they are **not part of the shipped pages**: the
product pages use the files above.

- `ads.js` — modular rewarded-ad provider layer (demo/AdSense/AdMob). The
  shipped rewarded-ad flow lives in `auth.js` (`watchAd`); `ads.js` is a
  ready-to-wire alternative and is smoke-tested in the suite.
- `js/core/*`, `js/main.js` — a parallel modular prototype (audio processor,
  waveform renderer, editor engine, auth, config, utils). Superseded by the
  root `dsp.js`/`editor-engine.js`/`auth.js` and not referenced by any page.
- `css/design-system.css` — design-system variant; the shipped pages use
  `app.css`/`styles.css`.
- `music-detector/*` — experimental pitch/spectral/voice-separation module
  with its own `package.json`. Its "tests" are browser-only skeletons that do
  not run in Node; treat as exploratory, not production.
- `AUDIT_AND_IMPLEMENTATION_PLAN.md` — audit + roadmap written on the branch;
  kept as reference.
- `.gitignore` — standard ignores (kept).
