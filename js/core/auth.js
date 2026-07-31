/**
 * CLEAN VOICE - AUTHENTICATION MODULE
 * Handles user authentication, sessions, and access control
 */

const Auth = {
    currentUser: null,
    
    /**
     * Initialize auth system
     */
    init() {
        this.loadSession();
        this.setupGoogleAuth();
        this.checkUsageReset();
    },
    
    /**
     * Load existing session from localStorage
     */
    loadSession() {
        const sessionData = localStorage.getItem(CONFIG.STORAGE.SESSION);
        if (sessionData) {
            try {
                const session = JSON.parse(sessionData);
                const now = Date.now();
                
                // Check if session is expired
                if (session.expiresAt > now) {
                    this.currentUser = session.user;
                    console.log('Session restored for:', this.currentUser.email);
                } else {
                    this.logout();
                }
            } catch (e) {
                console.error('Failed to parse session:', e);
                this.logout();
            }
        }
    },
    
    /**
     * Save session to localStorage
     */
    saveSession(user, rememberMe = true) {
        const expiresAt = Date.now() + CONFIG.AUTH.SESSION_DURATION;
        const session = {
            user: user,
            expiresAt: expiresAt,
            createdAt: Date.now()
        };
        
        if (rememberMe) {
            localStorage.setItem(CONFIG.STORAGE.SESSION, JSON.stringify(session));
            localStorage.setItem(CONFIG.STORAGE.USER, JSON.stringify(user));
        } else {
            sessionStorage.setItem(CONFIG.STORAGE.SESSION, JSON.stringify(session));
        }
        
        this.currentUser = user;
    },
    
    /**
     * Login with email/password (local simulation for demo)
     */
    async loginWithEmail(email, password, rememberMe = false) {
        // Simulate API call delay
        await new Promise(resolve => setTimeout(resolve, 800));
        
        // Basic validation
        if (!email || !password) {
            throw new Error('Please enter both email and password');
        }
        
        if (password.length < 6) {
            throw new Error('Password must be at least 6 characters');
        }
        
        // Create or retrieve user (local storage based)
        let users = JSON.parse(localStorage.getItem('cv_users_db') || '[]');
        let user = users.find(u => u.email === email);
        
        if (user && user.password !== password) {
            throw new Error('Invalid email or password');
        }
        
        if (!user) {
            // Create new user for demo purposes
            user = {
                id: Utils.generateId(),
                email: email,
                name: email.split('@')[0],
                plan: 'free',
                createdAt: new Date().toISOString(),
                provider: 'email'
            };
            users.push(user);
            localStorage.setItem('cv_users_db', JSON.stringify(users));
        }
        
        this.saveSession(user, rememberMe);
        return user;
    },
    
    /**
     * Setup Google OAuth
     */
    setupGoogleAuth() {
        if (!CONFIG.FEATURES.ENABLE_GOOGLE_LOGIN) return;
        
        // Check if Google client library is loaded
        if (typeof google === 'undefined') {
            console.warn('Google API not loaded. Add script tag to HTML.');
            return;
        }
        
        try {
            google.accounts.id.initialize({
                client_id: CONFIG.AUTH.GOOGLE_CLIENT_ID,
                callback: this.handleGoogleResponse.bind(this),
                auto_select: false
            });
            
            // Render button if container exists
            const container = document.getElementById('google-button-container');
            if (container) {
                google.accounts.id.renderButton(container, {
                    theme: 'outline',
                    size: 'large',
                    width: '100%'
                });
            }
        } catch (e) {
            console.error('Google Auth setup failed:', e);
        }
    },
    
    /**
     * Handle Google OAuth response
     */
    async handleGoogleResponse(response) {
        try {
            // Decode JWT token
            const userInfo = JSON.parse(atob(response.credential.split('.')[1]));
            
            // Simulate backend verification (in production, verify on server)
            const user = {
                id: userInfo.sub,
                email: userInfo.email,
                name: userInfo.name,
                picture: userInfo.picture,
                plan: 'free',
                createdAt: new Date().toISOString(),
                provider: 'google'
            };
            
            this.saveSession(user, true);
            Utils.showToast('Welcome back, ' + user.name + '!', 'success');
            
            // Redirect based on current page
            setTimeout(() => {
                window.location.href = 'dashboard.html';
            }, 1000);
            
        } catch (e) {
            console.error('Google login failed:', e);
            Utils.showToast('Google login failed. Please try again.', 'error');
        }
    },
    
    /**
     * Logout user
     */
    logout() {
        this.currentUser = null;
        localStorage.removeItem(CONFIG.STORAGE.SESSION);
        localStorage.removeItem(CONFIG.STORAGE.USER);
        sessionStorage.removeItem(CONFIG.STORAGE.SESSION);
        
        // Redirect to login or home
        if (window.location.pathname.includes('dashboard') || 
            window.location.pathname.includes('editor')) {
            window.location.href = 'login.html';
        }
    },
    
    /**
     * Check if user is logged in
     */
    isLoggedIn() {
        return this.currentUser !== null;
    },
    
    /**
     * Require authentication for page access
     */
    requireAuth() {
        if (!this.isLoggedIn()) {
            window.location.href = 'login.html';
            return false;
        }
        return true;
    },
    
    /**
     * Get usage count for current month
     */
    getUsageCount() {
        const storedMonth = localStorage.getItem(CONFIG.STORAGE.USAGE_MONTH);
        const storedCount = parseInt(localStorage.getItem(CONFIG.STORAGE.USAGE_COUNT) || '0');
        
        if (!Utils.isCurrentMonth(storedMonth)) {
            return 0;
        }
        
        return storedCount;
    },
    
    /**
     * Increment usage count
     */
    incrementUsage() {
        const currentMonth = Utils.getCurrentMonthString();
        const storedMonth = localStorage.getItem(CONFIG.STORAGE.USAGE_MONTH);
        
        if (!Utils.isCurrentMonth(storedMonth)) {
            localStorage.setItem(CONFIG.STORAGE.USAGE_MONTH, currentMonth);
            localStorage.setItem(CONFIG.STORAGE.USAGE_COUNT, '1');
        } else {
            const count = this.getUsageCount();
            localStorage.setItem(CONFIG.STORAGE.USAGE_COUNT, String(count + 1));
        }
    },
    
    /**
     * Check if user can export (within limits)
     */
    canExport() {
        if (!this.currentUser) {
            // Demo user can export once
            const demoUsed = sessionStorage.getItem('cv_demo_exported');
            return !demoUsed;
        }
        
        if (this.currentUser.plan === 'pro') {
            return true;
        }
        
        const usageCount = this.getUsageCount();
        return usageCount < CONFIG.AUTH.FREE_MONTHLY_LIMIT;
    },
    
    /**
     * Get remaining exports for current month
     */
    getRemainingExports() {
        if (!this.currentUser) {
            const demoUsed = sessionStorage.getItem('cv_demo_exported');
            return demoUsed ? 0 : 1;
        }
        
        if (this.currentUser.plan === 'pro') {
            return Infinity;
        }
        
        const usageCount = this.getUsageCount();
        return Math.max(0, CONFIG.AUTH.FREE_MONTHLY_LIMIT - usageCount);
    },
    
    /**
     * Check and reset monthly usage if needed
     */
    checkUsageReset() {
        const storedMonth = localStorage.getItem(CONFIG.STORAGE.USAGE_MONTH);
        if (!Utils.isCurrentMonth(storedMonth)) {
            // New month, reset counter (will be set on first use)
            console.log('New month detected, usage counter will reset on next export');
        }
    },
    
    /**
     * Show upgrade modal when limit reached
     */
    showLimitReachedModal() {
        const content = `
            <p>You've used all ${CONFIG.AUTH.FREE_MONTHLY_LIMIT} free cleanups this month.</p>
            <p>Choose an option to continue:</p>
            <div style="display: grid; gap: 12px; margin-top: 16px;">
                <button id="watch-ad-btn" style="padding: 12px; border: 2px solid #4CAF50; border-radius: 8px; background: white; color: #4CAF50; cursor: pointer; font-weight: 600;">
                    📺 Watch Ad - Get 1 Free Cleanup
                </button>
                <button id="upgrade-btn" style="padding: 12px; border: none; border-radius: 8px; background: #4CAF50; color: white; cursor: pointer; font-weight: 600;">
                    ⭐ Upgrade to Pro - Unlimited Cleanups
                </button>
            </div>
        `;
        
        const modal = Utils.createModal('Monthly Limit Reached', content, [
            { label: 'Cancel', primary: false }
        ]);
        
        // Watch ad handler
        document.getElementById('watch-ad-btn').addEventListener('click', () => {
            this.showRewardedAd();
        });
        
        // Upgrade handler
        document.getElementById('upgrade-btn').addEventListener('click', () => {
            window.location.href = 'pricing.html';
        });
    },
    
    /**
     * Show rewarded ad (placeholder for ad provider integration)
     */
    showRewardedAd() {
        // Placeholder for Google AdSense or other rewarded ad provider
        const adContent = `
            <div style="text-align: center; padding: 20px;">
                <div style="background: #f0f0f0; padding: 40px; border-radius: 8px; margin-bottom: 16px;">
                    <p style="font-size: 18px; color: #666;">📺 Advertisement Placeholder</p>
                    <p style="color: #999; font-size: 14px;">Integrate Google AdSense, Unity Ads, or other rewarded ad provider here</p>
                </div>
                <p>Watch this short video to earn 1 free cleanup!</p>
                <button id="start-ad-btn" style="padding: 12px 24px; background: #4CAF50; color: white; border: none; border-radius: 6px; cursor: pointer; font-weight: 600; margin-top: 16px;">
                    Start Watching
                </button>
            </div>
        `;
        
        const modal = Utils.createModal('Watch Ad for Free Cleanup', adContent);
        
        document.getElementById('start-ad-btn').addEventListener('click', () => {
            // Simulate ad watching (3 seconds for demo)
            const btn = document.getElementById('start-ad-btn');
            btn.disabled = true;
            btn.textContent = 'Watching... (3s)';
            
            let countdown = 3;
            const interval = setInterval(() => {
                countdown--;
                if (countdown > 0) {
                    btn.textContent = `Watching... (${countdown}s)`;
                } else {
                    clearInterval(interval);
                    modal.remove();
                    this.grantAdReward();
                }
            }, 1000);
        });
    },
    
    /**
     * Grant reward after watching ad
     */
    grantAdReward() {
        // Grant one-time export permission
        sessionStorage.setItem('cv_ad_reward_used', 'true');
        Utils.showToast('🎉 You earned 1 free cleanup!', 'success');
        
        // Dispatch custom event for editor to listen
        window.dispatchEvent(new CustomEvent('ad-reward-granted'));
    },
    
    /**
     * Check if ad reward is available
     */
    hasAdReward() {
        return sessionStorage.getItem('cv_ad_reward_used') === 'true';
    },
    
    /**
     * Consume ad reward
     */
    consumeAdReward() {
        sessionStorage.removeItem('cv_ad_reward_used');
    }
};

// Auto-initialize when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => Auth.init());
} else {
    Auth.init();
}
