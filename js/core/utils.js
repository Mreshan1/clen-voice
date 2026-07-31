/**
 * CLEAN VOICE - UTILITIES
 * Common utility functions used across the application
 */

const Utils = {
    /**
     * Convert dB to linear gain
     */
    dbToGain(db) {
        return Math.pow(10, db / 20);
    },

    /**
     * Convert linear gain to dB
     */
    gainToDb(gain) {
        return 20 * Math.log10(Math.max(gain, 0.00001));
    },

    /**
     * Format time in seconds to MM:SS.ms format
     */
    formatTime(seconds) {
        if (isNaN(seconds) || seconds < 0) return '0:00';
        
        const mins = Math.floor(seconds / 60);
        const secs = Math.floor(seconds % 60);
        const ms = Math.floor((seconds % 1) * 100);
        
        return `${mins}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
    },

    /**
     * Format file size to human readable string
     */
    formatFileSize(bytes) {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    },

    /**
     * Generate a unique ID
     */
    generateId() {
        return 'cv_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    },

    /**
     * Debounce function
     */
    debounce(func, wait) {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    },

    /**
     * Throttle function
     */
    throttle(func, limit) {
        let inThrottle;
        return function(...args) {
            if (!inThrottle) {
                func.apply(this, args);
                inThrottle = true;
                setTimeout(() => inThrottle = false, limit);
            }
        };
    },

    /**
     * Check if current month matches stored month
     */
    isCurrentMonth(monthString) {
        if (!monthString) return false;
        const stored = new Date(monthString);
        const now = new Date();
        return stored.getMonth() === now.getMonth() && 
               stored.getFullYear() === now.getFullYear();
    },

    /**
     * Get current month string (YYYY-MM)
     */
    getCurrentMonthString() {
        const now = new Date();
        return `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}`;
    },

    /**
     * Show toast notification
     */
    showToast(message, type = 'info', duration = 3000) {
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        toast.textContent = message;
        toast.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            padding: 12px 24px;
            border-radius: 8px;
            color: white;
            font-weight: 500;
            z-index: 10000;
            animation: slideIn 0.3s ease;
            background: ${type === 'error' ? '#F44336' : type === 'success' ? '#4CAF50' : '#2196F3'};
        `;
        
        document.body.appendChild(toast);
        
        setTimeout(() => {
            toast.style.animation = 'slideOut 0.3s ease';
            setTimeout(() => toast.remove(), 300);
        }, duration);
    },

    /**
     * Create modal dialog
     */
    createModal(title, content, actions = []) {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.7);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 9999;
        `;
        
        const modal = document.createElement('div');
        modal.className = 'modal';
        modal.style.cssText = `
            background: white;
            border-radius: 12px;
            padding: 24px;
            max-width: 500px;
            width: 90%;
            max-height: 80vh;
            overflow-y: auto;
            box-shadow: 0 20px 60px rgba(0,0,0,0.3);
        `;
        
        const header = document.createElement('h2');
        header.textContent = title;
        header.style.cssText = 'margin: 0 0 16px 0; font-size: 20px; color: #333;';
        
        const contentDiv = document.createElement('div');
        contentDiv.innerHTML = content;
        contentDiv.style.cssText = 'margin-bottom: 24px; color: #666; line-height: 1.6;';
        
        const actionsDiv = document.createElement('div');
        actionsDiv.style.cssText = 'display: flex; gap: 12px; justify-content: flex-end;';
        
        actions.forEach(action => {
            const btn = document.createElement('button');
            btn.textContent = action.label;
            btn.className = action.primary ? 'btn-primary' : 'btn-secondary';
            btn.style.cssText = `
                padding: 10px 20px;
                border: none;
                border-radius: 6px;
                cursor: pointer;
                font-weight: 500;
                background: ${action.primary ? '#4CAF50' : '#e0e0e0'};
                color: ${action.primary ? 'white' : '#333'};
            `;
            btn.onclick = () => {
                if (action.onClick) action.onClick();
                overlay.remove();
            };
            actionsDiv.appendChild(btn);
        });
        
        modal.appendChild(header);
        modal.appendChild(contentDiv);
        modal.appendChild(actionsDiv);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        
        // Close on overlay click
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.remove();
        });
        
        return overlay;
    }
};
