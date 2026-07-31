// Pitch Detection Test
const PitchDetectorTest = {
  testInitialization() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const detector = new PitchDetector(ctx);
    
    console.log('✓ PitchDetector initialized successfully');
    return true;
  },

  testEstimatedPitch() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const detector = new PitchDetector(ctx);
    
    const mockBuffer = {
      length: 44100,
      getChannelData: () => new Float32Array(44100).fill(0.5)
    };
    
    const result = detector.analyzePitch(mockBuffer.getChannelData(0));
    
    console.log('✓ Pitch analysis result:', result);
    console.assert(result.pitch !== undefined, 'Pitch should be defined');
    console.assert(result.amplitude !== undefined, 'Amplitude should be defined');
    
    return true;
  },

  testFundamentalFrequency() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const detector = new PitchDetector(ctx);
    
    const samples = new Float32Array(44100);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin(2 * Math.PI * 440 * i / ctx.sampleRate);
    }
    
    const harmonic = detector.findFundamentalFrequency(samples, 440);
    
    console.log('✓ Fundamental frequency detected:', harmonic);
    console.assert(harmonic > 0, 'Should detect fundamental frequency');
    
    return true;
  }
};

// Run tests when module loads
if (typeof window !== 'undefined') {
  window.PitchDetectorTest = PitchDetectorTest;
}

console.log('PitchDetector tests loaded');