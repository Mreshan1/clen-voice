/* ============================================================
   Clean Voice — Hero Motion v2
   Upgrade of the original landing animation, SAME identity:
   dark studio card, waveform canvas, green voice / red silence /
   orange breath / blue noise / purple enhanced, scan + process
   story, stats overlay, professional audio-editor feel.

   Adds:
   - Procedural speech-like waveform (syllables, pauses, breaths,
     noise floor, transients; no repeating pattern).
   - Real processing story: raw → scan/reveal → analyze →
     process (silence/breaths/noise removed, bars snap) →
     clean result with counting stats → crossfaded reset.
   - Interactivity: click/drag to scrub, hover inspection with
     "Silence/Breath/Noise detected" tooltips, subtle parallax.
   - Micro-interactions: ruler ticks react to playhead, regions
     pulse during analysis, counting stats, animated logo.
   - Performance: rAF + IntersectionObserver + ResizeObserver,
     DPR cap + auto perf tiers, precomputed data, cached glow
     sprites, zero per-frame allocations, pause offscreen.
   ============================================================ */
(function () {
  'use strict';

  var canvas = document.getElementById('heroMotion');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var wrap = canvas.parentElement;
  if (!wrap) return;

  /* ---------- constants ---------- */
  var TAU = Math.PI * 2;
  var N = 200;            // time buckets
  var CYCLE = 9600;       // ms per story cycle
  var DUR = 8;            // seconds shown on the ruler
  var RULER = 18;         // px of top ruler strip
  var MAXP = 24;          // particle pool cap

  var REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var COARSE = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  var hasRO = typeof ResizeObserver !== 'undefined';

  var COLORS = { green: '#28c98f', red: '#ff6b78', orange: '#ffad63', blue: '#58a6ff', purple: '#7a6bf0' };

  /* Story phase boundaries (normalized scene time) */
  var P = {
    fade: 0.04,
    scan: 0.20,
    analyze: 0.34,
    process: 0.68,
    result: 0.88,
    hold: 0.96,
    reset: 1.0
  };

  /* ---------- waveform data (precomputed per sample) ---------- */
  var samples = new Float32Array(N);
  var types = new Uint8Array(N);       // 0 voice, 1 silence, 2 breath, 3 noise, 4 click/transient
  var isSil = new Uint8Array(N);
  var silenceRegions = [];
  var breathRegions = [];
  var noiseRegions = [];
  var storyStats = { savings: 0, cuts: 0, silence: 0, breath: 0, noise: 0 };
  var exampleNo = 1;

  /* ---------- geometry / perf ---------- */
  var W = 0, H = 0, dpr = 1, mid = 0, bw = 2;
  var tier = 0, tierMin = 0;
  var pxX = 0, pxY = 0, pxTX = 0, pxTY = 0;   // parallax current / target
  var ft = [];                               // frame-time ring for perf tiers
  var ftI = 0;

  /* ---------- interaction ---------- */
  var hoverX = -1, hoverI = -1;
  var dragging = false, busy = false, paused = false, pausedAt = 0;
  var visible = true;

  /* ---------- DOM overlay ---------- */
  var toolbar, btnPause, btnReplay, tbarEx, tooltip, hint, addrEl, badgeEl, hintTimer;

  /* ---------- glow sprites (cached radial gradients) ---------- */
  var glow = {};

  /* ---------- reusable render state (zero per-frame allocs) ---------- */
  var out = [];
  for (var oi = 0; oi < N; oi++) {
    out.push({ x: 0, amp: 0, type: 0, color: '#28c98f', alpha: 1, barIdx: 0 });
  }
  var st = {
    sweep: 0, an: 0, cut: 0, fill: 0, statsT: 0, collapse: 0, smooth: 0,
    brFade: 0, noFade: 0, silHi: 0, brHi: 0, noHi: 0,
    savingsCur: 0, cutsCur: 0, silCur: 0, brCur: 0, noCur: 0,
    phase: 'raw', label: '', reveal: 0, playX: 0
  };

  /* green → purple LUT for the clean fade */
  var GLUT = [];
  (function () {
    var G = { r: 0x28, g: 0xc9, b: 0x8f }, P2 = { r: 0x7a, g: 0x6b, b: 0xf0 };
    for (var k = 0; k <= 20; k++) {
      var t = k / 20;
      GLUT.push('rgb(' + Math.round(G.r + (P2.r - G.r) * t) + ',' +
        Math.round(G.g + (P2.g - G.g) * t) + ',' +
        Math.round(G.b + (P2.b - G.b) * t) + ')');
    }
  })();

  /* ---------- small utils ---------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeOutCubic(t) { var u = 1 - t; return 1 - u * u * u; }
  function easeOutQuart(t) { var u = 1 - t; return 1 - u * u * u * u; }
  function el(tag, cls) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }
  function fmtTime(sec) {
    sec = Math.max(0, sec);
    var ms = Math.floor(sec * 1000);
    var m = Math.floor(ms / 60000) % 60;
    var s = Math.floor(ms / 1000) % 60;
    var mil = ms % 1000;
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    function p3(n) { return (n < 100 ? '0' : '') + (n < 10 ? '0' : '') + n; }
    return p2(m) + ':' + p2(s) + '.' + p3(mil);
  }
  function rrect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ---------- seeded RNG (one-time per sample) ---------- */
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ---------- procedural speech-like waveform ---------- */
  function generateSample() {
    var seed = (Date.now() & 0xffffffff) ^ (Math.random() * 0xffffffff | 0);
    var rnd = mulberry32(seed);
    var i, k;

    // Default: quiet noise floor, typed as silence.
    for (i = 0; i < N; i++) { samples[i] = 0.008 + rnd() * 0.02; types[i] = 1; isSil[i] = 1; }

    // Phrases of syllables with pauses between them.
    var cursor = 2 + Math.floor(rnd() * 8);
    var guard = 0;
    while (cursor < N - 4 && guard++ < 40) {
      var phraseLen = 8 + Math.floor(rnd() * 16);
      var phraseEnd = Math.min(cursor + phraseLen, N - 3);
      var j = cursor;

      // Syllables inside the phrase.
      while (j < phraseEnd) {
        var syl = 1 + Math.floor(rnd() * 2);
        var end = Math.min(j + syl, phraseEnd);
        var peak = 0.55 + rnd() * 0.45;
        for (k = j; k < end; k++) {
          var a = (k - j + 0.5) / (end - j);
          var env = Math.sin(Math.PI * Math.min(1, a * 1.35));            // attack-decay envelope
          var wob = 0.85 + 0.3 * Math.sin(k * 2.7 + seed % 13);           // pitch-ish wobble
          samples[k] = Math.max(0.06, peak * env * wob * (0.75 + rnd() * 0.5));
          types[k] = 0; isSil[k] = 0;
          // transients (clicks/pops) on some syllable onsets
          if (k === j && rnd() < 0.28) { types[k] = 4; }
        }
        j = end;
        // short intra-phrase pause
        if (rnd() < 0.45) {
          var gap = 1 + Math.floor(rnd() * 2);
          for (k = 0; k < gap && j + k < N; k++) {
            var gi = j + k;
            samples[gi] = 0.008 + rnd() * 0.02; types[gi] = 1; isSil[gi] = 1;
          }
          j += gap;
        }
      }

      // Breath at phrase end (slow low-amplitude rise + fall).
      if (rnd() < 0.8 && j + 2 < N) {
        for (k = j; k < j + 2 && k < N; k++) {
          var ba = (k - j + 0.5) / 2;
          samples[k] = 0.10 + 0.16 * Math.sin(Math.PI * ba) * (0.6 + rnd() * 0.4);
          types[k] = 2; isSil[k] = 0;
        }
        j += 2;
      }

      cursor = j + 2 + Math.floor(rnd() * 4);
    }

    // Scatter a few noise bursts into non-voice buckets.
    var bursts = 3 + Math.floor(rnd() * 4);
    for (i = 0; i < bursts; i++) {
      var bi = Math.floor(rnd() * N);
      if (types[bi] === 0 || types[bi] === 4) continue;
      for (k = bi; k < Math.min(bi + 2, N); k++) {
        samples[k] = 0.10 + rnd() * 0.22; types[k] = 3; isSil[k] = 0;
      }
    }

    buildRegions();
    computeStats();
  }

  function buildRegions() {
    silenceRegions = []; breathRegions = []; noiseRegions = [];
    function collect(arr, pred) {
      var run = false, s = 0;
      for (var i = 0; i < N; i++) {
        if (pred(i) && !run) { run = true; s = i; }
        else if (!pred(i) && run) { arr.push([s, i]); run = false; }
      }
      if (run) arr.push([s, N]);
    }
    collect(silenceRegions, function (i) { return isSil[i] && types[i] === 1; });
    collect(breathRegions, function (i) { return types[i] === 2; });
    collect(noiseRegions, function (i) { return types[i] === 3; });
  }

  function computeStats() {
    var sil = 0, br = 0, no = 0;
    for (var i = 0; i < N; i++) {
      if (types[i] === 1) sil++;
      else if (types[i] === 2) br++;
      else if (types[i] === 3) no++;
    }
    storyStats.silence = silenceRegions.length;
    storyStats.breath = breathRegions.length;
    storyStats.noise = noiseRegions.length;
    storyStats.cuts = Math.max(3, storyStats.silence + storyStats.breath + storyStats.noise);
    storyStats.savings = Math.max(8, Math.min(62, Math.round(((sil + br + no) / N) * 100)));
  }

  /* ---------- glow sprites (pre-rendered radial gradients) ---------- */
  function makeGlows() {
    var size = Math.max(32, Math.round(W / 24));
    ['red', 'orange', 'blue'].forEach(function (name) {
      var s = el('canvas');
      s.width = s.height = size;
      var g = s.getContext('2d');
      var c = COLORS[name];
      var grad = g.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
      grad.addColorStop(0, c + '26'); // ~15% alpha
      grad.addColorStop(1, c + '00');
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
      glow[name] = { c: s, s: size };
    });
  }

  /* ---------- DOM overlay UI ---------- */
  function buildUI() {
    toolbar = el('div', 'hero-tbar');

    btnPause = el('button', 'htb-btn');
    btnPause.type = 'button';
    btnPause.innerHTML = PAUSE_SVG;
    btnPause.setAttribute('aria-label', 'Pause animation');
    btnPause.onclick = function (e) { e.stopPropagation(); togglePause(); };

    btnReplay = el('button', 'htb-btn');
    btnReplay.type = 'button';
    btnReplay.innerHTML = REPLAY_SVG;
    btnReplay.setAttribute('aria-label', 'Replay sample');
    btnReplay.onclick = function (e) { e.stopPropagation(); replay(); };

    tbarEx = el('span', 'htb-ex');
    tbarEx.textContent = 'EXAMPLE 01';

    toolbar.appendChild(btnPause);
    toolbar.appendChild(btnReplay);
    toolbar.appendChild(tbarEx);

    badgeEl = el('div', 'hero-badge hm-badge');
    badgeEl.innerHTML = '<span class="dot"></span> Live processing on this device';

    tooltip = el('div', 'hero-tip');

    hint = el('div', 'hero-hint');
    hint.textContent = 'Click or drag to scrub · Hover to inspect';

    addrEl = el('div', 'hm-addr');

    wrap.appendChild(toolbar);
    wrap.appendChild(badgeEl);
    wrap.appendChild(tooltip);
    wrap.appendChild(hint);
    wrap.appendChild(addrEl);

    if (REDUCED) {
      hint.style.display = 'none';
      toolbar.style.display = 'none';
    } else {
      hintTimer = setTimeout(function () { hint.classList.add('show'); }, 1400);
      setTimeout(function () { hint.classList.remove('show'); }, 7000);
    }

    // animated logo micro-interaction
    var logo = document.querySelector('.nav-brand img');
    if (logo && !REDUCED) logo.classList.add('logo-wave');

    setExampleLabel();
  }

  function setExampleLabel() {
    if (tbarEx) tbarEx.textContent = 'EXAMPLE ' + String(exampleNo).padStart(2, '0');
  }

  var PAUSE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
  var REPLAY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>';
  var PLAY_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4l14 8-14 8z"/></svg>';

  /* ---------- size / perf ---------- */
  function applySize() {
    var rect = wrap.getBoundingClientRect();
    var ch = canvas.clientHeight || (rect.height - 36);
    W = Math.round(rect.width);
    H = Math.round(ch);
    if (!W || !H) return;
    tierMin = COARSE ? 1 : 0;
    dpr = tier === 2 ? 1 : (tier === 1 ? 1.5 : Math.min(window.devicePixelRatio || 1, 2));
    if (W * H * dpr * dpr > 2400000) dpr = Math.min(dpr, 1.5);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mid = H / 2;
    bw = Math.max(W / N - 1, 1.2);
    makeGlows();
  }

  var resizeTimer = null;
  function onResizeDebounce() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { applySize(); }, 120);
  }

  function perfNote(dt) {
    ft[ftI] = dt;
    ftI = (ftI + 1) % 60;
    if (ftI !== 0 || ft.length < 60) return;
    var s = 0;
    for (var i = 0; i < 60; i++) s += ft[i];
    var avg = s / 60;
    if (avg > 30 && tier < 2) { tier++; applySize(); ft.length = 0; }
    else if (avg < 12 && tier > tierMin) { tier--; applySize(); ft.length = 0; }
  }

  /* ---------- state per frame ---------- */
  function computeState(T, now) {
    T = clamp(T, 0, 1);
    st.sweep = clamp(T / P.scan, 0, 1);
    st.an = clamp((T - P.scan) / (P.analyze - P.scan), 0, 1);
    st.cut = clamp((T - P.analyze) / (P.process - P.analyze), 0, 1);
    st.fill = clamp((T - P.process) / (P.result - P.process), 0, 1);
    st.statsT = clamp((T - P.result * 0.8) / (P.result - P.process), 0, 1);
    st.collapse = clamp((T - P.hold) / (P.reset - P.hold), 0, 1);
    st.smooth = easeOutCubic(clamp(T / P.fade, 0, 1));
    st.reveal = T < P.scan ? st.sweep : 1;
    st.brFade = clamp((st.cut - 0.22) / 0.23, 0, 1);
    st.noFade = clamp((st.cut - 0.45) / 0.23, 0, 1);
    st.silHi = clamp(st.an / 0.34, 0, 1);
    st.brHi = clamp((st.an - 0.33) / 0.34, 0, 1);
    st.noHi = clamp((st.an - 0.66) / 0.34, 0, 1);

    // counting stats (frame-rate independent lerp toward targets)
    var k = 1 - Math.pow(0.001, 1 / 60);
    st.savingsCur += (storyStats.savings - st.savingsCur) * k;
    st.cutsCur += (storyStats.cuts - st.cutsCur) * k;
    st.silCur += (storyStats.silence - st.silCur) * k;
    st.brCur += (storyStats.breath - st.brCur) * k;
    st.noCur += (storyStats.noise - st.noCur) * k;

    st.playX = st.reveal * W;

    var phase = T < P.fade ? 'fade' :
      T < P.scan ? 'scan' :
      T < P.analyze ? 'analyze' :
      T < P.process ? 'process' :
      T < P.result ? 'result' :
      T < P.hold ? 'hold' : 'reset';
    if (phase !== st.phase) {
      st.phase = phase;
      if (canvas && canvas.dataset) canvas.dataset.state = phase;
    }
    st.label = phaseLabel(T);
  }

  function phaseLabel(T) {
    if (T < P.fade) return 'Loading sample…';
    if (T < P.scan) return 'Analyzing waveform…';
    if (st.an < 0.34) return 'Detecting silence…';
    if (st.an < 0.67) return 'Finding breaths…';
    if (T < P.analyze) return 'Locating noise…';
    if (st.cut < 0.22) return 'Removing silence…';
    if (st.cut < 0.45) return 'Clearing breaths…';
    if (st.cut < 0.68) return 'Reducing noise…';
    if (T < P.result) return 'Normalizing…';
    if (T < P.hold) return 'Clean audio ready';
    return 'Crossfading…';
  }

  /* ---------- drawing ---------- */
  function draw(T, now) {
    T = clamp(T, 0, 1);
    ctx.clearRect(0, 0, W, H);

    // smooth parallax toward pointer target
    pxX += (pxTX - pxX) * 0.08;
    pxY += (pxTY - pxY) * 0.08;

    ctx.save();
    ctx.translate(pxX * 14, pxY * 8);
    drawGrid(T);
    drawRuler(T);
    drawBars(T, now);
    drawPlayhead(T);
    drawParticles(T);
    ctx.restore();

    drawStats(T);
    drawHUD(T);
    drawResetOverlay(T);
  }

  function drawGrid() {
    ctx.fillStyle = 'rgba(255,255,255,0.03)';
    for (var x = 0; x < W; x += 35) ctx.fillRect(x, RULER, 0.5, H - RULER);
  }

  function drawRuler(T) {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.font = '8px ui-monospace,monospace';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    var step = Math.max(1, Math.round(60 / (W / N)));
    for (var i = step; i < N; i += step) {
      var x = (i / N) * W;
      if (x > st.playX + 10) break;
      var dist = Math.abs(x - st.playX);
      var boost = dist < 30 ? (1 - dist / 30) * 0.9 : 0;
      ctx.fillStyle = 'rgba(255,255,255,' + (0.08 + boost) + ')';
      ctx.fillRect(x, 0, 0.5, 4);
      ctx.fillStyle = 'rgba(255,255,255,' + (0.55 + boost * 0.45) + ')';
      ctx.fillText(((i / N) * DUR).toFixed(1) + 's', x, RULER - 8);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, RULER - 1, Math.min(W, st.playX), 0.5);
    ctx.fillStyle = 'rgba(40,201,143,0.35)';
    ctx.fillRect(st.playX, 0, 0.5, RULER);
  }

  function drawBars(T, now) {
    var cut = st.cut;
    var brFade = st.brFade, noFade = st.noFade;
    var fill = st.fill;
    var collapse = st.collapse;
    var breathe = (1 + 0.1 * Math.sin(T * TAU * 3 + 1)) * (0.75 + 0.42 * (1 - st.smooth));
    var pulse = 0.5 + 0.5 * Math.sin(now * 0.006);
    var gs = glow.sil ? glow.sil.s : 0;

    // pass 1: count visible bars (for snap positioning)
    var visCount = 0;
    for (var i = 0; i < N; i++) {
      if ((i / N) >= st.reveal) break;
      if (isSil[i] && cut > 0.15) continue;
      var al = 1;
      if (types[i] === 2) al = 1 - brFade * 2;
      else if (types[i] === 3) al = 1 - noFade * 2;
      if (al <= 0.01) continue;
      visCount++;
    }
    var bwv = Math.max(W / (visCount || 1) - 1, 1.2);

    // pass 2: draw
    var barIdx = 0;
    for (var j = 0; j < N; j++) {
      var ip = j / N;
      if (ip >= st.reveal) break;
      var isS = isSil[j], t = types[j];
      var isBr = t === 2, isNo = t === 3;
      if (isS && cut > 0.15) { barIdx++; continue; }

      var alpha = 1;
      if (isBr) alpha = Math.max(0, 1 - brFade * 2);
      else if (isNo) alpha = Math.max(0, 1 - noFade * 2);
      if (alpha <= 0.01) { barIdx++; continue; }

      // snap position
      var x;
      if (cut > 0.15 && visCount > 0) {
        var sp = Math.min((cut - 0.15) * 3, 1);
        x = ip * W + (((barIdx / visCount) * W) - ip * W) * sp;
      } else {
        x = ip * W;
      }

      var col;
      if (isBr) col = COLORS.orange;
      else if (isNo) col = COLORS.blue;
      else if (isS) col = COLORS.red;
      else if (t === 4) col = GLUT[Math.round(fill * 20)];
      else col = GLUT[Math.round(fill * 20)];

      // region glow during analysis (cached sprite, no allocations)
      var hi = isS ? st.silHi : (isBr ? st.brHi : (isNo ? st.noHi : 0));
      if (hi > 0 && cut <= 0.15 && glow[isS ? 'red' : (isBr ? 'orange' : 'blue')]) {
        var spr = glow[isS ? 'red' : (isBr ? 'orange' : 'blue')];
        ctx.globalAlpha = hi * pulse * 0.55;
        ctx.drawImage(spr.c, x - spr.s / 2, mid - spr.s / 2, spr.s, spr.s);
        ctx.globalAlpha = 1;
      }

      var amp = samples[j] * H * 0.4 * breathe;
      if (t === 1) amp = samples[j] * H * 0.4 * breathe;
      amp *= (1.17 - 0.93 * collapse);   // reset collapse
      if (hoverI === j) amp *= 1.3;

      ctx.globalAlpha = alpha;
      ctx.fillStyle = col;
      ctx.fillRect(x, mid - amp, bwv, amp * 2);
      ctx.globalAlpha = 1;

      if (isS && cut > 0.15 && cut < 0.2) emitCut(x, mid);
      barIdx++;
    }

    // hover line + cursor time
    if (hoverX >= 0 && !dragging) {
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(hoverX, RULER);
      ctx.lineTo(hoverX, H);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawPlayhead(T) {
    if (T >= P.process || st.playX <= 0) return;
    var x = st.playX;
    ctx.strokeStyle = 'rgba(40,201,143,0.4)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, RULER);
    ctx.lineTo(x, H);
    ctx.stroke();
    ctx.fillStyle = '#28c98f';
    ctx.beginPath();
    ctx.moveTo(x - 4, RULER);
    ctx.lineTo(x + 4, RULER);
    ctx.lineTo(x, RULER + 6);
    ctx.closePath();
    ctx.fill();
  }

  /* ---------- particles (cut sparks) ---------- */
  var particles = [];
  function emitCut(x, y) {
    if (!visible || REDUCED || COARSE || tier === 2 || particles.length > 15) return;
    for (var i = 0; i < 3; i++) {
      if (particles.length >= MAXP) break;
      particles.push({
        x: x, y: y + (Math.random() - 0.5) * 16,
        vx: (Math.random() - 0.5) * 2,
        vy: (Math.random() - 0.5) * 2 - 0.5,
        life: 1, decay: 0.015 + Math.random() * 0.02,
        size: 1 + Math.random() * 2
      });
    }
  }
  function updateParticles() {
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.x += p.vx; p.y += p.vy; p.vy += 0.04;
      p.life -= p.decay;
      if (p.life <= 0) particles.splice(i, 1);
    }
  }
  function drawParticles() {
    if (!particles.length) return;
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      ctx.globalAlpha = p.life * 0.25;
      ctx.fillStyle = COLORS.purple;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * p.life, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /* ---------- result panel (counting stats) ---------- */
  function drawStats(T) {
    if (st.statsT <= 0) return;
    var a = clamp(st.statsT * 3, 0, 1);
    if (a <= 0) return;
    var cx = W / 2, pw = 280;
    var x0 = cx - pw / 2 - st.fill * 9, x1 = cx + pw / 2 + st.fill * 7;
    var y0 = H - 62, y1 = H - 10;

    ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(8,11,15,0.84)';
    rrect(x0, y0, x1 - x0, y1 - y0, 12);
    ctx.fill();

    // circular progress ring with stacked value/title/unit
    var r = 24, cxr = x0 + 48, cyr = (y0 + y1) / 2;
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath(); ctx.arc(cxr, cyr, r - 3, 0, TAU); ctx.stroke();
    ctx.strokeStyle = COLORS.green;
    ctx.beginPath(); ctx.arc(cxr, cyr, r - 3, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(st.savingsCur / 100, 0, 1)); ctx.stroke();

    ctx.fillStyle = '#fff';
    ctx.font = '700 15px ui-monospace,monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(Math.round(st.savingsCur) + '%', cxr, cyr - 6);
    ctx.font = '600 7px -apple-system,sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillText('SHORTER', cxr, cyr + 8);

    ctx.textAlign = 'left';
    ctx.font = '700 13px ui-monospace,monospace';
    ctx.fillStyle = '#fff';
    ctx.fillText(Math.round(st.cutsCur) + ' cuts', x0 + 80, y0 + 15);
    ctx.font = '600 9px -apple-system,sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillText(Math.round(st.silCur) + ' silence', x0 + 80, y0 + 31);
    ctx.fillText(Math.round(st.brCur) + ' breaths', x0 + 80, y0 + 43);
    ctx.fillText(Math.round(st.noCur) + ' noise', x0 + 80, y0 + 55);

    ctx.font = '700 9px -apple-system,sans-serif';
    ctx.fillStyle = 'rgba(40,201,143,0.8)';
    ctx.textAlign = 'center';
    ctx.fillText('RESULT', cx, y0 - 10);

    ctx.globalAlpha = 1;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
  }

  /* ---------- HUD text ---------- */
  function drawHUD(T) {
    // status label bottom-left
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(255,255,255,0.32)';
    ctx.font = '500 10px -apple-system,sans-serif';
    ctx.fillText(st.label, 14, H - 16);

    // playhead address bottom-right (DOM, updated below)
    if (addrEl) {
      var tsec = st.playX / W * DUR;
      addrEl.innerHTML = '<b>' + fmtTime(tsec) + '</b> · ' + fmtTime(clamp(T, 0, 1) * DUR);
    }
  }

  /* ---------- reset crossfade ---------- */
  function drawResetOverlay(T) {
    if (T < P.hold) return;
    var s = clamp((T - P.hold) / (P.reset - P.hold), 0, 1);
    var a = s < 0.5 ? s * 2 : (1 - s) * 2;
    ctx.globalAlpha = clamp(a, 0, 1);
    ctx.fillStyle = 'rgba(8,11,15,0.85)';
    rrect(W / 2 - 90, mid - 18, 180, 36, 10);
    ctx.fill();
    ctx.fillStyle = COLORS.purple;
    ctx.font = '700 11px ui-monospace,monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('NEW SAMPLE', W / 2, mid);
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
  }

  /* ---------- hover tooltip ---------- */
  function hoverInfo() {
    if (hoverX < 0 || W <= 0) return null;
    var i = Math.floor((hoverX / W) * N);
    if (i < 0 || i >= N) return null;
    if (i / N > st.reveal) return null;
    var t = types[i];
    if (isSil[i] && st.cut > 0.15) return null;
    if (t === 2 && st.brFade > 0.9) return null;
    if (t === 3 && st.noFade > 0.9) return null;
    if (t === 1) return { label: 'Silence', color: COLORS.red };
    if (t === 2) return { label: 'Breath', color: COLORS.orange };
    if (t === 3) return { label: 'Noise', color: COLORS.blue };
    return null;
  }

  function updateTooltip() {
    if (!tooltip) return;
    var info = hoverInfo();
    if (!info) { tooltip.classList.remove('show'); return; }
    tooltip.innerHTML = '<b style="color:' + info.color + '">' + info.label + '</b> detected · ' + fmtTime((hoverI / N) * DUR);
    var w = tooltip.offsetWidth || 150;
    var left = clamp(hoverX, w / 2 + 4, W - w / 2 - 4);
    tooltip.style.left = left + 'px';
    tooltip.classList.add('show');
  }

  /* ---------- pointer interaction ---------- */
  function setParallax(e) {
    var rect = wrap.getBoundingClientRect();
    if (!rect.width) return;
    pxTX = clamp((e.clientX - rect.left) / rect.width - 0.5, -0.5, 0.5);
    pxTY = clamp((e.clientY - rect.top) / rect.height - 0.5, -0.5, 0.5);
  }

  function scrubTo(e) {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    var fx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    hoverX = fx * W;
    hoverI = clamp(Math.floor(fx * N), 0, N - 1);
    // rewind/advance the story without teleporting: recompute t0 from current clock
    t0 = prevNow - fx * CYCLE;
    updateTooltip();
  }

  function onPointerMove(e) {
    setParallax(e);
    if (dragging) { scrubTo(e); return; }
    var rect = canvas.getBoundingClientRect();
    var fx = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    hoverX = fx * W;
    hoverI = clamp(Math.floor(fx * N), 0, N - 1);
    updateTooltip();
  }

  function onPointerDown(e) {
    if (e.target !== canvas) return;
    if (dragging) return;
    dragging = true;
    busy = true;
    window.cvHeroBusy = true;
    window.cvReadyToSeek = false;
    if (canvas.setPointerCapture) { try { canvas.setPointerCapture(e.pointerId); } catch (err) {} }
    scrubTo(e);
  }

  function onPointerUp(e) {
    if (!dragging) return;
    dragging = false;
    busy = false;
    window.cvHeroBusy = false;
    window.cvReadyToSeek = true;
    if (canvas.releasePointerCapture) { try { canvas.releasePointerCapture(e.pointerId); } catch (err) {} }
  }

  function onPointerLeave() {
    hoverX = -1; hoverI = -1;
    if (tooltip) tooltip.classList.remove('show');
    pxTX = 0; pxTY = 0;
  }

  /* ---------- transport ---------- */
  function togglePause() {
    paused = !paused;
    if (paused) {
      pausedAt = performance.now();
      if (animId) { cancel(animId); animId = null; }
      btnPause.innerHTML = PLAY_SVG;
      btnPause.setAttribute('aria-label', 'Play animation');
    } else {
      t0 += performance.now() - pausedAt;
      prevNow = performance.now();
      btnPause.innerHTML = PAUSE_SVG;
      btnPause.setAttribute('aria-label', 'Pause animation');
      if (!animId && visible) animId = raf(frame);
    }
  }

  function replay() {
    if (paused) { paused = false; btnPause.innerHTML = PAUSE_SVG; }
    t0 = performance.now();
    prevNow = performance.now();
    if (!animId && visible) animId = raf(frame);
  }

  function newSample(now) {
    generateSample();
    exampleNo++;
    setExampleLabel();
    t0 = now;
    prevNow = now;
  }

  /* ---------- loop ---------- */
  var raf = window.requestAnimationFrame
    ? function (cb) { return window.requestAnimationFrame(cb); }
    : function (cb) { return setTimeout(function () { cb(performance.now()); }, 180); };
  var cancel = window.cancelAnimationFrame
    ? function (id) { window.cancelAnimationFrame(id); }
    : function (id) { clearTimeout(id); };

  var animId = null;
  var t0 = performance.now();
  var prevNow = t0;

  function frame(now) {
    var dt = now - prevNow;
    prevNow = now;
    var T = (now - t0) / CYCLE;
    if (T >= 1) { newSample(now); T = 0; }
    computeState(T, now);
    draw(T, now);
    perfNote(dt);
    animId = raf(frame);
  }

  /* ---------- visibility / resize ---------- */
  var io = null;
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible && !animId && !paused) { prevNow = performance.now(); animId = raf(frame); }
      else if (!visible && animId) { cancel(animId); animId = null; }
    }, { threshold: 0 });
    io.observe(wrap);
  }

  var ro = null;
  if (hasRO) {
    ro = new ResizeObserver(onResizeDebounce);
    ro.observe(wrap);
  }
  window.addEventListener('resize', onResizeDebounce);

  /* ---------- init ---------- */
  buildUI();
  applySize();
  generateSample();
  window.cvHeroBusy = false;
  window.cvReadyToSeek = true;
  window.cleanVoiceHero = 'v2';
  canvas.dataset.mounted = '1';

  if (REDUCED) {
    // static final frame — no animation
    computeState(0.80, performance.now());
    draw(0.80, performance.now());
    return;
  }

  prevNow = performance.now();
  t0 = prevNow;
  animId = raf(frame);
})();
