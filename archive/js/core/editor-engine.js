/**
 * CLEAN VOICE - EDITOR ENGINE
 * Main editor controller connecting audio processing, waveform, and UI
 */

const EditorEngine = {
    audioBuffer: null,
    cleanedBuffer: null,
    analysisResults: null,
    isPlaying: false,
    currentTime: 0,
    sourceNode: null,
    gainNode: null,
    
    // Settings
    settings: {
        threshold: CONFIG.AUDIO.DEFAULT_THRESHOLD_DB,
        minSilence: CONFIG.AUDIO.DEFAULT_MIN_SILENCE_MS,
        padding: CONFIG.AUDIO.DEFAULT_PADDING_MS,
        enhanceVoice: false,
        normalize: true,
        noiseReduction: false
    },
    
    init() {
        this.setupEventListeners();
        this.loadSettings();
        return this;
    },
    
    setupEventListeners() {
        // Waveform seek
        window.addEventListener('waveform-seek', (e) => {
            this.seekTo(e.detail.time);
        });
        
        // Ad reward granted
        window.addEventListener('ad-reward-granted', () => {
            console.log('Ad reward granted - user can now export');
        });
        
        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => {
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
            
            switch(e.code) {
                case 'Space':
                    e.preventDefault();
                    this.togglePlayback();
                    break;
                case 'KeyZ':
                    if (e.ctrlKey || e.metaKey) {
                        e.preventDefault();
                        // Undo functionality would go here
                    }
                    break;
                case 'KeyS':
                    if (e.ctrlKey || e.metaKey) {
                        e.preventDefault();
                        this.exportAudio();
                    }
                    break;
            }
        });
    },
    
    loadSettings() {
        const saved = localStorage.getItem(CONFIG.STORAGE.SETTINGS);
        if (saved) {
            try {
                this.settings = { ...this.settings, ...JSON.parse(saved) };
            } catch (e) {
                console.error('Failed to load settings:', e);
            }
        }
    },
    
    saveSettings() {
        localStorage.setItem(CONFIG.STORAGE.SETTINGS, JSON.stringify(this.settings));
    },
    
    async loadAudio(file) {
        try {
            Utils.showToast('Loading audio...', 'info');
            this.audioBuffer = await AudioProcessor.loadAudio(file);
            this.cleanedBuffer = null;
            this.analysisResults = null;
            this.currentTime = 0;
            
            WaveformRenderer.setAudioBuffer(this.audioBuffer);
            
            Utils.showToast('Audio loaded successfully', 'success');
            return this.audioBuffer;
        } catch (e) {
            console.error('Failed to load audio:', e);
            Utils.showToast('Failed to load audio file', 'error');
            throw e;
        }
    },
    
    async analyze() {
        if (!this.audioBuffer) {
            Utils.showToast('Please load audio first', 'error');
            return null;
        }
        
        try {
            Utils.showToast('Analyzing audio...', 'info');
            
            // Run analysis in next frame to allow UI update
            await new Promise(resolve => requestAnimationFrame(resolve));
            
            this.analysisResults = AudioProcessor.analyze(this.audioBuffer, {
                threshold: this.settings.threshold,
                minSilence: this.settings.minSilence,
                padding: this.settings.padding
            });
            
            // Update waveform with regions
            WaveformRenderer.setRegions(this.analysisResults.allRegions);
            
            // Update UI with results
            this.updateAnalysisUI();
            
            Utils.showToast('Analysis complete', 'success');
            return this.analysisResults;
        } catch (e) {
            console.error('Analysis failed:', e);
            Utils.showToast('Analysis failed', 'error');
            throw e;
        }
    },
    
    updateAnalysisUI() {
        if (!this.analysisResults) return;
        
        const results = this.analysisResults;
        
        // Update stats display
        const statsEl = document.getElementById('analysis-stats');
        if (statsEl) {
            statsEl.innerHTML = `
                <div class="stat">
                    <span class="stat-label">Cuts</span>
                    <span class="stat-value">${results.cutsCount}</span>
                </div>
                <div class="stat">
                    <span class="stat-label">Time Saved</span>
                    <span class="stat-value">${Utils.formatTime(results.timeToRemove)}</span>
                </div>
                <div class="stat">
                    <span class="stat-label">Original</span>
                    <span class="stat-value">${Utils.formatTime(results.totalDuration)}</span>
                </div>
                <div class="stat">
                    <span class="stat-label">Cleaned</span>
                    <span class="stat-value">${Utils.formatTime(results.totalDuration - results.timeToRemove)}</span>
                </div>
            `;
        }
        
        // Update region counts
        const silenceCountEl = document.getElementById('silence-count');
        const breathCountEl = document.getElementById('breath-count');
        const noiseCountEl = document.getElementById('noise-count');
        
        if (silenceCountEl) silenceCountEl.textContent = results.silence.length;
        if (breathCountEl) breathCountEl.textContent = results.breaths.length;
        if (noiseCountEl) noiseCountEl.textContent = results.noise.length;
    },
    
    async process() {
        if (!this.audioBuffer || !this.analysisResults) {
            Utils.showToast('Please analyze audio first', 'error');
            return null;
        }
        
        try {
            Utils.showToast('Processing audio...', 'info');
            
            // Show progress
            await new Promise(resolve => requestAnimationFrame(resolve));
            
            this.cleanedBuffer = await AudioProcessor.processAudio(
                this.audioBuffer,
                this.analysisResults.allRegions,
                {
                    normalize: this.settings.normalize,
                    enhanceVoice: this.settings.enhanceVoice
                }
            );
            
            // Update waveform to show cleaned audio
            WaveformRenderer.setAudioBuffer(this.cleanedBuffer);
            WaveformRenderer.setRegions([]); // Clear regions after cleanup
            
            // Reset playhead
            this.seekTo(0);
            
            Utils.showToast('Audio cleaned successfully!', 'success');
            return this.cleanedBuffer;
        } catch (e) {
            console.error('Processing failed:', e);
            Utils.showToast('Processing failed', 'error');
            throw e;
        }
    },
    
    togglePlayback() {
        if (this.isPlaying) {
            this.stopPlayback();
        } else {
            this.startPlayback();
        }
    },
    
    startPlayback() {
        if (!this.audioBuffer) return;
        
        const ctx = AudioProcessor.init();
        const buffer = this.cleanedBuffer || this.audioBuffer;
        
        this.sourceNode = ctx.createBufferSource();
        this.sourceNode.buffer = buffer;
        
        this.gainNode = ctx.createGain();
        this.sourceNode.connect(this.gainNode);
        this.gainNode.connect(ctx.destination);
        
        this.sourceNode.start(0, this.currentTime);
        this.startTime = ctx.currentTime - this.currentTime;
        
        this.isPlaying = true;
        WaveformRenderer.setPlaying(true);
        
        this.sourceNode.onended = () => {
            if (this.isPlaying) {
                this.stopPlayback();
                this.seekTo(0);
            }
        };
        
        // Update playhead position during playback
        const updatePlayhead = () => {
            if (!this.isPlaying) return;
            this.currentTime = ctx.currentTime - this.startTime;
            WaveformRenderer.setPlayheadPosition(this.currentTime);
            requestAnimationFrame(updatePlayhead);
        };
        requestAnimationFrame(updatePlayhead);
    },
    
    stopPlayback() {
        if (this.sourceNode) {
            try {
                this.sourceNode.stop();
            } catch (e) {
                // Already stopped
            }
            this.sourceNode = null;
        }
        this.isPlaying = false;
        WaveformRenderer.setPlaying(false);
    },
    
    seekTo(time) {
        const wasPlaying = this.isPlaying;
        
        if (this.isPlaying) {
            this.stopPlayback();
        }
        
        const buffer = this.cleanedBuffer || this.audioBuffer;
        if (buffer) {
            this.currentTime = Math.max(0, Math.min(time, buffer.duration));
            WaveformRenderer.setPlayheadPosition(this.currentTime);
        }
        
        if (wasPlaying) {
            setTimeout(() => this.startPlayback(), 50);
        }
    },
    
    async exportAudio() {
        const buffer = this.cleanedBuffer || this.audioBuffer;
        
        if (!buffer) {
            Utils.showToast('No audio to export', 'error');
            return;
        }
        
        // Check export limits
        if (!Auth.canExport()) {
            if (Auth.isLoggedIn()) {
                Auth.showLimitReachedModal();
            } else {
                Utils.createModal(
                    'Create Free Account to Download',
                    '<p>Sign up for free to download your cleaned audio.</p>' +
                    '<p>Free account includes:</p>' +
                    '<ul style="text-align: left; margin: 16px 0;"><li>✓ 6 free cleanups every month</li><li>✓ All basic features</li><li>✓ No credit card required</li></ul>',
                    [
                        { label: 'Login', primary: true, onClick: () => window.location.href = 'login.html' },
                        { label: 'Cancel', primary: false }
                    ]
                );
            }
            return;
        }
        
        // Increment usage
        if (Auth.isLoggedIn()) {
            Auth.incrementUsage();
        } else {
            sessionStorage.setItem('cv_demo_exported', 'true');
        }
        
        // Export
        const filename = `clean-voice-${Date.now()}.wav`;
        AudioProcessor.downloadAudio(buffer, filename);
        
        Utils.showToast('Download started!', 'success');
    },
    
    updateSetting(key, value) {
        this.settings[key] = value;
        this.saveSettings();
        
        // Re-analyze if threshold-related settings change
        if (['threshold', 'minSilence', 'padding'].includes(key) && this.audioBuffer) {
            this.analyze();
        }
    },
    
    reset() {
        this.stopPlayback();
        this.audioBuffer = null;
        this.cleanedBuffer = null;
        this.analysisResults = null;
        this.currentTime = 0;
        WaveformRenderer.setAudioBuffer(null);
        WaveformRenderer.setRegions([]);
        
        // Clear file input
        const fileInput = document.getElementById('audio-upload');
        if (fileInput) fileInput.value = '';
        
        // Clear stats
        const statsEl = document.getElementById('analysis-stats');
        if (statsEl) statsEl.innerHTML = '';
    }
};
