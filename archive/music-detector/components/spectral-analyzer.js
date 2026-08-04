// Spectral Analyzer Component
// Analyzes audio spectrum for musical content detection
import { AudioContext } from 'standard-node-audio-context';

class SpectralAnalyzer {
  constructor(audioContext) {
    this.audioContext = audioContext;
    this.convolver = this.audioContext.createConvolver();
    this.analyser = this.audioContext.createAnalyser();
    this.filter = this.audioContext.createBiquadFilter();
  }

  analyzeSpectrum(audioBuffer) {
    const channels = audioBuffer.numberOfChannels;
    const samples = channels > 1 ?
      this.combineChannels(this.getChannelDataForFrequency(audioBuffer, 0)) :
      this.getChannelDataForFrequency(audioBuffer, 0);

    const freqs = [];
    const amps = [];

    const fftSize = 1024;
    const bufferLength = this.analyser.frequencyBinCount;
    const sampleFrequency = this.audioContext.sampleRate / 2;

    for (let i = 0; i < bufferLength; i++) {
      const freq = i * sampleFrequency / fftSize;
      freqs.push(freq);
      amps.push(0);
    }

    const smoothFactor = 0.2;

    const analyzer = new OfflineAudioContext(1, audioBuffer.length);
    const source = analyzer.createBufferSource();
    source.buffer = audioBuffer;

    const splitter = analyzer.createChannelMerger(2);
    source.connect(splitter, 0, 0);
    source.connect(splitter, 0, 1);

    const scale = analyzer.createGain();
    scale.gain.setValueAtTime(1.0, analyzer.currentTime);

    splitter.connect(scale, 0);

    const merger = analyzer.createChannelMerger(2);
    scale.connect(merger, 0, 0);

    const gain1 = analyzer.createGain();
    const gain2 = analyzer.createGain();
    gain1.gain.setValueAtTime(0.5, analyzer.currentTime);
    gain2.gain.setValueAtTime(0.5, analyzer.currentTime);

    merger.connect(gain1, 0, 0);
    merger.connect(gain2, 0, 0);

    const convolver1 = analyzer.createConvolver();
    const convolver2 = analyzer.createConvolver();

    gain1.connect(convolver1);
    gain2.connect(convolver2);

    const analyser1 = analyzer.createAnalyser();
    const analyser2 = analyzer.createAnalyser();

    convolver1.connect(analyser1);
    convolver2.connect(analyser2);

    const gainOut = analyzer.createGain();
    gainOut.gain.setValueAtTime(1.0, analyzer.currentTime);

    analyser1.connect(gainOut);
    analyser2.connect(gainOut);

    const outputGain = analyzer.createAnalyser();
    gainOut.connect(outputGain);

    outputGain.fftSize = fftSize;

    const bufferLength = outputGain.frequencyBinCount;
    const data = new Float32Array(bufferLength);

    outputGain.getFloatFrequencyData(data);

    const peaks = [];
    const spectralProfile = {
      freqs: [],
      amps: [],
      key: this.detectKey(data),
      spectrumType: this.classifySpectrum(data)
    };

    for (let i = 0; i < Math.min(100, bufferLength); i++) {
      const logFreq = Math.log10(freqs[i]);
      spectralProfile.freqs.push(logFreq);
      spectralProfile.amps.push(data[i]);
    }

    return spectralProfile;
  }

  analyzeTempo(audioBuffer) {
    const mfcc = this.extractMFCC(audioBuffer);
    const tempo = this.calculateTempoFromMFCC(mfcc);
    return tempo;
  }

  detectKey(audioData) {
    const keyWeights = {
      C: 0, Cs: 0, D: 0, Ds: 0, E: 0, F: 0, Fs: 0, G: 0, Gs: 0, A: 0, As: 0, B: 0
    };

    const ranges = [
      { start: 261.63, end: 277.18, key: 'C' }, // C major
      { start: 277.18, end: 293.66, key: 'Cs' }, // C# major
      { start: 293.66, end: 311.13, key: 'D' }, // D major
      { start: 311.13, end: 329.63, key: 'Ds' }, // D# major
      { start: 329.63, end: 349.23, key: 'E' }, // E major
      { start: 349.23, end: 369.99, key: 'F' }, // F major
      { start: 369.99, end: 392.00, key: 'Fs' }, // F# major
      { start: 392.00, end: 415.30, key: 'G' }, // G major
      { start: 415.30, end: 440.00, key: 'Gs' }, // G# major
      { start: 440.00, end: 466.16, key: 'A' }, // A major
      { start: 466.16, end: 493.88, key: 'As' }, // A# major
      { start: 493.88, end: 523.25, key: 'B' }  // B major
    ];

    const pitches = [];
    for (let i = 0; i < audioData.length; i++) {
      const freq = 440 * Math.pow(2, (i - 33) / 12);
      pitches.push(freq);
    }

    const energyDistribution = [];
    for (let i = 0; i < audioData.length; i++) {
      const amplitude = Math.sqrt(audioData[i] * audioData[i]);
      energyDistribution.push(amplitude);
    }

    let maxEnergyIndex = 0;
    let maxEnergy = 0;
    for (let i = 0; i < energyDistribution.length; i++) {
      if (energyDistribution[i] > maxEnergy) {
        maxEnergy = energyDistribution[i];
        maxEnergyIndex = i;
      }
    }

    const primaryFreq = pitches[maxEnergyIndex];
    for (const range of ranges) {
      if (primaryFreq >= range.start && primaryFreq <= range.end) {
        return range.key;
      }
    }

    return 'C';
  }

  classifySpectrum(audioData) {
    if (!audioData || audioData.length === 0) return 'unknown';

    const dominantFreqs = this.getDominantFrequencies(audioData);
    const spectralCentroid = this.calculateSpectralCentroid(audioData);
    const spectralFlux = this.calculateSpectralFlux(audioData);

    if (spectralFlux > 0.1 && spectralCentroid > 5000) {
      return 'vocal';
    } else if (spectralFlux < 0.05 && spectralCentroid < 2000) {
      return 'instrumental';
    } else {
      return 'mixed';
    }
  }

  getDominantFrequencies(audioData) {
    const freqs = [];
    const amps = [];

    for (let i = 0; i < Math.min(32, audioData.length); i++) {
      const freq = 440 * Math.pow(2, (i - 33) / 12);
      freqs.push(freq);
      amps.push(Math.sqrt(audioData[i] * audioData[i]));
    }

    const sorted = freqs.map((f, idx) => ({ freq: f, amp: amps[idx] }))
      .filter(item => item.amp > 0)
      .sort((a, b) => b.amp - a.amp);

    return sorted.slice(0, 10).map(item => item.freq);
  }

  calculateSpectralCentroid(audioData) {
    const freqs = [];
    let totalEnergy = 0;
    let weightedSum = 0;

    for (let i = 0; i < Math.min(100, audioData.length); i++) {
      const freq = 440 * Math.pow(2, (i - 33) / 12);
      const amplitude = Math.sqrt(audioData[i] * audioData[i]);
      freqs.push(freq);
      totalEnergy += amplitude;
      weightedSum += freq * amplitude;
    }

    if (totalEnergy === 0) return 0;
    return weightedSum / totalEnergy;
  }

  calculateSpectralFlux(audioData, previousData = null) {
    if (!previousData) return 0;

    let flux = 0;
    for (let i = 0; i < Math.min(audioData.length, previousData.length); i++) {
      const diff = audioData[i] - previousData[i];
      flux += diff * diff;
    }

    flux = Math.sqrt(flux);
    return flux / Math.sqrt(audioData.length);
  }

  extractMFCC(audioBuffer) {
    const samples = this.getChannelDataForFrequency(audioBuffer, 0);
    const coefficients = [];

    const frameSize = 1024;
    const frameStep = 512;
    const numCoeffs = 13;

    const numFrames = Math.floor((samples.length - frameSize) / frameStep) + 1;

    for (let coeff = 0; coeff < numCoeffs; coeff++) {
      const frameCoeffs = [];
      for (let frame = 0; frame < numFrames; frame++) {
        const start = frame * frameStep;
        const frameData = samples.slice(start, start + frameSize);
        const mfcc = this.mfccAnalysis(frameData, coeff);
        frameCoeffs.push(mfcc);
      }
      coefficients.push(frameCoeffs);
    }

    return coefficients;
  }

  mfccAnalysis(frame, coeff) {
    const window = this.hannWindow(frame.length);
    const multiplied = frame.map((val, i) => val * window[i]);

    const fft = this.fftTransform(multiplied);
    const magnitudeSpectrum = fft.map(val => Math.abs(val));

    if (coeff === 0) {
      return this.logEnergy(magnitudeSpectrum);
    }

    return this.mfccCoefficients(magnitudeSpectrum, coeff);
  }

  hannWindow(length) {
    const window = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      window[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (length - 1)));
    }
    return window;
  }

  fftTransform(samples) {
    const outputLength = samples.length / 2 + 1;
    const output = new ComplexArray(outputLength);

    const magnitude = new Float32Array(outputLength);
    const phase = new Float32Array(outputLength);

    for (let k = 0; k < outputLength; k++) {
      let real = 0;
      let imag = 0;

      for (let n = 0; n < samples.length; n++) {
        real += samples[n] * Math.cos(2 * Math.PI * k * n / samples.length);
        imag -= samples[n] * Math.sin(2 * Math.PI * k * n / samples.length);
      }

      output.real[k] = real;
      output.imag[k] = imag;
      magnitude[k] = Math.sqrt(real * real + imag * imag);
      phase[k] = Math.atan2(imag, real);
    }

    return output;
  }

  logEnergy(magnitudeSpectrum) {
    let sum = 0;
    for (const mag of magnitudeSpectrum) {
      sum += mag * mag;
    }
    return Math.log10(1 + sum);
  }

  mfccCoefficients(magnitudeSpectrum, coeff) {
    const dct = [];
    const c = 1 / Math.sqrt(2);

    for (let k = 0; k < magnitudeSpectrum.length; k++) {
      let sum = 0;

      for (let n = 0; n < Math.min(13, magnitudeSpectrum.length); n++) {
        const theta = Math.PI * (n + 1) * (k + 1) / 26;
        const weight = n === 0 ? c : 1;
        sum += weight * magnitudeSpectrum[n] * Math.cos(theta);
      }

      dct.push(sum);
    }

    return dct[coeff];
  }

  calculateTempoFromMFCC(mfccCoefficients) {
    if (!mfccCoefficients || mfccCoefficients.length === 0) return 0;

    const autocorrelation = this.autocorrelation(mfccCoefficients.flat());

    let tempo = 0;
    for (let lag = 200; lag < 600; lag++) {
      if (autocorrelation[lag] > autocorrelation[tempo]) {
        tempo = lag;
      }
    }

    return tempo;
  }

  autocorrelation(samples) {
    const n = samples.length;
    const r = new Float32Array(n);

    for (let k = 0; k < n; k++) {
      let sum = 0;
      for (let i = 0; i < n - k; i++) {
        sum += samples[i] * samples[i + k];
      }
      r[k] = sum / (n - k);
    }

    return r;
  }

  combineChannels(channels) {
    const mono = new Float32Array(Math.floor((channels[0].length + channels[1].length) / 2));
    for (let i = 0; i < channels.length; i++) {
      mono[i] = (channels[0][i] + channels[1][i]) / 2;
    }
    return mono;
  }

  getChannelDataForFrequency(audioBuffer, channel) {
    return audioBuffer.getChannelData(channel);
  }
}

export { SpectralAnalyzer };