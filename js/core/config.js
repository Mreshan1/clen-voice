/**
 * CLEAN VOICE - CONFIGURATION
 * Central configuration for the application
 */

const CONFIG = {
    // App Info
    APP_NAME: 'Clean Voice',
    VERSION: '1.0.0',
    
    // Auth Configuration
    AUTH: {
        // TODO: Replace with your actual Google OAuth Client ID
        // Get this from: https://console.cloud.google.com/apis/credentials
        GOOGLE_CLIENT_ID: 'YOUR_GOOGLE_CLIENT_ID_HERE',
        
        // Session settings
        SESSION_DURATION: 30 * 24 * 60 * 60 * 1000, // 30 days in ms
        DEMO_EXPORT_LIMIT: 1,
        FREE_MONTHLY_LIMIT: 6,
    },
    
    // Audio Processing Defaults
    AUDIO: {
        DEFAULT_THRESHOLD_DB: -45,
        MIN_THRESHOLD_DB: -80,
        MAX_THRESHOLD_DB: -10,
        
        DEFAULT_MIN_SILENCE_MS: 100,
        SILENCE_OPTIONS_MS: [10, 20, 50, 100, 150, 200, 250, 300, 500, 1000],
        
        DEFAULT_PADDING_MS: 50,
        SAMPLE_RATE: 44100,
    },
    
    // UI Settings
    UI: {
        WAVEFORM_COLOR_VOICE: '#4CAF50',      // Green
        WAVEFORM_COLOR_SILENCE: '#F44336',    // Red
        WAVEFORM_COLOR_BREATH: '#FF9800',     // Orange
        WAVEFORM_COLOR_NOISE: '#2196F3',      // Blue
        WAVEFORM_HEIGHT: 128,
        CANVAS_FPS: 60,
    },
    
    // Storage Keys
    STORAGE: {
        USER: 'cv_user',
        SESSION: 'cv_session',
        PROJECTS: 'cv_projects',
        USAGE_COUNT: 'cv_usage_count',
        USAGE_MONTH: 'cv_usage_month',
        SETTINGS: 'cv_settings',
    },
    
    // Feature Flags
    FEATURES: {
        ENABLE_GOOGLE_LOGIN: true,
        ENABLE_DEMO_DOWNLOAD: false,
        ENABLE_ADS: true,
    }
};

// Freeze config to prevent accidental modification
Object.freeze(CONFIG);
Object.freeze(CONFIG.AUTH);
Object.freeze(CONFIG.AUDIO);
Object.freeze(CONFIG.UI);
Object.freeze(CONFIG.STORAGE);
Object.freeze(CONFIG.FEATURES);
