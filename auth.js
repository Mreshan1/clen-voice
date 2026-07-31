const GOOGLE_CLIENT_ID = '148531477220-evvjjq89oeemb91h387bj8n9avsege2a.apps.googleusercontent.com';
const FREE_USES_PER_MONTH = 6;

const CleanVoiceAuth = {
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

  async _hash(pw){
    const enc = new TextEncoder().encode(pw);
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  },

  _genId(){ return 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2,6); },
  _genRef(){ return Math.random().toString(36).slice(2,6).toUpperCase() + Math.random().toString(36).slice(2,6).toUpperCase(); },

  _decodeJwt(token){
    try {
      const payload = token.split('.')[1];
      return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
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

  async getUser(){
    return this._session();
  },

  async signUp(email, password, name){
    const accounts = this._accounts();
    if (accounts[email]) throw new Error('An account with this email already exists. Sign in instead.');
    const hash = await this._hash(password);
    const user = {
      id: this._genId(),
      email,
      name: name || email.split('@')[0],
      picture: '',
      referralCode: this._genRef()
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
        referralCode: this._genRef()
      };
      accounts[email] = { hash: '', user, googleId: info.sub };
      this._saveAccounts(accounts);
      this._saveSession(user);
      return user;
    }
    // Fallback: create guest user
    const accounts = this._accounts();
    const id = this._genId();
    const user = {
      id, email: 'guest_' + id + '@local.cleanvoice', name: 'Guest User', picture: '',
      referralCode: this._genRef()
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

  async isAuthenticated(){
    return !!this._session();
  },

  async getUsage(){
    const user = this._session();
    if (!user) return { used: 0, limit: FREE_USES_PER_MONTH, isSubscriber: false, bonusUses: 0, referralCode: '', remaining: FREE_USES_PER_MONTH };
    const key = 'cva_usage_' + user.id + '_' + monthKey();
    const used = parseInt(localStorage.getItem(key) || '0', 10);
    const isSubscriber = localStorage.getItem('cva_sub_' + user.id) === 'true';
    const bonusUses = parseInt(localStorage.getItem('cva_bonus_' + user.id) || '0', 10);
    const refCode = user.referralCode || '';
    const totalLimit = FREE_USES_PER_MONTH + bonusUses;
    const remaining = isSubscriber ? 999 : Math.max(0, totalLimit - used);
    return { used, limit: FREE_USES_PER_MONTH, isSubscriber, bonusUses, referralCode: refCode, remaining };
  },

  async incrementUsage(){
    const user = this._session();
    if (!user) return false;
    const key = 'cva_usage_' + user.id + '_' + monthKey();
    const used = parseInt(localStorage.getItem(key) || '0', 10);
    localStorage.setItem(key, String(used + 1));
    return true;
  },

  async applyReferral(code){
    if (!code || code.length < 3) return 'invalid_code';
    const user = this._session();
    if (!user) return 'not_logged_in';
    const accounts = this._accounts();
    const referrer = Object.values(accounts).find(e => e.user.referralCode === code.toUpperCase());
    if (!referrer) return 'invalid_code';
    if (referrer.user.id === user.id) return 'invalid_code';
    const bonusKey = 'cva_bonus_' + user.id;
    const currentBonus = parseInt(localStorage.getItem(bonusKey) || '0', 10);
    localStorage.setItem(bonusKey, String(currentBonus + 25));
    const refBonusKey = 'cva_bonus_' + referrer.user.id;
    const refCurrentBonus = parseInt(localStorage.getItem(refBonusKey) || '0', 10);
    localStorage.setItem(refBonusKey, String(refCurrentBonus + 25));
    return 'ok';
  },

  async canUseFeature(){
    const info = await this.getUsage();
    return info.isSubscriber || info.remaining > 0;
  },

  async watchAd(){
    const user = this._session();
    if (!user) return false;
    const key = 'cva_usage_' + user.id + '_' + monthKey();
    const used = parseInt(localStorage.getItem(key) || '0', 10);
    localStorage.setItem(key, String(Math.max(0, used - 1)));
    return true;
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
    const user = this._session();
    if (!user) return false;
    localStorage.setItem('cva_sub_' + user.id, 'true');
    return true;
  },

  async cancelPro(){
    const user = this._session();
    if (!user) return false;
    localStorage.removeItem('cva_sub_' + user.id);
    return true;
  },

  async isPro(){
    const info = await this.getUsage();
    return !!info.isSubscriber;
  },

  async updateProfile(updates){
    const user = this._session();
    if (!user) return false;
    const accounts = this._accounts();
    const entry = accounts[user.email];
    if (!entry) return false;
    Object.assign(entry.user, updates);
    this._saveAccounts(accounts);
    this._saveSession(entry.user);
    return true;
  },

  _demoSetSubscriber(val){
    const user = this._session();
    if (user) localStorage.setItem('cva_sub_' + user.id, val ? 'true' : 'false');
  }
};

function monthKey(){
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
}