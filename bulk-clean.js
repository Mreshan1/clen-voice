/* Bulk cleaning uses the same real browser audio pipeline as the editor
   (dsp.js + editor-engine.js), gated by the unified auth usage limits
   (auth.js). Each processed file counts as one cleanup toward the monthly
   free limit; Pro and Studio are unlimited.

   esc() and formatTime() come from dsp.js (loaded before this file). */
let batchFiles = [], batchBusy = false;
const bq = s => document.querySelector(s);

function renderBatch(){
  const list = bq('#batchList');
  if (!list) return;
  list.innerHTML = batchFiles.map((f, i) => {
    const r = f.result;
    const status = f.error ? 'error' : (r ? 'done' : (f.processing ? 'processing' : 'queued'));
    const statusText = f.error ? 'Could not decode' : (r ? 'Complete' : (f.processing ? 'Processing…' : 'Queued'));
    const preview = r && f.url ? '<audio controls src="' + f.url + '" style="height:30px;max-width:180px"></audio>' : '';
    return '<article class="cv-row">' +
      '<span>🎙</span>' +
      '<div><strong>' + esc(f.file.name) + '</strong><br><small>' +
      (f.file.size / 1048576).toFixed(1) + ' MB · ' +
      (r ? formatTime(r.newDuration) : '—') +
      '</small></div>' +
      '<span class="right status status-' + status + '" id="batchStatus' + i + '">' + esc(statusText) + '</span>' +
      preview +
      '</article>';
  }).join('');
  const c = bq('#batchCount');
  if (c) c.textContent = batchFiles.length + ' files queued';
}

function batchOpts(){
  const val = id => { const el = bq(id); return el ? el.value : null; };
  const chk = id => { const el = bq(id); return el ? el.checked : false; };
  return {
    strength: val('#strength') || 'normal',
    volume: parseFloat(val('#volume') || 0),
    fadeIn: parseFloat(val('#fadeIn') || 0),
    fadeOut: parseFloat(val('#fadeOut') || 0),
    removeBreaths: chk('#removeBreaths'),
    reduceNoise: chk('#reduceNoise'),
    enhanceVoice: chk('#enhanceVoice'),
    normalize: chk('#normalizeBatch')
  };
}

/* ---- usage gating (unified auth API) --------------------------------------- */

function showGate(kind){
  const m = bq('#gateModal'); if (!m) return;
  const title = bq('#gateTitle'), msg = bq('#gateMsg');
  const ad = bq('#gateAd'), upgrade = bq('#gateUpgrade'), login = bq('#gateLogin');
  if (kind === 'limit'){
    title.textContent = 'Free limit reached';
    msg.textContent = 'Each file counts as one cleanup, and you have used all 6 free cleanups this month. Watch a short ad for one more, or upgrade to Pro for unlimited cleanups.';
    ad.style.display = 'flex'; upgrade.style.display = 'flex'; login.style.display = 'none';
  } else {
    title.textContent = 'Sign in to process';
    msg.textContent = 'Bulk cleaning counts each file as one cleanup toward your monthly limit. Sign in to continue.';
    ad.style.display = 'none'; upgrade.style.display = 'none'; login.style.display = 'flex';
  }
  m.classList.add('visible');
}
function hideGate(){ const m = bq('#gateModal'); if (m) m.classList.remove('visible'); }

// Returns {ok} or {ok:false, reason:'login'|'limit'}
async function batchCanClean(){
  const user = await CleanVoiceAuth.getUser();
  if (!user) return { ok: false, reason: 'login' };
  const usage = await CleanVoiceAuth.getUsage();
  if (usage.plan === 'free' && usage.remaining <= 0) return { ok: false, reason: 'limit' };
  return { ok: true };
}

async function runBatch(){
  if (!batchFiles.length || batchBusy) return;
  const gate = await batchCanClean();
  if (!gate.ok){ showGate(gate.reason); return; }

  batchBusy = true;
  const run = bq('#runBatch');
  if (run) run.disabled = true;
  const ctx = getSharedAudioContext();
  const opts = batchOpts();
  let done = 0, failed = 0, stopped = false;

  for (let i = 0; i < batchFiles.length; i++){
    const f = batchFiles[i];
    if (f.result || f.error) continue; // skip already-processed
    const gate = await batchCanClean();
    if (!gate.ok){
      stopped = true;
      showGate(gate.reason);
      break;
    }
    f.processing = true; f.error = false;
    renderBatch();
    try {
      const result = await cleanAudioFile(f.file, ctx, opts);
      f.result = result;
      f.url = URL.createObjectURL(result.blob);
      await CleanVoiceAuth.incrementUsage();
      done++;
      if (bq('#batchNote')) bq('#batchNote').textContent = 'Cleaned ' + done + (failed ? ', ' + failed + ' failed' : '') + ' of ' + batchFiles.length;
    } catch (e) {
      f.error = true;
      failed++;
      console.error('Failed:', f.file.name, e);
    }
    f.processing = false;
    renderBatch();
  }

  batchBusy = false;
  if (run) run.disabled = false;
  const note = bq('#batchNote');
  if (note) note.textContent = done + ' cleaned' + (failed ? ', ' + failed + ' failed' : '') +
    (stopped ? '. Free limit reached, remaining files left queued.' : '.') ;
  const any = batchFiles.some(f => f.result);
  const dl = bq('#downloadAll'); if (dl) dl.disabled = !any;
  const dz = bq('#downloadZip'); if (dz) dz.disabled = !any;
}

/* ---- downloads -------------------------------------------------------------- */

function downloadBatch(){
  batchFiles.forEach((f, i) => {
    if (!f.result) return;
    const a = document.createElement('a');
    a.href = f.url;
    a.download = f.file.name.replace(/\.[^.]+$/, '') + '-clean.wav';
    setTimeout(() => a.click(), i * 250);
  });
}

/* Minimal ZIP writer (store method, no compression, no external dependency).
   Self-contained so "Download ZIP" works offline and on file://. */
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++){
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf){
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

async function makeZip(items){
  const enc = new TextEncoder();
  const dt = new Date();
  const dosTime = (dt.getHours() << 11) | (dt.getMinutes() << 5) | (dt.getSeconds() >> 1);
  const dosDate = ((dt.getFullYear() - 1980) << 9) | ((dt.getMonth() + 1) << 5) | dt.getDate();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const it of items){
    const nameBytes = enc.encode(it.name);
    const data = new Uint8Array(await it.blob.arrayBuffer());
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); local.setUint16(6, 0, true); local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true); local.setUint16(28, 0, true);
    parts.push(local.buffer, nameBytes.buffer, data.buffer);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0, true); cen.setUint16(10, 0, true);
    cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, nameBytes.length, true); cen.setUint16(30, 0, true); cen.setUint16(32, 0, true);
    cen.setUint16(34, 0, true); cen.setUint16(36, 0, true); cen.setUint32(38, 0, true); cen.setUint32(42, offset, true);
    central.push(cen.buffer, nameBytes.buffer);
    offset += 30 + nameBytes.length + data.length;
  }

  const centralStart = offset;
  const centralSize = central.reduce((a, b) => a + b.byteLength, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(4, 0, true); eocd.setUint16(6, 0, true);
  eocd.setUint16(8, items.length, true); eocd.setUint16(10, items.length, true);
  eocd.setUint32(12, centralSize, true); eocd.setUint32(16, centralStart, true);
  eocd.setUint16(20, 0, true);
  parts.push(...central, eocd.buffer);
  return new Blob(parts, { type: 'application/zip' });
}

async function downloadZip(){
  const items = batchFiles.filter(f => f.result);
  if (!items.length) return;
  const btn = bq('#downloadZip');
  if (btn){ btn.disabled = true; btn.textContent = 'Zipping…'; }
  try {
    const zip = await makeZip(items.map(f => ({
      name: f.file.name.replace(/\.[^.]+$/, '') + '-cleaned.wav',
      blob: f.result.blob
    })));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(zip);
    a.download = 'clean-voice-batch.zip';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  } finally {
    if (btn){ btn.disabled = false; btn.textContent = 'Download ZIP'; }
  }
}

/* ---- wiring ------------------------------------------------------------------ */

document.addEventListener('DOMContentLoaded', () => {
  const inp = bq('#bulkFiles'), drop = bq('#bulkDrop');
  const add = files => {
    const before = batchFiles.length;
    batchFiles.push(...[...files].filter(f => f.type.startsWith('audio/')));
    if (batchFiles.length === before) return;
    renderBatch();
    const note = bq('#batchNote'); if (note) note.textContent = '';
  };
  if (inp) inp.onchange = e => add(e.target.files);
  if (drop){
    drop.onclick = () => inp && inp.click();
    drop.ondragover = e => e.preventDefault();
    drop.ondrop = e => { e.preventDefault(); add(e.dataTransfer.files); };
  }
  const run = bq('#runBatch'); if (run) run.onclick = runBatch;
  const dl = bq('#downloadAll'); if (dl) dl.onclick = downloadBatch;
  const dz = bq('#downloadZip'); if (dz) dz.onclick = downloadZip;

  // Gate modal
  const ad = bq('#gateAd'); if (ad) ad.onclick = async () => { await CleanVoiceAuth.watchAd(); hideGate(); runBatch(); };
  const gc = bq('#gateClose'); if (gc) gc.onclick = hideGate;
  const gm = bq('#gateModal'); if (gm) gm.onclick = e => { if (e.target === gm) hideGate(); };

  renderBatch();
});
