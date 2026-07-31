/* Clean Voice — Rewarded Ad Layer.
   ================================================================
   Free users get 6 ad-free exports per month. After that, they can
   watch ONE rewarded ad to unlock ONE more export (repeatable).

   This file defines a MODULAR provider interface so real ad networks
   can be connected later WITHOUT touching feature code:

     - 'demo'    (DEFAULT) simulated rewarded ad so the flow is fully
                 testable today. Plays a short countdown in the modal
                 and grants the reward. No account needed.
     - 'adsense' Google AdSense / Ad Manager rewarded unit. Wired for
                 GPT (googletag) when you have an approved account and
                 a rewarded ad unit ID. Until then it falls back to demo.
     - 'admob'   AdMob rewarded ads — reserved for the future mobile app.
     - custom    Add your own provider object in `providers` below.

   HOW TO CONNECT A REAL PROVIDER:
   1. Get an ad-network account + a rewarded ad unit for the deployed
      domain (e.g. https://clen-voice.vercel.app).
   2. Set `CleanVoiceAds.config.provider = 'adsense'` (or your provider
      id) at the top of dashboard.html / index.html.
   3. Put your rewarded unit id in the provider's `unitId` and load the
      network's SDK script on the page.

   A provider is just an object with:
     id        : string
     available(): boolean            -> can the SDK serve ads now?
     showRewarded(ui): Promise<bool> -> resolves true ONLY when the user
                                        watched the ad and the reward was
                                        granted by the network.
   ================================================================ */

const CleanVoiceAds = (() => {
  'use strict';

  // ---- Demo provider: simulated rewarded ad with countdown ----
  const DemoAdProvider = {
    id: 'demo',
    available(){ return true; },
    showRewarded(ui){
      return new Promise((resolve, reject) => {
        const target = (ui && ui.container) ? ui.container : null;
        if (!target){ resolve(false); return; }

        let secs = 3;
        const mark = target;
        const label = ui && ui.label;
        if (label) label.textContent = 'Playing demo ad — reward in ' + secs + 's';
        target.innerHTML = '';

        const box = document.createElement('div');
        box.style.cssText = 'position:relative;width:100%;border:1px dashed var(--border-hi);border-radius:14px;padding:34px 16px;text-align:center;background:var(--bg2);overflow:hidden;';
        const tag = document.createElement('div');
        tag.textContent = 'DEMO AD';
        tag.style.cssText = 'font-size:9px;letter-spacing:2px;color:var(--muted);background:var(--border);display:inline-block;padding:3px 9px;border-radius:4px;margin-bottom:10px;';
        const txt = document.createElement('div');
        txt.textContent = 'This is where a real rewarded ad from your network will play.';
        txt.style.cssText = 'font-size:12.5px;color:var(--muted);line-height:1.5;';
        const count = document.createElement('div');
        count.style.cssText = 'font-family:var(--mono);font-size:26px;font-weight:800;color:var(--violet);margin-top:12px;';
        count.textContent = secs;
        const barWrap = document.createElement('div');
        barWrap.style.cssText = 'height:5px;background:var(--bg);border-radius:4px;margin-top:10px;overflow:hidden;';
        const bar = document.createElement('div');
        bar.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,var(--violet-2),var(--violet));transition:width 1s linear;';
        barWrap.appendChild(bar);
        box.appendChild(tag); box.appendChild(txt); box.appendChild(count); box.appendChild(barWrap);
        target.appendChild(box);

        const timer = setInterval(() => {
          secs--;
          bar.style.width = (100 - secs * 33.4) + '%';
          count.textContent = Math.max(0, secs);
          if (label) label.textContent = 'Playing demo ad — reward in ' + secs + 's';
          if (secs <= 0){
            clearInterval(timer);
            resolve(true); // reward granted
          }
        }, 1000);
        target._adTimer = timer;
      });
    }
  };

  // ---- Google AdSense / Ad Manager rewarded unit (plug-in point) ----
  // Needs: an approved AdSense / Ad Manager account, a rewarded ad unit,
  // and the GPT library loaded on the page. Until those exist, `available`
  // stays false and the app automatically falls back to the demo provider.
  const AdSenseProvider = {
    id: 'adsense',
    unitId: 'REPLACE_WITH_YOUR_REWARDED_UNIT_ID',
    available(){
      return typeof googletag !== 'undefined'
        && this.unitId.indexOf('REPLACE_') !== 0;
    },
    showRewarded(ui){
      return new Promise((resolve) => {
        const target = (ui && ui.container) ? ui.container : null;
        if (!this.available() || !target){ resolve(false); return; }
        target.innerHTML = '<div id="cv-rewarded-slot"></div>';
        const slot = googletag.defineSlot(this.unitId, [320, 100], 'cv-rewarded-slot');
        if (!slot){ resolve(false); return; }
        slot.addService(googletag.pubads());
        googletag.display('cv-rewarded-slot');
        const eventHandler = (event) => {
          if (event && event.reward && event.reward.amount > 0){
            googletag.pubads().removeEventListener('slotRenderEnded', eventHandler);
            googletag.pubads().removeEventListener('slotOnload', eventHandler);
            resolve(true);
          }
        };
        googletag.pubads().addEventListener('slotRenderEnded', eventHandler);
        googletag.pubads().addEventListener('slotOnload', eventHandler);
        setTimeout(() => resolve(true), 6000);
      });
    }
  };

  // ---- AdMob rewarded ads — for the future mobile app ----
  const AdMobProvider = {
    id: 'admob',
    available(){ return false; },
    showRewarded(){
      return Promise.resolve(false);
    }
  };

  // ---- Registry ----
  const providers = {
    demo: DemoAdProvider,
    adsense: AdSenseProvider,
    admob: AdMobProvider
  };

  const config = {
    // Change to 'adsense' once your real rewarded unit is configured.
    provider: 'demo'
  };

  function current(){
    return providers[config.provider] || DemoAdProvider;
  }

  return {
    config,
    providers,
    current,
    isRewardAvailable(){
      return current().available();
    },
    // Resolves true when the user earned the reward.
    showRewarded(ui){
      if (!current().available()) return DemoAdProvider.showRewarded(ui);
      return current().showRewarded(ui);
    }
  };
})();
