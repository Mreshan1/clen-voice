// Music Detector — Complete Voice/Musical Background Separator Engine
import { AudioContext } from 'standard-node-audio-context';
import { PitchDetector } from './components/pitch-detector.js';
import { SpectralAnalyzer } from './components/spectral-analyzer.js';
import { VoiceSeparator } from './components/voice-separator.js';

class MusicDetector {
  constructor() {
    this.audioContext = null;
    this.source = null;
    this.analyser = null;
    this.pitchDetector = null;
    this.spectralAnalyzer = null;
    this.voiceSeparator = null;
    this.originalAudioBuffer = null;
    this.isProcessing = false;
  }

  async initialize() {
    try {
      this.audioContext = new AudioContext();
      this.pitchDetector = new PitchDetector(this.audioContext);
      this.spectralAnalyzer = new SpectralAnalyzer(this.audioContext);
      this.voiceSeparator = new VoiceSeparator(this.audioContext);
      return true;
    } catch (error) {
      console.error('Failed to initialize MusicDetector:', error);
      return false;
    }
  }

  async loadAudio(file) {
    if (!this.audioContext) {
      await this.initialize();
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      this.originalAudioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
      return true;
    } catch (error) {
      console.error('Failed to load audio:', error);
      return false;
    }
  }

  async analyzeMusicspectrum() {
    if (!this.originalAudioBuffer) return null;

    const pitch = await this.pitchDetector.getEstimatedPitch(this.originalAudioBuffer);
    const spectralData = this.spectralAnalyzer.analyzeSpectrum(this.originalAudioBuffer);
    const tempo = this.spectralAnalyzer.analyzeTempo(this.originalAudioBuffer);
    const key = this.spectralAnalyzer.detectKey(this.originalAudioBuffer);

    return {
      pitch: pitch,
      spectralProfile: spectralData,
      tempo: tempo,
      key: key
    };
  }

  async separateVoice(musicStrength = 50, voiceStrength = 50) {
    if (!this.originalAudioBuffer || !this.voiceSeparator) return null;

    this.isProcessing = true;

    const analysis = await this.analyzeMusicspectrum();
    const separatorParams = {
      musicStrength: musicStrength / 100,
      voiceStrength: voiceStrength / 100,
      pitch: analysis.pitch,
      tempo: analysis.tempo
    };

    try {
      const { voiceBuffer, musicBuffer } = await this.voiceSeparator.separate(
        this.originalAudioBuffer,
        separatorParams
      );

      const results = {
        voiceBuffer,
        musicBuffer,
        original: this.originalAudioBuffer,
        analysis,
        settings: separatorParams
      };

      return results;
    } catch (error) {
      console.error('Voice separation failed:', error);
      return null;
    } finally {
      this.isProcessing = false;
    }
  }

  playBuffer(buffer) {
    if (!this.audioContext) return;

    const source = this.audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(this.audioContext.destination);
    source.start();

    return source;
  }

  isCurrentlyProcessing() {
    return this.isProcessing;
  }

  getEstimatedPitch(audioBuffer) {
    return this.pitchDetector.getEstimatedPitch(audioBuffer);
  }

  analyzeSpectrum(audioBuffer) {
    return this.spectralAnalyzer.analyzeSpectrum(audioBuffer);
  }

  analyzeTempo(audioBuffer) {
    return this.spectralAnalyzer.analyzeTempo(audioBuffer);
  }

  detectKey(audioBuffer) {
    return this.spectralAnalyzer.detectKey(audioBuffer);
  }
}

export default MusicDetector;
export { PitchDetector, SpectralAnalyzer, VoiceSeparator };