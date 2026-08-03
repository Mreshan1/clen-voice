/* ============================================================================
   Clean Voice — audio processing Web Worker
   ----------------------------------------------------------------------------
   Runs the DSP pipeline off the main thread so long files don't freeze the UI.
   The worker imports dsp.js (pure functions) and communicates via structured
   clone: Float32Array channels in, processed channels + WAV ArrayBuffer out,
   with progress messages in between.

   Protocol:
     in:  { id, action: 'clean'|'detect', channels, sampleRate, opts }
     out: { id, ok:true, channels, sampleRate, wav, result }   (clean)
          { id, ok:true, result }                              (detect)
          { id, ok:false, error }
     progress: { id, progress: 0..100, phase }
   ========================================================================== */

importScripts('dsp.js');

self.onmessage = function(e){
  const msg = e.data || {};
  const { id, action, channels, sampleRate, opts } = msg;
  const post = payload => self.postMessage(Object.assign({ id }, payload));

  try {
    if (action === 'detect'){
      const result = analyzeOnly(channels, sampleRate, opts);
      post({ ok: true, result });
      return;
    }

    if (action === 'noise'){
      // Apply noise reduction only (spectral gate when a profile is supplied,
      // otherwise the gentle gate). No detection/cutting — pure processor.
      let outChannels = channels.map(ch => ch.slice());
      post({ progress: 10, phase: 'Preparing noise reduction' });
      if (opts && opts.profile && opts.profile.mag){
        outChannels = spectralNoiseReduction(outChannels, sampleRate, opts.profile,
          opts.amount, opts.attackMs, opts.releaseMs);
        post({ progress: 85, phase: 'Suppressing noise floor' });
      } else {
        outChannels = gentleNoiseGate(outChannels, sampleRate,
          opts && opts.noiseFloor != null ? opts.noiseFloor : -50,
          opts && opts.noiseAmount != null ? opts.noiseAmount : 70);
        post({ progress: 85, phase: 'Gating hiss' });
      }
      post({ progress: 100, phase: 'Done', ok: true, channels: outChannels, sampleRate });
      return;
    }

    if (action === 'master'){
      // Apply the mastering chain only (tone stack / compressor / limiter /
      // normalize / volume / fades). No detection — pure processor.
      let outChannels = channels.map(ch => ch.slice());
      post({ progress: 15, phase: 'Tone shaping' });
      outChannels = applyMastering(outChannels, sampleRate, opts || {});
      post({ progress: 95, phase: 'Finalizing' });
      post({ progress: 100, phase: 'Done', ok: true, channels: outChannels, sampleRate });
      return;
    }

    if (action === 'clean'){
      const preset = STRENGTHS[opts && opts.strength || 'normal'];
      post({ progress: 5, phase: 'Analyzing waveform' });
      const mono = computeMono(channels);

      const silenceRegions = detectSilence(mono, sampleRate, preset.thresh, preset.minDur, preset.pad, true);
      post({ progress: 30, phase: 'Finding silences (' + silenceRegions.length + ')' });

      let breathRegions = [];
      if (opts && opts.removeBreaths){
        breathRegions = detectBreaths(mono, sampleRate, breathOptionsFor(mono, sampleRate, preset, opts.breathSensitivity));
        post({ progress: 45, phase: 'Detecting breaths (' + breathRegions.length + ')' });
      }

      let noiseRegions = [];
      if (opts && (opts.reduceNoise || opts.showNoise)){
        noiseRegions = detectNoiseRegions(mono, sampleRate, { hiDb: preset.thresh + 5 });
        post({ progress: 55, phase: 'Scanning noise (' + noiseRegions.length + ')' });
      }

      let removed = silenceRegions.slice();
      if (breathRegions.length){
        removed = removed.concat(breathRegions.filter(r => !silenceRegions.some(s =>
          r.start >= s.start - 0.001 && r.end <= s.end + 0.001)));
      }

      post({ progress: 65, phase: 'Cutting ' + removed.length + ' regions' });
      let outChannels = buildEditedBuffer(channels, sampleRate, removed);

      if (opts && opts.reduceNoise){
        outChannels = gentleNoiseGate(outChannels, sampleRate,
          opts.noiseFloor == null ? -50 : opts.noiseFloor,
          opts.noiseAmount == null ? 70 : opts.noiseAmount);
        post({ progress: 80, phase: 'Reducing hiss' });
      }
      if (opts && opts.enhanceVoice){
        outChannels = voiceEnhance(outChannels, sampleRate);
        post({ progress: 90, phase: 'Enhancing voice' });
      } else if (opts && opts.normalize){
        outChannels = normalizePeak(outChannels, 0.95);
      }
      if (opts && (opts.volume || opts.fadeIn || opts.fadeOut)){
        outChannels = applyVolumeAndFades(outChannels, sampleRate,
          opts.volume || 0, opts.fadeIn || 0, opts.fadeOut || 0);
      }

      const origDur = mono.length / sampleRate;
      const newDur = outChannels[0].length / sampleRate;
      const wav = encodeWav(outChannels, sampleRate);

      const silenceDur = silenceRegions.reduce((a, r) => a + (r.end - r.start), 0);
      const breathDur = breathRegions.reduce((a, r) => a + (r.end - r.start), 0);
      const noiseDur = noiseRegions.reduce((a, r) => a + (r.end - r.start), 0);

      post({
        ok: true,
        progress: 100,
        phase: 'Done',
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
      });
      return;
    }

    post({ ok: false, error: 'Unknown action: ' + action });
  } catch (err){
    post({ ok: false, error: String(err && err.stack || err) });
  }
};
// Detection-only pass (no audio mutation) used by the landing-page demo and
// the studio's "Analyze" workflow to colorize regions before applying cuts.
// Custom controls are honored: threshold, minSilence, padding, trimEdges,
// removeBreaths, breathSensitivity. Falls back to STRENGTHS presets.
function analyzeOnly(channels, sampleRate, opts){
  opts = opts || {};
  const preset = STRENGTHS[opts.strength || 'normal'];
  const thresh = opts.threshold != null ? opts.threshold : preset.thresh;
  const minDur = opts.minSilence != null ? opts.minSilence : preset.minDur;
  const pad = opts.padding != null ? opts.padding : preset.pad;
  const trimEdges = opts.trimEdges !== false;
  const mono = computeMono(channels);
  const silence = detectSilence(mono, sampleRate, thresh, minDur, pad, trimEdges);
  const breath = opts.removeBreaths ? detectBreaths(mono, sampleRate, breathOptionsFor(mono, sampleRate, preset, opts.breathSensitivity)) : [];
  const noise = detectNoiseRegions(mono, sampleRate, { hiDb: thresh + 5 });
  const duration = mono.length / sampleRate;
  return {
    duration,
    silence,
    breath,
    noise,
    counts: {
      silence: silence.length,
      breath: breath.length,
      noise: noise.length
    }
  };
}
