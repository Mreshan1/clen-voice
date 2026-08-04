/* ============================================================================
   Clean Voice — unified auth + usage layer
   ----------------------------------------------------------------------------
   Browser-only demo auth with a clean, single usage API. Every feature in the
   app gates through this file, so swapping in a real backend later is a matter
   of filling in the SUPABASE constants and implementing the marked methods —
   the page code does not change.

   Honesty notes:
   - Email accounts live in localStorage (hashed). This is a demo, not a
     production identity store; it is per-browser only.
   - Google ID tokens are claim-validated (issuer, audience, expiry, verified
     email) but their signature is not verified locally. Real verification
     happens on the Supabase backend once wired (see SUPABASE below).
   - Plans (free/pro/studio) are stored client-side in DEMO_MODE. The modular
     setPlan/getPlan API is the seam where Stripe/Paddle webhooks would write
     the same fields.

   Public API:
     signUp(email, password, name?)     signIn(email, password)
     signInWithGoogle(credential?)      signOut()
     getUser()                          isAuthenticated()
     getPlan()                          setPlan(plan, meta?)
     getUsage()                         incrementUsage()
     canUseFeature()                    watchAd()
     applyReferral(code)                updateProfile(updates)
     initGoogleButton(containerId, cb)  isDemoMode()  getBackend()
   ========================================================================== */

const GOOGLE_CLIENT_ID = '148531477220-evvjjq89oeemb91h387bj8n9avsege2a.apps.googleusercontent.com';
const FREE_USES_PER_MONTH = 6;
const REFERRAL_BONUS_USES = 25;
const AD_REWARD_USES = 1;

// When true, auth + plans + usage are simulated locally. Set false (and fill
// SUPABASE below) to route through the real backend.
const DEMO_MODE = true;

// Backend off-ramp: fill these and set DEMO_MODE=false to use Supabase Auth +
// the RPCs in supabase-setup.sql. The methods marked "(backend seam)" are the
// only ones that need real implementations.
const SUPABASE = {
  url: '',
  anonKey: '',
  tables: { accounts: 'cva_accounts', usage: 'cva_usage' }
};

const CleanVoiceAuth = {
  /* ---- storage helpers ------------------------------------------------------ */

  _accounts(){
    try { return JSON.parse(localStorage.getItem('cva_accounts') || '{}'); }
    catch { return {}; }
  },
  _saveAccounts(a){
    localStorage.setItem('cva_accounts', JSON.stringify(a));
  },
  _session(){
    try { return JSON.parse(sessionStorage.getItem('cva_session') || 'null'); }
    catch { return null; }
  },
  _saveSession(u){
    if (u) sessionStorage.setItem('cva_session', JSON.stringify(u));
    else sessionStorage.removeItem('cva_session');
  },

  /* ---- backend seam --------------------------------------------------------- */

  isDemoMode(){ return DEMO_MODE; },
  getBackend(){ return SUPABASE; },

  /* ---- crypto / ids --------------------------------------------------------- */

  async _hash(pw){
    const enc = new TextEncoder().encode(pw);
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  },

  _genId(){ return 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2,6); },
  _genRef(){ return Math.random().toString(36).slice(2,6).toUpperCase() + Math.random().toString(36).slice(2,6).toUpperCase(); },

  /* ---- Google token handling ------------------------------------------------ */

  // Decode AND validate a Google ID token's claims. Signature verification is
  // not possible client-side without Google's JWKS; claim validation catches
  // forged/malformed tokens and the Supabase backend does the real check.
  _decodeJwt(token){
    try {
      if (typeof token !== 'string' || token.split('.').length !== 3) return null;
      const payload = JSON.parse(
        atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      const issOk = typeof payload.iss === 'string' &&
        payload.iss.indexOf('accounts.google.com') !== -1;
      const audOk = payload.aud === GOOGLE_CLIENT_ID ||
        (Array.isArray(payload.aud) && payload.aud.indexOf(GOOGLE_CLIENT_ID) !== -1);
      const expOk = typeof payload.exp === 'number' &&
        payload.exp > (Date.now() / 1000) - 60;
      const hasIdentity = !!payload.sub && !!payload.email;
      const emailOk = payload.email_verified === true || payload.email_verified === undefined;
      if (!issOk || !audOk || !expOk || !hasIdentity || !emailOk) return null;
      return payload;
    } catch { return null; }
  },

  _gisInitialized: false,
  _gisCallback: null,
  _gisContainerId: null,

  initGoogleButton(containerId, callback){
    this._gisContainerId = containerId;
    this._gisCallback = callback;

    const tryInit = () => {
      if (typeof google === 'undefined' || !google.accounts) return false;
      try {
        google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: async (response) => {
            try {
              const user = await CleanVoiceAuth.signInWithGoogle(response.credential);
              if (callback) callback(null, user);
            } catch(err){
              if (callback) callback(err);
            }
          },
          cancel_on_tap_outside: false
        });
        google.accounts.id.renderButton(
          document.getElementById(containerId),
          { theme: 'outline', size: 'large', width: '100%', text: 'signin_with', shape: 'rectangular', logo_alignment: 'left' }
        );
        this._gisInitialized = true;
        return true;
      } catch(e) {
        return false;
      }
    };

    if (!tryInit()){
      const check = setInterval(() => {
        if (tryInit()) clearInterval(check);
      }, 300);
      setTimeout(() => clearInterval(check), 5000);
    }
  },

  /* ---- session --------------------------------------------------------------- */

  async getUser(){
    return this._session();
  },

  async isAuthenticated(){
    return !!this._session();
  },

  /* ---- accounts (backend seam for signUp/signIn/signInWithGoogle) ----------- */

  async signUp(email, password, name){
    const accounts = this._accounts();
    if (accounts[email]) throw new Error('An account with this email already exists. Sign in instead.');
    const hash = await this._hash(password);
    const user = {
      id: this._genId(),
      email,
      name: name || email.split('@')[0],
      picture: '',
      referralCode: this._genRef(),
      plan: 'free',
      createdAt: Date.now()
    };
    accounts[email] = { hash, user };
    this._saveAccounts(accounts);
    this._saveSession(user);
    return user;
  },

  async signIn(email, password){
    const accounts = this._accounts();
    const entry = accounts[email];
    if (!entry) throw new Error('No account found with this email. Create one first.');
    const hash = await this._hash(password);
    if (entry.hash !== hash) throw new Error('Wrong password. Try again.');
    this._saveSession(entry.user);
    return entry.user;
  },

  async signInWithGoogle(credential){
    if (credential){
      const info = this._decodeJwt(credential);
      if (!info) throw new Error('Invalid Google credential.');
      const accounts = this._accounts();
      const email = info.email;
      if (accounts[email]){
        this._saveSession(accounts[email].user);
        return accounts[email].user;
      }
      const user = {
        id: this._genId(),
        email: email,
        name: info.name || info.given_name || email.split('@')[0],
        picture: info.picture || '',
        referralCode: this._genRef(),
        plan: 'free',
        createdAt: Date.now()
      };
      accounts[email] = { hash: '', user, googleId: info.sub };
      this._saveAccounts(accounts);
      this._saveSession(user);
      return user;
    }
    // Fallback: create a guest user (no real identity; used by the demo).
    const accounts = this._accounts();
    const id = this._genId();
    const user = {
      id, email: 'guest_' + id + '@local.cleanvoice', name: 'Guest User', picture: '',
      referralCode: this._genRef(), plan: 'free', createdAt: Date.now()
    };
    if (!accounts[user.email]){
      accounts[user.email] = { hash: '', user };
      this._saveAccounts(accounts);
    }
    this._saveSession(user);
    return user;
  },

  async signOut(){
    this._saveSession(null);
  },

  /* ---- plans (backend seam: Stripe/Paddle webhooks write these) ------------- */

  _planForUser(user){
    if (!user) return 'free';
    return user.plan === 'pro' || user.plan === 'studio' ? user.plan : 'free';
  },

  async getPlan(){
    const user = await this.getUser();
    const plan = this._planForUser(user);
    return { plan, label: plan === 'studio' ? 'Studio' : plan === 'pro' ? 'Pro' : 'Free' };
  },

  async setPlan(plan, meta){
    const user = await this.getUser();
    if (!user) return false;
    const next = plan === 'pro' || plan === 'studio' ? plan : 'free';
    const accounts = this._accounts();
    const entry = accounts[user.email];
    if (entry){
      entry.user.plan = next;
      this._saveAccounts(accounts);
    }
    user.plan = next;
    this._saveSession(user);
    if (DEMO_MODE && meta && meta.console) console.log('[CleanVoice demo] plan set to', next);
    return true;
  },

  // Legacy alias used by pricing.html; keeps working.
  async _demoSetSubscriber(val){
    return this.setPlan(val ? 'pro' : 'free');
  },

  /* ---- usage ---------------------------------------------------------------- */

  async getUsage(){
    const user = await this.getUser();
    const plan = this._planForUser(user);
    const unlimited = plan === 'pro' || plan === 'studio';
    if (!user) {
      return { used: 0, limit: FREE_USES_PER_MONTH, plan, isSubscriber: false,
        bonusUses: 0, referralCode: '', remaining: FREE_USES_PER_MONTH, canExport: false };
    }
    const key = 'cva_usage_' + user.id + '_' + monthKey();
    const used = parseInt(localStorage.getItem(key) || '0', 10) || 0;
    const bonusUses = parseInt(localStorage.getItem('cva_bonus_' + user.id) || '0', 10) || 0;
    const totalLimit = FREE_USES_PER_MONTH + bonusUses;
    const remaining = unlimited ? 999 : Math.max(0, totalLimit - used);
    return {
      used, limit: FREE_USES_PER_MONTH, plan, isSubscriber: unlimited,
      bonusUses, referralCode: user.referralCode || '', remaining, canExport: true
    };
  },

  async incrementUsage(){
    const user = await this.getUser();
    if (!user) return false;
    const plan = this._planForUser(user);
    if (plan === 'pro' || plan === 'studio') return true; // unlimited: no counter
    const key = 'cva_usage_' + user.id + '_' + monthKey();
    const used = parseInt(localStorage.getItem(key) || '0', 10) || 0;
    localStorage.setItem(key, String(used + 1));
    return true;
  },

  async canUseFeature(){
    const info = await this.getUsage();
    return info.plan === 'pro' || info.plan === 'studio' || info.remaining > 0;
  },

  // Rewarded ad: grants AD_REWARD_USES bonus uses for the month. In DEMO_MODE
  // this is a simulated "ad" so the flow can be tested end to end.
  async watchAd(){
    const user = await this.getUser();
    if (!user) return false;
    const plan = this._planForUser(user);
    if (plan === 'pro' || plan === 'studio') return true;
    const bonusKey = 'cva_bonus_' + user.id;
    const cur = parseInt(localStorage.getItem(bonusKey) || '0', 10) || 0;
    localStorage.setItem(bonusKey, String(cur + AD_REWARD_USES));
    return true;
  },

  async applyReferral(code){
    if (typeof code !== 'string' || code.length < 3) return 'invalid_code';
    const user = await this.getUser();
    if (!user) return 'not_logged_in';
    const accounts = this._accounts();
    const referrer = Object.values(accounts).find(e => e.user.referralCode === code.toUpperCase());
    if (!referrer) return 'invalid_code';
    if (referrer.user.id === user.id) return 'invalid_code';
    const referredKey = 'cva_referred_' + user.id;
    if (localStorage.getItem(referredKey)) return 'already_referred'; // single use
    localStorage.setItem(referredKey, referrer.user.id);
    const mine = 'cva_bonus_' + user.id;
    const theirs = 'cva_bonus_' + referrer.user.id;
    const curMine = parseInt(localStorage.getItem(mine) || '0', 10) || 0;
    const curTheirs = parseInt(localStorage.getItem(theirs) || '0', 10) || 0;
    localStorage.setItem(mine, String(curMine + REFERRAL_BONUS_USES));
    localStorage.setItem(theirs, String(curTheirs + REFERRAL_BONUS_USES));
    return 'ok';
  },

  // Grants a user one extra export (called after a rewarded ad completes).
  async grantExport(){
    return this.watchAd();
  },

  // ---- Pro subscription ----
  // Real payments hook here: when Stripe checkout succeeds, call
  //   await CleanVoiceAuth.subscribePro(userId)
  // server-side (via a Supabase Edge Function) so the flag can never be
  // forged. Until then this runs locally so the Pro flow is testable.
  async subscribePro(){
    const user = await this.getUser();
    if (!user) return false;
    return this.setPlan('pro', { via: 'subscribePro' });
  },

  async cancelPro(){
    const user = await this.getUser();
    if (!user) return false;
    return this.setPlan('free', { via: 'cancelPro' });
  },

  async isPro(){
    const info = await this.getUsage();
    return !!info.isSubscriber;
  },

  async updateProfile(updates){
    const user = await this.getUser();
    if (!user) return false;
    const accounts = this._accounts();
    const entry = accounts[user.email];
    if (!entry) return false;
    Object.assign(entry.user, updates);
    this._saveAccounts(accounts);
    this._saveSession(entry.user);
    return true;
  }
};

function monthKey(){
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
}

/* ---- Node test seam -------------------------------------------------------
   Same guard as dsp.js: inert in browsers/workers, enables unit tests in Node.
   Tests provide a localStorage/sessionStorage shim before requiring this file. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CleanVoiceAuth, FREE_USES_PER_MONTH, REFERRAL_BONUS_USES, AD_REWARD_USES, DEMO_MODE };
}
