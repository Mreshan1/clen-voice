/* ============================================================
   Clean Voice — human verification (Cloudflare Turnstile)
   ------------------------------------------------------------
   Turnstile is Cloudflare's free CAPTCHA alternative — it doesn't
   track users across sites the way reCAPTCHA does, and has a generous
   free tier.

   TO ACTIVATE:
   1. Go to https://dash.cloudflare.com/?to=/:account/turnstile
   2. Add a site, choose the "Managed" widget type.
   3. Copy the SITE KEY below. Keep the SECRET KEY out of this file —
      it belongs on the server only (see supabase/functions/verify-turnstile).

   Until you fill in TURNSTILE_SITE_KEY, this runs in DEMO MODE: the
   widget is skipped entirely so the login flow still works while you
   build everything else.
   ============================================================ */

const TURNSTILE_SITE_KEY = ''; // e.g. '0x4AAAAAAAxxxxxxxxxxxxxx'
const TURNSTILE_DEMO_MODE = !TURNSTILE_SITE_KEY;

// Renders the widget into #containerId. Calls onVerified(token) once the
// person completes the challenge. In demo mode, calls onVerified immediately
// with a placeholder token so the rest of the flow is testable.
function renderTurnstile(containerId, onVerified){
  const el = document.getElementById(containerId);
  if (!el) return;

  if (TURNSTILE_DEMO_MODE){
    el.innerHTML = '<div style="font-size:11.5px; color:var(--muted); border:1px dashed var(--border-hi); border-radius:8px; padding:8px 10px; text-align:center;">Human verification: demo mode (no site key set)</div>';
    onVerified('demo-mode-token');
    return;
  }

  if (!window.turnstile){
    // Script hasn't loaded yet — retry shortly.
    setTimeout(() => renderTurnstile(containerId, onVerified), 200);
    return;
  }

  el.innerHTML = '';
  window.turnstile.render('#' + containerId, {
    sitekey: TURNSTILE_SITE_KEY,
    theme: 'dark',
    callback: onVerified,
    'error-callback': () => console.warn('Turnstile challenge failed to load')
  });
}
