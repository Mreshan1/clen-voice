// Pitch Detection Component
// Using Tone.js for pitch detection
import { Tone } from 'tone';

class PitchDetector {
  constructor(audioContext) {
    this.audioContext = audioContext;
    this.analyser = audioContext.createAnalyser();
    this.estimatedPitch = 0;
    this.confidence = 0;
    this.isDetecting = false;
  }

  async getEstimatedPitch(audioBuffer, analysisTime = 1.0) {
    return new Promise((resolve, reject) => {
      const source = this.audioContext.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.analyser);

      const winSize = Math.floor(this.audioContext.sampleRate * 0.02);
      const hopSize = Math.floor(this.audioContext.sampleRate * 0.01);

      const buffer = audioBuffer.getChannelData(0);
      let maxPitch = 0;
      let maxAmplitude = 0;

      for (let i = 0; i <= buffer.length - winSize; i += hopSize) {
        const chunk = buffer.slice(i, i + winSize);
        const { pitch, amplitude } = this.analyzePitch(chunk);

        if (amplitude > 0.01) {
          if (pitch > maxPitch && amplitude > maxAmplitude) {
            maxPitch = pitch;
            maxAmplitude = amplitude;
          }
        }
      }

      const confidence = Math.min(1, maxAmplitude * 2);

      this.estimatedPitch = maxPitch;
      this.confidence = confidence;
      this.isDetecting = true;

      setTimeout(() => {
        this.isDetecting = false;
        resolve({ pitch: maxPitch, confidence: confidence });
      }, analysisTime * 1000);
    });
  }

  analyzePitch(samples) {
    const minPitch = 80;
    const maxPitch = 2000;
    const minAmplitude = 0.001;

    let maxAmplitude = 0;
    let peakIndex = 0;

    for (let i = 0; i < samples.length; i++) {
      const abs = Math.abs(samples[i]);
      if (abs > maxAmplitude) {
        maxAmplitude = abs;
        peakIndex = i;
      }
    }

    if (maxAmplitude < minAmplitude) {
      return { pitch: 0, amplitude: maxAmplitude };
    }

    const duration = samples.length / this.audioContext.sampleRate;
    const frequency = this.audioContext.sampleRate / samples.length;
    const harmonic = this.findFundamentalFrequency(samples, frequency);

    return { pitch: harmonic, amplitude: maxAmplitude };
  }

  findFundamentalFrequency(samples, frequency) {
    const maxLag = Math.min(2048, Math.floor(samples.length / 2));
    let bestLag = 0;
    let bestCorrelation = 0;

    for (let lag = 0; lag < maxLag; lag++) {
      let correlation = 0;

      for (let i = 0; i < samples.length - lag; i++) {
        correlation += samples[i] * samples[i + lag];
      }

      if (Math.abs(correlation) > Math.abs(bestCorrelation)) {
        bestCorrelation = correlation;
        bestLag = lag;
      }
    }

    if (bestLag > 0) {
      return this.audioContext.sampleRate / bestLag;
    }

    return 0;
  }
}

export { PitchDetector };