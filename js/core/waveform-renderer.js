/**
 * CLEAN VOICE - WAVEFORM RENDERER
 * High-performance canvas-based waveform visualization
 * Supports color-coded regions, zoom, and real-time updates
 */

const WaveformRenderer = {
    canvas: null,
    ctx: null,
    audioBuffer: null,
    regions: [],
    scrollOffset: 0,
    zoom: 1,
    isDragging: false,
    dragStartX: 0,
    playheadPosition: 0,
    isPlaying: false,
    animationFrameId: null,
    
    colors: {
        voice: '#4CAF50',
        silence: '#F44336',
        breath: '#FF9800',
        noise: '#2196F3',
        playhead: '#FF5722',
        background: '#1a1a2e',
        grid: '#2a2a3e'
    },
    
    init(canvasElement) {
        this.canvas = canvasElement;
        this.ctx = canvasElement.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const rect = canvasElement.getBoundingClientRect();
        canvasElement.width = rect.width * dpr;
        canvasElement.height = rect.height * dpr;
        this.ctx.scale(dpr, dpr);
        this.setupEventListeners();
        return this;
    },
    
    setAudioBuffer(buffer) {
        this.audioBuffer = buffer;
        this.scrollOffset = 0;
        this.zoom = 1;
        this.render();
    },
    
    setRegions(regions) {
        this.regions = regions || [];
        this.render();
    },
    
    setPlayheadPosition(time) {
        this.playheadPosition = time;
        if (!this.animationFrameId) this.render();
    },
    
    setPlaying(isPlaying) {
        this.isPlaying = isPlaying;
        if (isPlaying) this.startAnimation();
        else this.stopAnimation();
    },
    
    startAnimation() {
        const animate = () => {
            if (this.isPlaying && this.audioBuffer) this.render();
            this.animationFrameId = requestAnimationFrame(animate);
        };
        this.animationFrameId = requestAnimationFrame(animate);
    },
    
    stopAnimation() {
        if (this.animationFrameId) {
            cancelAnimationFrame(this.animationFrameId);
            this.animationFrameId = null;
        }
        this.render();
    },
    
    render() {
        if (!this.canvas || !this.ctx) return;
        
        const width = this.canvas.width / (window.devicePixelRatio || 1);
        const height = this.canvas.height / (window.devicePixelRatio || 1);
        
        this.ctx.fillStyle = this.colors.background;
        this.ctx.fillRect(0, 0, width, height);
        
        if (!this.audioBuffer) {
            this.renderPlaceholder(width, height);
            return;
        }
        
        const channelData = this.audioBuffer.getChannelData(0);
        const duration = this.audioBuffer.duration;
        const sampleRate = this.audioBuffer.sampleRate;
        
        const visibleDuration = duration / this.zoom;
        const startTime = Math.min(this.scrollOffset, duration - visibleDuration);
        const endTime = Math.min(startTime + visibleDuration, duration);
        
        this.drawGrid(width, height, startTime, endTime);
        
        const startSample = Math.floor(startTime * sampleRate);
        const endSample = Math.min(Math.floor(endTime * sampleRate), channelData.length);
        const samplesPerPixel = (endSample - startSample) / width;
        
        this.drawWaveform(channelData, startSample, endSample, samplesPerPixel, width, height);
        this.drawRegions(width, height, startTime, endTime);
        this.drawPlayhead(width, height, startTime, visibleDuration);
        this.drawTimeMarkers(width, height, startTime, endTime);
    },
    
    renderPlaceholder(width, height) {
        this.ctx.strokeStyle = this.colors.grid;
        this.ctx.beginPath();
        this.ctx.moveTo(0, height / 2);
        this.ctx.lineTo(width, height / 2);
        this.ctx.stroke();
        
        this.ctx.fillStyle = '#666';
        this.ctx.font = '14px system-ui, sans-serif';
        this.ctx.textAlign = 'center';
        this.ctx.fillText('Upload audio to see waveform', width / 2, height / 2 - 20);
    },
    
    drawGrid(width, height, startTime, endTime) {
        this.ctx.strokeStyle = this.colors.grid;
        this.ctx.lineWidth = 1;
        
        const secondsPerLine = Math.max(1, Math.ceil((endTime - startTime) / 10));
        for (let t = Math.ceil(startTime); t <= endTime; t += secondsPerLine) {
            const x = ((t - startTime) / (endTime - startTime)) * width;
            this.ctx.beginPath();
            this.ctx.moveTo(x, 0);
            this.ctx.lineTo(x, height);
            this.ctx.stroke();
        }
        
        this.ctx.beginPath();
        this.ctx.moveTo(0, height / 2);
        this.ctx.lineTo(width, height / 2);
        this.ctx.stroke();
    },
    
    drawWaveform(channelData, startSample, endSample, samplesPerPixel, width, height) {
        const centerY = height / 2;
        const amplitude = height / 2 - 10;
        this.ctx.fillStyle = this.colors.voice;
        const step = Math.max(1, Math.floor(samplesPerPixel));
        
        for (let x = 0; x < width; x++) {
            const sampleIndex = startSample + Math.floor(x * samplesPerPixel);
            if (sampleIndex >= channelData.length) break;
            
            let min = 1, max = -1;
            for (let i = 0; i < step && sampleIndex + i < channelData.length; i++) {
                const sample = channelData[sampleIndex + i];
                min = Math.min(min, sample);
                max = Math.max(max, sample);
            }
            
            const yMin = centerY + min * amplitude;
            const yMax = centerY + max * amplitude;
            this.ctx.fillRect(x, yMin, 1, Math.max(1, yMax - yMin));
        }
    },
    
    drawRegions(width, height, startTime, endTime) {
        const duration = endTime - startTime;
        const centerY = height / 2;
        const regionHeight = height * 0.3;
        const regionTop = centerY - regionHeight / 2;
        
        this.regions.forEach(region => {
            if (region.end < startTime || region.start > endTime) return;
            
            const x = ((region.start - startTime) / duration) * width;
            const regionWidth = ((Math.min(region.end, endTime) - Math.max(region.start, startTime)) / duration) * width;
            if (regionWidth < 1) return;
            
            switch (region.type) {
                case 'silence': this.ctx.fillStyle = this.colors.silence; break;
                case 'breath': this.ctx.fillStyle = this.colors.breath; break;
                case 'noise': this.ctx.fillStyle = this.colors.noise; break;
                default: this.ctx.fillStyle = this.colors.voice;
            }
            
            this.ctx.globalAlpha = 0.4;
            this.ctx.fillRect(x, regionTop, regionWidth, regionHeight);
            this.ctx.globalAlpha = 1;
            this.ctx.strokeStyle = this.ctx.fillStyle;
            this.ctx.lineWidth = 2;
            this.ctx.strokeRect(x, regionTop, regionWidth, regionHeight);
        });
    },
    
    drawPlayhead(width, height, startTime, visibleDuration) {
        if (this.playheadPosition < startTime || this.playheadPosition > startTime + visibleDuration) return;
        
        const x = ((this.playheadPosition - startTime) / visibleDuration) * width;
        
        this.ctx.strokeStyle = this.colors.playhead;
        this.ctx.lineWidth = 2;
        this.ctx.beginPath();
        this.ctx.moveTo(x, 0);
        this.ctx.lineTo(x, height);
        this.ctx.stroke();
        
        this.ctx.fillStyle = this.colors.playhead;
        this.ctx.beginPath();
        this.ctx.moveTo(x - 5, 0);
        this.ctx.lineTo(x + 5, 0);
        this.ctx.lineTo(x, 8);
        this.ctx.closePath();
        this.ctx.fill();
    },
    
    drawTimeMarkers(width, height, startTime, endTime) {
        this.ctx.fillStyle = '#888';
        this.ctx.font = '10px system-ui, sans-serif';
        this.ctx.textAlign = 'left';
        
        const secondsPerMarker = Math.max(1, Math.ceil((endTime - startTime) / 10));
        for (let t = Math.ceil(startTime); t <= endTime; t += secondsPerMarker) {
            const x = ((t - startTime) / (endTime - startTime)) * width;
            const mins = Math.floor(t / 60);
            const secs = Math.floor(t % 60);
            this.ctx.fillText(`${mins}:${secs.toString().padStart(2, '0')}`, x + 4, height - 8);
        }
    },
    
    setupEventListeners() {
        if (!this.canvas) return;
        
        this.canvas.addEventListener('mousedown', (e) => this.handleDragStart(e));
        this.canvas.addEventListener('mousemove', (e) => this.handleDragMove(e));
        this.canvas.addEventListener('mouseup', () => this.handleDragEnd());
        this.canvas.addEventListener('mouseleave', () => this.handleDragEnd());
        this.canvas.addEventListener('wheel', (e) => this.handleZoom(e));
        this.canvas.addEventListener('click', (e) => this.handleClick(e));
        
        this.canvas.addEventListener('touchstart', (e) => this.handleTouchStart(e), { passive: false });
        this.canvas.addEventListener('touchmove', (e) => this.handleTouchMove(e), { passive: false });
        this.canvas.addEventListener('touchend', () => this.handleDragEnd());
    },
    
    handleDragStart(e) {
        this.isDragging = true;
        this.dragStartX = e.clientX;
        this.canvas.style.cursor = 'grabbing';
    },
    
    handleDragMove(e) {
        if (!this.isDragging || !this.audioBuffer) return;
        
        const deltaX = e.clientX - this.dragStartX;
        const duration = this.audioBuffer.duration;
        const visibleDuration = duration / this.zoom;
        const width = this.canvas.width / (window.devicePixelRatio || 1);
        const deltaTime = (deltaX / width) * visibleDuration;
        
        this.scrollOffset = Math.max(0, Math.min(this.scrollOffset - deltaTime, duration - visibleDuration));
        this.dragStartX = e.clientX;
        this.render();
        
        window.dispatchEvent(new CustomEvent('waveform-scroll', { detail: { offset: this.scrollOffset } }));
    },
    
    handleDragEnd() {
        this.isDragging = false;
        if (this.canvas) this.canvas.style.cursor = 'grab';
    },
    
    handleClick(e) {
        if (!this.audioBuffer || this.isDragging) return;
        
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const width = rect.width;
        const duration = this.audioBuffer.duration;
        const visibleDuration = duration / this.zoom;
        const clickTime = this.scrollOffset + (x / width) * visibleDuration;
        
        window.dispatchEvent(new CustomEvent('waveform-seek', { detail: { time: clickTime } }));
    },
    
    handleZoom(e) {
        if (!this.audioBuffer) return;
        e.preventDefault();
        
        const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
        this.zoom = Math.max(1, Math.min(50, this.zoom * zoomFactor));
        this.render();
        
        window.dispatchEvent(new CustomEvent('waveform-zoom', { detail: { zoom: this.zoom } }));
    },
    
    handleTouchStart(e) {
        e.preventDefault();
        const touch = e.touches[0];
        this.isDragging = true;
        this.dragStartX = touch.clientX;
    },
    
    handleTouchMove(e) {
        e.preventDefault();
        if (!this.isDragging || !this.audioBuffer) return;
        
        const touch = e.touches[0];
        const deltaX = touch.clientX - this.dragStartX;
        const duration = this.audioBuffer.duration;
        const visibleDuration = duration / this.zoom;
        const width = this.canvas.width / (window.devicePixelRatio || 1);
        const deltaTime = (deltaX / width) * visibleDuration;
        
        this.scrollOffset = Math.max(0, Math.min(this.scrollOffset - deltaTime, duration - visibleDuration));
        this.dragStartX = touch.clientX;
        this.render();
    },
    
    zoomIn() { this.zoom = Math.min(50, this.zoom * 1.2); this.render(); },
    zoomOut() { this.zoom = Math.max(1, this.zoom / 1.2); this.render(); },
    resetView() { this.zoom = 1; this.scrollOffset = 0; this.render(); }
};
