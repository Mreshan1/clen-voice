/* ============================================================================
   Clean Voice — DSP core
   ----------------------------------------------------------------------------
   Pure audio-processing functions. No DOM, no AudioContext, no FileReader.
   Safe to load in BOTH the main thread (via <script>) and inside a Web Worker
   (via importScripts). Every function here operates on plain Float32Array
   channel data so the exact same pipeline runs on- and off-thread.
   ========================================================================== */

/* ---- small utilities ------------------------------------------------------ */

// Escape user-generated text before it is inserted into innerHTML (XSS-safe).
function esc(value){
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// "1:23.456" style time formatting. Negative/invalid inputs clamp to "0:00.000".
function formatTime(s){
  if (!isFinite(s) || s < 0) return '0:00.000';
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return m + ':' + sec.toFixed(3).padStart(6, '0');
}

/* ---- analysis ------------------------------------------------------------- */

// Reduce any number of channels to a single mono Float32Array (average).
function computeMono(channels){
  if (!channels || !channels.length) return new Float32Array(0);
  // Mix only to the shortest channel so ragged arrays never produce NaN.
  const len = Math.min.apply(null, channels.map(c => c.length));
  const mono = new Float32Array(len);
  const n = channels.length;
  for (let c = 0; c < n; c++){
    const ch = channels[c];
    for (let i = 0; i < len; i++) mono[i] += ch[i] / n;
  }
  return mono;
}

// Sliding RMS over ~20ms windows. Returns Float32Array aligned to windows
// plus the window size so callers can map indices back to sample positions.
function windowedRms(data, sr, windowMs){
  const win = Math.max(128, Math.round(sr * (windowMs || 20) / 1000));
  const out = new Float32Array(Math.ceil(data.length / win));
  for (let w = 0; w < out.length; w++){
    const start = w * win;
    const end = Math.min(start + win, data.length);
    let sum = 0;
    for (let i = start; i < end; i++) sum += data[i] * data[i];
    out[w] = Math.sqrt(sum / (end - start));
  }
  return { rms: out, win };
}

// Zero-crossing rate per window — cheap proxy for spectral "noisiness".
// High ZCR + low RMS = hiss/breath-like; low ZCR + high RMS = voiced speech.
function windowedZcr(data, sr, windowMs){
  const win = Math.max(128, Math.round(sr * (windowMs || 20) / 1000));
  const out = new Float32Array(Math.ceil(data.length / win));
  for (let w = 0; w < out.length; w++){
    const start = w * win;
    const end = Math.min(start + win, data.length);
    let crossings = 0;
    for (let i = start + 1; i < end; i++){
      if ((data[i] >= 0) !== (data[i - 1] >= 0)) crossings++;
    }
    out[w] = crossings / (end - start);
  }
  return { zcr: out, win };
}

function dbToAmp(db){ return Math.pow(10, db / 20); }

/* ---- silence detection ---------------------------------------------------- */

// Detect quiet regions. Returns [{start, end}] in seconds.
// threshDb: RMS threshold below which a window counts as silence.
// minDurMs: only keep silences at least this long.
// padMs: keep this much padding around each cut (reduces clipping).
// trimEdgesOn: trim leading/trailing silence fully (no padding inward).
function detectSilence(data, sr, threshDb, minDurMs, padMs, trimEdgesOn){
  const { rms, win } = windowedRms(data, sr, 20);
  const threshAmp = dbToAmp(threshDb == null ? -45 : threshDb);
  const quiet = new Uint8Array(rms.length);
  for (let i = 0; i < rms.length; i++) quiet[i] = rms[i] < threshAmp ? 1 : 0;

  const raw = [];
  let curStart = null;
  for (let w = 0; w < quiet.length; w++){
    if (quiet[w] && curStart === null) curStart = w;
    if (!quiet[w] && curStart !== null){
      raw.push([curStart * win, w * win]);
      curStart = null;
    }
  }
  if (curStart !== null) raw.push([curStart * win, data.length]);

  const minDurSamples = (minDurMs || 200) / 1000 * sr;
  const edgeMinSamples = Math.min(minDurSamples, sr * 0.04);
  const padSamples = (padMs || 70) / 1000 * sr;
  const out = [];
  raw.forEach(([s, e]) => {
    const isLeading = s === 0;
    const isTrailing = e === data.length;
    const isEdge = isLeading || isTrailing;
    const effMin = (isEdge && trimEdgesOn) ? edgeMinSamples : minDurSamples;
    if (e - s < effMin) return;
    const cs = (isLeading && trimEdgesOn) ? 0 : s + padSamples;
    const ce = (isTrailing && trimEdgesOn) ? data.length : e - padSamples;
    if (ce <= cs) return;
    out.push({ start: cs / sr, end: ce / sr });
  });
  return out;
}

/* ---- breath detection ----------------------------------------------------- */

// Adaptive level estimation: the 10th percentile RMS window approximates the
// noise floor; the 90th percentile approximates typical speech level. Breath
// detection then searches between those two, which works across quiet phone
// recordings and loud podcasts alike.
function estimateSpeechLevels(mono, sr){
  const { rms } = windowedRms(mono, sr, 20);
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const pct = k => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * k))];
  const ampToDb = a => a <= 0 ? -100 : 20 * Math.log10(a);
  return { floorDb: ampToDb(pct(0.1)), speechDb: ampToDb(pct(0.9)) };
}

// Breath-detection options tuned to the actual signal: the "breath band" sits
// just above the noise floor and ~12 dB below speech level.
function breathOptionsFor(mono, sr, preset, sensitivity){
  const sens = sensitivity == null ? 0.7 : sensitivity / 100;
  const { floorDb, speechDb } = estimateSpeechLevels(mono, sr);
  return {
    floorDb: Math.max(floorDb + 2, -70),
    ceilDb: speechDb - 12,
    minMs: 60,
    maxMs: 700,
    minZcr: 0.14 - sens * 0.04,
    padMs: 25
  };
}

// Detect breath-like regions: short, noise-rich (high zero-crossing rate),
// low-energy runs that sit between spoken phrases.
// opts: { floorDb, ceilDb, minMs, maxMs, minZcr, padMs }
// Returns [{start, end}] in seconds. This is a real heuristic on real audio,
// not a fake — it looks for the acoustic signature of a breath.
function detectBreaths(data, sr, opts){
  opts = opts || {};
  const floorDb = opts.floorDb != null ? opts.floorDb : -58;
  const ceilDb  = opts.ceilDb  != null ? opts.ceilDb  : -34;
  const minMs   = opts.minMs   != null ? opts.minMs   : 60;
  const maxMs   = opts.maxMs   != null ? opts.maxMs   : 700;
  const minZcr  = opts.minZcr  != null ? opts.minZcr  : 0.12;
  const padMs   = opts.padMs   != null ? opts.padMs   : 25;

  const { rms, win } = windowedRms(data, sr, 20);
  const { zcr } = windowedZcr(data, sr, 20);
  const floorAmp = dbToAmp(floorDb);
  const ceilAmp  = dbToAmp(ceilDb);
  const minWin   = Math.max(1, Math.round(minMs / 20));
  const maxWin   = Math.max(minWin, Math.round(maxMs / 20));

  const candidates = [];
  let start = null;
  for (let w = 0; w < rms.length; w++){
    const isBreath = rms[w] >= floorAmp && rms[w] < ceilAmp && zcr[w] >= minZcr;
    if (isBreath && start === null) start = w;
    if (!isBreath && start !== null){
      if (w - start >= minWin && w - start <= maxWin) candidates.push([start * win, w * win]);
      start = null;
    }
  }
  if (start !== null && rms.length - start >= minWin && rms.length - start <= maxWin){
    candidates.push([start * win, data.length]);
  }

  // Merge candidates that are separated by only a couple of windows.
  const merged = [];
  candidates.forEach(([s, e]) => {
    const last = merged[merged.length - 1];
    if (last && s - last[1] <= win * 2) last[1] = e;
    else merged.push([s, e]);
  });

  // Exclude breaths that overlap true silence (those are silence, not breath)
  // and apply padding. "True silence" is anything at/below the floor of the
  // breath band, not the band's ceiling.
  const silences = detectSilence(data, sr, floorDb, 30, 0, false);
  const out = [];
  merged.forEach(([s, e]) => {
    const overlap = silences.some(r => s < r.end * sr && e > r.start * sr);
    if (overlap) return;
    const cs = Math.max(0, s - padMs / 1000 * sr);
    const ce = Math.min(data.length, e + padMs / 1000 * sr);
    if (ce - cs > minMs / 1000 * sr) out.push({ start: cs / sr, end: ce / sr });
  });
  return out;
}

/* ---- noise (hiss) region detection ---------------------------------------- */

// Detect "hiss" windows: too quiet to be speech, too loud to be true silence.
// These are the sections the gentle noise gate attenuates. Blue regions in UI.
function detectNoiseRegions(data, sr, opts){
  opts = opts || {};
  const loDb = opts.loDb != null ? opts.loDb : -52; // just above true silence
  const hiDb = opts.hiDb != null ? opts.hiDb : -40; // just below speech
  const minMs = opts.minMs != null ? opts.minMs : 120;
  const { rms, win } = windowedRms(data, sr, 20);
  const loAmp = dbToAmp(loDb), hiAmp = dbToAmp(hiDb);
  const minWin = Math.max(1, Math.round(minMs / 20));
  const out = [];
  let start = null;
  for (let w = 0; w < rms.length; w++){
    const isHiss = rms[w] >= loAmp && rms[w] < hiAmp;
    if (isHiss && start === null) start = w;
    if (!isHiss && start !== null){
      if (w - start >= minWin) out.push({ start: start * win / sr, end: w * win / sr });
      start = null;
    }
  }
  if (start !== null && rms.length - start >= minWin){
    out.push({ start: start * win / sr, end: data.length / sr });
  }
  return out;
}

/* ---- cutting / editing ---------------------------------------------------- */

function equalPowerFade(pos){ return Math.sin(pos * Math.PI / 2); }

// Build an edited buffer by keeping everything EXCEPT the given regions
// (regionsSec is [{start, end}] in seconds) with a 35ms equal-power crossfade.
// Returns an array of channels (Float32Array). Channels may be 1..N.
function buildEditedBuffer(channels, sampleRate, regionsSec, xfadeMs){
  if (!channels || !channels.length || !channels[0] || !channels[0].length) return channels || [];
  const len = channels[0].length;
  const active = regionsSec.map(r => ({
    start: Math.max(0, Math.round(r.start * sampleRate)),
    end: Math.min(len, Math.round(r.end * sampleRate))
  })).sort((a, b) => a.start - b.start);

  const merged = [];
  active.forEach(r => {
    if (merged.length && r.start <= merged[merged.length - 1].end){
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, r.end);
    } else merged.push({ ...r });
  });

  const kept = [];
  let cursor = 0;
  merged.forEach(r => {
    if (r.start > cursor) kept.push([cursor, r.start]);
    cursor = Math.max(cursor, r.end);
  });
  if (cursor < len) kept.push([cursor, len]);
  if (kept.length === 0) kept.push([0, len]);

  const xfadeSamples = Math.round(sampleRate * (xfadeMs || 35) / 1000);
  const numCh = channels.length;

  const segArrays = kept.map(([segStart, segEnd]) => {
    const segLen = segEnd - segStart;
    const fx = Math.min(xfadeSamples, Math.floor(segLen / 2));
    const chans = [];
    for (let c = 0; c < numCh; c++) chans.push(channels[c].slice(segStart, segEnd));
    return { chans, len: segLen, fx };
  });

  let totalLen = segArrays.reduce((a, s) => a + s.len, 0);
  for (let s = 0; s < segArrays.length - 1; s++){
    totalLen -= Math.min(segArrays[s].fx, segArrays[s + 1].fx);
  }

  const outChannels = [];
  for (let c = 0; c < numCh; c++) outChannels.push(new Float32Array(totalLen));

  let writePos = 0;
  for (let s = 0; s < segArrays.length; s++){
    const seg = segArrays[s];
    const overlapIn = s > 0 ? Math.min(seg.fx, segArrays[s - 1].fx) : 0;
    const startAt = writePos - overlapIn;
    for (let c = 0; c < numCh; c++){
      const dst = outChannels[c];
      const src = seg.chans[c];
      for (let i = 0; i < seg.len; i++){
        let sample = src[i];
        if (overlapIn > 0 && i < overlapIn) sample *= equalPowerFade(i / overlapIn);
        const idx = startAt + i;
        if (idx >= 0 && idx < dst.length){
          if (overlapIn > 0 && i < overlapIn) dst[idx] += sample; else dst[idx] = sample;
        }
      }
      if (s < segArrays.length - 1){
        const overlapOut = Math.min(seg.fx, segArrays[s + 1].fx);
        for (let i = 0; i < overlapOut; i++){
          const idx = startAt + (seg.len - overlapOut) + i;
          if (idx >= 0 && idx < dst.length) dst[idx] *= equalPowerFade(1 - i / overlapOut);
        }
      }
    }
    writePos = startAt + seg.len;
  }
  return outChannels;
}

/* ---- mastering ------------------------------------------------------------ */

// Peak normalization to a target (0..1). Honest label: peak normalize,
// NOT LUFS broadcast loudness.
function normalizePeak(channels, target){
  target = target || 0.95;
  let peak = 0;
  channels.forEach(ch => { for (let i = 0; i < ch.length; i++){ const a = Math.abs(ch[i]); if (a > peak) peak = a; } });
  if (peak <= 0) return channels;
  const gain = Math.min(target / peak, 4);
  channels.forEach(ch => { for (let i = 0; i < ch.length; i++) ch[i] *= gain; });
  return channels;
}

// Gentle noise gate: attenuates (does not fully mute) quiet hiss windows.
function gentleNoiseGate(channels, sr, thresholdDb, amount){
  thresholdDb = thresholdDb === undefined ? -50 : thresholdDb;
  amount = amount === undefined ? 0.25 : (1 - amount / 100);
  const threshAmp = dbToAmp(thresholdDb);
  const win = Math.max(256, Math.round(sr * 0.02));
  channels.forEach(ch => {
    for (let i = 0; i < ch.length; i += win){
      const end = Math.min(i + win, ch.length);
      let sumSq = 0, n = 0;
      for (let j = i; j < end; j++){ sumSq += ch[j] * ch[j]; n++; }
      const rms = Math.sqrt(sumSq / n);
      if (rms < threshAmp){
        for (let j = i; j < end; j++) ch[j] *= amount;
      }
    }
  });
  return channels;
}

// Linear gain (dB) + linear fade in/out (seconds), hard-clipped to [-1, 1].
function applyVolumeAndFades(channels, sr, gainDb, fadeInSec, fadeOutSec){
  const gain = Math.pow(10, (gainDb || 0) / 20);
  const fadeInSamples = Math.round((fadeInSec || 0) * sr);
  const fadeOutSamples = Math.round((fadeOutSec || 0) * sr);
  channels.forEach(ch => {
    const len = ch.length;
    for (let i = 0; i < len; i++){
      let s = ch[i] * gain;
      if (fadeInSamples > 0 && i < fadeInSamples) s *= (i / fadeInSamples);
      if (fadeOutSamples > 0 && i > len - fadeOutSamples) s *= ((len - i) / fadeOutSamples);
      ch[i] = Math.max(-1, Math.min(1, s));
    }
  });
  return channels;
}

/* ---- dynamics ------------------------------------------------------------- */

// Simple soft-knee compressor. thresholdDb, ratio (e.g. 4 = 4:1), kneeDb.
function simpleCompressor(channels, thresholdDb, ratio, kneeDb){
  thresholdDb = thresholdDb == null ? -24 : thresholdDb;
  ratio = ratio == null ? 4 : ratio;
  kneeDb = kneeDb == null ? 6 : kneeDb;
  const threshold = dbToAmp(thresholdDb);
  const knee = dbToAmp(kneeDb);
  const slope = 1 - 1 / ratio;
  const makeup = dbToAmp((thresholdDb < 0 ? -thresholdDb : 0) * 0.25);
  channels.forEach(ch => {
    for (let i = 0; i < ch.length; i++){
      let x = ch[i];
      const a = Math.abs(x);
      let gain = 1;
      if (a > threshold + knee){
        // above knee: full compression
        const overDb = 20 * Math.log10(a / threshold);
        gain = Math.pow(10, -(overDb * slope) / 20);
      } else if (a > threshold - knee){
        // inside knee: interpolate (clamp reduction so near-silence never
        // amplifies and a=0 can never produce Infinity/NaN)
        const overDb = 20 * Math.log10(a / threshold);
        const frac = Math.min(1, Math.max(0, (a - (threshold - knee)) / (2 * knee)));
        gain = Math.pow(10, -(Math.max(0, overDb) * slope * frac) / 20);
      }
      ch[i] = x * gain * makeup;
    }
  });
  return channels;
}

// Simple peak limiter with attack/release smoothing (no look-ahead).
// ceilingDb default -1 dBFS. Keeps peaks from clipping while preserving
// transients; honest single-band limiter, not a multiband master.
function simpleLimiter(channels, sr, ceilingDb, attackMs, releaseMs){
  ceilingDb = ceilingDb == null ? -1 : ceilingDb;
  attackMs = attackMs == null ? 2 : attackMs;
  releaseMs = releaseMs == null ? 80 : releaseMs;
  const ceiling = dbToAmp(ceilingDb);
  const atkCoef = 1 - Math.exp(-1 / (Math.max(1, attackMs / 1000 * sr)));
  const relCoef = 1 - Math.exp(-1 / (Math.max(1, releaseMs / 1000 * sr)));
  channels.forEach(ch => {
    let gain = 1;
    for (let i = 0; i < ch.length; i++){
      const a = Math.abs(ch[i]);
      const target = a > ceiling ? ceiling / a : 1;
      const coef = target < gain ? atkCoef : relCoef;
      gain += (target - gain) * coef;
      ch[i] *= gain;
    }
  });
  return channels;
}

/* ---- EQ ------------------------------------------------------------------- */

// Three-band tone stack: low shelf (~200Hz), mid peaking (~1.2kHz),
// high shelf (~4kHz). Gains in dB. Implemented with simple biquads.
function simpleEQ(channels, sr, lowDb, midDb, highDb){
  const biquad = (x, coeff) => {
    const out = new Float32Array(x.length);
    const { b0, b1, b2, a1, a2 } = coeff;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++){
      const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
      out[i] = y;
    }
    return out;
  };

  const lowShelf = (freq, gainDb, Q) => {
    const A = Math.pow(10, gainDb / 40);
    const w0 = 2 * Math.PI * freq / sr;
    const alpha = Math.sin(w0) / (2 * Q);
    const cw = Math.cos(w0);
    const sA = 2 * Math.sqrt(A) * alpha;
    const a0 = (A + 1) + (A - 1) * cw + sA;
    return {
      b0: A * ((A + 1) - (A - 1) * cw + sA) / a0,
      b1: 2 * A * ((A - 1) - (A + 1) * cw) / a0,
      b2: A * ((A + 1) - (A - 1) * cw - sA) / a0,
      a1: -2 * ((A - 1) + (A + 1) * cw) / a0,
      a2: ((A + 1) + (A - 1) * cw - sA) / a0
    };
  };
  const highShelf = (freq, gainDb, Q) => {
    const A = Math.pow(10, gainDb / 40);
    const w0 = 2 * Math.PI * freq / sr;
    const alpha = Math.sin(w0) / (2 * Q);
    const cw = Math.cos(w0);
    const sA = 2 * Math.sqrt(A) * alpha;
    const a0 = (A + 1) - (A - 1) * cw + sA;
    return {
      b0: A * ((A + 1) + (A - 1) * cw + sA) / a0,
      b1: -2 * A * ((A - 1) + (A + 1) * cw) / a0,
      b2: A * ((A + 1) + (A - 1) * cw - sA) / a0,
      a1: 2 * ((A - 1) - (A + 1) * cw) / a0,
      a2: ((A + 1) - (A - 1) * cw - sA) / a0
    };
  };
  const peaking = (freq, gainDb, Q) => {
    const A = Math.pow(10, gainDb / 40);
    const w0 = 2 * Math.PI * freq / sr;
    const alpha = Math.sin(w0) / (2 * Q);
    const cw = Math.cos(w0);
    const a0 = 1 + alpha / A;
    return {
      b0: (1 + alpha * A) / a0,
      b1: (-2 * cw) / a0,
      b2: (1 - alpha * A) / a0,
      a1: (-2 * cw) / a0,
      a2: (1 - alpha / A) / a0
    };
  };

  const Q = 0.707;
  return channels.map(ch => {
    let x = ch;
    if (lowDb) x = biquad(x, lowShelf(200, lowDb, Q));
    if (midDb) x = biquad(x, peaking(1200, midDb, Q));
    if (highDb) x = biquad(x, highShelf(4000, highDb, Q));
    return x;
  });
}

// Voice enhancement: gentle presence EQ + light compression + peak normalize.
// Honest label: an EQ/compression "enhance", not a neural source-separator.
function voiceEnhance(channels, sr){
  let out = simpleEQ(channels, sr, 0, 3, 2);      // slight presence lift
  out = simpleCompressor(out, -28, 2.5, 8);      // gentle glue
  out = normalizePeak(out, 0.95);
  return out;
}

/* ---- spectral noise reduction (FFT-based) ---------------------------------- */
/* Real frequency-domain noise reduction:
   1. A noise profile (per-bin magnitude spectrum) is learned either from a
      user-selected pure-noise range or estimated automatically from the
      quietest windows of the signal.
   2. The signal is processed frame-by-frame (FFT), each bin is attenuated
      based on how far it sits above the noise floor, with per-bin
      attack/release smoothing to avoid musical pumping.
   This is a genuine browser-compatible spectral gate implemented with a
   self-contained radix-2 FFT — no external library. */

function fft(re, im){
  const n = re.length;
  if (n <= 1) return;
  for (let i = 1, j = 0; i < n; i++){
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j){
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1){
    const ang = -2 * Math.PI / len;
    const wRe = Math.cos(ang), wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len){
      let curRe = 1, curIm = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++){
        const uRe = re[i + k], uIm = im[i + k];
        const o = i + k + half;
        const vRe = re[o] * curRe - im[o] * curIm;
        const vIm = re[o] * curIm + im[o] * curRe;
        re[i + k] = uRe + vRe; im[i + k] = uIm + vIm;
        re[o] = uRe - vRe; im[o] = uIm - vIm;
        const nRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nRe;
      }
    }
  }
}

function makeHannWindow(n){
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
  return w;
}

// Average magnitude spectrum of a mono range [startSec, endSec] — used to learn
// the "noise profile" the spectral gate subtracts/attenuates against.
function noiseProfileFromRange(mono, sr, startSec, endSec, fftSize){
  fftSize = fftSize || 2048;
  const win = makeHannWindow(fftSize);
  const hop = fftSize >> 2;
  const re = new Float32Array(fftSize), im = new Float32Array(fftSize);
  const accum = new Float64Array(fftSize >> 1);
  let frames = 0;
  const s0 = Math.max(0, Math.floor((startSec == null ? 0 : startSec) * sr));
  const s1 = Math.min(mono.length, Math.floor((endSec == null ? mono.length : endSec) * sr));
  if (s1 - s0 < fftSize) return null;
  for (let i = s0; i + fftSize <= s1; i += hop){
    for (let k = 0; k < fftSize; k++){ re[k] = mono[i + k] * win[k]; im[k] = 0; }
    fft(re, im);
    for (let k = 0; k < (fftSize >> 1); k++){
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      accum[k] += m;
    }
    frames++;
  }
  if (!frames) return null;
  const mag = new Float32Array(fftSize >> 1);
  for (let k = 0; k < mag.length; k++) mag[k] = accum[k] / frames;
  // Absolute floor so perfectly silent bins don't create divide-by-zero.
  const floor = 1e-4;
  for (let k = 0; k < mag.length; k++) mag[k] = Math.max(mag[k], floor);
  return { mag, fftSize, sampleRate: sr };
}

// Estimate a noise profile automatically: take the spectra of the quietest
// windows (the ones most likely to be pure noise between words).
function estimateNoiseProfile(mono, sr, fftSize){
  fftSize = fftSize || 2048;
  const { rms, win } = windowedRms(mono, sr, 20);
  // Quietest 15% of windows, but skip windows that are digital silence.
  const indexed = [];
  for (let w = 0; w < rms.length; w++){
    if (rms[w] > 1e-6) indexed.push([rms[w], w]);
  }
  indexed.sort((a, b) => a[0] - b[0]);
  const take = Math.max(8, Math.min(indexed.length, Math.floor(indexed.length * 0.15) + 4));
  if (!indexed.length) return null;
  const chosen = indexed.slice(0, take);
  // Build a concatenated estimate from up to `take` windows.
  const accum = new Float64Array(fftSize >> 1);
  let frames = 0;
  const hann = makeHannWindow(fftSize);
  const re = new Float32Array(fftSize), im = new Float32Array(fftSize);
  const windowLen = fftSize;
  for (const [, wIdx] of chosen){
    const s = wIdx * win;
    // Sample the window (may be longer than fftSize; take a centered frame).
    const frameStart = s + Math.floor((win - windowLen) / 2);
    for (let i = 0; i < windowLen; i++){
      const idx = Math.min(mono.length - 1, Math.max(0, frameStart + i));
      re[i] = mono[idx] * hann[i]; im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < (fftSize >> 1); k++) accum[k] += Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    frames++;
  }
  if (!frames) return null;
  const mag = new Float32Array(fftSize >> 1);
  for (let k = 0; k < mag.length; k++) mag[k] = Math.max(accum[k] / frames, 1e-4);
  return { mag, fftSize, sampleRate: sr };
}

// Apply the learned noise profile as a spectral gate across all channels.
// amount: 0..1 (0 = nothing, 1 = full suppression of noise-floor bins).
// attackMs/releaseMs: per-bin gain smoothing.
function spectralNoiseReduction(channels, sr, profile, amount, attackMs, releaseMs){
  amount = amount == null ? 0.7 : Math.max(0, Math.min(1, amount));
  attackMs = attackMs == null ? 20 : attackMs;
  releaseMs = releaseMs == null ? 300 : releaseMs;
  if (!profile || !profile.mag) return channels;
  const fftSize = profile.fftSize || 2048;
  const hop = fftSize >> 2;
  const hann = makeHannWindow(fftSize);
  const re = new Float32Array(fftSize), im = new Float32Array(fftSize);
  const binGain = new Float32Array(fftSize);
  const bins = fftSize >> 1;
  const noise = profile.mag;
  // Pre-compute per-bin "suppression ceiling" in dB above noise floor.
  const headroomDb = 8;                 // bins within 8 dB of the floor get max reduction
  const floorDb = new Float32Array(bins);
  for (let k = 0; k < bins; k++) floorDb[k] = 20 * Math.log10(noise[k] + 1e-9);
  // Per-bin smoothed gain state (lower half only; upper half mirrors it).
  const smooth = new Float32Array(bins);
  smooth.fill(1);
  const framesPerSec = sr / hop;
  const atkCoef = 1 - Math.exp(-1 / (Math.max(1, attackMs / 1000 * framesPerSec)));
  const relCoef = 1 - Math.exp(-1 / (Math.max(1, releaseMs / 1000 * framesPerSec)));

  const outChannels = [];
  const numCh = channels.length;

  for (let c = 0; c < numCh; c++){
    const src = channels[c];
    const len = src.length;
    const out = new Float32Array(len);
    smooth.fill(1);
    const nFrames = Math.floor((len - fftSize) / hop) + 1;
    if (nFrames <= 0){
      // Buffer shorter than one FFT frame: spectral reduction has no window to
      // work on. Pass the channel through unchanged instead of muting it to
      // silence (was: zeroed output for any clip < fftSize samples).
      outChannels.push(new Float32Array(src));
      continue;
    }
    for (let f = 0; f < nFrames; f++){
      const off = f * hop;
      // window + FFT
      for (let i = 0; i < fftSize; i++){ re[i] = src[off + i] * hann[i]; im[i] = 0; }
      fft(re, im);
      // per-bin gain (computed from lower-half bins, mirrored to keep the
      // spectrum conjugate-symmetric so the inverse stays real).
      for (let k = 0; k < bins; k++){
        const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]) + 1e-9;
        const sigDb = 20 * Math.log10(mag);
        const excessDb = sigDb - floorDb[k];
        let target = 1;
        if (excessDb < headroomDb){
          const red = amount * (headroomDb - excessDb) / headroomDb;
          target = Math.pow(10, -(red * 24) / 20); // up to ~24 dB attenuation
        }
        const coef = target < smooth[k] ? atkCoef : relCoef;
        smooth[k] += (target - smooth[k]) * coef;
        binGain[k] = smooth[k];
        binGain[fftSize - k] = smooth[k];
      }
      binGain[0] = 1; binGain[bins] = 1; // DC and Nyquist left untouched
      for (let i = 0; i < fftSize; i++){ re[i] *= binGain[i]; im[i] *= binGain[i]; }
      // IFFT via conjugate trick + overlap-add with Hann normalization
      for (let i = 0; i < fftSize; i++) im[i] = -im[i];
      fft(re, im);
      const inv = 1 / fftSize;
      for (let i = 0; i < fftSize; i++){
        const v = re[i] * inv;
        if (v) out[off + i] += v * hann[i];
      }
    }
    // Normalize by window-overlap energy (Hann, 75% overlap => 3/2 factor).
    const norm = 2 / 3;
    for (let i = 0; i < len; i++) out[i] *= norm;
    outChannels.push(out);
  }
  return outChannels;
}

/* ---- trim helpers ---------------------------------------------------------- */

// Keep only [startSec, endSec] of the audio. Returns new channels.
function trimRange(channels, sr, startSec, endSec){
  const s = Math.max(0, Math.round((startSec || 0) * sr));
  const e = Math.min(channels[0].length, Math.round((endSec == null ? channels[0].length / sr : endSec) * sr));
  if (e <= s) return channels.map(ch => new Float32Array(0));
  return channels.map(ch => ch.slice(s, e));
}

/* ---- mastering chain ------------------------------------------------------- */

// Reusable biquad processor so we can stack arbitrary filters.
function biquadProcess(x, coeff){
  const out = new Float32Array(x.length);
  const { b0, b1, b2, a1, a2 } = coeff;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++){
    const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

function coeffLowShelf(freq, gainDb, Q, sr){
  const A = Math.pow(10, gainDb / 40);
  const w0 = 2 * Math.PI * freq / sr;
  const alpha = Math.sin(w0) / (2 * Q);
  const cw = Math.cos(w0);
  const sA = 2 * Math.sqrt(A) * alpha;
  const a0 = (A + 1) + (A - 1) * cw + sA;
  return {
    b0: A * ((A + 1) - (A - 1) * cw + sA) / a0,
    b1: 2 * A * ((A - 1) - (A + 1) * cw) / a0,
    b2: A * ((A + 1) - (A - 1) * cw - sA) / a0,
    a1: -2 * ((A - 1) + (A + 1) * cw) / a0,
    a2: ((A + 1) + (A - 1) * cw - sA) / a0
  };
}

function coeffHighShelf(freq, gainDb, Q, sr){
  const A = Math.pow(10, gainDb / 40);
  const w0 = 2 * Math.PI * freq / sr;
  const alpha = Math.sin(w0) / (2 * Q);
  const cw = Math.cos(w0);
  const sA = 2 * Math.sqrt(A) * alpha;
  const a0 = (A + 1) - (A - 1) * cw + sA;
  return {
    b0: A * ((A + 1) + (A - 1) * cw + sA) / a0,
    b1: -2 * A * ((A - 1) + (A + 1) * cw) / a0,
    b2: A * ((A + 1) + (A - 1) * cw - sA) / a0,
    a1: 2 * ((A - 1) - (A + 1) * cw) / a0,
    a2: ((A + 1) + (A - 1) * cw - sA) / a0
  };
}

function coeffPeaking(freq, gainDb, Q, sr){
  const A = Math.pow(10, gainDb / 40);
  const w0 = 2 * Math.PI * freq / sr;
  const alpha = Math.sin(w0) / (2 * Q);
  const cw = Math.cos(w0);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cw) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha / A) / a0
  };
}

// Honest tone stack. warmth = low shelf, presence = presence peaking,
// brightness = high shelf. All gains in dB; each filter really processes audio.
function applyToneStack(channels, sr, opts){
  opts = opts || {};
  const low  = opts.low  != null ? opts.low : 0;    // low shelf 200Hz
  const mid  = opts.mid  != null ? opts.mid : 0;    // peaking 1.2kHz
  const high = opts.high != null ? opts.high : 0;   // high shelf 4kHz
  const warmth    = opts.warmth != null ? opts.warmth : 0;    // low shelf 180Hz
  const presence  = opts.presence != null ? opts.presence : 0; // peaking 3kHz
  const brightness = opts.brightness != null ? opts.brightness : 0; // high shelf 8kHz
  if (!low && !mid && !high && !warmth && !presence && !brightness) return channels;
  return channels.map(ch => {
    let x = ch;
    if (low) x = biquadProcess(x, coeffLowShelf(200, low, 0.707, sr));
    if (warmth) x = biquadProcess(x, coeffLowShelf(180, warmth, 0.707, sr));
    if (mid) x = biquadProcess(x, coeffPeaking(1200, mid, 0.707, sr));
    if (presence) x = biquadProcess(x, coeffPeaking(3000, presence, 0.9, sr));
    if (high) x = biquadProcess(x, coeffHighShelf(4000, high, 0.707, sr));
    if (brightness) x = biquadProcess(x, coeffHighShelf(8000, brightness, 0.707, sr));
    return x;
  });
}

// Full mastering chain. Every option genuinely affects the audio.
// opts: { low, mid, high, warmth, presence, brightness,
//         compress: {thresholdDb, ratio, kneeDb}, limiter: {ceilingDb, attackMs, releaseMs},
//         normalize, volume, fadeIn, fadeOut }
function applyMastering(channels, sr, opts){
  opts = opts || {};
  let out = applyToneStack(channels, sr, opts);
  if (opts.compress){
    out = simpleCompressor(out, opts.compress.thresholdDb, opts.compress.ratio, opts.compress.kneeDb);
  }
  if (opts.limiter){
    out = simpleLimiter(out, sr, opts.limiter.ceilingDb, opts.limiter.attackMs, opts.limiter.releaseMs);
  }
  if (opts.normalize) out = normalizePeak(out, 0.95);
  if (opts.volume || opts.fadeIn || opts.fadeOut){
    out = applyVolumeAndFades(out, sr, opts.volume || 0, opts.fadeIn || 0, opts.fadeOut || 0);
  }
  return out;
}

/* ---- encoding ------------------------------------------------------------- */

// Encode channels as 16-bit PCM WAV. Returns ArrayBuffer.
function encodeWav(channels, sr){
  if (!channels || !channels.length || !channels[0] || !channels[0].length){
    // No audio to encode: emit a valid header-only (empty) WAV instead of
    // throwing on channels[0].
    const empty = new ArrayBuffer(44);
    const ev = new DataView(empty);
    function ews(offset, str){ for (let i = 0; i < str.length; i++) ev.setUint8(offset + i, str.charCodeAt(i)); }
    ews(0, 'RIFF'); ev.setUint32(4, 36, true); ews(8, 'WAVE'); ews(12, 'fmt ');
    ev.setUint32(16, 16, true); ev.setUint16(20, 1, true);
    ev.setUint16(22, channels ? channels.length || 1 : 1, true);
    ev.setUint32(24, sr || 44100, true); ev.setUint32(28, (channels ? channels.length || 1 : 1) * 2 * (sr || 44100), true);
    ev.setUint16(32, (channels ? channels.length || 1 : 1) * 2, true); ev.setUint16(34, 16, true);
    ews(36, 'data'); ev.setUint32(40, 0, true);
    return empty;
  }
  const numCh = channels.length;
  const len = channels[0].length;
  const blockAlign = numCh * 2;
  const dataSize = len * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  function writeStr(offset, str){ for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i)); }
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true); view.setUint32(24, sr, true);
  view.setUint32(28, sr * blockAlign, true); view.setUint16(32, blockAlign, true); view.setUint16(34, 16, true);
  writeStr(36, 'data'); view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < len; i++){
    for (let c = 0; c < numCh; c++){
      let s = Math.max(-1, Math.min(1, channels[c][i]));
      s = s < 0 ? s * 0x8000 : s * 0x7FFF;
      view.setInt16(offset, s, true); offset += 2;
    }
  }
  return buffer;
}

/* ---- full pipeline -------------------------------------------------------- */

const STRENGTHS = {
  light:  { thresh: -55, minDur: 400, pad: 90 },
  normal: { thresh: -45, minDur: 280, pad: 70 },
  deep:   { thresh: -35, minDur: 180, pad: 50 }
};

// Run the whole cleanup pipeline over Float32Array channels.
// opts: { strength, removeBreaths, reduceNoise, enhanceVoice, normalize,
//         volume, fadeIn, fadeOut, breathSensitivity, noiseFloor, noiseAmount }
// Returns { channels, sampleRate, result, wav } where result carries stats and
// per-type region lists for visualization.
function runCleanPipeline(channels, sampleRate, opts){
  opts = opts || {};
  const preset = STRENGTHS[opts.strength || 'normal'];
  const mono = computeMono(channels);

  const silenceRegions = detectSilence(
    mono, sampleRate, preset.thresh, preset.minDur, preset.pad, true);

  const breathRegions = opts.removeBreaths
    ? detectBreaths(mono, sampleRate, breathOptionsFor(mono, sampleRate, preset, opts.breathSensitivity))
    : [];

  const noiseRegions = opts.reduceNoise || opts.showNoise
    ? detectNoiseRegions(mono, sampleRate, { hiDb: preset.thresh + 5 })
    : [];

  // Silence regions are always cut. Breath regions are cut only when they are
  // not already inside a silence region (which would be double-cutting).
  let removed = silenceRegions.slice();
  if (breathRegions.length){
    removed = removed.concat(breathRegions.filter(r => !silenceRegions.some(s =>
      r.start >= s.start - 0.001 && r.end <= s.end + 0.001)));
  }

  let outChannels = buildEditedBuffer(channels, sampleRate, removed);

  if (opts.reduceNoise){
    const floor = opts.noiseFloor == null ? -50 : opts.noiseFloor;
    const amount = opts.noiseAmount == null ? 70 : opts.noiseAmount;
    outChannels = gentleNoiseGate(outChannels, sampleRate, floor, amount);
  }
  if (opts.enhanceVoice){
    outChannels = voiceEnhance(outChannels, sampleRate);
  } else if (opts.normalize){
    outChannels = normalizePeak(outChannels, 0.95);
  }
  if (opts.volume || opts.fadeIn || opts.fadeOut){
    outChannels = applyVolumeAndFades(outChannels, sampleRate,
      opts.volume || 0, opts.fadeIn || 0, opts.fadeOut || 0);
  }

  const origDur = mono.length / sampleRate;
  const newDur = (outChannels[0] ? outChannels[0].length : 0) / sampleRate;
  const wav = encodeWav(outChannels, sampleRate);

  const silenceDur = silenceRegions.reduce((a, r) => a + (r.end - r.start), 0);
  const breathDur = breathRegions.reduce((a, r) => a + (r.end - r.start), 0);
  const noiseDur = noiseRegions.reduce((a, r) => a + (r.end - r.start), 0);

  return {
    channels: outChannels,
    sampleRate,
    wav,
    result: {
      originalDuration: origDur,
      newDuration: newDur,
      cutsFound: removed.length,
      timeSaved: origDur - newDur,
      silenceRemoved: silenceDur,
      silenceCuts: silenceRegions.length,
      breathsRemoved: breathDur,
      breathCuts: breathRegions.length,
      noiseRemoved: noiseDur,
      noiseCuts: noiseRegions.length,
      regions: { silence: silenceRegions, breath: breathRegions, noise: noiseRegions }
    }
  };
}

/* ---- Node test seam -------------------------------------------------------
   dsp.js is pure by design, so it can also be required from Node for tests.
   The guard is inert in browsers and in Web Workers (no `module` there). */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    esc, formatTime, computeMono, windowedRms, windowedZcr, dbToAmp,
    detectSilence, estimateSpeechLevels, breathOptionsFor, detectBreaths,
    detectNoiseRegions, equalPowerFade, buildEditedBuffer, normalizePeak,
    gentleNoiseGate, applyVolumeAndFades, simpleCompressor, simpleLimiter,
    simpleEQ, voiceEnhance, fft, makeHannWindow, noiseProfileFromRange,
    estimateNoiseProfile, spectralNoiseReduction, trimRange, biquadProcess,
    coeffLowShelf, coeffHighShelf, coeffPeaking, applyToneStack,
    applyMastering, encodeWav, runCleanPipeline, STRENGTHS
  };
}
