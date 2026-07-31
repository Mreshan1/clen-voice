/* Clean Voice audio engine — pure functions, no DOM.
   Shared between the landing-page demo and the dashboard editor. */

function formatTime(s){
  if (!isFinite(s)) return '0:00.000';
  const m = Math.floor(s/60);
  const sec = s - m*60;
  return m + ':' + sec.toFixed(3).padStart(6,'0');
}

function detectSilence(data, sr, threshDb, minDurMs, padMs, trimEdgesOn){
  const windowSize = Math.max(256, Math.round(sr * 0.02));
  const threshAmp = Math.pow(10, threshDb/20);
  const quiet = [];
  for (let i=0; i<data.length; i+=windowSize){
    let sumSq = 0, n=0;
    const end = Math.min(i+windowSize, data.length);
    for (let j=i;j<end;j++){ sumSq += data[j]*data[j]; n++; }
    const rms = Math.sqrt(sumSq/n);
    quiet.push(rms < threshAmp);
  }
  const raw = [];
  let curStart = null;
  for (let w=0; w<quiet.length; w++){
    if (quiet[w] && curStart===null) curStart = w;
    if (!quiet[w] && curStart!==null){ raw.push([curStart*windowSize, w*windowSize]); curStart = null; }
  }
  if (curStart!==null) raw.push([curStart*windowSize, data.length]);

  const minDurSamples = (minDurMs/1000) * sr;
  const edgeMinSamples = Math.min(minDurSamples, sr*0.04);
  const padSamples = (padMs/1000) * sr;
  const out = [];
  raw.forEach(([s,e]) => {
    const isLeading = s === 0;
    const isTrailing = e === data.length;
    const isEdge = isLeading || isTrailing;
    const effMin = (isEdge && trimEdgesOn) ? edgeMinSamples : minDurSamples;
    if (e - s < effMin) return;
    const cs = (isLeading && trimEdgesOn) ? 0 : s + padSamples;
    const ce = (isTrailing && trimEdgesOn) ? data.length : e - padSamples;
    if (ce <= cs) return;
    out.push({start: cs/sr, end: ce/sr});
  });
  return out;
}

function computeMonoPeaks(audioBuffer){
  const ch = audioBuffer.numberOfChannels;
  const len = audioBuffer.length;
  const mono = new Float32Array(len);
  if (ch === 1){ mono.set(audioBuffer.getChannelData(0)); }
  else {
    const c0 = audioBuffer.getChannelData(0), c1 = audioBuffer.getChannelData(1);
    for (let i=0;i<len;i++) mono[i] = (c0[i]+c1[i])/2;
  }
  return mono;
}

function equalPowerFade(pos){ return Math.sin(pos * Math.PI/2); }

function buildEditedBuffer(audioBuffer, regionsSec, xfadeMs){
  const sampleRate = audioBuffer.sampleRate;
  const active = regionsSec.map(r=>({
    start: Math.max(0, Math.round(r.start*sampleRate)),
    end: Math.min(audioBuffer.length, Math.round(r.end*sampleRate))
  })).sort((a,b)=>a.start-b.start);

  const merged = [];
  active.forEach(r=>{
    if (merged.length && r.start <= merged[merged.length-1].end){
      merged[merged.length-1].end = Math.max(merged[merged.length-1].end, r.end);
    } else merged.push({...r});
  });

  const kept = [];
  let cursor = 0;
  merged.forEach(r=>{
    if (r.start > cursor) kept.push([cursor, r.start]);
    cursor = Math.max(cursor, r.end);
  });
  if (cursor < audioBuffer.length) kept.push([cursor, audioBuffer.length]);
  if (kept.length === 0) kept.push([0, audioBuffer.length]);

  const xfadeSamples = Math.round(sampleRate * (xfadeMs || 35) / 1000);
  const numCh = audioBuffer.numberOfChannels;

  const segArrays = kept.map(([segStart, segEnd]) => {
    const segLen = segEnd - segStart;
    const fx = Math.min(xfadeSamples, Math.floor(segLen/2));
    const chans = [];
    for (let c=0;c<numCh;c++) chans.push(audioBuffer.getChannelData(c).slice(segStart, segEnd));
    return {chans, len: segLen, fx};
  });

  let totalLen = segArrays.reduce((a,s)=>a+s.len,0);
  for (let s=0; s<segArrays.length-1; s++) totalLen -= Math.min(segArrays[s].fx, segArrays[s+1].fx);

  const outChannels = [];
  for (let c=0;c<numCh;c++) outChannels.push(new Float32Array(totalLen));

  let writePos = 0;
  for (let s=0; s<segArrays.length; s++){
    const seg = segArrays[s];
    const overlapIn = s>0 ? Math.min(seg.fx, segArrays[s-1].fx) : 0;
    const startAt = writePos - overlapIn;
    for (let c=0;c<numCh;c++){
      const dst = outChannels[c];
      const src = seg.chans[c];
      for (let i=0;i<seg.len;i++){
        let sample = src[i];
        if (overlapIn>0 && i < overlapIn) sample *= equalPowerFade(i/overlapIn);
        const idx = startAt + i;
        if (idx>=0 && idx<dst.length){
          if (overlapIn>0 && i < overlapIn) dst[idx] += sample; else dst[idx] = sample;
        }
      }
      if (s < segArrays.length-1){
        const overlapOut = Math.min(seg.fx, segArrays[s+1].fx);
        for (let i=0;i<overlapOut;i++){
          const idx = startAt + (seg.len - overlapOut) + i;
          if (idx>=0 && idx<dst.length) dst[idx] *= equalPowerFade(1 - i/overlapOut);
        }
      }
    }
    writePos = startAt + seg.len;
  }
  return outChannels;
}

// Simple peak normalization. This is the "Enhance voice" / "Normalize loudness"
// feature. It is NOT true LUFS broadcast-standard loudness normalization —
// real loudness matching (like Adobe/CapCut's "Normalize loudness") needs an
// EBU R128 / LUFS meter implementation. Marked as a clear next step in the README.
function normalizePeak(channels, target){
  target = target || 0.95;
  let peak = 0;
  channels.forEach(ch=>{ for (let i=0;i<ch.length;i++){ const a=Math.abs(ch[i]); if (a>peak) peak=a; } });
  if (peak <= 0) return channels;
  const gain = Math.min(target/peak, 4);
  channels.forEach(ch=>{ for (let i=0;i<ch.length;i++){ ch[i]*=gain; } });
  return channels;
}

// Very lightweight noise reduction: a gentle noise gate that attenuates
// (does not fully mute) very quiet sections, which reduces the perceived
// hiss/hum between words without the artifacts of hard cuts.
// This is a starting point, not a spectral denoiser — see README for
// what a "real" Reduce Noise feature would need (FFT-based spectral subtraction).
function gentleNoiseGate(channels, sr, thresholdDb){
  thresholdDb = thresholdDb === undefined ? -50 : thresholdDb;
  const threshAmp = Math.pow(10, thresholdDb/20);
  const windowSize = Math.max(256, Math.round(sr*0.02));
  channels.forEach(ch=>{
    for (let i=0;i<ch.length;i+=windowSize){
      const end = Math.min(i+windowSize, ch.length);
      let sumSq=0, n=0;
      for (let j=i;j<end;j++){ sumSq+=ch[j]*ch[j]; n++; }
      const rms = Math.sqrt(sumSq/n);
      if (rms < threshAmp){
        const atten = 0.25; // turn quiet noise down instead of muting it
        for (let j=i;j<end;j++) ch[j]*=atten;
      }
    }
  });
  return channels;
}

// Applies a gain (in dB) and linear fade-in/fade-out (in seconds) —
// mirrors the "Volume / Fade in / Fade out" controls in the reference
// premium editors.
function applyVolumeAndFades(channels, sr, gainDb, fadeInSec, fadeOutSec){
  const gain = Math.pow(10, (gainDb||0)/20);
  const fadeInSamples = Math.round((fadeInSec||0) * sr);
  const fadeOutSamples = Math.round((fadeOutSec||0) * sr);
  channels.forEach(ch=>{
    const len = ch.length;
    for (let i=0;i<len;i++){
      let s = ch[i] * gain;
      if (fadeInSamples>0 && i < fadeInSamples) s *= (i/fadeInSamples);
      if (fadeOutSamples>0 && i > len-fadeOutSamples) s *= ((len-i)/fadeOutSamples);
      ch[i] = Math.max(-1, Math.min(1, s));
    }
  });
  return channels;
}

function encodeWav(channels, sr){
  const numCh = channels.length;
  const len = channels[0].length;
  const blockAlign = numCh * 2;
  const dataSize = len * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  function writeStr(offset, str){ for (let i=0;i<str.length;i++) view.setUint8(offset+i, str.charCodeAt(i)); }
  writeStr(0,'RIFF'); view.setUint32(4, 36+dataSize, true); writeStr(8,'WAVE');
  writeStr(12,'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true); view.setUint32(24, sr, true);
  view.setUint32(28, sr*blockAlign, true); view.setUint16(32, blockAlign, true); view.setUint16(34, 16, true);
  writeStr(36,'data'); view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i=0;i<len;i++){
    for (let c=0;c<numCh;c++){
      let s = Math.max(-1, Math.min(1, channels[c][i]));
      s = s < 0 ? s*0x8000 : s*0x7FFF;
      view.setInt16(offset, s, true); offset += 2;
    }
  }
  return new Blob([view], {type:'audio/wav'});
}

function decodeFile(file, actx){
  return new Promise((resolve, reject)=>{
    const reader = new FileReader();
    reader.onload = e => {
      actx.decodeAudioData(e.target.result.slice(0), buf => resolve(buf), err => reject(err));
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

const STRENGTHS = {
  light:  {thresh:-55, minDur:400, pad:90},
  normal: {thresh:-45, minDur:280, pad:70},
  deep:   {thresh:-35, minDur:180, pad:50}
};

// Full one-call pipeline used by both the demo and the dashboard.
async function cleanAudioFile(file, actx, opts){
  opts = opts || {};
  const preset = STRENGTHS[opts.strength || 'normal'];
  const buf = await decodeFile(file, actx);
  const mono = computeMonoPeaks(buf);
  const regions = detectSilence(mono, buf.sampleRate, preset.thresh, preset.minDur, preset.pad, true);
  let outChannels = buildEditedBuffer(buf, regions);
  if (opts.reduceNoise) outChannels = gentleNoiseGate(outChannels, buf.sampleRate, -50);
  if (opts.normalize || opts.enhanceVoice) outChannels = normalizePeak(outChannels, 0.95);
  if (opts.volume || opts.fadeIn || opts.fadeOut){
    outChannels = applyVolumeAndFades(outChannels, buf.sampleRate, opts.volume || 0, opts.fadeIn || 0, opts.fadeOut || 0);
  }
  const blob = encodeWav(outChannels, buf.sampleRate);
  return {
    blob,
    originalDuration: buf.duration,
    newDuration: outChannels[0].length / buf.sampleRate,
    cutsFound: regions.length
  };
}
