// Voice Separator Component
// Separates vocal and instrumental tracks using spectral processing
import { AudioContext } from 'standard-node-audio-context';
import { PitchDetector } from './pitch-detector.js';
import { SpectralAnalyzer } from './spectral-analyzer.js';

class VoiceSeparator {
  constructor(audioContext) {
    this.audioContext = audioContext;
    this.filterBank = [];
    this.adaptation = [];
    this.pitchDetector = new PitchDetector(audioContext);
    this.spectralAnalyzer = new SpectralAnalyzer(audioContext);
    this.currentSpectrum = null;
    this.referenceSpectrum = null;
  }

  async separate(audioBuffer, params = {}) {
    const {
      musicStrength = 0.5,
      voiceStrength = 0.5,
      pitch = 0,
      tempo = 0
    } = params;

    const result = {
      voiceBuffer: null,
      musicBuffer: null,
      analysis: {
        pitch,
        tempo,
        detectedKey: this.spectralAnalyzer.detectKey(audioBuffer),
        spectrumType: this.classifySpectrum(audioBuffer)
      }
    };

    const samples = this.extractAudioSamples(audioBuffer);
    const mask = this.createVoiceMask(samples, params);

    const voiceBuffer = this.createFilteredBuffer(audioBuffer, mask, 'voice', musicStrength);
    const musicBuffer = this.createFilteredBuffer(audioBuffer, this.inverseMask(mask), 'instrumental', voiceStrength);

    result.voiceBuffer = voiceBuffer;
    result.musicBuffer = musicBuffer;

    return result;
  }

  extractAudioSamples(audioBuffer) {
    const channels = audioBuffer.numberOfChannels;
    const samples = channels > 1 ? new Float32Array(audioBuffer.length) : audioBuffer.getChannelData(0);

    if (channels > 1) {
      let sum = 0;
      for (let i = 0; i < audioBuffer.length; i++) {
        for (let ch = 0; ch < channels; ch++) {
          sum += audioBuffer.getChannelData(ch)[i] / channels;
        }
        samples[i] = sum;
        sum = 0;
      }
    }

    return samples;
  }

  createVoiceMask(samples, params) {
    const maskSize = Math.min(4096, samples.length);
    const mask = new Float32Array(maskSize);

    const vocalEvents = this.extractVocalEvents(samples);
    this.adaptMaskToMusic(mask, vocalEvents, params);
    this.smoothMaskEdges(mask, params.smoothness || 0.1);

    return mask;
  }

  extractVocalEvents(samples) {
    const fftSize = 1024;
    const hopSize = 256;

    const numFrames = Math.floor((samples.length - fftSize) / hopSize) + 1;
    const events = [];

    for (let frame = 0; frame < numFrames; frame++) {
      const start = frame * hopSize;
      const frameSamples = samples.slice(start, start + fftSize);
      const spectrum = this.computeSpectrum(frameSamples);

      const { vocalCandidates, intensity } = this.identifyVocalCandidates(spectrum);

      events.push({
        frame: frame,
        frequency: vocalCandidates.primary,
        intensity: intensity,
        confidence: vocalCandidates.confidence,
        startTime: start / this.audioContext.sampleRate
      });
    }

    return events;
  }

  computeSpectrum(samples) {
    const spectrum = new Float32Array(samples.length / 2);
    const fftSize = samples.length;

    for (let k = 0; k < spectrum.length; k++) {
      let real = 0;
      let imag = 0;

      for (let n = 0; n < fftSize; n++) {
        const angle = -2 * Math.PI * k * n / fftSize;
        real += samples[n] * Math.cos(angle);
        imag += samples[n] * Math.sin(angle);
      }

      spectrum[k] = Math.sqrt(real * real + imag * imag);
    }

    return spectrum;
  }

  identifyVocalCandidates(spectrum) {
    const voiceRange = { min: 80, max: 3000 };
    let primary = 0;
    let maxIntensity = 0;
    let intensity = 0;
    let confidence = 0;
    let candidateCount = 0;

    for (let i = 0; i < spectrum.length; i++) {
      const freq = i * this.audioContext.sampleRate / fftSize;

      if (freq >= voiceRange.min && freq <= voiceRange.max) {
        intensity += spectrum[i];
        candidateCount++;

        if (spectrum[i] > maxIntensity) {
          maxIntensity = spectrum[i];
          primary = freq;
        }
      }
    }

    if (candidateCount > 0) {
      intensity /= candidateCount;
      confidence = Math.min(1, intensity * 100);
    }

    return { primary, intensity, confidence, candidateCount };
  }

  adaptMaskToMusic(mask, vocalEvents, params) {
    const { musicAdaptation = 0.5, smoothing = 0.5 } = params;

    const musicProfile = this.analyzeMusicProfile(vocalEvents);
    this.adaptation = musicProfile.adaptation;

    for (let i = 0; i < mask.length; i++) {
      const freq = i * this.audioContext.sampleRate / mask.length;
      const event = this.getEventForFrequency(vocalEvents, freq);

      let maskValue = this.calculateEventWeight(event);
      maskValue *= musicAdaptation;
      maskValue += (1 - musicAdaptation) * this.getMusicMaskValue(freq, musicProfile);

      mask[i] = maskValue;
    }
  }

  analyzeMusicProfile(vocalEvents) {
    const musicEvents = vocalEvents.map(e => ({
      frequency: e.frequency,
      intensity: e.intensity,
      time: e.startTime
    }));

    const adaptation = [];
    let musicSum = 0;
    let vocalSum = 0;

    for (let i = 0; i < 12; i++) {
      const freqBand = 80 * Math.pow(2, i / 12);
      let musicEnergy = 0;
      let vocalEnergy = 0;
      let count = 0;

      for (const event of musicEvents) {
        if (Math.abs(event.frequency - freqBand) < freqBand * 0.1) {
          musicEnergy += event.intensity;
          vocalEnergy += event.confidence * event.intensity;
          count++;
        }
      }

      adaptation.push({
        frequency: freqBand,
        musicRatio: count > 0 ? musicEnergy / vocalEnergy : 0,
        totalEnergy: musicEnergy + vocalEnergy
      });
    }

    return { adaptation, musicEvents };
  }

  getEventForFrequency(events, freq) {
    let closest = null;
    let minDiff = Infinity;

    for (const event of events) {
      const diff = Math.abs(event.frequency - freq);
      if (diff < minDiff) {
        minDiff = diff;
        closest = event;
      }
    }

    return closest || { frequency: 0, intensity: 0, confidence: 0 };
  }

  calculateEventWeight(event) {
    const baseWeight = 0.1 + (event.intensity * 0.2);
    const freqWeight = Math.min(1, event.frequency / 1000);
    return baseWeight * freqWeight;
  }

  getMusicMaskValue(freq, musicProfile) {
    const bandIndex = Math.floor((freq - 80) / (3000 - 80) * 12) % 12;
    const adaptation = musicProfile.adaptation[bandIndex];
    return Math.min(1, adaptation.musicRatio);
  }

  inverseMask(mask) {
    const inv = new Float32Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
      inv[i] = 1 - mask[i];
    }
    return inv;
  }

  smoothMaskEdges(mask, smoothness = 0.5) {
    const smoothed = new Float32Array(mask.length);
    const radius = Math.floor(mask.length * (1 - smoothness) / 2);

    for (let i = 0; i < mask.length; i++) {
      let sum = 0;
      let count = 0;

      for (let j = Math.max(0, i - radius); j < Math.min(mask.length, i + radius + 1); j++) {
        sum += mask[j];
        count++;
      }

      smoothed[i] = sum / count;
    }

    return smoothed;
  }

  createFilteredBuffer(audioBuffer, mask, type, strength) {
    const filtered = new Float32Array(audioBuffer.length);
    const channels = audioBuffer.numberOfChannels;

    for (let ch = 0; ch < channels; ch++) {
      const original = audioBuffer.getChannelData(ch);
      const freqResponse = this.analyzeFrequencyResponse(mask);

      for (let i = 0; i < original.length; i++) {
        const freq = this.getFrequencyFromSampleIndex(i, audioBuffer.sampleRate);
        const maskIndex = Math.floor(freq / this.audioContext.sampleRate * mask.length);

        let filterGain = maskIndex >= 0 && maskIndex < mask.length ? mask[maskIndex] : 0;
        filterGain *= strength;

        filtered[i] += original[i] * filterGain;
      }
    }

    const filteredBuffer = this.audioContext.createBuffer(channels, filtered.length, audioBuffer.sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      filteredBuffer.getChannelData(ch).set(filtered);
    }

    return filteredBuffer;
  }

  analyzeFrequencyResponse(mask) {
    const response = new Map();

    for (let i = 0; i < mask.length; i++) {
      const freq = i * this.audioContext.sampleRate / mask.length;
      response.set(freq, mask[i]);
    }

    return response;
  }

  getFrequencyFromSampleIndex(sampleIndex, sampleRate) {
    return (sampleIndex / sampleRate) * 22050;
  }

  classifySpectrum(buffer) {
    const spectrum = this.spectralAnalyzer.analyzeSpectrum(buffer);
    return spectrum.spectrumType || 'unknown';
  }
}

export { VoiceSeparator };