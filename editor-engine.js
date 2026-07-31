/* ============================================================================
   Clean Voice — audio engine (browser layer)
   ----------------------------------------------------------------------------
   This file is the main-thread entry point used by every page. It loads the
   pure DSP core (dsp.js) and adds the browser-only pieces: decoding files to
   AudioBuffers, and running the cleanup pipeline — preferably in a Web Worker
   (audio-worker.js) so the UI stays responsive, with an automatic synchronous
   fallback when Workers aren't available (e.g. file:// in some browsers).

   Public API (kept stable so existing pages keep working):
     formatTime(s)
     decodeFile(file, actx) -> Promise<AudioBuffer>
     cleanAudioFile(file, actx, opts) -> Promise<{
        blob, originalDuration, newDuration, cutsFound, timeSaved,
        silenceRemoved, silenceCuts, breathsRemoved, breathCuts,
        noiseRemoved, noiseCuts, regions: {silence, breath, noise} }>
     detectSilence / computeMonoPeaks / buildEditedBuffer / normalizePeak /
     gentleNoiseGate / applyVolumeAndFades / encodeWav / STRENGTHS  (via dsp.js)
     analyzeFile(file, actx, opts) -> detection-only result for the landing demo
   ========================================================================== */

/* ---- decode --------------------------------------------------------------- */

function decodeFile(file, actx){
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      actx.decodeAudioData(e.target.result.slice(0), buf => resolve(buf), err => reject(err));
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

/* ---- compat wrappers over dsp.js ------------------------------------------ */

// Extract mono Float32Array from an AudioBuffer (any channel count).
function computeMonoPeaks(audioBuffer){
  const channels = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++){
    channels.push(audioBuffer.getChannelData(c));
  }
  return computeMono(channels);
}

/* ---- worker orchestration -------------------------------------------------- */

let _worker = null;
let _workerBusy = false;
const _workerQueue = [];

function getWorker(){
  if (_worker) return _worker;
  try {
    _worker = new Worker('audio-worker.js');
  } catch (e) {
    return null;
  }
  return _worker;
}

// Run { action, channels, sampleRate, opts } on the worker. Resolves with the
// worker's payload. Falls back to a synchronous main-thread computation when
// the worker is unavailable. Progress callbacks fire when supported.
function runPipeline(action, channels, sampleRate, opts, onProgress){
  return new Promise((resolve, reject) => {
    const w = getWorker();
    if (!w){
      // Synchronous fallback (file:// or blocked worker creation).
      try {
        const out = runCleanPipeline(channels, sampleRate, opts);
        if (action === 'detect'){
          const mono = computeMono(channels);
          const preset = STRENGTHS[opts.strength || 'normal'];
          resolve({
            ok: true,
            result: {
              duration: mono.length / sampleRate,
              silence: detectSilence(mono, sampleRate, preset.thresh, preset.minDur, preset.pad, true),
              breath: opts.removeBreaths ? detectBreaths(mono, sampleRate, breathOptionsFor(mono, sampleRate, preset, opts.breathSensitivity)) : [],
              noise: detectNoiseRegions(mono, sampleRate, { hiDb: preset.thresh + 5 }),
              counts: {}
            }
          });
          return;
        }
        resolve({ ok: true, channels: out.channels, sampleRate, wav: out.wav, result: out.result });
      } catch (err){
        reject(err);
      }
      return;
    }

    const id = 'job_' + (Date.now().toString(36)) + '_' + Math.random().toString(36).slice(2, 7);

    const handler = e => {
      const m = e.data;
      if (!m || m.id !== id) return;
      if (m.progress !== undefined && typeof onProgress === 'function'){
        onProgress(m.progress, m.phase);
        return;
      }
      w.removeEventListener('message', handler);
      w.removeEventListener('error', errHandler);
      _workerBusy = false;
      const next = _workerQueue.shift();
      if (next) next();
      if (m.ok) resolve(m);
      else reject(new Error(m.error || 'Processing failed'));
    };
    const errHandler = err => {
      w.removeEventListener('message', handler);
      w.removeEventListener('error', errHandler);
      _workerBusy = false;
      const next = _workerQueue.shift();
      if (next) next();
      reject(err);
    };

    w.addEventListener('message', handler);
    w.addEventListener('error', errHandler);

    const send = () => {
      _workerBusy = true;
      w.postMessage({ id, action, channels, sampleRate, opts }, channels.map(c => c.buffer));
    };
    if (_workerBusy) _workerQueue.push(send);
    else send();
  });
}

/* ---- high-level API -------------------------------------------------------- */

// Clean a file. Returns stats + a WAV Blob. Runs in the worker when possible.
async function cleanAudioFile(file, actx, opts){
  opts = opts || {};
  const buf = await decodeFile(file, actx);
  const channels = [];
  for (let c = 0; c < buf.numberOfChannels; c++){
    channels.push(buf.getChannelData(c).slice());
  }
  const payload = await runPipeline('clean', channels, buf.sampleRate, opts);
  const outChannels = payload.channels;
  const blob = new Blob([payload.wav], { type: 'audio/wav' });
  const r = payload.result;
  return {
    blob,
    originalDuration: r.originalDuration,
    newDuration: r.newDuration,
    cutsFound: r.cutsFound,
    timeSaved: r.timeSaved,
    silenceRemoved: r.silenceRemoved,
    silenceCuts: r.silenceCuts,
    breathsRemoved: r.breathsRemoved,
    breathCuts: r.breathCuts,
    noiseRemoved: r.noiseRemoved,
    noiseCuts: r.noiseCuts,
    regions: r.regions,
    buffer: makeBuffer(outChannels, buf.sampleRate)
  };
}

// Detection-only pass (no audio mutation): used by the landing demo to color
// the original waveform with silence/breath/noise regions before cleaning.
async function analyzeFile(file, actx, opts){
  opts = opts || {};
  const buf = await decodeFile(file, actx);
  const channels = [];
  for (let c = 0; c < buf.numberOfChannels; c++){
    channels.push(buf.getChannelData(c).slice());
  }
  const payload = await runPipeline('detect', channels, buf.sampleRate, opts);
  return {
    duration: payload.result.duration,
    silence: payload.result.silence,
    breath: payload.result.breath,
    noise: payload.result.noise,
    counts: payload.result.counts,
    buffer: buf
  };
}

// Clean an already-decoded AudioBuffer (no re-decode). Same result shape as
// cleanAudioFile. Useful for the landing demo and editor quick-clean.
async function cleanBuffer(buffer, opts){
  opts = opts || {};
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++){
    channels.push(buffer.getChannelData(c).slice());
  }
  const payload = await runPipeline('clean', channels, buffer.sampleRate, opts);
  const r = payload.result;
  return {
    blob: new Blob([payload.wav], { type: 'audio/wav' }),
    originalDuration: r.originalDuration,
    newDuration: r.newDuration,
    cutsFound: r.cutsFound,
    timeSaved: r.timeSaved,
    silenceRemoved: r.silenceRemoved,
    silenceCuts: r.silenceCuts,
    breathsRemoved: r.breathsRemoved,
    breathCuts: r.breathCuts,
    noiseRemoved: r.noiseRemoved,
    noiseCuts: r.noiseCuts,
    regions: r.regions,
    buffer: makeBuffer(payload.channels, buffer.sampleRate)
  };
}

// Detection-only pass over an already-decoded AudioBuffer (no audio mutation).
async function analyzeBuffer(buffer, opts){
  opts = opts || {};
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++){
    channels.push(buffer.getChannelData(c).slice());
  }
  const payload = await runPipeline('detect', channels, buffer.sampleRate, opts);
  return {
    duration: payload.result.duration,
    silence: payload.result.silence,
    breath: payload.result.breath,
    noise: payload.result.noise,
    counts: payload.result.counts,
    buffer
  };
}

// Build an AudioBuffer from Float32Array channels (for playback after edits).
function makeBuffer(channels, sampleRate){
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  const ctx = getSharedAudioContext();
  const b = ctx.createBuffer(channels.length, channels[0].length, sampleRate);
  channels.forEach((c, i) => b.copyToChannel(c, i));
  return b;
}

/* ---- shared AudioContext --------------------------------------------------- */

let _sharedCtx = null;

// One AudioContext for the whole page — creating one per play/process call
// hits Chrome's ~6-context limit and leaks memory.
function getSharedAudioContext(){
  if (_sharedCtx) return _sharedCtx;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  _sharedCtx = new Ctx();
  return _sharedCtx;
}
