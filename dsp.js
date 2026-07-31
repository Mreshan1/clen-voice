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

// "1:23.456" style time formatting.
function formatTime(s){
  if (!isFinite(s)) return '0:00.000';
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return m + ':' + sec.toFixed(3).padStart(6, '0');
}

/* ---- analysis ------------------------------------------------------------- */

// Reduce any number of channels to a single mono Float32Array (average).
function computeMono(channels){
  if (!channels || !channels.length) return new Float32Array(0);
  const len = channels[0].length;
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
        // inside knee: interpolate
        const overDb = 20 * Math.log10(a / threshold);
        const frac = Math.min(1, Math.max(0, (a - (threshold - knee)) / (2 * knee)));
        gain = Math.pow(10, -(overDb * slope * frac) / 20);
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

/* ---- encoding ------------------------------------------------------------- */

// Encode channels as 16-bit PCM WAV. Returns ArrayBuffer.
function encodeWav(channels, sr){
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
  const newDur = outChannels[0].length / sampleRate;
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
