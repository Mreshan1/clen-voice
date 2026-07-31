/**
 * CLEAN VOICE - AUDIO PROCESSOR
 * Core audio analysis and processing engine
 */

const AudioProcessor = {
    audioContext: null,
    
    init() {
        if (!this.audioContext) {
            this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
        return this.audioContext;
    },
    
    async loadAudio(file) {
        const ctx = this.init();
        const arrayBuffer = await file.arrayBuffer();
        return await ctx.decodeAudioData(arrayBuffer);
    },
    
    getMonoChannel(audioBuffer) {
        const channel0 = audioBuffer.getChannelData(0);
        if (audioBuffer.numberOfChannels === 1) return channel0;
        
        const channel1 = audioBuffer.getChannelData(1);
        const mono = new Float32Array(channel0.length);
        for (let i = 0; i < channel0.length; i++) {
            mono[i] = (channel0[i] + channel1[i]) / 2;
        }
        return mono;
    },
    
    calculateRMS(samples, start, end) {
        let sum = 0;
        for (let i = start; i < end; i++) sum += samples[i] * samples[i];
        return Math.sqrt(sum / (end - start));
    },
    
    rmsToDb(rms) { return 20 * Math.log10(Math.max(rms, 0.00001)); },
    
    detectSilence(audioBuffer, options = {}) {
        const samples = this.getMonoChannel(audioBuffer);
        const sampleRate = audioBuffer.sampleRate;
        const thresholdDb = options.threshold || CONFIG.AUDIO.DEFAULT_THRESHOLD_DB;
        const minSilenceMs = options.minSilence || CONFIG.AUDIO.DEFAULT_MIN_SILENCE_MS;
        const paddingMs = options.padding || CONFIG.AUDIO.DEFAULT_PADDING_MS;
        
        const threshold = Math.pow(10, thresholdDb / 20);
        const minSilenceSamples = Math.floor((minSilenceMs / 1000) * sampleRate);
        const paddingSamples = Math.floor((paddingMs / 1000) * sampleRate);
        
        const regions = [];
        let inSilence = false, silenceStart = 0;
        const chunkSize = 1024;
        
        for (let i = 0; i < samples.length; i += chunkSize) {
            const chunkEnd = Math.min(i + chunkSize, samples.length);
            let chunkIsSilent = true;
            
            for (let j = i; j < chunkEnd; j++) {
                if (Math.abs(samples[j]) > threshold) { chunkIsSilent = false; break; }
            }
            
            if (chunkIsSilent) {
                if (!inSilence) { silenceStart = i; inSilence = true; }
            } else {
                if (inSilence) {
                    const silenceDuration = i - silenceStart;
                    if (silenceDuration >= minSilenceSamples) {
                        regions.push({
                            start: Math.max(0, silenceStart - paddingSamples) / sampleRate,
                            end: Math.min(samples.length, i + paddingSamples) / sampleRate,
                            type: 'silence',
                            confidence: 1
                        });
                    }
                    inSilence = false;
                }
            }
        }
        
        if (inSilence && samples.length - silenceStart >= minSilenceSamples) {
            regions.push({
                start: Math.max(0, silenceStart - paddingSamples) / sampleRate,
                end: samples.length / sampleRate,
                type: 'silence',
                confidence: 1
            });
        }
        
        return regions;
    },
    
    detectBreaths(audioBuffer, options = {}) {
        const samples = this.getMonoChannel(audioBuffer);
        const sampleRate = audioBuffer.sampleRate;
        const thresholdDb = options.threshold || CONFIG.AUDIO.DEFAULT_THRESHOLD_DB;
        
        const regions = [];
        const minSamples = Math.floor((50 / 1000) * sampleRate);
        const maxSamples = Math.floor((800 / 1000) * sampleRate);
        const threshold = Math.pow(10, (thresholdDb + 10) / 20);
        
        let inBreath = false, breathStart = 0, zeroCrossings = 0, lastSample = 0;
        
        for (let i = 0; i < samples.length; i++) {
            const sample = samples[i];
            if ((lastSample >= 0 && sample < 0) || (lastSample < 0 && sample >= 0)) zeroCrossings++;
            lastSample = sample;
            
            const absSample = Math.abs(sample);
            if (absSample > threshold * 0.3 && absSample < threshold * 2) {
                if (!inBreath) { breathStart = i; zeroCrossings = 0; inBreath = true; }
            } else if (inBreath) {
                const duration = i - breathStart;
                const zcr = zeroCrossings / duration;
                if (duration >= minSamples && duration <= maxSamples && zcr > 0.3) {
                    regions.push({ start: breathStart / sampleRate, end: i / sampleRate, type: 'breath', confidence: Math.min(1, zcr) });
                }
                inBreath = false;
            }
        }
        
        return regions;
    },
    
    detectNoise(audioBuffer, options = {}) {
        const samples = this.getMonoChannel(audioBuffer);
        const sampleRate = audioBuffer.sampleRate;
        const thresholdDb = options.threshold || CONFIG.AUDIO.DEFAULT_THRESHOLD_DB;
        
        const regions = [];
        const chunkSize = sampleRate / 10;
        const minNoiseLength = 5;
        let noiseStart = -1, noiseChunks = 0;
        
        for (let i = 0; i < samples.length; i += chunkSize) {
            const chunkEnd = Math.min(i + chunkSize, samples.length);
            const rms = this.calculateRMS(samples, i, chunkEnd);
            const db = this.rmsToDb(rms);
            
            if (db < thresholdDb - 10 && db > thresholdDb - 40) {
                if (noiseStart === -1) { noiseStart = i; noiseChunks = 1; }
                else noiseChunks++;
            } else {
                if (noiseChunks >= minNoiseLength) {
                    regions.push({ start: noiseStart / sampleRate, end: i / sampleRate, type: 'noise', confidence: 0.8 });
                }
                noiseStart = -1; noiseChunks = 0;
            }
        }
        
        if (noiseChunks >= minNoiseLength) {
            regions.push({ start: noiseStart / sampleRate, end: samples.length / sampleRate, type: 'noise', confidence: 0.8 });
        }
        
        return regions;
    },
    
    analyze(audioBuffer, options = {}) {
        const silenceRegions = this.detectSilence(audioBuffer, options);
        const breathRegions = this.detectBreaths(audioBuffer, options);
        const noiseRegions = this.detectNoise(audioBuffer, options);
        
        let allRegions = [...silenceRegions, ...breathRegions, ...noiseRegions];
        allRegions.sort((a, b) => a.start - b.start);
        
        // Merge overlapping regions
        const mergedRegions = [];
        for (const region of allRegions) {
            let overlaps = false;
            for (let i = mergedRegions.length - 1; i >= 0; i--) {
                const existing = mergedRegions[i];
                if (region.start < existing.end && region.end > existing.start) {
                    overlaps = true;
                    if (region.confidence > existing.confidence) mergedRegions[i] = region;
                    break;
                }
            }
            if (!overlaps) mergedRegions.push(region);
        }
        
        return {
            silence: silenceRegions,
            breaths: breathRegions,
            noise: noiseRegions,
            allRegions: mergedRegions,
            totalDuration: audioBuffer.duration,
            cutsCount: mergedRegions.length,
            timeToRemove: mergedRegions.reduce((sum, r) => sum + (r.end - r.start), 0)
        };
    },
    
    async processAudio(audioBuffer, regionsToRemove, options = {}) {
        const ctx = this.init();
        const samples = this.getMonoChannel(audioBuffer);
        const sampleRate = audioBuffer.sampleRate;
        
        const sortedRegions = [...regionsToRemove].sort((a, b) => a.start - b.start);
        const keepSegments = [];
        let currentPosition = 0;
        
        for (const region of sortedRegions) {
            const regionStart = Math.floor(region.start * sampleRate);
            const regionEnd = Math.floor(region.end * sampleRate);
            if (regionStart > currentPosition) keepSegments.push({ start: currentPosition, end: regionStart });
            currentPosition = Math.max(currentPosition, regionEnd);
        }
        
        if (currentPosition < samples.length) keepSegments.push({ start: currentPosition, end: samples.length });
        
        const newLength = keepSegments.reduce((sum, seg) => sum + (seg.end - seg.start), 0);
        const newBuffer = ctx.createBuffer(audioBuffer.numberOfChannels, newLength, sampleRate);
        
        for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
            const oldChannel = audioBuffer.getChannelData(channel);
            const newChannel = newBuffer.getChannelData(channel);
            let writePos = 0;
            
            for (const segment of keepSegments) {
                for (let i = segment.start; i < segment.end; i++) newChannel[writePos++] = oldChannel[i];
            }
        }
        
        if (options.normalize) this.normalizeBuffer(newBuffer);
        if (options.enhanceVoice) this.applyVoiceEnhancement(newBuffer);
        
        return newBuffer;
    },
    
    normalizeBuffer(audioBuffer, targetDb = -1) {
        const targetGain = Math.pow(10, targetDb / 20);
        for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
            const samples = audioBuffer.getChannelData(channel);
            let peak = 0;
            for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
            const gain = targetGain / (peak || 0.001);
            for (let i = 0; i < samples.length; i++) samples[i] *= gain;
        }
    },
    
    applyVoiceEnhancement(audioBuffer) {
        const cutoff = 80;
        const rc = 1 / (2 * Math.PI * cutoff);
        const dt = 1 / audioBuffer.sampleRate;
        const alpha = dt / (rc + dt);
        
        for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
            const samples = audioBuffer.getChannelData(channel);
            let y = samples[0];
            for (let i = 1; i < samples.length; i++) {
                y = alpha * (y + samples[i] - samples[i - 1]);
                samples[i] = y;
            }
        }
    },
    
    bufferToWav(audioBuffer) {
        const numOfChan = audioBuffer.numberOfChannels;
        const length = audioBuffer.length * numOfChan * 2 + 44;
        const buffer = new ArrayBuffer(length);
        const view = new DataView(buffer);
        const channels = [];
        let pos = 0;
        
        function setUint16(data) { view.setUint16(pos, data, true); pos += 2; }
        function setUint32(data) { view.setUint32(pos, data, true); pos += 4; }
        
        setUint32(0x46464952); setUint32(length - 8); setUint32(0x45564157);
        setUint32(0x20746d66); setUint32(16); setUint16(1); setUint16(numOfChan);
        setUint32(audioBuffer.sampleRate);
        setUint32(audioBuffer.sampleRate * 2 * numOfChan);
        setUint16(numOfChan * 2); setUint16(16);
        setUint32(0x61746164); setUint32(length - pos - 4);
        
        for (let i = 0; i < audioBuffer.numberOfChannels; i++) channels.push(audioBuffer.getChannelData(i));
        
        let offset = 0;
        for (let i = 0; i < audioBuffer.length; i++) {
            for (let ch = 0; ch < numOfChan; ch++) {
                let sample = Math.max(-1, Math.min(1, channels[ch][i]));
                sample = (0.5 + sample < 0 ? sample * 32768 : sample * 32767) | 0;
                view.setInt16(44 + offset, sample, true);
                offset += 2;
            }
        }
        
        return new Blob([buffer], { type: 'audio/wav' });
    },
    
    downloadAudio(audioBuffer, filename = 'cleaned-audio.wav') {
        const wavBlob = this.bufferToWav(audioBuffer);
        const url = URL.createObjectURL(wavBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }
};
