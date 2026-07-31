/* Clean Voice Studio — Professional Audio Editor
   Requires dsp.js + editor-engine.js (loaded before this file). */
const CV = {
  ctx: null, original: null, current: null, regions: [], undo: [], redo: [],
  selection: null, splitPoints: [], markers: [], source: null, started: 0,
  playing: false, playhead: 0, zoom: 1, logEntries: [], isProcessing: false,
  peaks: null, tool: 'select', dragging: false, dragStartX: 0,
  projectId: null, projectName: null
};

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

function cvCtx(){ return getSharedAudioContext(); }
function fmt(s){ return formatTime(s); }

function cvClone(buf){
  const o = cvCtx().createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
  for (let i = 0; i < buf.numberOfChannels; i++) o.copyToChannel(buf.getChannelData(i), i);
  return o;
}

function cvChannels(){
  const out = [];
  for (let i = 0; i < CV.current.numberOfChannels; i++) out.push(CV.current.getChannelData(i).slice());
  return out;
}

/* ---- loading --------------------------------------------------------------- */

async function cvLoad(file){
  let buf;
  try { buf = await decodeFile(file, cvCtx()); }
  catch (e) { cvAddLog('Could not decode: ' + file.name); return; }
  CV.original = buf;
  CV.current = cvClone(buf);
  CV.regions = []; CV.undo = []; CV.redo = []; CV.selection = null;
  CV.splitPoints = []; CV.markers = []; CV.playhead = 0; CV.playing = false;
  const fn = $('#editorName'); if (fn) fn.textContent = file.name;
  const em = $('.cv-empty'); if (em) em.hidden = true;
  cvCachePeaks();
  cvDraw(); cvUpdateMeta(); cvAddLog('Loaded: ' + file.name);
}

/* ---- peaks (bounded memory, computed once per buffer) ---------------------- */

function cvCachePeaks(){
  const b = CV.current; if (!b) { CV.peaks = null; return; }
  const len = b.length;
  const bucket = Math.max(256, Math.floor(len / 40000)); // ~40k buckets max
  const nb = Math.ceil(len / bucket);
  const mn = new Float32Array(nb), mx = new Float32Array(nb);
  const d0 = b.getChannelData(0);
  for (let i = 0; i < nb; i++){
    const s = i * bucket, e = Math.min(s + bucket, len);
    let lo = 1e9, hi = -1e9;
    for (let j = s; j < e; j++){ const v = d0[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
    mn[i] = lo; mx[i] = hi;
  }
  CV.peaks = { mn, mx, count: nb };
}

/* ---- undo / redo ----------------------------------------------------------- */

function cvPush(){ CV.undo.push(cvClone(CV.current)); if (CV.undo.length > 30) CV.undo.shift(); CV.redo = []; cvUpdateUndoButtons(); }
function cvUpdateUndoButtons(){
  const ub = $('#undo'), rb = $('#redo');
  if (ub) ub.disabled = !CV.undo.length;
  if (rb) rb.disabled = !CV.redo.length;
}
function cvApply(changes, label){
  cvPush();
  CV.current = changes();
  cvCachePeaks();
  cvDraw(); cvUpdateMeta(); cvAddLog(label || 'Applied');
  cvUpdateUndoButtons();
}
function cvUndo(){
  if (!CV.undo.length) return;
  CV.redo.push(cvClone(CV.current));
  CV.current = CV.undo.pop();
  CV.selection = null;
  cvCachePeaks(); cvDraw(); cvUpdateMeta(); cvAddLog('Undo'); cvUpdateUndoButtons();
}
function cvRedo(){
  if (!CV.redo.length) return;
  CV.undo.push(cvClone(CV.current));
  CV.current = CV.redo.pop();
  CV.selection = null;
  cvCachePeaks(); cvDraw(); cvUpdateMeta(); cvAddLog('Redo'); cvUpdateUndoButtons();
}

/* ---- processing (real DSP from dsp.js) ------------------------------------- */

function cvSilence(){
  if (!CV.current || CV.isProcessing) return;
  CV.isProcessing = true;
  const db = +($('#silenceThreshold') ? $('#silenceThreshold').value : -45);
  const min = +($('#minSilence') ? $('#minSilence').value : 200);
  const pad = +($('#padding') ? $('#padding').value : 70);
  const mono = computeMonoPeaks(CV.current);
  const r = detectSilence(mono, CV.current.sampleRate, db, min, pad, true);
  CV.regions = r.map(x => ({ start: x.start, end: x.end, type: 'silence' }));
  cvApply(() => {
    const out = buildEditedBuffer(cvChannels(), CV.current.sampleRate, r);
    cvAddLog('Removed ' + r.length + ' silence regions');
    return makeBuffer(out, CV.current.sampleRate);
  }, 'Silence removal');
  CV.regions = [];
  cvDraw();
  cvAnimateWaveform('removed');
  CV.isProcessing = false;
}

function cvBreath(){
  if (!CV.current || CV.isProcessing) return;
  CV.isProcessing = true;
  const sens = +($('#breathSensitivity') ? $('#breathSensitivity').value : 70);
  const mono = computeMonoPeaks(CV.current);
  const r = detectBreaths(mono, CV.current.sampleRate, breathOptionsFor(mono, CV.current.sampleRate, STRENGTHS.normal, sens));
  CV.regions = r.map(x => ({ start: x.start, end: x.end, type: 'breath' }));
  cvApply(() => {
    const out = buildEditedBuffer(cvChannels(), CV.current.sampleRate, r);
    cvAddLog('Removed ' + r.length + ' breath regions');
    return makeBuffer(out, CV.current.sampleRate);
  }, 'Breath removal');
  CV.regions = [];
  cvDraw();
  cvAnimateWaveform('breath');
  CV.isProcessing = false;
}

function cvNoise(){
  if (!CV.current || CV.isProcessing) return;
  CV.isProcessing = true;
  const floor = +($('#noiseFloor') ? $('#noiseFloor').value : -50);
  const amount = +($('#noiseAmount') ? $('#noiseAmount').value : 70);
  cvApply(() => {
    const c = cvChannels();
    gentleNoiseGate(c, CV.current.sampleRate, floor, amount);
    cvAddLog('Noise gate applied');
    return makeBuffer(c, CV.current.sampleRate);
  }, 'Noise reduction');
  cvAnimateWaveform('noise');
  CV.isProcessing = false;
}

function cvProcess(){
  if (!CV.current || CV.isProcessing) return;
  CV.isProcessing = true;
  cvApply(() => {
    const c = cvChannels();
    if ($('#normalize') && $('#normalize').checked) normalizePeak(c, 0.95);
    if ($('#enhanceVoice') && $('#enhanceVoice').checked) voiceEnhance(c, CV.current.sampleRate);
    const gain = +($('#gain') ? $('#gain').value : 0);
    const fi = +($('#fadeIn') ? $('#fadeIn').value : 0);
    const fo = +($('#fadeOut') ? $('#fadeOut').value : 0);
    applyVolumeAndFades(c, CV.current.sampleRate, gain, fi, fo);
    cvAddLog('Mastering: gain ' + gain + ' dB');
    return makeBuffer(c, CV.current.sampleRate);
  }, 'Mastering applied');
  CV.isProcessing = false;
}

/* ---- editing tools --------------------------------------------------------- */

function cvTimeFromEvent(e){
  const c = $('#waveform');
  if (!c || !CV.current) return 0;
  const rect = c.getBoundingClientRect();
  const frac = (e.clientX - rect.left) / Math.max(1, rect.width);
  return Math.max(0, Math.min(CV.current.duration, frac * CV.current.duration));
}

function cvSeek(t){
  if (!CV.current) return;
  CV.playhead = Math.max(0, Math.min(CV.current.duration, t));
  if (CV.playing){
    try { CV.source.stop(); } catch (e) {}
    const src = cvCtx().createBufferSource();
    src.buffer = CV.current;
    src.connect(cvCtx().destination);
    CV.source = src;
    CV.started = cvCtx().currentTime - CV.playhead;
    src.onended = () => { CV.playing = false; cvPlayIcon(false); cvDraw(); };
    src.start(0, CV.playhead);
  }
  cvDraw();
  const td = $('#timeDisplay'); if (td) td.textContent = fmt(CV.playhead);
}

function cvCut(){
  if (!CV.current) return;
  let sel = CV.selection;
  if (!sel || sel.end - sel.start < 0.001){
    // No selection: cut the clip (between split points) at the playhead.
    const t = CV.playhead;
    const pts = [0].concat(CV.splitPoints, [CV.current.duration]).sort((a, b) => a - b);
    const idx = pts.findIndex(p => p > t + 1e-4);
    const a = idx > 0 ? pts[idx - 1] : 0;
    const b = idx >= 0 ? pts[idx] : CV.current.duration;
    if (b - a > 0.002) sel = { start: a, end: b };
  }
  if (!sel){ cvAddLog('Select a range first'); return; }
  const s = Math.max(0, sel.start), e = Math.min(CV.current.duration, sel.end);
  if (e - s < 0.001){ cvAddLog('Selection is empty'); return; }
  CV.regions = [{ start: s, end: e, type: 'cut' }];
  cvApply(() => {
    const out = buildEditedBuffer(cvChannels(), CV.current.sampleRate, [{ start: s, end: e }]);
    cvAddLog('Cut ' + fmt(e - s) + ' (was ' + fmt(CV.current.duration) + ')');
    return makeBuffer(out, CV.current.sampleRate);
  }, 'Cut');
  CV.regions = [];
  CV.selection = null;
  cvDraw();
}

function cvSplit(){
  if (!CV.current) return;
  const t = CV.playhead;
  if (CV.splitPoints.some(p => Math.abs(p - t) < 0.002)) return;
  CV.splitPoints.push(t);
  CV.splitPoints.sort((a, b) => a - b);
  cvDraw(); cvAddLog('Split at ' + fmt(t));
}

function cvMarker(){
  if (!CV.current) return;
  const t = CV.playhead;
  CV.markers.push({ time: t, id: Date.now() });
  CV.markers.sort((a, b) => a.time - b.time);
  cvDraw(); cvAddLog('Marker at ' + fmt(t));
}

function cvSetTool(tool){
  CV.tool = tool;
  $$('.cv-tool').forEach(b => b.classList.toggle('active', b.id === 'tool-' + tool));
}

/* ---- playback -------------------------------------------------------------- */

function cvPlayIcon(playing){
  const pb = $('#play');
  if (!pb) return;
  pb.innerHTML = playing
    ? '<svg class="s-icon" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/></svg>'
    : '<svg class="s-icon" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/></svg>';
}

function cvPlay(){
  if (!CV.current) return;
  if (CV.playing){
    try { CV.source.stop(); } catch (e) {}
    CV.playing = false;
    cvPlayIcon(false);
    cvDraw();
    return;
  }
  const src = cvCtx().createBufferSource();
  src.buffer = CV.current;
  src.connect(cvCtx().destination);
  CV.source = src;
  CV.started = cvCtx().currentTime - CV.playhead;
  CV.playing = true;
  src.onended = () => {
    CV.playing = false;
    cvPlayIcon(false);
    cvDraw();
  };
  src.start(0, CV.playhead);
  cvPlayIcon(true);
  cvDraw();
}

/* ---- export (gated by auth + usage) ---------------------------------------- */

async function cvExport(){
  if (!CV.current) return;
  const user = await CleanVoiceAuth.getUser();
  if (!user){ showExportModal('login'); return; }
  const usage = await CleanVoiceAuth.getUsage();
  if (usage.plan === 'free' && usage.remaining <= 0){ showExportModal('limit'); return; }
  doExport();
  await CleanVoiceAuth.incrementUsage();
}

function doExport(){
  const chans = [];
  for (let i = 0; i < CV.current.numberOfChannels; i++) chans.push(CV.current.getChannelData(i));
  const blob = new Blob([encodeWav(chans, CV.current.sampleRate)], { type: 'audio/wav' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const name = ($('#editorName') && $('#editorName').textContent) || 'clean-voice';
  a.download = name.replace(/\.[^.]+$/, '') + '-cleaned.wav';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
  cvAddLog('Exported ' + a.download);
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

function closeExportModal(){
  const m = $('#exportModal'); if (m) m.classList.remove('visible');
}

/* ---- drawing --------------------------------------------------------------- */

function cvAnimateWaveform(type){
  const c = $('#waveform');
  if (!c) return;
  let flash = 'rgba(122,107,240,0.15)';
  if (type === 'removed') flash = 'rgba(230,66,66,0.15)';
  if (type === 'noise') flash = 'rgba(74,158,255,0.15)';
  if (type === 'breath') flash = 'rgba(230,160,95,0.15)';
  c.style.transition = 'background-color 0.15s ease';
  c.style.backgroundColor = flash;
  setTimeout(() => { c.style.backgroundColor = 'transparent'; }, 200);
}

function cvDraw(){
  const c = $('#waveform');
  if (!c || !CV.current) return;
  const rect = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
  let d = window.devicePixelRatio || 1;
  const MAX = 32767;
  if (w * d > MAX) d = MAX / w;
  if (h * d > MAX) d = Math.min(d, MAX / h);
  c.width = Math.round(w * d); c.height = Math.round(h * d);
  const x = c.getContext('2d');
  x.setTransform(d, 0, 0, d, 0, 0);
  x.clearRect(0, 0, w, h);

  const dur = CV.current.duration;
  // Grid
  x.strokeStyle = 'rgba(255,255,255,0.04)'; x.lineWidth = 1;
  for (let i = 1; i < 8; i++){ const y = h * i / 8; x.beginPath(); x.moveTo(0, y); x.lineTo(w, y); x.stroke(); }

  // Region overlays (red silence, orange breath, blue noise, green kept/enhanced)
  if (CV.regions.length){
    for (const r of CV.regions){
      const rx = (r.start / dur) * w, rw = Math.max(1, ((r.end - r.start) / dur) * w);
      if (rx + rw < 0 || rx > w) continue;
      const type = r.type || 'silence';
      let fill = 'rgba(230,66,66,0.12)', stroke = 'rgba(230,66,66,0.35)';
      if (type === 'breath'){ fill = 'rgba(230,160,95,0.14)'; stroke = 'rgba(230,160,95,0.4)'; }
      else if (type === 'noise'){ fill = 'rgba(74,158,255,0.12)'; stroke = 'rgba(74,158,255,0.35)'; }
      else if (type === 'cut'){ fill = 'rgba(230,66,66,0.18)'; stroke = 'rgba(230,66,66,0.5)'; }
      x.fillStyle = fill; x.fillRect(rx, 0, rw, h);
      x.strokeStyle = stroke; x.lineWidth = 1; x.setLineDash([3, 3]);
      x.strokeRect(rx, 2, rw, h - 4); x.setLineDash([]);
      x.fillStyle = stroke; x.font = '8px ui-monospace,monospace'; x.textBaseline = 'top';
      x.fillText(type.charAt(0).toUpperCase() + type.slice(1), rx + 4, 4);
    }
  }

  // Waveform from cached peaks (only the samples covered by visible pixels)
  if (CV.peaks){
    const { mn, mx, count } = CV.peaks;
    const bpp = Math.max(1, count / w / CV.zoom);
    x.strokeStyle = '#8b7cff'; x.lineWidth = 1.2; x.beginPath();
    for (let i = 0; i < w; i++){
      const b0 = Math.floor(i * bpp), b1 = Math.min(count, Math.ceil((i + 1) * bpp));
      let lo = 1e9, hi = -1e9;
      for (let k = b0; k < b1; k++){ if (mn[k] < lo) lo = mn[k]; if (mx[k] > hi) hi = mx[k]; }
      if (b0 >= b1){ lo = 0; hi = 0; }
      const yLo = h / 2 + lo * (h * 0.42), yHi = h / 2 + hi * (h * 0.42);
      x.moveTo(i, yLo); x.lineTo(i, yHi);
    }
    x.stroke();
  }

  // Selection
  if (CV.selection && CV.selection.end - CV.selection.start > 0.0005){
    const sx = (CV.selection.start / dur) * w, sw = Math.max(1, ((CV.selection.end - CV.selection.start) / dur) * w);
    x.fillStyle = 'rgba(77,226,173,0.12)'; x.fillRect(sx, 0, sw, h);
    x.strokeStyle = '#4de2ad'; x.lineWidth = 1; x.strokeRect(sx, 1, sw, h - 2);
  }

  // Split points (structural, dashed)
  x.strokeStyle = 'rgba(240,184,108,0.6)'; x.lineWidth = 1; x.setLineDash([2, 3]);
  for (const sp of CV.splitPoints){
    const sx = (sp / dur) * w;
    x.beginPath(); x.moveTo(sx, 0); x.lineTo(sx, h); x.stroke();
  }
  x.setLineDash([]);

  // Markers (diamonds)
  for (const mk of CV.markers){
    const sx = (mk.time / dur) * w;
    x.fillStyle = '#f0b86c';
    x.beginPath(); x.moveTo(sx, 4); x.lineTo(sx + 5, 9); x.lineTo(sx, 14); x.lineTo(sx - 5, 9); x.closePath(); x.fill();
  }

  // Playhead
  const t = CV.playing ? (cvCtx().currentTime - CV.started) : CV.playhead;
  const px = (t / dur) * w;
  x.strokeStyle = '#4de2ad'; x.lineWidth = 2;
  x.beginPath(); x.moveTo(px, 0); x.lineTo(px, h); x.stroke();
  x.fillStyle = '#4de2ad';
  x.beginPath(); x.moveTo(px - 5, 0); x.lineTo(px + 5, 0); x.lineTo(px, 8); x.closePath(); x.fill();

  const td = $('#timeDisplay'); if (td) td.textContent = fmt(t);

  if (CV.playing) requestAnimationFrame(cvDraw);
}

/* ---- meta / logs ----------------------------------------------------------- */

function cvUpdateMeta(){
  if (!CV.current) return;
  const d = $('#duration'); if (d) d.textContent = fmt(CV.current.duration);
  const s = $('#status');
  if (s) s.textContent = (CV.current.numberOfChannels === 1 ? 'Mono' : 'Stereo') + ' · ' + CV.current.sampleRate + ' Hz · ' + CV.undo.length + ' edits';
  const td = $('#timeDisplay'); if (td) td.textContent = fmt(CV.playhead);
}

function cvAddLog(msg){
  CV.logEntries.unshift({ time: Date.now(), msg });
  if (CV.logEntries.length > 100) CV.logEntries.pop();
  const render = () => CV.logEntries.slice(0, 50).map(e =>
    '<div class="log-entry"><span class="time">' + new Date(e.time).toLocaleTimeString() +
    '</span><span class="msg">' + esc(e.msg) + '</span></div>').join('');
  const el = $('#logList'); if (el) el.innerHTML = render();
  const el2 = $('#logEntries'); if (el2) el2.innerHTML = render();
}

/* ---- projects (local metadata, shared with projects.html) ------------------ */

function cvProjectList(){ return JSON.parse(localStorage.getItem('cv_projects') || '[]'); }
function cvSaveProjectList(v){ localStorage.setItem('cv_projects', JSON.stringify(v)); }

function cvReadSettings(){
  const val = id => { const el = $(id); return el ? el.value : null; };
  return {
    silenceThreshold: val('#silenceThreshold') || '-45',
    minSilence: val('#minSilence') || '200',
    padding: val('#padding') || '70',
    breathSensitivity: val('#breathSensitivity') || '70',
    noiseFloor: val('#noiseFloor') || '-50',
    noiseAmount: val('#noiseAmount') || '70',
    normalize: $('#normalize') ? $('#normalize').checked : true,
    enhanceVoice: $('#enhanceVoice') ? $('#enhanceVoice').checked : false,
    gain: val('#gain') || '0',
    fadeIn: val('#fadeIn') || '0',
    fadeOut: val('#fadeOut') || '0'
  };
}

function cvApplySettings(s){
  if (!s) return;
  const set = (id, v) => { const el = $(id); if (el && v != null) el.value = v; };
  set('#silenceThreshold', s.silenceThreshold);
  set('#minSilence', s.minSilence);
  set('#padding', s.padding);
  set('#breathSensitivity', s.breathSensitivity);
  set('#noiseFloor', s.noiseFloor);
  set('#noiseAmount', s.noiseAmount);
  const n = $('#normalize'); if (n && s.normalize != null) n.checked = !!s.normalize;
  const ev = $('#enhanceVoice'); if (ev && s.enhanceVoice != null) ev.checked = !!s.enhanceVoice;
  set('#gain', s.gain);
  set('#fadeIn', s.fadeIn);
  set('#fadeOut', s.fadeOut);
}

function cvProjectFromUrl(){
  try {
    return new URLSearchParams(location.search).get('project');
  } catch (e) { return null; }
}

function cvOpenProject(id){
  if (!id) return;
  const p = (cvProjectList().find(x => x.id === id)) || null;
  if (!p) return;
  CV.projectId = p.id;
  CV.projectName = p.name;
  const pill = $('#projectPill');
  if (pill){ pill.textContent = 'Project: ' + p.name; pill.hidden = false; }
  if (p.sourceName){
    const fn = $('#editorName');
    if (fn && CV.current === null && p.sourceName !== 'Untitled audio') fn.textContent = p.sourceName;
  }
  cvApplySettings(p.settings);
  cvAddLog('Opened project: ' + p.name);
}

function cvSaveProject(){
  const meta = {
    duration: CV.current ? CV.current.duration : 0,
    sourceName: ($('#editorName') && $('#editorName').textContent) || '',
    settings: cvReadSettings()
  };
  if (CV.projectId){
    const ps = cvProjectList();
    const i = ps.findIndex(x => x.id === CV.projectId);
    if (i < 0){ CV.projectId = null; cvSaveProject(); return; }
    ps[i] = Object.assign({}, ps[i], meta, { updated: Date.now() });
    cvSaveProjectList(ps);
    CV.projectName = ps[i].name;
    const pill = $('#projectPill');
    if (pill){ pill.textContent = 'Project: ' + ps[i].name; pill.hidden = false; }
    cvAddLog('Saved project: ' + ps[i].name);
    return;
  }
  const name = prompt('Save as project name', ($('#editorName') && $('#editorName').textContent) || 'My project');
  if (!name || !name.trim()) return;
  const ps = cvProjectList();
  const p = Object.assign({
    id: (crypto && crypto.randomUUID) ? crypto.randomUUID()
      : 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
    name: name.trim(),
    notes: '',
    createdAt: Date.now(),
    updated: Date.now()
  }, meta);
  ps.unshift(p);
  cvSaveProjectList(ps);
  CV.projectId = p.id;
  CV.projectName = p.name;
  const pill = $('#projectPill');
  if (pill){ pill.textContent = 'Project: ' + p.name; pill.hidden = false; }
  cvAddLog('Created project: ' + p.name);
}

/* ---- wiring ---------------------------------------------------------------- */

function cvWire(){
  document.addEventListener('DOMContentLoaded', () => {
    const f = $('#audioFile');
    if (f) f.addEventListener('change', e => { if (e.target.files[0]) cvLoad(e.target.files[0]); });
    const dz = $('#dropZone');
    if (dz){
      dz.addEventListener('click', e => { if (e.target === dz || e.target.tagName === 'CANVAS') f && f.click(); });
      dz.addEventListener('dragover', e => e.preventDefault());
      dz.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files[0]) cvLoad(e.dataTransfer.files[0]); });
    }

    // Tools
    $('#tool-select').addEventListener('click', () => cvSetTool('select'));
    $('#tool-cut').addEventListener('click', () => cvCut());
    $('#tool-split').addEventListener('click', () => cvSplit());
    $('#tool-marker').addEventListener('click', () => cvMarker());

    // Waveform interaction: drag to select, click to seek
    const canvas = $('#waveform');
    if (canvas){
      canvas.addEventListener('mousedown', e => {
        if (!CV.current) return;
        const t = cvTimeFromEvent(e);
        if (CV.tool === 'select'){
          CV.dragging = true;
          CV.selection = { start: t, end: t };
          cvDraw();
        } else {
          cvSeek(t);
        }
      });
      canvas.addEventListener('mousemove', e => {
        if (!CV.dragging) return;
        const t = cvTimeFromEvent(e);
        CV.selection.end = t;
        cvDraw();
      });
      window.addEventListener('mouseup', () => {
        if (CV.dragging){
          CV.dragging = false;
          if (CV.selection && Math.abs(CV.selection.end - CV.selection.start) < 0.002){
            cvSeek(CV.selection.start);
            CV.selection = null;
          }
          cvDraw();
        }
      });
      canvas.addEventListener('touchstart', e => {
        if (!CV.current) return;
        const t = cvTimeFromEvent(e.changedTouches[0]);
        if (CV.tool === 'select'){
          CV.dragging = true;
          CV.selection = { start: t, end: t };
          cvDraw();
        } else cvSeek(t);
      }, { passive: true });
      canvas.addEventListener('touchmove', e => {
        if (!CV.dragging) return;
        CV.selection.end = cvTimeFromEvent(e.changedTouches[0]);
        cvDraw();
      }, { passive: true });
      canvas.addEventListener('touchend', () => {
        if (CV.dragging){
          CV.dragging = false;
          if (CV.selection && Math.abs(CV.selection.end - CV.selection.start) < 0.002){
            cvSeek(CV.selection.start);
            CV.selection = null;
          }
          cvDraw();
        }
      });
    }

    // Buttons
    const sr = $('#silenceRun'); if (sr) sr.addEventListener('click', cvSilence);
    const br = $('#breathRun'); if (br) br.addEventListener('click', cvBreath);
    const nr = $('#noiseRun'); if (nr) nr.addEventListener('click', cvNoise);
    const pr = $('#processRun'); if (pr) pr.addEventListener('click', cvProcess);
    const ub = $('#undo'); if (ub) ub.addEventListener('click', cvUndo);
    const rb = $('#redo'); if (rb) rb.addEventListener('click', cvRedo);
    const pb = $('#play'); if (pb) pb.addEventListener('click', cvPlay);
    const eb = $('#export'); if (eb) eb.addEventListener('click', cvExport);
    const spj = $('#saveProject'); if (spj) spj.addEventListener('click', cvSaveProject);
    const zs = $('#zoom'); if (zs) zs.addEventListener('input', e => { CV.zoom = +e.target.value; cvDraw(); });

    // Export gate modal
    const wa = $('#exportWatchAd'); if (wa) wa.addEventListener('click', async () => {
      await CleanVoiceAuth.watchAd();
      closeExportModal();
      doExport();
      await CleanVoiceAuth.incrementUsage();
    });
    const ec = $('#exportClose'); if (ec) ec.addEventListener('click', closeExportModal);
    const em = $('#exportModal');
    if (em) em.addEventListener('click', e => { if (e.target === em) closeExportModal(); });

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
      const tag = e.target.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'z'){ e.preventDefault(); if (e.shiftKey) cvRedo(); else cvUndo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'o'){ e.preventDefault(); if (f) f.click(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'e'){ e.preventDefault(); cvExport(); return; }
      if (e.code === 'Space'){ e.preventDefault(); cvPlay(); return; }
      if (e.key === 'v' || e.key === 'V'){ cvSetTool('select'); return; }
      if (e.key === 'x' || e.key === 'X'){ e.preventDefault(); cvCut(); return; }
      if (e.key === 's' || e.key === 'S'){ e.preventDefault(); cvSplit(); return; }
      if (e.key === 'm' || e.key === 'M'){ e.preventDefault(); cvMarker(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace'){ e.preventDefault(); cvCut(); }
    });

    window.addEventListener('resize', cvDraw);
    cvAddLog('Clean Voice Studio ready');
    cvUpdateUndoButtons();
    cvDraw();
    const pid = cvProjectFromUrl();
    if (pid) cvOpenProject(pid);
  });
}

cvWire();
