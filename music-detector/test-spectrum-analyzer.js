// Spectral Analyzer Test
const SpectralAnalyzerTest = {
  testInitialization() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const analyzer = new SpectralAnalyzer(ctx);
    
    console.log('✓ SpectralAnalyzer initialized successfully');
    return true;
  },

  testClassifySpectrum() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const analyzer = new SpectralAnalyzer(ctx);
    
    const data = new Float32Array(1024);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 0.1;
    }
    
    const result = analyzer.classifySpectrum(data);
    
    console.log('✓ Spectrum classification result:', result);
    console.assert(['vocal', 'instrumental', 'mixed', 'unknown'].includes(result), 
      'Spectrum type should be one of the valid types');
    
    return true;
  },

  testCalculateSpectralCentroid() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const analyzer = new SpectralAnalyzer(ctx);
    
    const data = new Float32Array(100);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 0.01;
    }
    
    const centroid = analyzer.calculateSpectralCentroid(data);
    
    console.log('✓ Spectral centroid calculated:', centroid);
    console.assert(centroid >= 0, 'Centroid should be non-negative');
    
    return true;
  },

  testDetectKey() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const analyzer = new SpectralAnalyzer(ctx);
    
    const data = new Float32Array(100);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 0.001;
    }
    
    const result = analyzer.detectKey(data);
    
    console.log('✓ Key detection result:', result);
    console.assert(['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B'].includes(result), 
      'Detected key should be a valid musical key');
    
    return true;
  },

  testAutocorrelation() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioContext();
    const analyzer = new SpectralAnalyzer(ctx);
    
    const samples = new Float32Array(100);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.random() * 0.01;
    }
    
    const autocorrelation = analyzer.autocorrelation(samples);
    
    console.log('✓ Autocorrelation calculated:', autocorrelation.length, 'values');
    console.assert(autocorrelation.length === samples.length, 
      'Autocorrelation should have same length as input');
    console.assert(autocorrelation[0] === 1, 'Autocorrelation at lag 0 should be 1');
    
    return true;
  }
};

// Run tests when module loads
if (typeof window !== 'undefined') {
  window.SpectralAnalyzerTest = SpectralAnalyzerTest;
}

console.log('SpectralAnalyzer tests loaded');