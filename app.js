/* ============================================================================
   Clean Voice Studio — professional browser audio editor
   ----------------------------------------------------------------------------
   Requires dsp.js + editor-engine.js + auth.js (loaded before this file).

   Architecture:
   - Non-destructive: CV.original (immutable decoded buffer), CV.current
     (working buffer). Every edit creates a NEW buffer, so history snapshots
     only store references + light metadata copies (markers / split points).
   - Viewport rendering: the canvas is fixed-size; only the visible time range
     is drawn from cached peaks. Horizontal scrolling + zoom transforms.
   - Real audio everywhere: silence/breath/noise detection, spectral noise
     reduction with a learned profile, mastering chain (EQ/comp/limiter/
     normalize/volume/fades), crossfaded cuts, WAV export. Nothing is faked.
   ========================================================================== */

/* ---- state ---------------------------------------------------------------- */
const CV = {
  original: null,        // immutable decoded AudioBuffer of the loaded file
  current: null,         // working AudioBuffer (always a fresh buffer)
  peaks: null,           // { mn, mx, count, bucket, duration } cached peaks
  regions: [],           // detected regions: {id,type,start,end,padMs,enabled,name}
  markers: [],           // {id,time,name}
  splitPoints: [],       // seconds (structural clips)
  selection: null,       // {start,end}
  undo: [],              // snapshots {buffer,markers,splitPoints}
  redo: [],
  tool: 'select',
  dragging: false,
  dragMode: null,        // 'sel' | 'edgeL' | 'edgeR'
  dragStartX: 0,
  playhead: 0,
  playing: false,
  loop: false,
  source: null,
  started: 0,
  zoom: 100,             // percent; 100 = fit
  scrollLeft: 0,
  pps: 10,               // pixels per second (recomputed on draw)
  projectId: null,
  projectName: null,
  dirty: false,
  noiseProfile: null,    // learned { mag, fftSize, sampleRate }
  stats: { cuts: 0, silenceRemoved: 0, breathsRemoved: 0, noiseReductions: 0 },
  processing: null,      // {label, phase, progress(null=indeterminate)}
  raf: 0,
  lastScroll: -1
};

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const cvCtx = () => getSharedAudioContext();
const fmt = s => formatTime(s);
const uid = () => (crypto && crypto.randomUUID) ? crypto.randomUUID()
  : 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);

/* ---- loading -------------------------------------------------------------- */

async function cvLoad(file){
  if (CV.playing) cvStop();
  cvSetStatus('Decoding ' + file.name + '...', 'busy');
  let buf;
  try { buf = await decodeFile(file, cvCtx()); }
  catch (e) { cvSetStatus('Could not decode ' + file.name + '. Try a WAV or MP3.', 'error'); cvAddLog('Decode failed: ' + file.name); return; }
  if (cvCtx().state === 'suspended') cvCtx().resume().catch(() => {});
  CV.original = buf;
  CV.current = makeBuffer(cvChannelsOf(buf), buf.sampleRate);
  CV.regions = []; CV.undo = []; CV.redo = []; CV.selection = null;
  CV.splitPoints = []; CV.markers = []; CV.playhead = 0; CV.playing = false;
  CV.loop = false; CV.noiseProfile = null;
  CV.stats = { cuts: 0, silenceRemoved: 0, breathsRemoved: 0, noiseReductions: 0 };
  CV.dirty = true;
  const fn = $('#statusInfo'); if (fn) fn.textContent = file.name;
  const em = $('#emptyState'); if (em) em.hidden = true;
  cvCachePeaks();
  cvFit(false);
  cvDraw();
  cvUpdateMeta();
  cvRenderAll();
  cvAddLog('Loaded: ' + file.name);
  cvSetStatus('Ready');
  cvAutosave(true);
}

function cvChannelsOf(buf){
  const out = [];
  for (let c = 0; c < buf.numberOfChannels; c++) out.push(buf.getChannelData(c));
  return out;
}
function cvChannels(){
  const out = [];
  for (let c = 0; c < CV.current.numberOfChannels; c++) out.push(CV.current.getChannelData(c).slice());
  return out;
}

/* ---- peaks (bounded, computed once per buffer) ---------------------------- */

function cvCachePeaks(){
  const b = CV.current; if (!b) { CV.peaks = null; return; }
  const len = b.length;
  const bucket = Math.max(256, Math.floor(len / 60000)); // ~60k buckets max
  const nb = Math.ceil(len / bucket);
  const mn = new Float32Array(nb), mx = new Float32Array(nb);
  const chans = [];
  for (let c = 0; c < b.numberOfChannels; c++) chans.push(b.getChannelData(c));
  for (let i = 0; i < nb; i++){
    const s = i * bucket, e = Math.min(s + bucket, len);
    let lo = 1e9, hi = -1e9;
    for (let c = 0; c < chans.length; c++){
      const d = chans[c];
      for (let j = s; j < e; j++){ const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    mn[i] = lo; mx[i] = hi;
  }
  CV.peaks = { mn, mx, count: nb, bucket, duration: b.duration };
}

/* ---- history (snapshots are cheap: buffers are immutable) ----------------- */

function pushHistory(){
  CV.undo.push({ buffer: CV.current, markers: CV.markers.slice(), splitPoints: CV.splitPoints.slice() });
  if (CV.undo.length > 100) CV.undo.shift();
  CV.redo = [];
  cvUpdateUndoButtons();
  cvRenderHistory();
  CV.dirty = true;
  cvScheduleAutosave();
}
function restoreHistory(h){
  CV.current = h.buffer;
  CV.markers = h.markers.slice();
  CV.splitPoints = h.splitPoints.slice();
  CV.selection = null;
  CV.playhead = Math.min(CV.playhead, CV.current.duration);
  cvCachePeaks(); cvDraw(); cvUpdateMeta(); cvUpdateUndoButtons(); cvRenderHistory();
  cvAddLog('Restored history state');
}
function cvUndo(){
  if (!CV.undo.length) return;
  CV.redo.push({ buffer: CV.current, markers: CV.markers.slice(), splitPoints: CV.splitPoints.slice() });
  const h = CV.undo.pop();
  restoreHistory(h);
  cvAddLog('Undo');
}
function cvRedo(){
  if (!CV.redo.length) return;
  CV.undo.push({ buffer: CV.current, markers: CV.markers.slice(), splitPoints: CV.splitPoints.slice() });
  const h = CV.redo.pop();
  restoreHistory(h);
  cvAddLog('Redo');
}
function cvUpdateUndoButtons(){
  const ub = $('#tbUndo'), rb = $('#tbRedo');
  if (ub) ub.disabled = !CV.undo.length;
  if (rb) rb.disabled = !CV.redo.length;
}

/* ---- apply an edit that produces a new buffer ----------------------------- */

function cvApply(makeChannels, label, record){
  if (!CV.current) return;
  pushHistory();
  try {
    const ch = makeChannels();
    CV.current = makeBuffer(ch, CV.current.sampleRate);
  } catch (e) {
    cvUndo(); // roll back the pushed snapshot
    cvAddLog('Edit failed: ' + e.message);
    cvSetStatus('Edit failed: ' + e.message, 'error');
    return false;
  }
  cvCachePeaks(); cvDraw(); cvUpdateMeta();
  if (record){
    if (record.cuts) CV.stats.cuts += record.cuts;
    if (record.silence) CV.stats.silenceRemoved += record.silence;
    if (record.breaths) CV.stats.breathsRemoved += record.breaths;
    if (record.noise) CV.stats.noiseReductions += record.noise;
  }
  cvRenderStats(); cvRenderHistory(); cvRenderRegions();
  cvAddLog(label);
  return true;
}

/* ---- viewport math -------------------------------------------------------- */

function wrapW(){ const el = $('#scrollBox'); return el ? Math.max(100, el.clientWidth) : 800; }
function wrapH(){
  const el = $('#scrollBox');
  if (!el) return 300;
  const legend = $('#emptyState') && !$('#emptyState').hidden ? 0 : ($('.studio-legend') ? $('.studio-legend').offsetHeight || 26 : 26);
  return Math.max(120, el.clientHeight - legend);
}
function basePps(){ return CV.current ? wrapW() / CV.current.duration : 10; }
function ppsNow(){ return Math.max(0.5, basePps() * (CV.zoom / 100)); }
function scrollSec(){ return CV.scrollLeft / ppsNow(); }
function visibleDur(){ return wrapW() / ppsNow(); }
function totalWidth(){ return CV.current ? Math.max(wrapW(), CV.current.duration * ppsNow() + 20) : wrapW(); }

function cvSetZoom(factor, anchorSec){
  if (!CV.current) return;
  const oldPps = ppsNow();
  const oldScroll = scrollSec();
  const center = anchorSec != null ? anchorSec : oldScroll + visibleDur() / 2;
  let pps = basePps() * factor;
  const minPps = basePps() * 0.8;            // never zoom out beyond the whole file
  const maxPps = wrapW() / Math.max(0.05, CV.current.duration * 0.002); // zoom down to ~2ms window
  pps = Math.max(minPps, Math.min(maxPps, pps));
  CV.zoom = Math.round((pps / basePps()) * 100);
  const z = $('#zoom'); if (z) z.value = CV.zoom;
  const zl = $('#zoomPct'); if (zl) zl.textContent = Math.round(CV.zoom) + '%';
  // Keep anchor time under the same pixel.
  CV.scrollLeft = Math.max(0, (center * pps - wrapW() / 2));
  CV.scrollLeft = Math.min(Math.max(0, totalWidth() - wrapW()), CV.scrollLeft);
  const sp = $('#scrollSpacer'); if (sp) sp.style.width = totalWidth() + 'px';
  $('#scrollBox').scrollLeft = CV.scrollLeft;
  cvDraw();
}
function cvZoomIn(){ const c = scrollSec() + visibleDur() / 2; cvSetZoom((CV.zoom / 100) * 1.5, c); }
function cvZoomOut(){ const c = scrollSec() + visibleDur() / 2; cvSetZoom((CV.zoom / 100) / 1.5, c); }
function cvFit(keepPlayhead){
  if (!CV.current) return;
  const anchor = keepPlayhead ? CV.playhead : null;
  cvSetZoom(1, anchor);
  if (!keepPlayhead){ CV.scrollLeft = 0; $('#scrollBox').scrollLeft = 0; cvDraw(); }
}

/* ---- drawing -------------------------------------------------------------- */

function cvDraw(){
  const c = $('#waveform');
  if (!c) return;
  const r = $('#rulerCanvas');
  const w = wrapW(), h = wrapH();
  if (!CV.current){
    if (c.width) { c.width = c.height = 0; }
    if (r) { r.width = r.height = 0; }
    return;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pps = ppsNow();
  const scrollS = scrollSec();
  const t0 = scrollS, t1 = scrollS + visibleDur();

  c.style.width = w + 'px'; c.style.height = h + 'px';
  c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
  const x = c.getContext('2d');
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, w, h);

  const dur = CV.current.duration;
  const toX = t => (t - t0) * pps;
  const sr = CV.current.sampleRate;

  // Grid
  if ($('#showGrid') && $('#showGrid').checked){
    x.strokeStyle = 'rgba(255,255,255,0.035)'; x.lineWidth = 1;
    for (let i = 1; i < 8; i++){ const y = h * i / 8; x.beginPath(); x.moveTo(0, y); x.lineTo(w, y); x.stroke(); }
    x.strokeStyle = 'rgba(255,255,255,0.02)';
    for (let i = 1; i < 16; i++){ const y = h * i / 16; x.beginPath(); x.moveTo(0, y); x.lineTo(w, y); x.stroke(); }
  }

  // Regions (red silence, orange breath, blue noise, purple manual/region)
  const showRegions = !$('#showRegions') || $('#showRegions').checked;
  if (showRegions && CV.regions.length){
    for (const r of CV.regions){
      const rx = toX(r.start), rw = Math.max(1, (r.end - r.start) * pps);
      if (rx + rw < 0 || rx > w) continue;
      const t = r.type;
      let fill, stroke;
      if (t === 'breath'){ fill = 'rgba(255,173,99,0.16)'; stroke = 'rgba(255,173,99,0.55)'; }
      else if (t === 'noise'){ fill = 'rgba(88,166,255,0.12)'; stroke = 'rgba(88,166,255,0.4)'; }
      else if (t === 'region'){ fill = 'rgba(139,124,255,0.13)'; stroke = 'rgba(139,124,255,0.5)'; }
      else { fill = 'rgba(255,107,120,0.16)'; stroke = 'rgba(255,107,120,0.55)'; }
      x.globalAlpha = r.enabled === false ? 0.35 : 1;
      x.fillStyle = fill; x.fillRect(rx, 0, rw, h);
      x.strokeStyle = stroke; x.lineWidth = 1; x.setLineDash([3, 3]);
      x.strokeRect(rx + 0.5, 2, Math.max(1, rw - 1), h - 4); x.setLineDash([]);
      if (rw > 30){
        x.fillStyle = stroke; x.font = '8px ui-monospace,monospace'; x.textBaseline = 'top';
        x.fillText(t.charAt(0).toUpperCase() + t.slice(1), rx + 4, 4);
      }
      x.globalAlpha = 1;
    }
  }

  // Waveform (only visible peaks)
  if (CV.peaks){
    const { mn, mx, count, bucket } = CV.peaks;
    x.strokeStyle = '#8b7cff'; x.lineWidth = 1.2; x.beginPath();
    const sIdx0 = Math.max(0, Math.floor(t0 * sr / bucket));
    const sIdx1 = Math.min(count, Math.ceil(t1 * sr / bucket) + 1);
    for (let px = 0; px < w; px++){
      const tt0 = t0 + px / pps, tt1 = t0 + (px + 1) / pps;
      const b0 = Math.max(0, Math.floor(tt0 * sr / bucket));
      const b1 = Math.min(count, Math.ceil(tt1 * sr / bucket) + 1);
      if (b1 <= b0) continue;
      let lo = 1e9, hi = -1e9;
      for (let k = b0; k < b1; k++){ if (mn[k] < lo) lo = mn[k]; if (mx[k] > hi) hi = mx[k]; }
      const yLo = h / 2 + lo * (h * 0.42), yHi = h / 2 + hi * (h * 0.42);
      x.moveTo(px, yLo); x.lineTo(px, yHi);
    }
    x.stroke();
  }

  // Selection with resize handles
  if (CV.selection && CV.selection.end - CV.selection.start > 0.0005){
    const sx = toX(CV.selection.start), sw = Math.max(1, (CV.selection.end - CV.selection.start) * pps);
    x.fillStyle = 'rgba(77,226,173,0.12)'; x.fillRect(sx, 0, sw, h);
    x.strokeStyle = '#4de2ad'; x.lineWidth = 1; x.strokeRect(sx, 0.5, sw, h - 1);
    // handles
    x.fillStyle = '#4de2ad';
    x.fillRect(sx - 3, h / 2 - 14, 6, 28);
    x.fillRect(sx + sw - 3, h / 2 - 14, 6, 28);
  }

  // Split points
  x.strokeStyle = 'rgba(240,184,108,0.65)'; x.lineWidth = 1; x.setLineDash([2, 3]);
  for (const sp of CV.splitPoints){
    const sx = toX(sp); if (sx < -2 || sx > w + 2) continue;
    x.beginPath(); x.moveTo(sx, 0); x.lineTo(sx, h); x.stroke();
  }
  x.setLineDash([]);

  // Markers (diamonds, clickable in the top strip)
  x.fillStyle = '#f0b86c';
  for (const mk of CV.markers){
    const sx = toX(mk.time); if (sx < -8 || sx > w + 8) continue;
    x.beginPath(); x.moveTo(sx, 6); x.lineTo(sx + 6, 12); x.lineTo(sx, 18); x.lineTo(sx - 6, 12); x.closePath(); x.fill();
  }

  // Playhead
  const t = CV.playing ? (cvCtx().currentTime - CV.started) : CV.playhead;
  const px = toX(t);
  x.strokeStyle = '#4de2ad'; x.lineWidth = 1.6;
  x.beginPath(); x.moveTo(px, 0); x.lineTo(px, h); x.stroke();
  x.fillStyle = '#4de2ad';
  x.beginPath(); x.moveTo(px - 5, 0); x.lineTo(px + 5, 0); x.lineTo(px, 8); x.closePath(); x.fill();

  // Ruler
  if (r){
    r.style.width = w + 'px';
    r.width = Math.round(w * dpr); r.height = Math.round(28 * dpr);
    const rx = r.getContext('2d');
    rx.setTransform(dpr, 0, 0, dpr, 0, 0);
    rx.clearRect(0, 0, w, 28);
    const step = tickStep(pps);
    const minor = step / 5;
    const start = Math.floor(t0 / step) * step;
    rx.font = '9px ui-monospace,monospace';
    rx.textBaseline = 'top';
    for (let t = start; t <= t1; t += step){
      const sx = toX(t); if (sx < -1 || sx > w + 1) continue;
      rx.strokeStyle = 'rgba(255,255,255,0.22)'; rx.lineWidth = 1;
      rx.beginPath(); rx.moveTo(sx, 0); rx.lineTo(sx, 6); rx.stroke();
      // minors
      for (let m = 1; m < 5; m++){
        const mx = toX(t + minor * m);
        if (mx > w + 1) break;
        rx.strokeStyle = 'rgba(255,255,255,0.09)';
        rx.beginPath(); rx.moveTo(mx, 0); rx.lineTo(mx, 3); rx.stroke();
      }
      rx.fillStyle = 'rgba(255,255,255,0.5)';
      rx.fillText(tickLabel(t, step), sx + 3, 8);
    }
  }

  // Time display + seek bar
  const td = $('#timeDisplay'); if (td) td.textContent = fmt(Math.max(0, t));
  const sb = $('#seekBar'); if (sb && !CV.dragging) sb.value = Math.round(Math.max(0, Math.min(1, t / dur)) * 1000);

  if (CV.playing){
    // Follow playhead off the right edge
    if (t > t1 - 0.15 && CV.scrollLeft < totalWidth() - wrapW() - 4){
      const sbx = $('#scrollBox');
      sbx.scrollLeft += Math.round(w / 3);
    }
    CV.raf = requestAnimationFrame(cvDraw);
  }
}

function tickStep(pps){
  const steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600];
  for (const s of steps){ if (s * pps >= 60) return s; }
  return 3600;
}
function tickLabel(t, step){
  const neg = t < 0; const a = Math.abs(t);
  const m = Math.floor(a / 60), s = a - m * 60;
  if (step >= 1) return (neg ? '-' : '') + m + ':' + String(Math.floor(s)).padStart(2, '0');
  const dec = Math.max(1, String(step).split('.')[1] ? String(step).split('.')[1].length : 0);
  return (neg ? '-' : '') + m + ':' + s.toFixed(dec).padStart(dec + 3, '0');
}

/* ---- seeking / transport -------------------------------------------------- */

function cvSeek(t, restart){
  if (!CV.current) return;
  CV.playhead = Math.max(0, Math.min(CV.current.duration, t));
  if (CV.playing){
    try { CV.source.stop(); } catch (e) {}
    startSource();
  }
  cvDraw();
}
function cvStop(){
  if (!CV.current) return;
  if (CV.playing){
    try { CV.source.stop(); } catch (e) {}
    CV.playing = false;
    cvPlayIcon(false);
  }
  CV.playhead = 0;
  CV.raf && cancelAnimationFrame(CV.raf);
  cvDraw();
}
function loopRange(){
  if (CV.loop && CV.selection && CV.selection.end - CV.selection.start > 0.001) return { start: CV.selection.start, end: CV.selection.end };
  if (CV.loop && CV.current) return { start: 0, end: CV.current.duration };
  return null;
}
function startSource(){
  const ctx = cvCtx();
  const src = ctx.createBufferSource();
  src.buffer = CV.current;
  src.connect(ctx.destination);
  CV.source = src;
  CV.started = ctx.currentTime - CV.playhead;
  src.onended = () => {
    const lr = loopRange();
    if (CV.playing && lr && CV.playhead >= lr.end - 0.02){
      CV.playhead = lr.start;
      startSource();
      cvDraw();
      return;
    }
    CV.playing = false;
    cvPlayIcon(false);
    cvDraw();
  };
  src.start(0, CV.playhead);
}
function cvPlay(){
  if (!CV.current) return;
  const ctx = cvCtx();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  if (CV.playing){
    try { CV.source.stop(); } catch (e) {}
    CV.playing = false;
    cvPlayIcon(false);
    cvDraw();
    return;
  }
  const lr = loopRange();
  if (lr && (CV.playhead < lr.start || CV.playhead > lr.end)) CV.playhead = lr.start;
  CV.playing = true;
  cvPlayIcon(true);
  startSource();
  cvDraw();
}
function cvPlayIcon(playing){
  const el = $('#playIcon'), tr = $('#trPlayIcon');
  const label = $('#playLabel');
  const ico = playing
    ? '<rect x="5" y="5" width="14" height="14" rx="2"/>'
    : '<polygon points="6 4 20 12 6 20 6 4"/>';
  if (el) el.innerHTML = ico;
  if (tr) tr.innerHTML = ico;
  if (label) label.textContent = playing ? 'Pause' : 'Play';
  const stop = $('#tbStop'); if (stop) stop.disabled = !playing;
}
function cvToggleLoop(){
  CV.loop = !CV.loop;
  const b = $('#tbLoop'), tr = $('#trLoop');
  [b, tr].forEach(el => { if (el) el.classList.toggle('on', CV.loop); });
  const hint = $('#paneHint');
  if (hint) hint.textContent = CV.loop ? 'Loop on' + (CV.selection ? ' (selection)' : ' (whole track)') : '';
  cvAddLog(CV.loop ? 'Loop enabled' : 'Loop disabled');
}

/* ---- time helpers --------------------------------------------------------- */

function cvTimeFromEvent(e){
  const c = $('#waveform');
  if (!c || !CV.current) return 0;
  const rect = c.getBoundingClientRect();
  const px = e.clientX - rect.left;
  return Math.max(0, Math.min(CV.current.duration, scrollSec() + px / ppsNow()));
}
function cvPixelFromTime(t){ return (t - scrollSec()) * ppsNow(); }

/* ---- selection ------------------------------------------------------------ */

function cvSelectAll(){
  if (!CV.current) return;
  CV.selection = { start: 0, end: CV.current.duration };
  cvDraw(); cvRenderInspector();
}
function cvClearSelection(){
  CV.selection = null;
  cvDraw(); cvRenderInspector();
}
function cvDeleteSelection(){
  if (!CV.current) return;
  let sel = CV.selection;
  if (!sel || sel.end - sel.start < 0.001){
    const t = CV.playhead;
    const pts = [0].concat(CV.splitPoints, [CV.current.duration]).sort((a, b) => a - b);
    const idx = pts.findIndex(p => p > t + 1e-4);
    const a = idx > 0 ? pts[idx - 1] : 0;
    const b = idx >= 0 ? pts[idx] : CV.current.duration;
    if (b - a > 0.002) sel = { start: a, end: b };
  }
  if (!sel){ cvAddLog('Select a range first (drag on the waveform)'); return; }
  const s = Math.max(0, sel.start), e = Math.min(CV.current.duration, sel.end);
  if (e - s < 0.001){ cvAddLog('Selection is empty'); return; }
  const removed = e - s;
  const ok = cvApply(() => buildEditedBuffer(cvChannels(), CV.current.sampleRate, [{ start: s, end: e }]),
    'Cut ' + fmt(removed) + ' (was ' + fmt(CV.current.duration) + ')',
    { cuts: 1 });
  if (ok){
    CV.selection = null;
    if (CV.playhead > e) CV.playhead -= removed; else if (CV.playhead >= s) CV.playhead = s;
    cvDraw(); cvRenderInspector();
  }
}

/* ---- split / trim / markers ----------------------------------------------- */

function cvSplit(){
  if (!CV.current) return;
  const t = CV.playhead;
  if (t <= 0 || t >= CV.current.duration - 0.002){ cvAddLog('Move the playhead inside the audio to split'); return; }
  if (CV.splitPoints.some(p => Math.abs(p - t) < 0.002)) return;
  pushHistory();
  CV.splitPoints.push(t);
  CV.splitPoints.sort((a, b) => a - b);
  cvDraw(); cvRenderHistory(); cvAddLog('Split at ' + fmt(t));
}
function cvTrimStart(){
  if (!CV.current) return;
  const t = CV.playhead;
  if (t < 0.002) return;
  cvApply(() => trimRange(cvChannels(), CV.current.sampleRate, t, null),
    'Trimmed ' + fmt(t) + ' from start', { cuts: 1 });
  CV.playhead = 0; CV.splitPoints = CV.splitPoints.filter(p => p >= t).map(p => p - t);
  cvDraw(); cvRenderInspector();
}
function cvTrimEnd(){
  if (!CV.current) return;
  const t = CV.playhead;
  if (t >= CV.current.duration - 0.002) return;
  cvApply(() => trimRange(cvChannels(), CV.current.sampleRate, 0, t),
    'Trimmed after ' + fmt(t), { cuts: 1 });
  CV.splitPoints = CV.splitPoints.filter(p => p <= t);
  cvDraw(); cvRenderInspector();
}
function cvMarker(){
  if (!CV.current) return;
  pushHistory();
  CV.markers.push({ id: uid(), time: CV.playhead, name: 'Marker ' + (CV.markers.length + 1) });
  CV.markers.sort((a, b) => a.time - b.time);
  cvDraw(); cvRenderMarkers(); cvRenderInspector(); cvAddLog('Marker at ' + fmt(CV.playhead));
}
function cvRenameMarker(id, name){
  const m = CV.markers.find(x => x.id === id); if (!m) return;
  pushHistory();
  m.name = name.trim() || m.name;
  cvRenderMarkers(); cvRenderInspector();
}
function cvDeleteMarker(id){
  pushHistory();
  CV.markers = CV.markers.filter(x => x.id !== id);
  cvDraw(); cvRenderMarkers(); cvRenderInspector(); cvAddLog('Marker deleted');
}
function cvCreateRegionFromSelection(){
  if (!CV.current || !CV.selection || CV.selection.end - CV.selection.start < 0.002) return;
  CV.regions.push({ id: uid(), type: 'region', start: CV.selection.start, end: CV.selection.end, padMs: 0, enabled: true, name: 'Region ' + (CV.regions.length + 1) });
  CV.regions.sort((a, b) => a.start - b.start);
  cvDraw(); cvRenderRegions(); cvAddLog('Region created from selection');
}

/* ---- detection (real DSP, worker for heavy files) ------------------------- */

function detectionOpts(){
  return {
    threshold: parseFloat($('#silenceThreshold').value || '-45'),
    minSilence: parseFloat($('#minSilence').value || '280'),
    padding: parseFloat($('#padding').value || '70'),
    trimEdges: $('#trimEdges') ? $('#trimEdges').checked : true,
    removeBreaths: true,
    breathSensitivity: parseFloat($('#breathSensitivity').value || '70')
  };
}

async function cvAnalyze(){
  if (!CV.current || CV.processing) return;
  const opts = detectionOpts();
  cvSetProcessing('Analyzing audio', 'Analyzing waveform', null);
  cvSetStatus('Analyzing...', 'busy');
  try {
    const channels = cvChannels();
    const payload = await runPipeline('detect', channels, CV.current.sampleRate, opts, (p, phase) => {
      cvSetProcessing('Analyzing audio', phase || 'Detecting regions', null);
    });
    const res = payload.result;
    CV.regions = [];
    const push = (list, type) => {
      for (const r of list){
        CV.regions.push({ id: uid(), type, start: r.start, end: r.end, padMs: opts.padding, enabled: true, name: type.charAt(0).toUpperCase() + type.slice(1) + ' ' + (CV.regions.filter(x => x.type === type).length + 1) });
      }
    };
    push(res.silence || [], 'silence');
    push(res.breath || [], 'breath');
    push(res.noise || [], 'noise');
    CV.regions.sort((a, b) => a.start - b.start);
    cvRenderRegions(); cvRenderDetect(res); cvDraw();
    const n = (res.silence || []).length + (res.breath || []).length;
    cvAddLog('Detected ' + (res.silence || []).length + ' silences, ' + (res.breath || []).length + ' breaths, ' + (res.noise || []).length + ' noise bands');
    cvSetStatus('Analysis complete: ' + n + ' removable regions', 'ok');
    $('#applyDetectedBtn').disabled = false;
    $('#clearRegionsBtn').disabled = false;
  } catch (e){
    cvAddLog('Analysis failed: ' + e.message);
    cvSetStatus('Analysis failed', 'error');
  } finally {
    cvSetProcessing(null);
  }
}

function cvApplyDetected(){
  if (!CV.current || CV.processing) return;
  const removable = CV.regions.filter(r => r.enabled !== false && (r.type === 'silence' || r.type === 'breath'));
  if (!removable.length){ cvAddLog('No enabled silence or breath regions to remove'); return; }
  const total = removable.reduce((a, r) => a + (r.end - r.start), 0);
  const silDur = removable.filter(r => r.type === 'silence').reduce((a, r) => a + (r.end - r.start), 0);
  const brDur = removable.filter(r => r.type === 'breath').reduce((a, r) => a + (r.end - r.start), 0);
  const list = removable.map(r => ({ start: r.start, end: r.end }));
  const ok = cvApply(() => buildEditedBuffer(cvChannels(), CV.current.sampleRate, list),
    'Removed ' + removable.length + ' regions (' + fmt(total) + ')',
    { cuts: removable.length, silence: silDur, breaths: brDur });
  if (ok){
    // Keep noise overlays (they describe the gate, not cuts); clear cut regions.
    CV.regions = CV.regions.filter(r => r.type === 'noise' || r.type === 'region');
    cvRenderRegions(); cvRenderDetect({ counts: { silence: 0, breath: 0, noise: CV.regions.filter(r => r.type === 'noise').length } });
    $('#applyDetectedBtn').disabled = true;
    if (!CV.regions.length) $('#clearRegionsBtn').disabled = true;
    cvDraw();
    cvAnimate('cut');
    if (CV.playhead > CV.current.duration) CV.playhead = CV.current.duration;
    cvRenderStats();
  }
}

function cvRemoveSilence(){
  if (!CV.current || CV.processing) return;
  const opts = detectionOpts();
  cvSetProcessing('Silence removal', 'Detecting silences', null);
  cvSetStatus('Detecting silences...', 'busy');
  const t0 = performance.now();
  try {
    const mono = computeMonoPeaks(CV.current);
    const r = detectSilence(mono, CV.current.sampleRate, opts.threshold, opts.minSilence, opts.padding, opts.trimEdges);
    const silDur = r.reduce((a, x) => a + (x.end - x.start), 0);
    const ok = cvApply(() => buildEditedBuffer(cvChannels(), CV.current.sampleRate, r),
      'Silence removal: ' + r.length + ' regions (' + fmt(silDur) + ')',
      { cuts: r.length, silence: silDur });
    if (ok){ cvAnimate('cut'); }
    cvSetStatus('Done in ' + ((performance.now() - t0) / 1000).toFixed(1) + 's', 'ok');
  } catch (e){ cvSetStatus('Silence removal failed', 'error'); }
  finally { cvSetProcessing(null); }
}

function cvRemoveBreaths(){
  if (!CV.current || CV.processing) return;
  const sens = parseFloat($('#breathSensitivity').value || '70');
  cvSetProcessing('Breath removal', 'Detecting breaths', null);
  cvSetStatus('Detecting breaths...', 'busy');
  try {
    const mono = computeMonoPeaks(CV.current);
    const r = detectBreaths(mono, CV.current.sampleRate, breathOptionsFor(mono, CV.current.sampleRate, STRENGTHS.normal, sens));
    const brDur = r.reduce((a, x) => a + (x.end - x.start), 0);
    const ok = cvApply(() => buildEditedBuffer(cvChannels(), CV.current.sampleRate, r),
      'Breath removal: ' + r.length + ' regions (' + fmt(brDur) + ')',
      { cuts: r.length, breaths: brDur });
    if (ok){ cvAnimate('breath'); }
    cvSetStatus('Done', 'ok');
  } catch (e){ cvSetStatus('Breath removal failed', 'error'); }
  finally { cvSetProcessing(null); }
}

function cvLearnNoiseProfile(){
  if (!CV.current || CV.processing) return;
  const mono = computeMonoPeaks(CV.current);
  const sel = CV.selection;
  let profile = null;
  if (sel && sel.end - sel.start > 0.05){
    profile = noiseProfileFromRange(mono, CV.current.sampleRate, sel.start, sel.end);
  } else {
    profile = estimateNoiseProfile(mono, CV.current.sampleRate);
  }
  if (!profile){
    cvAddLog('Could not learn a noise profile from that audio');
    cvSetStatus('Noise profile failed', 'error');
    return;
  }
  CV.noiseProfile = profile;
  const note = $('#noiseProfileNote');
  if (note) note.textContent = 'Profile learned' + (sel ? ' from selection ' + fmt(sel.start) + ' – ' + fmt(sel.end) : ' (auto)') + '. Now press Reduce noise.';
  cvAddLog('Noise profile learned' + (sel ? ' from selection' : ' (auto-estimated)'));
  cvSetStatus('Noise profile learned', 'ok');
}

async function cvReduceNoise(){
  if (!CV.current || CV.processing) return;
  const amount = parseFloat($('#noiseAmount').value || '70') / 100;
  const attack = parseFloat($('#noiseAttack').value || '20');
  const release = parseFloat($('#noiseRelease').value || '300');
  cvSetProcessing('Noise reduction', 'Reducing noise', null);
  cvSetStatus('Reducing noise...', 'busy');
  try {
    const channels = cvChannels();
    const opts = { amount, attackMs: attack, releaseMs: release, profile: CV.noiseProfile };
    const payload = await runPipeline('noise', channels, CV.current.sampleRate, opts, (p, phase) => {
      cvSetProcessing('Noise reduction', phase || 'Reducing noise', null);
    });
    const ok = cvApply(() => payload.channels, 'Noise reduction' + (CV.noiseProfile ? ' (spectral, learned profile)' : ' (gate)'), { noise: 1 });
    if (ok){ cvAnimate('noise'); cvRenderStats(); }
    cvSetStatus('Noise reduction applied', 'ok');
  } catch (e){
    cvSetStatus('Noise reduction failed: ' + e.message, 'error');
    cvAddLog('Noise reduction failed: ' + e.message);
  } finally {
    cvSetProcessing(null);
  }
}

async function cvMaster(){
  if (!CV.current || CV.processing) return;
  const opts = {
    low: parseFloat($('#eqLow').value || '0'),
    mid: parseFloat($('#eqMid').value || '0'),
    high: parseFloat($('#eqHigh').value || '0'),
    warmth: parseFloat($('#warmth').value || '0'),
    presence: parseFloat($('#presence').value || '0'),
    brightness: parseFloat($('#brightness').value || '0'),
    volume: parseFloat($('#gain').value || '0'),
    normalize: $('#normalize') ? $('#normalize').checked : true
  };
  if ($('#compressorOn') && $('#compressorOn').checked){
    opts.compress = { thresholdDb: parseFloat($('#compThreshold').value || '-24'), ratio: parseFloat($('#compRatio').value || '4'), kneeDb: 6 };
  }
  if ($('#limiterOn') && $('#limiterOn').checked){
    opts.limiter = { ceilingDb: parseFloat($('#limiterCeiling').value || '-1'), attackMs: 2, releaseMs: 80 };
  }
  cvSetProcessing('Mastering', 'Processing', null);
  cvSetStatus('Applying mastering...', 'busy');
  try {
    const channels = cvChannels();
    const payload = await runPipeline('master', channels, CV.current.sampleRate, opts, (p, phase) => {
      cvSetProcessing('Mastering', phase || 'Processing', null);
    });
    const ok = cvApply(() => payload.channels, 'Mastering applied', null);
    if (ok){ cvAnimate('master'); cvRenderStats(); }
    cvSetStatus('Mastering applied', 'ok');
  } catch (e){
    cvSetStatus('Mastering failed: ' + e.message, 'error');
    cvAddLog('Mastering failed: ' + e.message);
  } finally {
    cvSetProcessing(null);
  }
}

/* ---- region / marker management (from panels + inspector) ----------------- */

function cvToggleRegion(id){
  const r = CV.regions.find(x => x.id === id); if (!r) return;
  r.enabled = r.enabled === false;
  cvDraw(); cvRenderRegions(); cvRenderInspector();
}
function cvDeleteRegion(id){
  CV.regions = CV.regions.filter(x => x.id !== id);
  if (!CV.regions.some(r => r.type === 'silence' || r.type === 'breath')) $('#applyDetectedBtn').disabled = true;
  if (!CV.regions.length) $('#clearRegionsBtn').disabled = true;
  cvDraw(); cvRenderRegions(); cvRenderInspector(); cvAddLog('Region removed');
}
function cvClearRegions(){
  CV.regions = [];
  $('#applyDetectedBtn').disabled = true;
  $('#clearRegionsBtn').disabled = true;
  cvDraw(); cvRenderRegions(); cvRenderDetect({ counts: { silence: 0, breath: 0, noise: 0 } });
  cvAddLog('Regions cleared');
}
function cvPreviewRegion(r){
  if (!CV.current) return;
  CV.selection = { start: r.start, end: r.end };
  CV.playhead = r.start;
  CV.loop = true;
  ['#tbLoop', '#trLoop'].forEach(s => { const el = $(s); if (el) el.classList.add('on'); });
  cvPlay();
  cvDraw(); cvRenderInspector();
}

/* ---- processing status ---------------------------------------------------- */

function cvSetProcessing(label, phase, progress){
  if (label) CV.processing = { label, phase, progress };
  else CV.processing = null;
  const txt = $('#detectText'), dot = $('#detectDot'), bar = $('#detectProgress');
  if (CV.processing){
    if (txt) txt.textContent = CV.processing.label + (CV.processing.phase ? ' — ' + CV.processing.phase : '');
    if (dot) dot.classList.add('busy');
    if (bar){
      bar.classList.add('active');
      bar.style.width = (CV.processing.progress == null ? '30%' : CV.processing.progress + '%');
      bar.classList.toggle('indeterminate', CV.processing.progress == null);
    }
  } else {
    if (txt) txt.textContent = 'No analysis yet. Use the Cleanup tools or click Analyze audio.';
    if (dot) dot.classList.remove('busy');
    if (bar){ bar.classList.remove('active', 'indeterminate'); bar.style.width = '0'; }
  }
}

/* ---- animation feedback (represents the real edit) ------------------------ */

function cvAnimate(type){
  const c = $('#waveform');
  if (!c) return;
  let flash = 'rgba(122,107,240,0.16)';
  if (type === 'cut') flash = 'rgba(255,107,120,0.18)';
  if (type === 'noise') flash = 'rgba(88,166,255,0.18)';
  if (type === 'breath') flash = 'rgba(255,173,99,0.18)';
  c.classList.add('cv-flash', 'cv-flash-' + type);
  setTimeout(() => c.classList.remove('cv-flash', 'cv-flash-' + type), 320);
}

/* ---- meta / stats / panels ------------------------------------------------ */

function cvUpdateMeta(){
  if (!CV.current) return;
  const d = $('#durationDisplay'); if (d) d.textContent = fmt(CV.current.duration);
  const td = $('#timeDisplay'); if (td) td.textContent = fmt(CV.playhead);
  const info = $('#statusInfo');
  if (info){
    const fname = ($('#statusInfo').dataset.name) || 'Audio';
    info.textContent = (fname === 'Audio' ? 'Audio' : fname) + ' · ' +
      (CV.current.numberOfChannels === 1 ? 'Mono' : 'Stereo') + ' · ' + CV.current.sampleRate + ' Hz · ' +
      fmt(CV.current.duration);
  }
  const right = $('#statusRight');
  if (right) right.textContent = (CV.undo.length ? CV.undo.length + ' edits in history' : '') + (CV.loop ? ' · Loop' : '');
  cvRenderStats();
}
function cvRenderStats(){
  const grid = $('#statGrid');
  if (!grid) return;
  if (!CV.current){ grid.innerHTML = '<div class="st-empty">Load audio to see statistics.</div>'; return; }
  const orig = CV.original ? CV.original.duration : CV.current.duration;
  const cur = CV.current.duration;
  const removed = Math.max(0, orig - cur);
  const bytes = CV.current.length * CV.current.numberOfChannels * 2;
  const items = [
    ['Original', fmt(orig), 'green'],
    ['Current', fmt(cur), ''],
    ['Time removed', fmt(removed), 'violet'],
    ['Cuts', String(CV.stats.cuts), 'gold'],
    ['Silence removed', fmt(CV.stats.silenceRemoved), 'red'],
    ['Breaths removed', fmt(CV.stats.breathsRemoved), 'orange'],
    ['Noise reductions', String(CV.stats.noiseReductions), 'blue'],
    ['File size', bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB', '']
  ];
  grid.innerHTML = items.map(([l, v, cls]) =>
    '<div class="stat-item"><span class="val ' + cls + '">' + esc(v) + '</span><span class="label">' + esc(l) + '</span></div>').join('');
}
function cvRenderDetect(res){
  const el = $('#detectCounts'); if (!el) return;
  if (!res){ el.innerHTML = ''; return; }
  const c = res.counts || {};
  el.innerHTML =
    '<span class="count"><i class="sw sw-silence"></i>Silence <b>' + (c.silence || 0) + '</b></span>' +
    '<span class="count"><i class="sw sw-breath"></i>Breaths <b>' + (c.breath || 0) + '</b></span>' +
    '<span class="count"><i class="sw sw-noise"></i>Noise bands <b>' + (c.noise || 0) + '</b></span>';
}
function cvRenderRegions(){
  const list = $('#regionsList'); if (!list) return;
  const count = $('#tabRegionsCount'); if (count) count.textContent = CV.regions.length;
  if (!CV.regions.length){
    list.innerHTML = '<div class="st-empty">No detection regions yet. Click Analyze audio in the Detection panel.</div>';
    return;
  }
  list.innerHTML = CV.regions.map(r => {
    const t = r.type;
    return '<div class="pane-row" data-region="' + r.id + '">' +
      '<i class="sw sw-' + (t === 'breath' ? 'breath' : t === 'noise' ? 'noise' : t === 'region' ? 'selection' : 'silence') + '"></i>' +
      '<div class="pane-row-main">' +
        '<span class="pane-row-title">' + esc(r.name || t) + '</span>' +
        '<span class="pane-row-sub">' + fmt(r.start) + ' – ' + fmt(r.end) + ' · ' + fmt(r.end - r.start) + '</span>' +
      '</div>' +
      '<span class="pane-row-actions">' +
        '<button class="mini-btn" data-region-act="preview" title="Preview">Play</button>' +
        '<button class="mini-btn" data-region-act="toggle" title="' + (r.enabled === false ? 'Enable' : 'Disable') + '">' + (r.enabled === false ? 'Enable' : 'Disable') + '</button>' +
        '<button class="mini-btn danger" data-region-act="delete" title="Delete">×</button>' +
      '</span>' +
    '</div>';
  }).join('');
  list.querySelectorAll('[data-region]').forEach(row => {
    row.addEventListener('click', e => {
      const act = e.target.closest('[data-region-act]');
      const id = row.dataset.region;
      const r = CV.regions.find(x => x.id === id); if (!r) return;
      if (act){ e.stopPropagation();
        if (act.dataset.regionAct === 'preview') cvPreviewRegion(r);
        else if (act.dataset.regionAct === 'toggle') cvToggleRegion(id);
        else if (act.dataset.regionAct === 'delete') cvDeleteRegion(id);
        return;
      }
      CV.selection = { start: r.start, end: r.end };
      CV.playhead = r.start;
      cvDraw(); cvRenderInspector();
    });
  });
}
function cvRenderMarkers(){
  const list = $('#markersList'); if (!list) return;
  const count = $('#tabMarkersCount'); if (count) count.textContent = CV.markers.length;
  if (!CV.markers.length){
    list.innerHTML = '<div class="st-empty">No markers yet. Move the playhead and press M (or the Marker tool).</div>';
    return;
  }
  list.innerHTML = CV.markers.map(m =>
    '<div class="pane-row" data-marker="' + m.id + '">' +
      '<i class="sw sw-marker"></i>' +
      '<div class="pane-row-main">' +
        '<span class="pane-row-title">' + esc(m.name) + '</span>' +
        '<span class="pane-row-sub">' + fmt(m.time) + '</span>' +
      '</div>' +
      '<span class="pane-row-actions">' +
        '<button class="mini-btn" data-marker-act="seek">Seek</button>' +
        '<button class="mini-btn" data-marker-act="rename">Rename</button>' +
        '<button class="mini-btn danger" data-marker-act="delete">×</button>' +
      '</span>' +
    '</div>').join('');
  list.querySelectorAll('[data-marker]').forEach(row => {
    row.addEventListener('click', e => {
      const act = e.target.closest('[data-marker-act]');
      const id = row.dataset.marker;
      if (act){ e.stopPropagation();
        if (act.dataset.markerAct === 'seek'){ const m = CV.markers.find(x => x.id === id); if (m){ CV.playhead = m.time; cvSeek(m.time, true); cvDraw(); } }
        else if (act.dataset.markerAct === 'rename'){
          const m = CV.markers.find(x => x.id === id); if (!m) return;
          const name = prompt('Marker name', m.name);
          if (name && name.trim()) cvRenameMarker(id, name);
        }
        else if (act.dataset.markerAct === 'delete') cvDeleteMarker(id);
        return;
      }
      const m = CV.markers.find(x => x.id === id); if (m){ CV.playhead = m.time; cvSeek(m.time, false); cvDraw(); cvRenderInspector(); }
    });
  });
}
function cvRenderHistory(){
  const list = $('#historyList'); if (!list) return;
  if (!CV.undo.length){
    list.innerHTML = '<div class="st-empty">History is empty.</div>';
    return;
  }
  list.innerHTML = CV.undo.map((h, i) => {
    const label = h.label || 'Edit ' + (i + 1);
    const latest = i === CV.undo.length - 1;
    return '<div class="pane-row" data-history="' + i + '">' +
      '<i class="sw sw-history' + (latest ? ' active' : '') + '"></i>' +
      '<div class="pane-row-main">' +
        '<span class="pane-row-title">' + esc(label) + '</span>' +
        '<span class="pane-row-sub">' + fmt(h.buffer.duration) + ' · ' + h.markers.length + ' markers</span>' +
      '</div>' +
      '<button class="mini-btn" data-history-act="restore">Restore</button>' +
    '</div>';
  }).join('');
  list.querySelectorAll('[data-history]').forEach(row => {
    row.addEventListener('click', e => {
      const act = e.target.closest('[data-history-act]');
      if (act){ e.stopPropagation();
        const i = parseInt(row.dataset.history, 10);
        // restore state at index i: drop later undos
        const target = CV.undo[i];
        if (target){
          // move everything after i to redo? Simpler: set current to target, keep stack
          CV.undo.length = i;
          restoreHistory(target);
        }
        return;
      }
      const i = parseInt(row.dataset.history, 10);
      CV.undo.length = i;
      restoreHistory(CV.undo[CV.undo.length - 1] || { buffer: CV.current, markers: [], splitPoints: [] });
    });
  });
}
function cvAddLog(msg){
  const el = $('#logList');
  if (!el) return;
  const line = document.createElement('div');
  line.className = 'log-entry';
  const t = document.createElement('span'); t.className = 'log-time'; t.textContent = new Date().toLocaleTimeString();
  const m = document.createElement('span'); m.className = 'log-msg'; m.textContent = msg;
  line.appendChild(t); line.appendChild(m);
  el.prepend(line);
  while (el.children.length > 100) el.lastChild.remove();
}

/* ---- inspector ------------------------------------------------------------ */

function cvRenderInspector(){
  const body = $('#inspectorBody'); if (!body) return;
  if (!CV.current){
    body.innerHTML =
      '<div class="insp-empty">' +
        '<strong>Clean Voice Studio</strong>' +
        '<p>Open an audio file, then:</p>' +
        '<ol>' +
          '<li>Drag on the waveform to select a range</li>' +
          '<li>Run Analyze to see silence, breath and noise regions</li>' +
          '<li>Apply detected cuts, or delete the selection</li>' +
          '<li>Reduce noise, tune the voice, then export WAV</li>' +
        '</ol>' +
      '</div>';
    return;
  }
  // Selected marker?
  const selMarker = CV.selectedMarker;
  if (selMarker){
    const m = CV.markers.find(x => x.id === selMarker);
    if (m){
      body.innerHTML =
        '<div class="insp-group"><div class="insp-title">Marker</div>' +
        '<div class="insp-row"><span>Name</span><input class="insp-input" id="inspMarkerName" value="' + esc(m.name) + '"></div>' +
        '<div class="insp-row"><span>Time</span><b>' + fmt(m.time) + '</b></div>' +
        '<div class="insp-actions">' +
          '<button class="mini-btn" id="inspMarkerRename">Rename</button>' +
          '<button class="mini-btn" id="inspMarkerSeek">Seek</button>' +
          '<button class="mini-btn danger" id="inspMarkerDelete">Delete</button>' +
        '</div></div>';
      const inp = $('#inspMarkerName');
      const apply = () => cvRenameMarker(m.id, inp.value);
      $('#inspMarkerRename').onclick = apply;
      inp.onchange = apply;
      inp.onkeydown = e => { if (e.key === 'Enter'){ e.preventDefault(); apply(); } };
      $('#inspMarkerSeek').onclick = () => { CV.playhead = m.time; cvSeek(m.time, false); cvDraw(); };
      $('#inspMarkerDelete').onclick = () => { CV.selectedMarker = null; cvDeleteMarker(m.id); };
      return;
    }
    CV.selectedMarker = null;
  }
  // Selected region (clicked on canvas)?
  if (CV.selectedRegion){
    const r = CV.regions.find(x => x.id === CV.selectedRegion);
    if (r){
      body.innerHTML =
        '<div class="insp-group"><div class="insp-title">Detected ' + r.type + '</div>' +
        '<div class="insp-row"><span>Start</span><b>' + fmt(r.start) + '</b></div>' +
        '<div class="insp-row"><span>End</span><b>' + fmt(r.end) + '</b></div>' +
        '<div class="insp-row"><span>Duration</span><b>' + fmt(r.end - r.start) + '</b></div>' +
        '<div class="insp-row"><span>Padding</span><b>' + r.padMs + ' ms</b></div>' +
        '<div class="insp-row"><span>Enabled</span><b>' + (r.enabled === false ? 'No' : 'Yes') + '</b></div>' +
        (r.type === 'silence' || r.type === 'breath'
          ? '<div class="insp-note">This region will be removed when you apply detected cuts.</div>'
          : r.type === 'noise'
            ? '<div class="insp-note">Noise bands are reduced by the noise reduction tool, not cut.</div>'
            : '<div class="insp-note">Reference region you created.</div>') +
        '<div class="insp-actions">' +
          '<button class="mini-btn" id="inspRegionPreview">Preview</button>' +
          '<button class="mini-btn" id="inspRegionToggle">' + (r.enabled === false ? 'Enable' : 'Disable') + '</button>' +
          '<button class="mini-btn danger" id="inspRegionDelete">Delete</button>' +
        '</div></div>';
      $('#inspRegionPreview').onclick = () => cvPreviewRegion(r);
      $('#inspRegionToggle').onclick = () => cvToggleRegion(r.id);
      $('#inspRegionDelete').onclick = () => { CV.selectedRegion = null; cvDeleteRegion(r.id); };
      return;
    }
    CV.selectedRegion = null;
  }
  // Selection?
  if (CV.selection && CV.selection.end - CV.selection.start > 0.001){
    const s = CV.selection;
    body.innerHTML =
      '<div class="insp-group"><div class="insp-title">Selection</div>' +
      '<div class="insp-row"><span>Start</span><b>' + fmt(s.start) + '</b></div>' +
      '<div class="insp-row"><span>End</span><b>' + fmt(s.end) + '</b></div>' +
      '<div class="insp-row"><span>Duration</span><b>' + fmt(s.end - s.start) + '</b></div>' +
      '<div class="insp-actions">' +
        '<button class="mini-btn" id="inspSelPlay">Play selection</button>' +
        '<button class="mini-btn" id="inspSelCut">Delete</button>' +
        '<button class="mini-btn" id="inspSelRegion">Save as region</button>' +
      '</div></div>' +
      '<div class="insp-group"><div class="insp-title">Audio</div>' +
      '<div class="insp-row"><span>File</span><b id="inspFileName">' + esc(($('#statusInfo') && $('#statusInfo').textContent) || '') + '</b></div>' +
      '<div class="insp-row"><span>Channels</span><b>' + CV.current.numberOfChannels + '</b></div>' +
      '<div class="insp-row"><span>Sample rate</span><b>' + CV.current.sampleRate + ' Hz</b></div>' +
      '<div class="insp-row"><span>Duration</span><b>' + fmt(CV.current.duration) + '</b></div></div>';
    $('#inspSelPlay').onclick = () => {
      CV.playhead = s.start;
      CV.loop = true;
      ['#tbLoop', '#trLoop'].forEach(x => { const el = $(x); if (el) el.classList.add('on'); });
      cvPlay();
    };
    $('#inspSelCut').onclick = cvDeleteSelection;
    $('#inspSelRegion').onclick = () => { cvCreateRegionFromSelection(); };
    return;
  }
  // Audio info
  body.innerHTML =
    '<div class="insp-group"><div class="insp-title">Audio</div>' +
    '<div class="insp-row"><span>File</span><b id="inspFileName">' + esc(($('#statusInfo') && $('#statusInfo').textContent) || 'Audio') + '</b></div>' +
    '<div class="insp-row"><span>Channels</span><b>' + CV.current.numberOfChannels + '</b></div>' +
    '<div class="insp-row"><span>Sample rate</span><b>' + CV.current.sampleRate + ' Hz</b></div>' +
    '<div class="insp-row"><span>Duration</span><b>' + fmt(CV.current.duration) + '</b></div>' +
    '<div class="insp-row"><span>Cuts applied</span><b>' + CV.stats.cuts + '</b></div>' +
    '<div class="insp-actions"><button class="mini-btn" id="inspSelectAll">Select all</button></div></div>' +
    '<div class="insp-group"><div class="insp-title">Tips</div>' +
    '<ul class="insp-tips">' +
      '<li>Drag on the waveform to select.</li>' +
      '<li>Click a red / orange / blue region to inspect it.</li>' +
      '<li>Space plays, S splits, M marks.</li>' +
    '</ul></div>';
  $('#inspSelectAll').onclick = cvSelectAll;
}

/* ---- export (gated by auth + usage, WAV only) ------------------------------ */

async function cvExport(){
  if (!CV.current) return;
  const user = await CleanVoiceAuth.getUser();
  if (!user){ showExportModal('login'); return; }
  const usage = await CleanVoiceAuth.getUsage();
  if (usage.plan === 'free' && usage.remaining <= 0){ showExportModal('limit'); return; }
  doExport();
  await CleanVoiceAuth.incrementUsage();
  cvUpdateUsage();
}
function doExport(){
  const chans = cvChannelsOf(CV.current);
  const blob = new Blob([encodeWav(chans, CV.current.sampleRate)], { type: 'audio/wav' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const name = ($('#statusInfo') && $('#statusInfo').textContent) || 'clean-voice';
  a.download = name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_') + '-cleaned.wav';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
  cvAddLog('Exported ' + a.download + ' (' + fmt(CV.current.duration) + ', ' + CV.current.sampleRate + ' Hz)');
}
function showExportModal(kind){
  const m = $('#exportModal'); if (!m) return;
  const title = $('#exportModalTitle'), msg = $('#exportModalMsg');
  const watchAd = $('#exportWatchAd'), upgrade = $('#exportUpgrade'), login = $('#exportLogin');
  if (kind === 'login'){
    title.textContent = 'Sign in to download';
    msg.textContent = 'Free accounts get 6 cleanups per month. Your audio is processed on this device and never uploaded.';
    watchAd.style.display = 'none'; upgrade.style.display = 'none'; login.style.display = 'flex';
  } else {
    title.textContent = 'Free limit reached';
    msg.textContent = 'You have used all 6 free cleanups this month. Watch a short ad for one more cleanup, or upgrade to Pro for unlimited cleanups and no ads.';
    watchAd.style.display = 'flex'; upgrade.style.display = 'flex'; login.style.display = 'none';
  }
  m.classList.add('visible');
}
function closeExportModal(){ const m = $('#exportModal'); if (m) m.classList.remove('visible'); }

async function cvUpdateUsage(){
  const pill = $('#usagePill'); if (!pill) return;
  try {
    const user = await CleanVoiceAuth.getUser();
    const usage = await CleanVoiceAuth.getUsage();
    const plan = usage.plan === 'studio' ? 'Studio' : usage.plan === 'pro' ? 'Pro' : 'Free';
    const left = usage.plan === 'pro' || usage.plan === 'studio' ? 'Unlimited' : (usage.remaining + ' left');
    pill.textContent = (user ? (user.name || 'User').split(' ')[0] + ' · ' : '') + plan + ' · ' + left + (user ? '' : ' · sign in to export');
    pill.title = 'Plan: ' + plan + ' · ' + (usage.plan === 'free' ? usage.used + ' of ' + usage.limit + ' used this month' : 'unlimited cleanups');
  } catch (e) { pill.textContent = 'Free'; }
}

/* ---- IndexedDB project persistence ---------------------------------------- */

const cvdb = (() => {
  let db = null;
  const open = () => new Promise((res, rej) => {
    if (db) return res(db);
    if (!window.indexedDB) return rej(new Error('IndexedDB unavailable'));
    const req = indexedDB.open('cleanvoice-studio', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
    };
    req.onsuccess = () => { db = req.result; res(db); };
    req.onerror = () => rej(req.error);
  });
  return {
    async put(rec){ const d = await open(); return new Promise((res, rej) => { const tx = d.transaction('projects', 'readwrite'); tx.objectStore('projects').put(rec); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); },
    async get(id){ const d = await open(); return new Promise((res, rej) => { const tx = d.transaction('projects', 'readonly'); const rq = tx.objectStore('projects').get(id); rq.onsuccess = () => res(rq.result || null); rq.onerror = () => rej(rq.error); }); },
    async del(id){ const d = await open(); return new Promise((res, rej) => { const tx = d.transaction('projects', 'readwrite'); tx.objectStore('projects').delete(id); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
  };
})();

function cvProjectList(){ try { return JSON.parse(localStorage.getItem('cv_projects') || '[]'); } catch { return []; } }
function cvSaveProjectList(v){ localStorage.setItem('cv_projects', JSON.stringify(v)); }

let _autosaveTimer = null;
function cvScheduleAutosave(){
  clearTimeout(_autosaveTimer);
  _autosaveTimer = setTimeout(() => cvAutosave(false), 1500);
}
async function cvAutosave(force){
  if (!CV.current) return;
  if (!CV.projectId) return;
  try {
    const meta = {
      duration: CV.current.duration,
      sourceName: ($('#statusInfo') && $('#statusInfo').textContent) || '',
      settings: cvReadSettings(),
      markers: CV.markers,
      splitPoints: CV.splitPoints,
      stats: CV.stats
    };
    const rec = { id: CV.projectId, meta, updated: Date.now() };
    // Store audio blob when reasonable (avoid multi-hundred-MB stalls).
    const bytes = CV.current.length * CV.current.numberOfChannels * 2;
    if (bytes < 60 * 1024 * 1024){
      rec.audioBlob = new Blob([encodeWav(cvChannelsOf(CV.current), CV.current.sampleRate)], { type: 'audio/wav' });
    }
    await cvdb.put(rec);
    const ps = cvProjectList();
    const i = ps.findIndex(p => p.id === CV.projectId);
    const slim = { duration: meta.duration, sourceName: meta.sourceName, settings: meta.settings, updated: Date.now() };
    if (i >= 0) ps[i] = Object.assign({}, ps[i], slim);
    else ps.unshift(Object.assign({ id: CV.projectId, name: CV.projectName || 'Untitled project', notes: '', createdAt: Date.now() }, slim));
    cvSaveProjectList(ps);
    CV.dirty = false;
    if (force) cvAddLog('Project autosaved');
  } catch (e) {
    if (force) cvAddLog('Autosave unavailable: ' + e.message);
  }
}

function cvReadSettings(){
  const val = id => { const el = $(id); return el ? el.value : null; };
  const chk = id => { const el = $(id); return el ? el.checked : false; };
  return {
    silenceThreshold: val('#silenceThreshold'), minSilence: val('#minSilence'), padding: val('#padding'), trimEdges: chk('#trimEdges'),
    breathSensitivity: val('#breathSensitivity'),
    noiseAmount: val('#noiseAmount'), noiseAttack: val('#noiseAttack'), noiseRelease: val('#noiseRelease'),
    eqLow: val('#eqLow'), eqMid: val('#eqMid'), eqHigh: val('#eqHigh'),
    warmth: val('#warmth'), presence: val('#presence'), brightness: val('#brightness'),
    compressorOn: chk('#compressorOn'), compThreshold: val('#compThreshold'), compRatio: val('#compRatio'),
    limiterOn: chk('#limiterOn'), limiterCeiling: val('#limiterCeiling'),
    normalize: chk('#normalize'), gain: val('#gain'), exportFormat: val('#exportFormat')
  };
}
function cvApplySettings(s){
  if (!s) return;
  const set = (id, v) => { const el = $(id); if (el && v != null) el.value = v; };
  const setChk = (id, v) => { const el = $(id); if (el && v != null) el.checked = !!v; };
  set('#silenceThreshold', s.silenceThreshold); set('#minSilence', s.minSilence); set('#padding', s.padding); setChk('#trimEdges', s.trimEdges);
  set('#breathSensitivity', s.breathSensitivity);
  set('#noiseAmount', s.noiseAmount); set('#noiseAttack', s.noiseAttack); set('#noiseRelease', s.noiseRelease);
  set('#eqLow', s.eqLow); set('#eqMid', s.eqMid); set('#eqHigh', s.eqHigh);
  set('#warmth', s.warmth); set('#presence', s.presence); set('#brightness', s.brightness);
  setChk('#compressorOn', s.compressorOn); set('#compThreshold', s.compThreshold); set('#compRatio', s.compRatio);
  setChk('#limiterOn', s.limiterOn); set('#limiterCeiling', s.limiterCeiling);
  setChk('#normalize', s.normalize); set('#gain', s.gain); set('#exportFormat', s.exportFormat);
  cvSyncControlLabels();
}

function cvSaveProject(){
  if (!CV.current){ cvAddLog('Load audio before saving a project'); return; }
  const name = CV.projectName || prompt('Save as project name', ($('#statusInfo') && $('#statusInfo').textContent) || 'My project');
  if (!name || !name.trim()) return;
  if (!CV.projectId){
    CV.projectId = uid();
    const ps = cvProjectList();
    ps.unshift({ id: CV.projectId, name: name.trim(), notes: '', createdAt: Date.now(), updated: Date.now() });
    cvSaveProjectList(ps);
  }
  CV.projectName = name.trim();
  const pill = $('#statusRight'); if (pill) pill.textContent = 'Project: ' + CV.projectName;
  cvAutosave(true);
  cvAddLog('Saved project: ' + CV.projectName);
}

function cvProjectFromUrl(){ try { return new URLSearchParams(location.search).get('project'); } catch { return null; } }

async function cvOpenProject(id){
  if (!id) return;
  const p = cvProjectList().find(x => x.id === id);
  if (!p) return;
  CV.projectId = id;
  CV.projectName = p.name;
  cvApplySettings(p.settings);
  cvAddLog('Opened project: ' + p.name);
  let stored = null;
  try { stored = await cvdb.get(id); } catch (e) {}
  if (stored && stored.audioBlob){
    try {
      const buf = await decodeBlob(stored.audioBlob, cvCtx());
      CV.original = buf;
      CV.current = makeBuffer(cvChannelsOf(buf), buf.sampleRate);
      CV.markers = (stored.meta && stored.meta.markers) || [];
      CV.splitPoints = (stored.meta && stored.meta.splitPoints) || [];
      CV.stats = (stored.meta && stored.meta.stats) || { cuts: 0, silenceRemoved: 0, breathsRemoved: 0, noiseReductions: 0 };
      CV.regions = []; CV.undo = []; CV.redo = []; CV.selection = null; CV.playhead = 0;
      cvCachePeaks(); cvFit(false);
      const em = $('#emptyState'); if (em) em.hidden = true;
      if (stored.meta && stored.meta.sourceName){
        const si = $('#statusInfo'); if (si) si.textContent = stored.meta.sourceName;
      }
      cvUpdateMeta(); cvRenderAll(); cvAddLog('Restored audio from project');
    } catch (e) {
      cvAddLog('Could not restore project audio: ' + e.message);
    }
  } else if (p.sourceName && !CV.current){
    const si = $('#statusInfo'); if (si) si.textContent = p.sourceName;
  }
}
function decodeBlob(blob, actx){
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = e => actx.decodeAudioData(e.target.result.slice(0), resolve, reject);
    fr.onerror = reject;
    fr.readAsArrayBuffer(blob);
  });
}

/* ---- status helpers -------------------------------------------------------- */

function cvSetStatus(text, kind){
  const el = $('#tbStatus');
  if (el){
    el.textContent = text;
    el.className = 'tb-status' + (kind ? ' ' + kind : '');
  }
  const sb = $('#statusRight');
  if (sb && kind === 'busy') sb.textContent = text;
}

/* ---- render-all ------------------------------------------------------------ */

function cvRenderAll(){
  cvRenderRegions(); cvRenderMarkers(); cvRenderHistory(); cvRenderStats(); cvRenderInspector();
  cvUpdateUndoButtons();
}

/* ---- tool / control label sync --------------------------------------------- */

function cvSyncControlLabels(){
  const bind = (slider, labelId, fmtFn) => {
    const el = $(slider), lab = $(labelId);
    if (!el || !lab) return;
    el.addEventListener('input', () => { lab.textContent = fmtFn(el.value); });
    lab.textContent = fmtFn(el.value);
  };
  bind('#silenceThreshold', '#silenceThresholdVal', v => v + ' dB');
  bind('#padding', '#paddingVal', v => v + ' ms');
  bind('#breathSensitivity', '#breathSensitivityVal', v => v);
  bind('#noiseAmount', '#noiseAmountVal', v => v + '%');
  bind('#noiseAttack', '#noiseAttackVal', v => v + ' ms');
  bind('#noiseRelease', '#noiseReleaseVal', v => v + ' ms');
  bind('#eqLow', '#eqLowVal', v => v + ' dB');
  bind('#eqMid', '#eqMidVal', v => v + ' dB');
  bind('#eqHigh', '#eqHighVal', v => v + ' dB');
  bind('#warmth', '#warmthVal', v => v + ' dB');
  bind('#presence', '#presenceVal', v => v + ' dB');
  bind('#brightness', '#brightnessVal', v => v + ' dB');
  bind('#compThreshold', '#compThresholdVal', v => v + ' dB');
  bind('#compRatio', '#compRatioVal', v => v + ' : 1');
  bind('#limiterCeiling', '#limiterCeilingVal', v => v + ' dB');
  bind('#gain', '#gainVal', v => v + ' dB');
  const ms = $('#minSilence'); const msv = $('#minSilenceVal');
  if (ms && msv){ const sync = () => msv.textContent = ms.value + ' ms'; ms.addEventListener('change', sync); sync(); }
}

/* ---- menus / modals -------------------------------------------------------- */

/* ---- wiring helpers ------------------------------------------------------ */

// Null-safe event binding: a missing element must never kill the whole wire-up.
function cvOn(sel, ev, fn){ const el = $(sel); if (el) el.addEventListener(ev, fn); return el; }

function cvWireMenus(){
  $$('.studio-menu').forEach(m => {
    const trig = m.querySelector('.menu-trigger');
    trig.addEventListener('click', e => {
      e.stopPropagation();
      const open = m.classList.contains('open');
      cvCloseMenus();
      if (!open){ m.classList.add('open'); trig.setAttribute('aria-expanded', 'true'); }
    });
    m.querySelectorAll('[data-act]').forEach(item => {
      item.addEventListener('click', () => cvMenuAction(item.dataset.act));
    });
    m.querySelectorAll('.menu-check input').forEach(chk => {
      chk.addEventListener('change', cvDraw);
    });
  });
  document.addEventListener('click', () => cvCloseMenus());
  document.addEventListener('keydown', e => { if (e.key === 'Escape') cvCloseMenus(); });
}
function cvCloseMenus(){
  $$('.studio-menu.open').forEach(m => {
    m.classList.remove('open');
    const t = m.querySelector('.menu-trigger'); if (t) t.setAttribute('aria-expanded', 'false');
  });
}
function cvMenuAction(act){
  cvCloseMenus();
  switch (act){
    case 'open': $('#audioFile').click(); break;
    case 'saveProject': cvSaveProject(); break;
    case 'export': cvExport(); break;
    case 'home': location.href = 'index.html'; break;
    case 'undo': cvUndo(); break;
    case 'redo': cvRedo(); break;
    case 'delete': cvDeleteSelection(); break;
    case 'split': cvSplit(); break;
    case 'trimStart': cvTrimStart(); break;
    case 'trimEnd': cvTrimEnd(); break;
    case 'selectAll': cvSelectAll(); break;
    case 'clearSelection': cvClearSelection(); break;
    case 'fit': cvFit(true); break;
    case 'zoomIn': cvZoomIn(); break;
    case 'zoomOut': cvZoomOut(); break;
    case 'analyze': cvAnalyze(); break;
    case 'applyDetected': cvApplyDetected(); break;
    case 'removeSilence': cvRemoveSilence(); break;
    case 'removeBreaths': cvRemoveBreaths(); break;
    case 'reduceNoise': cvReduceNoise(); break;
    case 'applyMaster': cvMaster(); break;
    case 'play': cvPlay(); break;
    case 'stop': cvStop(); break;
    case 'loop': cvToggleLoop(); break;
    case 'goStart': CV.playhead = 0; cvSeek(0, true); cvDraw(); break;
    case 'goEnd': if (CV.current){ CV.playhead = CV.current.duration; cvSeek(CV.playhead, true); cvDraw(); } break;
    case 'shortcuts': openModal('#shortcutsModal'); break;
    case 'about': openModal('#aboutModal'); break;
  }
}
function openModal(sel){ const m = $(sel); if (m) m.classList.add('visible'); }
function closeModal(sel){ const m = $(sel); if (m) m.classList.remove('visible'); }

/* ---- canvas interaction ---------------------------------------------------- */

function cvHitTest(e){
  // Returns 'marker'|'region'|null plus id, or null for normal selection drag.
  if (!CV.current) return null;
  const rect = $('#waveform').getBoundingClientRect();
  const px = e.clientX - rect.left, py = e.clientY - rect.top;
  const t = cvTimeFromEvent(e);
  // Markers live in the top 20px strip.
  if (py < 20){
    for (const mk of CV.markers){
      const mx = cvPixelFromTime(mk.time);
      if (Math.abs(mx - px) < 8){ return { kind: 'marker', id: mk.id }; }
    }
  }
  // Regions are selectable anywhere.
  for (let i = CV.regions.length - 1; i >= 0; i--){
    const r = CV.regions[i];
    if (t >= r.start && t <= r.end) return { kind: 'region', id: r.id };
  }
  return null;
}

function cvWireCanvas(){
  const canvas = $('#waveform');
  if (!canvas) return;

  canvas.addEventListener('mousedown', e => {
    if (!CV.current) return;
    const t = cvTimeFromEvent(e);
    const hit = cvHitTest(e);
    if (hit){
      CV.selectedMarker = hit.kind === 'marker' ? hit.id : null;
      CV.selectedRegion = hit.kind === 'region' ? hit.id : null;
      if (hit.kind === 'marker'){ const m = CV.markers.find(x => x.id === hit.id); if (m) CV.playhead = m.time; }
      if (hit.kind === 'region'){ const r = CV.regions.find(x => x.id === hit.id); if (r) CV.playhead = r.start; }
      cvDraw(); cvRenderInspector();
      return;
    }
    CV.selectedMarker = null; CV.selectedRegion = null;

    if (CV.tool !== 'select'){
      // Split / marker tools act at click position.
      CV.playhead = t;
      if (CV.tool === 'split') cvSplit();
      else if (CV.tool === 'marker') cvMarker();
      cvDraw(); cvRenderInspector();
      return;
    }

    // Selection edge resize handles?
    if (CV.selection){
      const sl = cvPixelFromTime(CV.selection.start), sr = cvPixelFromTime(CV.selection.end);
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      if (Math.abs(px - sl) < 6 && CV.selection.end - CV.selection.start > 0.001){ CV.dragging = true; CV.dragMode = 'edgeL'; return; }
      if (Math.abs(px - sr) < 6){ CV.dragging = true; CV.dragMode = 'edgeR'; return; }
    }
    CV.dragging = true;
    CV.dragMode = 'sel';
    CV.selection = { start: t, end: t };
    cvDraw(); cvRenderInspector();
  });

  canvas.addEventListener('mousemove', e => {
    if (!CV.current) return;
    if (CV.dragging){
      const t = cvTimeFromEvent(e);
      if (CV.dragMode === 'sel'){
        CV.selection.end = t;
      } else if (CV.dragMode === 'edgeL'){
        CV.selection.start = Math.min(t, CV.selection.end - 0.001);
      } else if (CV.dragMode === 'edgeR'){
        CV.selection.end = Math.max(t, CV.selection.start + 0.001);
      }
      // Autoscroll near edges
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      if (px < 24){ $('#scrollBox').scrollLeft -= 24; }
      else if (px > rect.width - 24){ $('#scrollBox').scrollLeft += 24; }
      cvDraw(); cvRenderInspector();
      return;
    }
    // Cursor feedback for handles / markers / regions
    let cursor = 'crosshair';
    if (CV.selection){
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const sl = cvPixelFromTime(CV.selection.start), sr = cvPixelFromTime(CV.selection.end);
      if (Math.abs(px - sl) < 6 || Math.abs(px - sr) < 6) cursor = 'ew-resize';
    }
    if (cursor === 'crosshair' && cvHitTest(e)) cursor = 'pointer';
    canvas.style.cursor = cursor;
  });

  window.addEventListener('mouseup', () => {
    if (CV.dragging){
      CV.dragging = false;
      CV.dragMode = null;
      if (CV.selection && Math.abs(CV.selection.end - CV.selection.start) < 0.002){
        cvSeek(CV.selection.start, true);
        CV.selection = null;
      }
      cvDraw(); cvRenderInspector();
    }
  });

  canvas.addEventListener('dblclick', e => {
    if (!CV.current) return;
    const t = cvTimeFromEvent(e);
    CV.playhead = t;
    cvPlay();
  });

  // Touch: select drag / tap-to-seek
  canvas.addEventListener('touchstart', e => {
    if (!CV.current) return;
    const touch = e.changedTouches[0];
    const t = cvTimeFromEvent(touch);
    const hit = cvHitTest(touch);
    if (hit){
      CV.selectedMarker = hit.kind === 'marker' ? hit.id : null;
      CV.selectedRegion = hit.kind === 'region' ? hit.id : null;
      cvDraw(); cvRenderInspector();
      return;
    }
    if (CV.tool !== 'select'){ CV.playhead = t; if (CV.tool === 'split') cvSplit(); else if (CV.tool === 'marker') cvMarker(); cvDraw(); return; }
    CV.dragging = true;
    CV.dragMode = 'sel';
    CV.selection = { start: t, end: t };
    cvDraw();
  }, { passive: true });
  canvas.addEventListener('touchmove', e => {
    if (!CV.dragging) return;
    CV.selection.end = cvTimeFromEvent(e.changedTouches[0]);
    cvDraw();
  }, { passive: true });
  canvas.addEventListener('touchend', () => {
    if (CV.dragging){
      CV.dragging = false; CV.dragMode = null;
      if (CV.selection && Math.abs(CV.selection.end - CV.selection.start) < 0.002){
        cvSeek(CV.selection.start, true);
        CV.selection = null;
      }
      cvDraw(); cvRenderInspector();
    }
  }, { passive: true });
}

/* ---- panels wiring --------------------------------------------------------- */

function cvWirePanels(){
  $$('.st-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.st-tab').forEach(t => { t.classList.remove('active'); t.setAttribute('aria-selected', 'false'); });
      $$('.st-pane').forEach(p => p.classList.remove('active'));
      tab.classList.add('active'); tab.setAttribute('aria-selected', 'true');
      const pane = $('.st-pane[data-pane="' + tab.dataset.pane + '"]'); if (pane) pane.classList.add('active');
    });
  });
  $$('.tools-head').forEach(head => {
    head.addEventListener('click', () => {
      head.classList.toggle('open');
      const body = $('.tools-body[data-toolsection="' + head.dataset.toolsection + '"]');
      if (body) body.classList.toggle('open');
    });
  });
}

/* ---- wiring ---------------------------------------------------------------- */

function cvWire(){
  document.addEventListener('DOMContentLoaded', () => {
    const f = $('#audioFile');
    f.addEventListener('change', e => { if (e.target.files[0]) cvLoad(e.target.files[0]); });

    // Open triggers (toolbar, empty state, menu)
    ['#tbOpen', '#openAudioBtn', '#tbOpen'].forEach(s => { const el = $(s); if (el) el.addEventListener('click', () => f.click()); });

    // Toolbar actions
    const actMap = {
      '#tbSave': 'saveProject', '#tbUndo': 'undo', '#tbRedo': 'redo',
      '#tbDelete': 'delete', '#tbSplit': 'split', '#tbZoomOut': 'zoomOut',
      '#tbZoomIn': 'zoomIn', '#tbFit': 'fit', '#tbPlay': 'play',
      '#tbStop': 'stop', '#tbLoop': 'loop', '#tbExport': 'export'
    };
    Object.entries(actMap).forEach(([sel, act]) => {
      const el = $(sel); if (el) el.addEventListener('click', () => cvMenuAction(act));
    });

    // Transport
    cvOn('#trPlay', 'click', cvPlay);
    cvOn('#trStop', 'click', cvStop);
    cvOn('#trLoop', 'click', cvToggleLoop);
    cvOn('#seekBar', 'input', e => {
      if (!CV.current) return;
      const t = (e.target.value / 1000) * CV.current.duration;
      CV.playhead = t;
      cvSeek(t, true);
      cvDraw();
    });
    cvOn('#zoom', 'input', e => {
      const factor = (+e.target.value) / 100;
      const center = scrollSec() + visibleDur() / 2;
      cvSetZoom(factor, center);
    });

    // Tools panel buttons
    cvOn('#toolSelect', 'click', () => cvSetTool('select'));
    cvOn('#toolSplit', 'click', () => cvSetTool('split'));
    cvOn('#toolMarker', 'click', () => cvSetTool('marker'));
    cvOn('#silenceDetect', 'click', cvAnalyze);
    cvOn('#silenceRun', 'click', cvRemoveSilence);
    cvOn('#breathDetect', 'click', cvAnalyze);
    cvOn('#breathRun', 'click', cvRemoveBreaths);
    cvOn('#noiseLearn', 'click', cvLearnNoiseProfile);
    cvOn('#noiseRun', 'click', cvReduceNoise);
    cvOn('#processRun', 'click', cvMaster);
    cvOn('#trimStartBtn', 'click', cvTrimStart);
    cvOn('#trimEndBtn', 'click', cvTrimEnd);
    cvOn('#regionFromSelection', 'click', cvCreateRegionFromSelection);

    // Compressor/limiter subs
    cvOn('#compressorOn', 'change', () => $('#compressorSub').classList.toggle('open', $('#compressorOn').checked));
    cvOn('#limiterOn', 'change', () => $('#limiterSub').classList.toggle('open', $('#limiterOn').checked));

    // Detection panel
    cvOn('#analyzeBtn', 'click', cvAnalyze);
    cvOn('#applyDetectedBtn', 'click', cvApplyDetected);
    cvOn('#clearRegionsBtn', 'click', cvClearRegions);

    // Inspector selection change tracking
    window.addEventListener('mouseup', () => { if (CV.selectedRegion && !CV.regions.find(r => r.id === CV.selectedRegion)) CV.selectedRegion = null; });

    // Export modal
    cvOn('#exportWatchAd', 'click', async () => {
      await CleanVoiceAuth.watchAd();
      closeExportModal();
      doExport();
      await CleanVoiceAuth.incrementUsage();
      cvUpdateUsage();
    });
    cvOn('#exportCancel', 'click', closeExportModal);
    cvOn('#exportModalClose', 'click', closeExportModal);
    cvOn('#exportModal', 'click', e => { if (e.target === $('#exportModal')) closeExportModal(); });

    // Modals
    cvOn('#shortcutsClose', 'click', () => closeModal('#shortcutsModal'));
    cvOn('#shortcutsModal', 'click', e => { if (e.target === $('#shortcutsModal')) closeModal('#shortcutsModal'); });
    cvOn('#aboutClose', 'click', () => closeModal('#aboutModal'));
    cvOn('#aboutModal', 'click', e => { if (e.target === $('#aboutModal')) closeModal('#aboutModal'); });

    // Scroll + resize
    const sbx = $('#scrollBox');
    sbx.addEventListener('scroll', () => {
      CV.scrollLeft = sbx.scrollLeft;
      if (Math.abs(CV.scrollLeft - CV.lastScroll) > 2){
        CV.lastScroll = CV.scrollLeft;
        if (!CV.raf) CV.raf = requestAnimationFrame(() => { CV.raf = 0; cvDraw(); });
      }
    });
    window.addEventListener('resize', () => {
      const sp = $('#scrollSpacer'); if (sp) sp.style.width = totalWidth() + 'px';
      cvDraw();
    });

    // Mouse wheel: horizontal scroll / ctrl = zoom
    sbx.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey){
        const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
        const center = scrollSec() + visibleDur() / 2;
        cvSetZoom((CV.zoom / 100) * factor, center);
      } else {
        sbx.scrollLeft += e.deltaY + e.deltaX;
      }
    }, { passive: false });

    // Drag to pan with middle mouse? Skip — scrollbar + wheel is enough.

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'){
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z'){ e.preventDefault(); if (e.shiftKey) cvRedo(); else cvUndo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'y'){ e.preventDefault(); cvRedo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 's'){ e.preventDefault(); cvSaveProject(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'o'){ e.preventDefault(); f.click(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'e'){ e.preventDefault(); cvExport(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'a'){ e.preventDefault(); cvSelectAll(); return; }
      if (e.code === 'Space'){ e.preventDefault(); cvPlay(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace'){ e.preventDefault(); cvDeleteSelection(); return; }
      if (e.key === 'Escape'){ if (CV.selection) cvClearSelection(); else cvCloseMenus(); return; }
      if (e.key === 'Home'){ e.preventDefault(); cvMenuAction('goStart'); return; }
      if (e.key === 'End'){ e.preventDefault(); cvMenuAction('goEnd'); return; }
      if (e.key === 'v' || e.key === 'V'){ cvSetTool('select'); return; }
      if (e.key === 'x' || e.key === 'X'){ e.preventDefault(); cvSetTool('select'); return; }
      if (e.key === 's' || e.key === 'S'){ e.preventDefault(); cvSplit(); return; }
      if (e.key === 'm' || e.key === 'M'){ e.preventDefault(); cvMarker(); return; }
      if (e.key === 'f' || e.key === 'F'){ e.preventDefault(); cvFit(true); return; }
      if (e.key === '+' || e.key === '='){ e.preventDefault(); cvZoomIn(); return; }
      if (e.key === '-' || e.key === '_'){ e.preventDefault(); cvZoomOut(); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight'){
        e.preventDefault();
        const step = CV.current ? visibleDur() / 60 : 0;
        CV.playhead = Math.max(0, Math.min(CV.current.duration, CV.playhead + (e.key === 'ArrowRight' ? step : -step)));
        cvSeek(CV.playhead, false);
        return;
      }
    });

    // Before unload guard
    window.addEventListener('beforeunload', e => {
      if (CV.dirty && CV.current && CV.projectId){
        e.preventDefault();
        e.returnValue = '';
      }
    });

    cvSyncControlLabels();
    cvWireMenus();
    cvWireCanvas();
    cvWirePanels();
    cvFit(false);
    cvDraw();
    cvUpdateUsage();
    cvRenderAll();
    cvAddLog('Clean Voice Studio ready');

    const pid = cvProjectFromUrl();
    if (pid) cvOpenProject(pid);
  });
}

function cvSetTool(tool){
  CV.tool = tool;
  $$('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  const hint = $('#paneHint');
  if (hint) hint.textContent = tool === 'select' ? 'Select: drag to choose a range' : tool === 'split' ? 'Split: click to split at that time' : 'Marker: click to place a marker';
  cvRenderInspector();
}

cvWire();
