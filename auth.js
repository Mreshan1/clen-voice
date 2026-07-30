const SUPABASE_URL = 'https://kmzmpvabrtdhfxutqfgd.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_-KsBzPFDYtJorX9bxaE7ug_Oj4A8hFh';

const FREE_USES_PER_MONTH = 6;

let supabase = null;
let DEMO_MODE = false;

try {
  if (SUPABASE_URL && SUPABASE_ANON_KEY && window.supabase){
    supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true
      }
    });
  } else {
    DEMO_MODE = true;
  }
} catch(e){
  console.warn('Supabase init failed, falling back to demo mode:', e);
  DEMO_MODE = true;
}

const CleanVoiceAuth = {
  demoMode: DEMO_MODE,

  async getUser(){
    if (DEMO_MODE){
      const raw = localStorage.getItem('cleanvoice_demo_user');
      return raw ? JSON.parse(raw) : null;
    }
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) return session.user;
      // Check URL hash for auth callback
      const { data: { user } } = await supabase.auth.getUser();
      return user || null;
    } catch {
      return null;
    }
  },

  async signInWithGoogle(){
    if (DEMO_MODE){
      const fakeUser = {
        id: 'demo-user',
        email: 'you@example.com',
        user_metadata: { full_name: 'Demo User' }
      };
      localStorage.setItem('cleanvoice_demo_user', JSON.stringify(fakeUser));
      return fakeUser;
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + '/dashboard.html'
      }
    });
    if (error) throw error;
  },

  async signOut(){
    if (DEMO_MODE){ localStorage.removeItem('cleanvoice_demo_user'); return; }
    await supabase.auth.signOut();
    window.location.reload();
  },

  async isAuthenticated(){
    const user = await this.getUser();
    return !!user;
  },

  // Returns { used, limit, isSubscriber, bonusUses, referralCode, remaining }
  async getUsage(){
    const user = await this.getUser();
    if (!user) return { used: 0, limit: FREE_USES_PER_MONTH, isSubscriber: false, bonusUses: 0, referralCode: '', remaining: FREE_USES_PER_MONTH };

    if (DEMO_MODE){
      const key = 'cleanvoice_demo_usage_' + monthKey();
      const used = parseInt(localStorage.getItem(key) || '0', 10);
      const isSubscriber = localStorage.getItem('cleanvoice_demo_subscriber') === 'true';
      const bonusUses = parseInt(localStorage.getItem('cleanvoice_demo_bonus') || '0', 10);
      const refCode = localStorage.getItem('cleanvoice_demo_refcode') || 'DEMO1234';
      const totalLimit = FREE_USES_PER_MONTH + bonusUses;
      const remaining = isSubscriber ? 999 : Math.max(0, totalLimit - used);
      return { used, limit: FREE_USES_PER_MONTH, isSubscriber, bonusUses, referralCode: refCode, remaining };
    }

    try {
      const { data, error } = await supabase.rpc('get_usage', { p_user_id: user.id });
      if (error) throw error;
      const info = data[0] || { used: 0, limit_val: FREE_USES_PER_MONTH, is_subscriber: false, bonus_uses: 0, referral_code: '' };
      const totalLimit = info.limit_val + (info.bonus_uses || 0);
      const remaining = info.is_subscriber ? 999 : Math.max(0, totalLimit - (info.used || 0));
      return {
        used: info.used || 0,
        limit: info.limit_val,
        isSubscriber: info.is_subscriber || false,
        bonusUses: info.bonus_uses || 0,
        referralCode: info.referral_code || '',
        remaining
      };
    } catch {
      return { used: 0, limit: FREE_USES_PER_MONTH, isSubscriber: false, bonusUses: 0, referralCode: '', remaining: FREE_USES_PER_MONTH };
    }
  },

  async incrementUsage(){
    const user = await this.getUser();
    if (!user) return false;

    if (DEMO_MODE){
      const key = 'cleanvoice_demo_usage_' + monthKey();
      const used = parseInt(localStorage.getItem(key) || '0', 10);
      localStorage.setItem(key, String(used + 1));
      return true;
    }

    try {
      await supabase.rpc('increment_usage', { p_user_id: user.id, p_month: monthKey() });
      return true;
    } catch {
      return false;
    }
  },

  async applyReferral(code){
    if (!code || code.length < 3) return 'invalid_code';
    const user = await this.getUser();
    if (!user) return 'not_logged_in';

    if (DEMO_MODE){
      const bonus = parseInt(localStorage.getItem('cleanvoice_demo_bonus') || '0', 10);
      localStorage.setItem('cleanvoice_demo_bonus', String(bonus + 25));
      return 'ok';
    }

    try {
      const { data, error } = await supabase.rpc('apply_referral', { p_user_id: user.id, p_code: code.toUpperCase() });
      if (error) throw error;
      return data;
    } catch {
      return 'error';
    }
  },

  async canUseFeature(){
    const info = await this.getUsage();
    return info.isSubscriber || info.remaining > 0;
  },

  // For testing in demo mode
  _demoResetUsage(){
    localStorage.removeItem('cleanvoice_demo_usage_' + monthKey());
    localStorage.removeItem('cleanvoice_demo_bonus');
    localStorage.removeItem('cleanvoice_demo_subscriber');
    localStorage.removeItem('cleanvoice_demo_user');
  },
  _demoSetSubscriber(on){
    localStorage.setItem('cleanvoice_demo_subscriber', on ? 'true' : 'false');
  },
  _demoSetBonus(n){
    localStorage.setItem('cleanvoice_demo_bonus', String(n));
  }
};

function monthKey(){
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
}
