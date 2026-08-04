/**
 * CLEAN VOICE - MAIN ENTRY POINT
 * Loads all core modules and initializes the application
 */

// Load order matters - dependencies first
(function() {
    'use strict';
    
    // Check if running in browser
    if (typeof window === 'undefined') return;
    
    console.log('Clean Voice v1.0.0 initializing...');
    
    // Create script loader
    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error(`Failed to load: ${src}`));
            document.head.appendChild(script);
        });
    }
    
    // Initialize when DOM is ready
    async function init() {
        try {
            // Core modules are loaded via script tags in HTML
            // Verify they exist
            if (typeof CONFIG === 'undefined') throw new Error('CONFIG not loaded');
            if (typeof Utils === 'undefined') throw new Error('Utils not loaded');
            if (typeof Auth === 'undefined') throw new Error('Auth not loaded');
            if (typeof AudioProcessor === 'undefined') throw new Error('AudioProcessor not loaded');
            if (typeof WaveformRenderer === 'undefined') throw new Error('WaveformRenderer not loaded');
            if (typeof EditorEngine === 'undefined') throw new Error('EditorEngine not loaded');
            
            console.log('All core modules loaded successfully');
            
            // Initialize auth
            Auth.init();
            
            // Initialize waveform renderer if canvas exists
            const canvas = document.getElementById('waveform-canvas');
            if (canvas) {
                WaveformRenderer.init(canvas);
            }
            
            // Initialize editor engine if on editor page
            if (document.getElementById('editor-app')) {
                EditorEngine.init();
                setupEditorPage();
            }
            
            // Setup demo page if on index
            if (document.getElementById('demo-upload')) {
                setupDemoPage();
            }
            
            console.log('Clean Voice initialized');
        } catch (error) {
            console.error('Initialization error:', error);
        }
    }
    
    // Setup editor page functionality
    function setupEditorPage() {
        const fileInput = document.getElementById('audio-upload');
        const detectBtn = document.getElementById('detect-btn');
        const processBtn = document.getElementById('process-btn');
        const exportBtn = document.getElementById('export-btn');
        const playBtn = document.getElementById('play-btn');
        
        // File upload handler
        if (fileInput) {
            fileInput.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (file && file.type.startsWith('audio/')) {
                    await EditorEngine.loadAudio(file);
                }
            });
        }
        
        // Drag and drop
        const dropZone = document.querySelector('.upload-area');
        if (dropZone) {
            ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
                dropZone.addEventListener(eventName, preventDefaults, false);
            });
            
            function preventDefaults(e) {
                e.preventDefault();
                e.stopPropagation();
            }
            
            ['dragenter', 'dragover'].forEach(eventName => {
                dropZone.addEventListener(eventName, () => dropZone.classList.add('dragover'));
            });
            
            ['dragleave', 'drop'].forEach(eventName => {
                dropZone.addEventListener(eventName, () => dropZone.classList.remove('dragover'));
            });
            
            dropZone.addEventListener('drop', async (e) => {
                const file = e.dataTransfer.files[0];
                if (file && file.type.startsWith('audio/')) {
                    await EditorEngine.loadAudio(file);
                }
            });
        }
        
        // Detect button
        if (detectBtn) {
            detectBtn.addEventListener('click', async () => {
                await EditorEngine.analyze();
            });
        }
        
        // Process/Cleanup button
        if (processBtn) {
            processBtn.addEventListener('click', async () => {
                await EditorEngine.process();
            });
        }
        
        // Export button
        if (exportBtn) {
            exportBtn.addEventListener('click', () => {
                EditorEngine.exportAudio();
            });
        }
        
        // Play/Pause button
        if (playBtn) {
            playBtn.addEventListener('click', () => {
                EditorEngine.togglePlayback();
            });
        }
        
        // Settings controls
        const thresholdSlider = document.getElementById('threshold-slider');
        const minSilenceSelect = document.getElementById('min-silence-select');
        const enhanceVoiceToggle = document.getElementById('enhance-voice-toggle');
        const normalizeToggle = document.getElementById('normalize-toggle');
        
        if (thresholdSlider) {
            thresholdSlider.addEventListener('input', (e) => {
                EditorEngine.updateSetting('threshold', parseInt(e.target.value));
                document.getElementById('threshold-value').textContent = e.target.value + ' dB';
            });
        }
        
        if (minSilenceSelect) {
            minSilenceSelect.addEventListener('change', (e) => {
                EditorEngine.updateSetting('minSilence', parseInt(e.target.value));
            });
        }
        
        if (enhanceVoiceToggle) {
            enhanceVoiceToggle.addEventListener('change', (e) => {
                EditorEngine.updateSetting('enhanceVoice', e.target.checked);
            });
        }
        
        if (normalizeToggle) {
            normalizeToggle.addEventListener('change', (e) => {
                EditorEngine.updateSetting('normalize', e.target.checked);
            });
        }
    }
    
    // Setup demo page functionality
    function setupDemoPage() {
        const demoUpload = document.getElementById('demo-upload');
        const demoDetectBtn = document.getElementById('demo-detect-btn');
        const demoProcessBtn = document.getElementById('demo-process-btn');
        const demoExportBtn = document.getElementById('demo-export-btn');
        
        if (demoUpload) {
            demoUpload.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (file && file.type.startsWith('audio/')) {
                    await EditorEngine.loadAudio(file);
                }
            });
        }
        
        if (demoDetectBtn) {
            demoDetectBtn.addEventListener('click', async () => {
                await EditorEngine.analyze();
            });
        }
        
        if (demoProcessBtn) {
            demoProcessBtn.addEventListener('click', async () => {
                await EditorEngine.process();
            });
        }
        
        if (demoExportBtn) {
            demoExportBtn.addEventListener('click', () => {
                EditorEngine.exportAudio();
            });
        }
    }
    
    // Start initialization
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
