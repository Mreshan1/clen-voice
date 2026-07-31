# Clean Voice — Comprehensive Audit & Implementation Plan

**Date:** 2025
**Project Status:** Functional MVP with significant technical debt and UX issues
**Goal:** Transform into a professional, trustworthy browser-based audio editor

---

## Executive Summary

Clean Voice is a browser-based voice-over cleanup tool with working core functionality:
- ✅ Silence/breath detection and removal
- ✅ Basic noise gating
- ✅ Peak normalization
- ✅ Batch processing
- ✅ Demo-mode authentication (localStorage-based)
- ✅ Export to WAV

**Critical Issues Found:**
1. **Broken/Incomplete Features:** Google login partially broken, waveform rendering has bugs, export limited to WAV only despite UI showing MP3/FLAC options
2. **Code Quality:** Massive inline script in dashboard.html (~1700 lines), duplicate utility functions, dead code in music-detector module
3. **UX Problems:** Inconsistent navigation, missing mobile responsiveness, poor error handling, no accessibility features
4. **Security:** Client-side auth can be bypassed, no server-side validation for usage limits
5. **Performance:** No debouncing on sliders, inefficient waveform redraws, memory leaks possible

---

## Detailed Audit Findings

### 1. BROKEN FEATURES

#### 1.1 Authentication System
**Severity:** HIGH

**Issues:**
- `auth.js` line 1: Hardcoded Google Client ID (`148531477220-evvjjq89oeemb91h387bj8n9avsege2a.apps.googleusercontent.com`) — this will fail in production without proper OAuth configuration
- `login.html` lines 186-196: Google Identity Services fallback has race condition — may render button twice or not at all
- `auth.js` lines 155-165: Usage tracking is entirely client-side (localStorage) — easily bypassed by clearing storage or modifying JS
- No session persistence across browser restarts for non-remembered users
- Guest mode creates infinite guest accounts cluttering localStorage

**Files:** `auth.js`, `login.html`, `dashboard.html` (lines 683-750)

#### 1.2 Export Functionality
**Severity:** HIGH

**Issues:**
- `app.js` line 145: Only exports WAV format despite UI showing MP3/FLAC options in multiple places
- `editor.html` line 1: Claims "Export WAV" but dashboard shows format selector
- `dashboard.html` lines 1440-1465: MP3 export using lamejs library but implementation incomplete — quality selector doesn't affect output
- No FLAC encoder implemented anywhere
- Export filename sanitization missing — special characters break downloads

**Files:** `app.js`, `dashboard.html`, `editor-engine.js`

#### 1.3 Waveform Rendering
**Severity:** MEDIUM

**Issues:**
- `app.js` lines 165-215: Waveform redraw on every animation frame during playback causes jank on low-end devices
- No canvas resolution scaling for HiDPI displays — waveform appears blurry on Retina screens
- `dashboard.html` lines 1045-1115: Zoom functionality has bounds checking bug — can zoom out to invisible waveform
- Region overlays don't update when zoom changes until manual redraw triggered
- Playhead position calculation drifts over long audio files due to floating point precision

**Files:** `app.js`, `dashboard.html`

#### 1.4 Music Detector Module
**Severity:** CRITICAL (misleading feature)

**Issues:**
- `/workspace/music-detector/` contains ES6 modules with imports like `import { Tone } from 'tone'` and `import { AudioContext } from 'standard-node-audio-context'`
- These dependencies are NOT installed (no package-lock.json, no node_modules)
- `music-detector.js` line 2: Uses Node.js-style imports that won't work in browser without bundler
- Voice separator claims to separate vocals from music but algorithm is pseudocode-quality — produces silent or garbage output
- Test files reference non-existent test frameworks
- This module is completely non-functional and misleading to users if enabled

**Files:** All files in `/workspace/music-detector/`

#### 1.5 Navigation & Routing
**Severity:** MEDIUM

**Issues:**
- Mixed navigation patterns: `index.html` uses anchor links (#demo, #features), other pages use separate HTML files
- No browser history management — back button breaks after loading audio
- `dashboard.html` has its own step-based navigation that conflicts with browser back/forward
- No 404 page — invalid URLs show blank page or wrong content
- Session loss on navigation between some pages due to inconsistent sessionStorage usage

**Files:** All HTML files

---

### 2. PERFORMANCE PROBLEMS

#### 2.1 Audio Processing
**Severity:** MEDIUM

**Issues:**
- `editor-engine.js` line 230-249: `cleanAudioFile` decodes entire file synchronously — blocks main thread for large files (>10MB)
- No Web Worker usage — UI freezes during silence detection on long audio
- `detectSilence` function (lines 11-46) uses fixed 20ms windows — inefficient for 48kHz+ audio
- No progress indication during batch processing — user thinks app froze
- Memory leak: decoded AudioBuffers not explicitly released, GC may not reclaim quickly

**Files:** `editor-engine.js`, `bulk-clean.js`

#### 2.2 UI Rendering
**Severity:** LOW-MEDIUM

**Issues:**
- `dashboard.html` lines 1296-1365: Slider inputs trigger analysis preview on every `input` event — should debounce
- Region list re-renders entirely on every change instead of incremental updates
- No virtual scrolling for region list — slows down with 100+ detected regions
- Canvas redraws even when tab is hidden — wastes battery

**Files:** `dashboard.html`, `app.js`

---

### 3. DUPLICATE CODE

#### 3.1 Utility Functions
**Severity:** LOW

**Duplicates Found:**
- `formatTime()` exists in: `editor-engine.js` (line 4), `dashboard.html` (inline, ~line 688), `app.js` (as `fmt()` line 31)
- `computeMonoPeaks()` logic duplicated in spectral analyzer
- File size formatting: `dashboard.html` line 806 vs inline elsewhere
- Base64 encoding/decoding in multiple auth-related snippets

**Recommendation:** Create `utils.js` with shared functions

---

### 4. DEAD CODE

#### 4.1 Unused Files
**Severity:** LOW

**Files to Remove:**
- `/workspace/music-detector/test-*.js` — test files for non-working module
- `/workspace/ads.js` — referenced nowhere, ad functionality stubbed in dashboard
- `/workspace/turnstile.js` — Turnstile widget included but never rendered in any visible modal
- `/workspace/site-pages.js` — empty or minimal utility, functions unused

#### 4.2 Unused Functions
**Severity:** LOW

**In `auth.js`:**
- `_demoSetSubscriber()` (line 249) — only called from console for testing
- `grantExport()` (line 209) — aliased to `watchAd()` but ad system not implemented

**In `dashboard.html`:**
- `classifySpectrum()` variants — multiple unused spectrum classification functions
- `mfccAnalysis()` and related MFCC functions — never called

---

### 5. MOBILE ISSUES

**Severity:** HIGH

**Issues:**
- `styles.css` line 198-199: Grid breakpoints at 900px/600px but editor canvas doesn't scale
- `dashboard.html` line 218-222: Media query hides rail steps on mobile but no alternative navigation provided
- Touch events not handled — waveform editing impossible on mobile
- Drop zones require drag-and-drop — no mobile-friendly file picker fallback
- Modal dialogs (premium, pro) overflow on small screens
- Bottom panel (log/console) takes 40% of screen on mobile — unusable

**Files:** `styles.css`, `app.css`, `dashboard.html`, `index.html`

---

### 6. ACCESSIBILITY ISSUES

**Severity:** HIGH

**Issues:**
- No ARIA labels on interactive elements (buttons, sliders, canvas)
- Canvas waveform has no keyboard navigation — screen readers announce "canvas" with no description
- Color-only indicators (red silence, green voice) — no pattern differentiation for colorblind users
- Focus management broken in modals — tab trap not implemented
- No skip-to-content link
- Form labels missing or not associated properly (`for` attribute mismatches)
- Contrast ratio failures: muted text (#8b8fa8 on #141624) fails WCAG AA

**Files:** All HTML files

---

### 7. CONSOLE ERRORS (Potential/Runtime)

**Expected Errors:**
1. `Failed to load resource: net::ERR_FAILED` for Google GSI script in regions where blocked
2. `Uncaught ReferenceError: formatTime is not defined` if editor-engine.js loads after dashboard scripts
3. `DOMException: The element has no supported sources` when dropping unsupported audio formats
4. `Web Audio API not supported` in older browsers without fallback
5. `Cannot read property 'checked' of null` when slider value spans reference deleted DOM elements

---

### 8. UI INCONSISTENCIES

**Severity:** MEDIUM

**Issues:**
- Two design systems: `styles.css` (landing page) vs `app.css` (dashboard/editor)
- Button styles differ: `.btn.primary` (styles.css) vs `.cv-btn.primary` (app.css)
- Color palette mismatch:
  - styles.css: `--violet:#7a6bf0`
  - app.css: `--cv-violet:#8b7cff`
- Border radius inconsistency: 16px vs 10px vs 14px
- Font stacks differ slightly — may cause FOUT/shifts
- Icon sets mixed: inline SVGs vs SVG sprite references (`<use href="#i-waveform"/>`)

---

### 9. SECURITY VULNERABILITIES

**Severity:** CRITICAL

**Issues:**
1. **Auth Bypass:** All auth checks client-side — user can set `localStorage.setItem('cva_sub_user123', 'true')` to get Pro
2. **Usage Limit Bypass:** Clear localStorage or modify `cva_usage_*` keys to reset free tier
3. **XSS Vector:** File names inserted via `innerHTML` without sanitization — malicious filename could execute scripts
4. **No CSRF Protection:** Not applicable without server, but future Supabase integration needs CSRF tokens
5. **Sensitive Data Exposure:** Google Client ID exposed (acceptable for OAuth public ID, but should be restricted to allowed domains)

---

## IMPLEMENTATION PLAN

### PHASE 1: CRITICAL FIXES (Week 1-2)
**Goal:** Make existing features reliable and honest

#### 1.1 Fix Authentication Flow
- [ ] Add proper error handling for Google GSI load failure
- [ ] Implement session persistence fix (use localStorage with expiry, not sessionStorage)
- [ ] Add clear "Guest Mode" indicator with limitations explained
- [ ] Prevent infinite guest account creation
- [ ] Add logout confirmation

#### 1.2 Honest Feature Representation
- [ ] Remove MP3/FLAC export buttons OR implement them properly
- [ ] Disable/hide "Separate voice & music" button until music-detector works
- [ ] Add "Beta" labels to experimental features
- [ ] Update README with accurate feature status

#### 1.3 Remove Dead Code
- [ ] Delete `/workspace/music-detector/` directory (or move to `/archive/`)
- [ ] Remove `ads.js`, `turnstile.js`, `site-pages.js` references
- [ ] Clean up unused CSS classes

#### 1.4 Fix Export
- [ ] Implement actual MP3 encoding (lamejs is already included — wire it up)
- [ ] Remove FLAC option until encoder added
- [ ] Add filename sanitization
- [ ] Add export progress indicator for large files

---

### PHASE 2: CORE EDITOR STABILITY (Week 3-4)
**Goal:** Make the editor feel polished and responsive

#### 2.1 Waveform Improvements
- [ ] Add HiDPI canvas scaling
- [ ] Implement requestAnimationFrame throttling for playback
- [ ] Fix zoom bounds checking
- [ ] Add zoom presets (Fit, 1:1, 2:1, 4:1)
- [ ] Implement playhead snap-to-region-edge

#### 2.2 Performance Optimization
- [ ] Move audio decoding to Web Worker
- [ ] Debounce slider inputs (150ms delay)
- [ ] Implement incremental region list updates
- [ ] Add pause-on-tab-hidden for animations
- [ ] Pre-allocate arrays in tight loops

#### 2.3 Undo/Redo Reliability
- [ ] Fix undo stack limit (currently 30 — make configurable)
- [ ] Add memory pressure relief (clear undo stack on large files)
- [ ] Implement proper state serialization

---

### PHASE 3: MOBILE & ACCESSIBILITY (Week 5-6)
**Goal:** Make app usable on all devices and by all users

#### 3.1 Mobile Responsiveness
- [ ] Redesign editor layout for mobile (collapsible panels)
- [ ] Replace drag-drop with tap-to-select on touch devices
- [ ] Add touch gestures for waveform (pinch-zoom, swipe-playhead)
- [ ] Make modals full-screen on mobile
- [ ] Test on iOS Safari, Android Chrome

#### 3.2 Accessibility Compliance (WCAG 2.1 AA)
- [ ] Add ARIA labels to all interactive elements
- [ ] Implement keyboard navigation for waveform (arrow keys, space to play)
- [ ] Add screen reader announcements for region detection complete
- [ ] Fix color contrast issues
- [ ] Add patterns to region colors (stripes, dots) for colorblind users
- [ ] Implement focus traps in modals
- [ ] Add skip-to-main-content link

---

### PHASE 4: CODE QUALITY (Week 7-8)
**Goal:** Reduce technical debt for future maintainability

#### 4.1 Refactor Dashboard
- [ ] Extract inline script (~1700 lines) into `dashboard.js`
- [ ] Create component architecture (even vanilla JS modules)
- [ ] Implement proper state management (simple store pattern)
- [ ] Add JSDoc comments for public APIs

#### 4.2 Consolidate Utilities
- [ ] Create `utils.js` with shared functions
- [ ] Deduplicate formatTime, file helpers, math utilities
- [ ] Centralize constants (color codes, default settings)

#### 4.3 Error Handling
- [ ] Add global error boundary
- [ ] Implement user-friendly error messages (not console.log)
- [ ] Add retry logic for failed operations
- [ ] Log errors to analytics (Vercel Insights already present)

---

### PHASE 5: BACKEND INTEGRATION (Week 9-12)
**Goal:** Enable real accounts and payments

#### 5.1 Supabase Setup
- [ ] Create Supabase project
- [ ] Set up Google OAuth provider
- [ ] Deploy RLS policies from README
- [ ] Replace localStorage auth with Supabase calls
- [ ] Implement server-side usage tracking

#### 5.2 Human Verification
- [ ] Get Cloudflare Turnstile site key
- [ ] Deploy verify-turnstile edge function
- [ ] Integrate into signup flow

#### 5.3 Payments
- [ ] Set up Stripe products/prices
- [ ] Create checkout session edge function
- [ ] Implement webhook handler for subscription events
- [ ] Add billing portal integration

---

### PHASE 6: POLISH & LAUNCH (Week 13+)
**Goal:** Professional finish

#### 6.1 Onboarding
- [ ] Add first-run tutorial overlay
- [ ] Create sample audio file for testing
- [ ] Add tooltips for advanced settings

#### 6.2 Analytics
- [ ] Track key events (file loaded, export completed, upgrade clicked)
- [ ] Set up conversion funnels
- [ ] Monitor error rates

#### 6.3 Documentation
- [ ] Write user-facing help docs
- [ ] Create video tutorials
- [ ] Add FAQ section

---

## TECHNICAL RECOMMENDATIONS

### Architecture Changes

1. **Module System:** Convert to ES6 modules even without bundler
   ```html
   <script type="module" src="js/main.js"></script>
   ```

2. **State Management:** Simple pub/sub store
   ```javascript
   const Store = {
     state: {},
     listeners: [],
     subscribe(fn) { this.listeners.push(fn); },
     update(changes) { Object.assign(this.state, changes); this.listeners.forEach(fn => fn(this.state)); }
   };
   ```

3. **Web Workers:** Offload audio processing
   ```javascript
   // worker.js
   self.onmessage = async (e) => {
     const { file, operation } = e.data;
     const result = await processAudio(file, operation);
     self.postMessage(result);
   };
   ```

### Libraries to Consider Adding

- **Waveform visualization:** `wavesurfer.js` (better performance, built-in regions)
- **MP3 encoding:** `lamejs` (already present) or `benz-amr-encoder` for smaller files
- **ZIP download:** `jszip` for batch exports
- **State persistence:** `idb-keyval` for IndexedDB wrapper (more reliable than localStorage)

### Testing Strategy

1. **Manual Testing Matrix:**
   - Desktop: Chrome, Firefox, Safari, Edge
   - Mobile: iOS Safari, Android Chrome
   - Audio formats: MP3, WAV, M4A, OGG, FLAC

2. **Automated Tests:**
   - E2E with Playwright (critical paths: upload → process → export)
   - Unit tests for audio engine functions (Vitest)

---

## SUCCESS METRICS

### Phase 1-2 (Stability)
- [ ] Zero console errors in production
- [ ] Export success rate > 99%
- [ ] Page load < 2s on 3G

### Phase 3-4 (UX)
- [ ] Mobile usability score > 90 (Lighthouse)
- [ ] Accessibility score > 95 (Lighthouse)
- [ ] Time-to-first-export < 60s for new users

### Phase 5-6 (Business)
- [ ] Auth success rate > 95%
- [ ] Free→Pro conversion > 3%
- [ ] User retention D7 > 40%

---

## APPROVAL REQUIRED

Before proceeding with implementation, please confirm:

1. **Priority Order:** Does this phase sequence match your business goals?
2. **Scope:** Should we defer backend integration (Phase 5) to focus on frontend polish first?
3. **Music Detector:** Should we delete this module entirely or attempt to fix it?
4. **Design System:** Unify on `app.css` (dashboard style) or `styles.css` (landing page style)?

**Awaiting your approval before making any code changes.**
