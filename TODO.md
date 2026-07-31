]\\# Clean Voice — Premium Commercial Upgrade Plan

## Architecture Issues Found
- **Two separate editor apps**: `editor.html` + `app.js` AND `dashboard.html` (inline script) — duplicated functionality
- **Auth is localStorage-based**: Google Sign-In works partially but Supabase integration (`supabase-setup.sql`) is not connected
- **CSS split across `styles.css` and `app.css`** with overlapping variable definitions
- **Breath removal shown in UI but not implemented** in `editor-engine.js`
- **Waveform drawing in dashboard.html is simplified** compared to `app.js` version
- **`env.js` missing** (for Supabase environment variables)

## Phase 1: Architecture & Foundation
- [ ] Make `dashboard.html` the primary app entry point
- [ ] Redirect `editor.html` → `dashboard.html` (remove duplication)
- [ ] Unify CSS variable names across `styles.css` and `app.css`
- [ ] Fix auth flow: ensure Google Sign-In works without errors
- [ ] Fix the `_demoSetSubscriber` and usage tracking system

## Phase 2: Landing Page (index.html) Premium Improvements
- [ ] Fix hero motion animation to properly loop with varying waveforms
- [ ] Add animated statistics overlay (silences removed, breaths removed, etc.)
- [ ] Improve the demo section with proper region highlighting
- [ ] Fix the premium download modal to work with auth properly
- [ ] Add smooth scroll animations and micro-interactions
- [ ] Fix responsive issues on mobile

## Phase 3: Editor (dashboard.html) Professional Upgrades
- [ ] Fix waveform rendering — use canvas properly with devicePixelRatio
- [ ] Add proper playhead animation during playback
- [ ] Implement breath detection algorithm in `editor-engine.js`
- [ ] Add region detection animation (glow/highlight on detection)
- [ ] Fix zoom slider to actually affect waveform detail
- [ ] Add keyboard shortcuts (Space=play, Ctrl+Z=undo, etc.)
- [ ] Add proper timeline ruler with time markings
- [ ] Fix the bottom panel stats to update in real-time

## Phase 4: Functional Completeness
- [ ] Implement real breath removal processing
- [ ] Fix the download/export flow with usage limits
- [ ] Ensure all processing buttons work (silence, noise, voice)
- [ ] Fix the premium/upgrade modal flow
- [ ] Make the Quick Clean batch processing work
- [ ] Fix profile page to show actual user data

## Phase 5: Quality & Polish
- [ ] Fix all JavaScript errors on every page
- [ ] Fix responsive layout issues (mobile, tablet)
- [ ] Add loading states and progress indicators
- [ ] Add proper error handling for audio processing
- [ ] Test every button and feature
- [ ] Remove dead code and unused functions
- [ ] Improve code comments for maintainability

## Key Technical Decisions
- Centralize audio processing in `editor-engine.js` (already well-structured)
- Remove `editor.html` + `app.js` duplication — use `dashboard.html` as the single editor
- Keep auth as localStorage-based for now (Supabase integration is a future step)
- Use `requestAnimationFrame` for waveform updates during playback
- Use CSS custom properties for theming (already done well)
