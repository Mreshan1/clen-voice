// Voice Separator Test
const VoiceSeparatorTest = {
  testInitialization() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const separator = new VoiceSeparator(ctx);
    
    console.log('✓ VoiceSeparator initialized successfully');
    return true;
  },

  testCreateInverseMask() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const separator = new VoiceSeparator(ctx);
    
    const originalMask = new Float32Array([0.1, 0.5, 0.9, 0.3, 0.7]);
    const inverted = separator.inverseMask(originalMask);
    
    console.log('✓ Mask inverted:', Array.from(inverted));
    console.assert(inverted.length === originalMask.length, 
      'Inverted mask should have same length');
    console.assert(inverted[0] === 0.9, 'Inverted mask should be 1 - original');
    console.assert(inverted[1] === 0.5, 'Inverted mask should preserve middle values');
    
    return true;
  },

  testSmoothMaskEdges() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const separator = new VoiceSeparator(ctx);
    
    const originalMask = new Float32Array([0, 0, 0.5, 0.5, 0, 0]);
    const smoothed = separator.smoothMaskEdges(originalMask, 0.5);
    
    console.log('✓ Mask smoothed:', Array.from(smoothed));
    console.assert(smoothed.length === originalMask.length, 
      'Smoothed mask should have same length');
    console.assert(smoothed[1] > 0, 'Edge values should be smoothed');
    console.assert(smoothed[2] > 0.5, 'Middle values should be preserved or increased');
    
    return true;
  },

  testIdentifyVocalCandidates() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const separator = new VoiceSeparator(ctx);
    
    const fftSize = 1024;
    const spectrum = new Float32Array(fftSize / 2);
    for (let i = 0; i < spectrum.length; i++) {
      spectrum[i] = Math.random() * 0.1;
    }
    
    const result = separator.identifyVocalCandidates(spectrum);
    
    console.log('✓ Vocal candidates identified:', result);
    console.assert(result.primary !== undefined, 'Primary frequency should be defined');
    console.assert(result.intensity !== undefined, 'Intensity should be defined');
    console.assert(result.confidence !== undefined, 'Confidence should be defined');
    
    return true;
  },

  testCalculateEventWeight() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const separator = new VoiceSeparator(ctx);
    
    const event = { frequency: 500, intensity: 0.3, confidence: 0.8 };
    const weight = separator.calculateEventWeight(event);
    
    console.log('✓ Event weight calculated:', weight);
    console.assert(weight >= 0 && weight <= 1, 'Weight should be between 0 and 1');
    console.assert(weight > 0.1, 'Weight should have base threshold');
    
    return true;
  }
};

// Run tests when module loads
if (typeof window !== 'undefined') {
  window.VoiceSeparatorTest = VoiceSeparatorTest;
}

console.log('VoiceSeparator tests loaded');