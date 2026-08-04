/* ============================================================================
   Clean Voice — unit tests (Node, no dependencies)
   ----------------------------------------------------------------------------
   Run:  node tests/run-tests.js
   Covers the pure DSP core (dsp.js) and the demo auth/usage layer (auth.js).
   Both files expose a Node test seam guarded by `typeof module !== 'undefined'`,
   which is inert in browsers and Web Workers.
   ========================================================================== */

'use strict';

const assert = require('node:assert');

/* ---- tiny runner ----------------------------------------------------------- */
let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn){
  try {
    await fn();
    passed++;
    console.log('  PASS  ' + name);
  } catch (err){
    failed++;
    failures.push({ name, err });
    console.log('  FAIL  ' + name + '\n        ' + (err && err.message));
  }
}

function approx(actual, expected, tol, msg){
  assert.ok(Math.abs(actual - expected) <= tol,
    `${msg || 'approx'}: expected ${expected} ± ${tol}, got ${actual}`);
}

/* ---- storage shim (before requiring auth.js) ------------------------------- */
function makeStorage(){
  const store = new Map();
  return {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear()
  };
}
global.localStorage = makeStorage();
global.sessionStorage = makeStorage();

/* ---- load modules under test ------------------------------------------------ */
const D = require('../dsp.js');
const { CleanVoiceAuth, FREE_USES_PER_MONTH, REFERRAL_BONUS_USES, AD_REWARD_USES, DEMO_MODE } = require('../auth.js');

/* helpers */
function tone(seconds, sr, amp, freq){
  const n = Math.round(seconds * sr);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * freq * i / sr);
  return out;
}

function silence(seconds, sr){
  return new Float32Array(Math.round(seconds * sr));
}

/* ============================================================================
   DSP core
   ========================================================================== */
async function dspTests(){
  console.log('\n[dsp.js]');

  await test('esc() escapes HTML metacharacters', () => {
    assert.strictEqual(D.esc('<b>&"\'</b>'), '&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;');
    assert.strictEqual(D.esc(null), '');
    assert.strictEqual(D.esc(undefined), '');
    assert.strictEqual(D.esc(42), '42');
  });

  await test('formatTime() formats seconds as M:SS.mmm', () => {
    assert.strictEqual(D.formatTime(83.456), '1:23.456');
    assert.strictEqual(D.formatTime(0), '0:00.000');
    assert.strictEqual(D.formatTime(NaN), '0:00.000');
    assert.strictEqual(D.formatTime(Infinity), '0:00.000');
    // regression: negative input must clamp, not wrap to -1:59
    assert.strictEqual(D.formatTime(-1), '0:00.000');
    assert.strictEqual(D.formatTime(-83.4), '0:00.000');
  });

  await test('computeMono() averages channels', () => {
    const l = Float32Array.from([0.2, 0.4, 0.6]);
    const r = Float32Array.from([0.0, 0.2, 0.4]);
    const mono = D.computeMono([l, r]);
    assert.strictEqual(mono.length, 3);
    approx(mono[0], 0.1, 1e-6);
    approx(mono[1], 0.3, 1e-6);
    approx(mono[2], 0.5, 1e-6);
    // single channel passes through
    const mono2 = D.computeMono([l]);
    approx(mono2[0], 0.2, 1e-6);
    // regression: ragged channels must not produce NaN
    const ragged = D.computeMono([Float32Array.from([0.1, 0.2, 0.3, 0.4]), Float32Array.from([0.1, 0.2])]);
    assert.ok(ragged.every(Number.isFinite), 'no NaN on unequal channel lengths');
    assert.strictEqual(ragged.length, 2);
  });

  await test('dbToAmp() converts dB to amplitude', () => {
    assert.strictEqual(D.dbToAmp(0), 1);
    approx(D.dbToAmp(-20), 0.1, 1e-9);
    approx(D.dbToAmp(-6.0206), 0.5, 1e-3);
  });

  await test('windowedRms() returns {rms, win}: ~0 for silence, ~amp/sqrt(2) for tone', () => {
    const sr = 16000;
    const quiet = silence(0.5, sr);
    const q = D.windowedRms(quiet, sr, 20);
    assert.strictEqual(q.win, 320); // 20ms at 16kHz
    assert.strictEqual(q.rms.length, 25); // 0.5s / 20ms
    assert.ok(Math.max(...q.rms) < 1e-6, 'silence rms ~ 0');
    const r = D.windowedRms(tone(1, sr, 0.5, 220), sr, 100);
    assert.ok(r.rms.length > 0, 'produced windows');
    approx(Math.max(...r.rms), 0.5 / Math.sqrt(2), 0.02, 'tone rms peak');
  });

  await test('detectSilence() finds a quiet gap in the middle (with default 70ms pad)', () => {
    const sr = 16000;
    const parts = [tone(0.5, sr, 0.5, 220), silence(0.6, sr), tone(0.5, sr, 0.5, 220)];
    const data = Float32Array.from(parts.reduce((a, b) => a.concat(Array.from(b)), []));
    const regions = D.detectSilence(data, sr, -40, 300, 0, false);
    assert.ok(regions.length >= 1, 'at least one region');
    const gap = regions[0];
    // (padMs || 70) means passing 0 still pads 70ms: gap ~[0.57s, 1.03s]
    assert.ok(gap.start >= 0.52 && gap.start <= 0.62, `gap starts ~0.57s (got ${gap.start})`);
    assert.ok(gap.end >= 0.98 && gap.end <= 1.10, `gap ends ~1.03s (got ${gap.end})`);
    assert.ok(gap.end - gap.start >= 0.4, 'removes the bulk of the silence');
  });

  await test('buildEditedBuffer() removes a region (with default 35ms crossfade)', () => {
    const sr = 1000;
    // 1 second ramp, cut region 0.4–0.6s (samples 400-600)
    const data = Float32Array.from({ length: sr }, (_, i) => i / sr);
    const out = D.buildEditedBuffer([data], sr, [{ start: 0.4, end: 0.6 }], 0);
    // 400 + 400 kept, minus 35-sample crossfade overlap (xfadeMs || 35)
    assert.strictEqual(out[0].length, 765);
    approx(out[0][0], 0, 1e-6, 'starts at first sample');
    approx(out[0][764], 999 / 1000, 1e-6, 'ends at last sample');
    assert.ok(out[0].every(Number.isFinite), 'finite output');
  });

  await test('normalizePeak() scales to target', () => {
    const ch = [Float32Array.from([0.1, 0.2, -0.5])];
    const out = D.normalizePeak(ch, 0.95);
    approx(Math.max(...out[0].map(Math.abs)), 0.95, 1e-6);
  });

  await test('simpleLimiter() clamps sustained hot signal to the ceiling', () => {
    const sr = 16000;
    // square wave ±2.0 (sustained level; a 220Hz sine's period is shorter than
    // the attack time so it would legitimately pass one cycle)
    const hot = new Float32Array(sr);
    for (let i = 0; i < sr; i++) hot[i] = i < sr / 2 ? 2.0 : -2.0;
    const out = D.simpleLimiter([hot], sr, -1, 2, 80);
    const settled = Array.from(out[0]).slice(Math.round(0.05 * sr)); // after attack
    const peak = Math.max(...settled.map(Math.abs));
    assert.ok(peak <= D.dbToAmp(-1) + 0.01, `settled peak ${peak} <= -1dB ceiling`);
    assert.ok(out[0].every(Number.isFinite), 'finite output');
  });

  await test('simpleCompressor() reduces loud peaks without NaN on silence', () => {
    const sr = 16000;
    const hot = tone(0.5, sr, 2.0, 220);
    const before = Math.max(...hot.map(Math.abs));
    const out = D.simpleCompressor([hot], -20, 4, 6);
    assert.ok(out[0].every(Number.isFinite), 'no NaN/Infinity in output');
    const after = Math.max(...out[0].map(Math.abs));
    assert.ok(after < before, `compressed ${before} -> ${after}`);
    // explicit silence regression: a=0 sample must not blow up
    const silent = D.simpleCompressor([new Float32Array(sr)], -20, 4, 6);
    assert.ok(silent[0].every(x => x === 0), 'silence stays silence');
  });

  await test('encodeWav() produces a valid 16-bit RIFF/WAVE file', () => {
    const sr = 44100;
    const ch = [tone(1, sr, 0.25, 440), tone(1, sr, 0.25, 440)];
    const wav = D.encodeWav(ch, sr);
    assert.ok(wav instanceof ArrayBuffer, 'returns ArrayBuffer');
    const view = new DataView(wav);
    assert.strictEqual(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)), 'RIFF');
    assert.strictEqual(String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11)), 'WAVE');
    assert.strictEqual(String.fromCharCode(view.getUint8(12), view.getUint8(13), view.getUint8(14), view.getUint8(15)), 'fmt ');
    assert.strictEqual(String.fromCharCode(view.getUint8(36), view.getUint8(37), view.getUint8(38), view.getUint8(39)), 'data');
    const expectedData = ch.length * sr * 2;
    assert.strictEqual(view.getUint32(40, true), expectedData, 'data chunk size');
    assert.strictEqual(wav.byteLength, 44 + expectedData, 'total file size');
    // regression: empty channel list must produce a valid header-only WAV, not throw
    const empty = D.encodeWav([], sr);
    assert.strictEqual(empty.byteLength, 44, 'header-only wav for empty channel list');
    assert.strictEqual(String.fromCharCode(new DataView(empty).getUint8(0), new DataView(empty).getUint8(1), new DataView(empty).getUint8(2), new DataView(empty).getUint8(3)), 'RIFF');
  });

  await test('runCleanPipeline() end-to-end removes silence and returns valid WAV', () => {
    const sr = 16000;
    const parts = [tone(0.6, sr, 0.5, 220), silence(0.8, sr), tone(0.6, sr, 0.5, 220)];
    const data = Float32Array.from(parts.reduce((a, b) => a.concat(Array.from(b)), []));
    const res = D.runCleanPipeline([data], sr, {
      strength: 'normal', removeBreaths: true, reduceNoise: false,
      enhanceVoice: false, normalize: true
    });
    assert.ok(res.result.cutsFound >= 1, 'found cuts');
    assert.ok(res.result.newDuration < res.result.originalDuration, 'duration shortened');
    assert.ok(res.wav instanceof ArrayBuffer && res.wav.byteLength > 44, 'wav produced');
    const expected = Math.round(1.2 * sr) * 2 + 44; // 0.6+0.6s mono, pad-free
    assert.ok(Math.abs(res.wav.byteLength - expected) < 4096, `wav size ~${expected}`);
  });

  await test('voiceEnhance() never produces NaN on signals with digital silence', () => {
    const sr = 16000;
    const parts = [tone(0.3, sr, 0.4, 220), silence(0.2, sr), tone(0.3, sr, 0.4, 220)];
    const data = Float32Array.from(parts.reduce((a, b) => a.concat(Array.from(b)), []));
    const out = D.voiceEnhance([data], sr);
    assert.ok(out[0].every(Number.isFinite), 'no NaN/Infinity in enhanced output');
    assert.ok(Math.max(...out[0].map(Math.abs)) > 0, 'signal not destroyed');
  });

  await test('spectralNoiseReduction() passes short clips through instead of muting them', () => {
    const sr = 16000;
    // Shorter than the 2048-sample FFT frame: previously zeroed to silence.
    const short = tone(0.1, sr, 0.5, 220); // 1600 samples < 2048
    const profile = { mag: new Float32Array(2048).fill(0.1), fftSize: 2048 };
    const out = D.spectralNoiseReduction([short], sr, profile, 0.7, 20, 300);
    assert.ok(out[0].length === short.length, 'length preserved');
    const peak = Math.max(...out[0].map(Math.abs));
    assert.ok(peak > 0.1, `short clip not muted (peak ${peak})`);
    // longer clip (>= fftSize) still processes and stays finite
    const long = tone(0.2, sr, 0.5, 220); // 3200 samples >= 2048
    const out2 = D.spectralNoiseReduction([long], sr, profile, 0.7, 20, 300);
    assert.ok(out2[0].every(Number.isFinite), 'long clip finite');
  });

  await test('runCleanPipeline()/buildEditedBuffer() tolerate an empty channel list', () => {
    const res = D.runCleanPipeline([], 16000, { strength: 'normal' });
    assert.strictEqual(res.wav.byteLength, 44, 'empty pipeline yields header-only wav');
    assert.ok(Array.isArray(res.channels), 'empty channels array');
    const out = D.buildEditedBuffer([], 16000, []);
    assert.ok(Array.isArray(out), 'buildEditedBuffer empty input returns array');
  });

  await test('gentleNoiseGate() keeps output finite and length-preserving', () => {    const sr = 16000;
    const noisy = Float32Array.from(tone(0.5, sr, 0.5, 220), v => v + (Math.random() - 0.5) * 0.02);
    const gated = D.gentleNoiseGate([noisy], sr, -50, 70);
    assert.ok(gated[0].every(Number.isFinite), 'finite output');
    assert.strictEqual(gated[0].length, noisy.length, 'length preserved');
    const before = D.windowedRms(noisy, sr, 50).rms;
    const after = D.windowedRms(gated[0], sr, 50).rms;
    assert.ok(Math.max(...after) <= Math.max(...before) + 1e-6, 'peak rms not increased');
  });
}

/* ============================================================================
   Auth + usage
   ========================================================================== */
async function authTests(){
  console.log('\n[auth.js]');

  await test('usage constants match product copy', () => {
    assert.strictEqual(FREE_USES_PER_MONTH, 6);
    assert.strictEqual(REFERRAL_BONUS_USES, 25);
    assert.strictEqual(AD_REWARD_USES, 1);
    assert.strictEqual(DEMO_MODE, true);
  });

  await test('signUp() creates a local account and session', async () => {
    const user = await CleanVoiceAuth.signUp('alice@example.com', 'password123', 'Alice');
    assert.strictEqual(user.email, 'alice@example.com');
    assert.strictEqual(user.plan, 'free');
    assert.ok(user.referralCode && user.referralCode.length >= 4, 'has referral code');
    const session = await CleanVoiceAuth.getUser();
    assert.strictEqual(session.email, 'alice@example.com');
  });

  await test('signUp() rejects duplicate email', async () => {
    await assert.rejects(
      () => CleanVoiceAuth.signUp('alice@example.com', 'otherpass'),
      /already exists/i);
  });

  await test('signIn() validates password', async () => {
    await assert.rejects(() => CleanVoiceAuth.signIn('alice@example.com', 'wrong'),
      /Wrong password/i);
    await assert.rejects(() => CleanVoiceAuth.signIn('nobody@example.com', 'x'),
      /No account found/i);
    const user = await CleanVoiceAuth.signIn('alice@example.com', 'password123');
    assert.strictEqual(user.email, 'alice@example.com');
  });

  await test('signOut() clears the session', async () => {
    await CleanVoiceAuth.signOut();
    assert.strictEqual(await CleanVoiceAuth.getUser(), null);
  });

  await test('getUsage() starts at 6 remaining', async () => {
    await CleanVoiceAuth.signUp('bob@example.com', 'pw');
    const usage = await CleanVoiceAuth.getUsage();
    assert.strictEqual(usage.used, 0);
    assert.strictEqual(usage.limit, 6);
    assert.strictEqual(usage.remaining, 6);
    assert.strictEqual(usage.isSubscriber, false);
  });

  await test('free tier blocks after 6 cleanups, ad unlocks 1 more', async () => {
    for (let i = 0; i < 6; i++) await CleanVoiceAuth.incrementUsage();
    let usage = await CleanVoiceAuth.getUsage();
    assert.strictEqual(usage.used, 6);
    assert.strictEqual(usage.remaining, 0);
    assert.strictEqual(await CleanVoiceAuth.canUseFeature(), false);
    await CleanVoiceAuth.watchAd();
    usage = await CleanVoiceAuth.getUsage();
    assert.strictEqual(usage.bonusUses, 1);
    assert.strictEqual(usage.remaining, 1);
    assert.strictEqual(await CleanVoiceAuth.canUseFeature(), true);
  });

  await test('referral rewards both sides, single-use, no self-referral', async () => {
    await CleanVoiceAuth.signUp('carol@example.com', 'pw');
    const referrer = await CleanVoiceAuth.getUser();
    const code = referrer.referralCode;
    await CleanVoiceAuth.signOut();

    await CleanVoiceAuth.signUp('dave@example.com', 'pw');
    assert.strictEqual(await CleanVoiceAuth.applyReferral(code), 'ok');
    let usage = await CleanVoiceAuth.getUsage();
    assert.strictEqual(usage.bonusUses, 25);
    assert.strictEqual(await CleanVoiceAuth.applyReferral(code), 'already_referred');
    assert.strictEqual(await CleanVoiceAuth.applyReferral('ZZZZ'), 'invalid_code');

    // regression: non-string codes must return invalid_code, not throw
    assert.strictEqual(await CleanVoiceAuth.applyReferral(12345), 'invalid_code');
    assert.strictEqual(await CleanVoiceAuth.applyReferral({}), 'invalid_code');
    assert.strictEqual(await CleanVoiceAuth.applyReferral(true), 'invalid_code');
    assert.strictEqual(await CleanVoiceAuth.applyReferral(''), 'invalid_code');

    // self-referral is invalid
    assert.strictEqual(await CleanVoiceAuth.applyReferral((await CleanVoiceAuth.getUser()).referralCode), 'invalid_code');
  });

  await test('getUsage() survives a corrupted stored counter', async () => {
    await CleanVoiceAuth.signUp('erin@example.com', 'pw');
    const user = await CleanVoiceAuth.getUser();
    const key = 'cva_usage_' + user.id + '_' + new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0');
    localStorage.setItem(key, 'abc'); // corrupt the counter
    const usage = await CleanVoiceAuth.getUsage();
    assert.ok(Number.isFinite(usage.remaining), `remaining finite (got ${usage.remaining})`);
    assert.strictEqual(usage.used, 0);
    await CleanVoiceAuth.incrementUsage();
    const after = await CleanVoiceAuth.getUsage();
    assert.strictEqual(after.used, 1, 'increment recovers from corrupt counter');
  });

  await test('pro subscription unlocks unlimited usage', async () => {
    const before = await CleanVoiceAuth.getUsage();
    await CleanVoiceAuth.subscribePro();
    assert.strictEqual(await CleanVoiceAuth.isPro(), true);
    const usage = await CleanVoiceAuth.getUsage();
    assert.strictEqual(usage.isSubscriber, true);
    assert.strictEqual(usage.remaining, 999);
    assert.strictEqual(await CleanVoiceAuth.canUseFeature(), true);
    await CleanVoiceAuth.incrementUsage(); // no counter for pro
    assert.strictEqual((await CleanVoiceAuth.getUsage()).used, before.used, 'used unchanged for pro');
    await CleanVoiceAuth.cancelPro();
    assert.strictEqual(await CleanVoiceAuth.isPro(), false);
  });

  await test('_decodeJwt() validates Google-style ID tokens', () => {
    const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const clientId = '148531477220-evvjjq89oeemb91h387bj8n9avsege2a.apps.googleusercontent.com';
    const good = `h.${b64({ iss: 'https://accounts.google.com', aud: clientId, exp: Math.floor(Date.now()/1000) + 3600, sub: '12345', email: 'g@example.com', email_verified: true })}.s`;
    const info = CleanVoiceAuth._decodeJwt(good);
    assert.ok(info && info.email === 'g@example.com', 'valid token decodes');
    assert.strictEqual(CleanVoiceAuth._decodeJwt('not.a.jwt'), null);
    assert.strictEqual(CleanVoiceAuth._decodeJwt(null), null);
    const wrongIss = `h.${b64({ iss: 'https://evil.example.com', aud: clientId, exp: Math.floor(Date.now()/1000) + 3600, sub: '1', email: 'x@x.com' })}.s`;
    assert.strictEqual(CleanVoiceAuth._decodeJwt(wrongIss), null, 'wrong issuer rejected');
  });

  await test('signInWithGoogle() accepts a validated credential and stores a local account', async () => {
    const b64 = obj => Buffer.from(JSON.stringify(obj)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const clientId = '148531477220-evvjjq89oeemb91h387bj8n9avsege2a.apps.googleusercontent.com';
    const token = `h.${b64({ iss: 'https://accounts.google.com', aud: clientId, exp: Math.floor(Date.now()/1000) + 3600, sub: 'gsub123', email: 'gina@example.com', email_verified: true, name: 'Gina' })}.s`;
    const user = await CleanVoiceAuth.signInWithGoogle(token);
    assert.strictEqual(user.email, 'gina@example.com');
    const session = await CleanVoiceAuth.getUser();
    assert.strictEqual(session.email, 'gina@example.com');
  });
}

/* ---- run -------------------------------------------------------------------- */
(async () => {
  console.log('Clean Voice unit tests');
  await dspTests();
  await authTests();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0){
    for (const f of failures) console.log('\n--- ' + f.name + '\n' + (f.err && f.err.stack));
    process.exit(1);
  }
})();
