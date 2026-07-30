/* Clean Voice Studio — Professional Audio Editor */
const CV = {
  ctx: null, original: null, current: null, regions: [], undo: [], redo: [],
  selection: null, source: null, started: 0, playing: false, zoom: 1, scrollX: 0,
  logEntries: [], isProcessing: false, exportCount: 0, isPro: false,
  effects: {
    silence: { threshold: -45, minSilence: 200, padding: 70 },
    noisegate: { threshold: -48, floor: -72, attack: 10, release: 100 },
    noise: { strength: 60 },
    debreath: { sensitivity: 70, aggression: 3 },
    voice: { enhance: true, eq: { low: 0, mid: 2, high: 1 } },
    dynamics: { threshold: -24, ratio: 4, knee: 3, makeup: 0 },
    pitch: { semitones: 0, cents: 0 },
    speed: { rate: 1.0 },
    gain: { db: 0 },
    fade: { in: 0, out: 0 }
  },
  toolCategories: {
    cleanup: { open: false, tools: ['silence', 'breath', 'noise', 'declick'] },
    voice: { open: false, tools: ['enhance', 'eq', 'normalize'] },
    dynamics: { open: false, tools: ['compressor', 'limiter', 'gate'] },
    tools: { open: false, tools: ['pitch', 'speed', 'gain', 'fade', 'trim', 'split'] },
    export: { open: false, tools: ['wav', 'mp3', 'flac'] }
  }
};
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

function cvCtx(){return CV.ctx||(CV.ctx=new (window.AudioContext||window.webkitAudioContext)())}
function cvClone(buf){const o=cvCtx().createBuffer(buf.numberOfChannels,buf.length,buf.sampleRate);for(let i=0;i<buf.numberOfChannels;i++)o.copyToChannel(buf.getChannelData(i),i);return o}
function fmt(s){if(!isFinite(s))return'0:00.000';const m=Math.floor(s/60);const sec=s-m*60;return m+':'+sec.toFixed(3).padStart(6,'0')}

async function cvLoad(file){
  CV.original=await decodeFile(file,cvCtx());
  CV.current=cvClone(CV.original);
  CV.regions=[];CV.undo=[];CV.redo=[];
  const fn=$('#editorName');if(fn)fn.textContent=file.name;
  const em=$('.cv-empty');if(em)em.hidden=true;
  cvDraw();cvUpdateMeta();cvAddLog('Loaded: '+file.name);
  // Enable buttons
  $$('.cv-btn[disabled]').forEach(b=>{if(b.id!=='silenceRun'&&b.id!=='noiseRun'&&b.id!=='processRun')b.disabled=false});
}
function cvPush(){CV.undo.push(cvClone(CV.current));if(CV.undo.length>30)CV.undo.shift();CV.redo=[];cvUpdateUndoButtons()}
function cvUpdateUndoButtons(){
  const ub=$('#undo'),rb=$('#redo');
  if(ub)ub.disabled=!CV.undo.length;
  if(rb)rb.disabled=!CV.redo.length;
}
function cvApply(changes,label){
  cvPush();CV.current=changes();cvDraw();cvUpdateMeta();cvAddLog(label||'Applied');
}
function cvSilence(){
  if(!CV.current||CV.isProcessing)return;
  CV.isProcessing=true;
  const db=+($('#silenceThreshold')?$('#silenceThreshold').value:-45);
  const min=+($('#minSilence')?$('#minSilence').value:200);
  const pad=+($('#padding')?$('#padding').value:70);
  const r=detectSilence(computeMonoPeaks(CV.current),CV.current.sampleRate,db,min,pad,true);
  CV.regions=r;
  cvApply(()=>{
    const out=buildEditedBuffer(CV.current,r);
    const b=cvCtx().createBuffer(out.length,out[0].length,CV.current.sampleRate);
    out.forEach((c,i)=>b.copyToChannel(c,i));
    cvAddLog('Removed '+r.length+' silence regions');
    return b;
  },'Silence removal');
  cvAnimateWaveform('removed');
  CV.isProcessing=false;
}
function cvNoise(){
  if(!CV.current||CV.isProcessing)return;
  CV.isProcessing=true;
  const floor=+($('#noiseFloor')?$('#noiseFloor').value:-50);
  cvApply(()=>{
    let c=Array.from({length:CV.current.numberOfChannels},(_,i)=>CV.current.getChannelData(i).slice());
    gentleNoiseGate(c,CV.current.sampleRate,floor);
    const b=cvCtx().createBuffer(c.length,c[0].length,CV.current.sampleRate);
    c.forEach((x,i)=>b.copyToChannel(x,i));
    cvAddLog('Noise gate applied');
    return b;
  },'Noise reduction');
  cvAnimateWaveform('noise');
  CV.isProcessing=false;
}
function cvProcess(){
  if(!CV.current||CV.isProcessing)return;
  CV.isProcessing=true;
  const gain=+($('#gain')?$('#gain').value:0);
  const fadeIn=+($('#fadeIn')?$('#fadeIn').value:0);
  const fadeOut=+($('#fadeOut')?$('#fadeOut').value:0);
  cvApply(()=>{
    let c=Array.from({length:CV.current.numberOfChannels},(_,i)=>CV.current.getChannelData(i).slice());
    if($('#normalize')&&$('#normalize').checked)normalizePeak(c,.95);
    applyVolumeAndFades(c,CV.current.sampleRate,gain,fadeIn,fadeOut);
    const b=cvCtx().createBuffer(c.length,c[0].length,CV.current.sampleRate);
    c.forEach((x,i)=>b.copyToChannel(x,i));
    cvAddLog('Mastering: '+gain+'dB');
    return b;
  },'Mastering applied');
  CV.isProcessing=false;
}
function cvUndo(){
  if(!CV.undo.length)return;
  CV.redo.push(cvClone(CV.current));
  CV.current=CV.undo.pop();
  cvDraw();cvUpdateMeta();cvAddLog('Undo');cvUpdateUndoButtons();
}
function cvRedo(){
  if(!CV.redo.length)return;
  CV.undo.push(cvClone(CV.current));
  CV.current=CV.redo.pop();
  cvDraw();cvUpdateMeta();cvAddLog('Redo');cvUpdateUndoButtons();
}
function cvPlay(){
  if(!CV.current)return;
  if(CV.playing){
    if(CV.source){try{CV.source.stop()}catch(e){}}
    CV.playing=false;
    const pb=$('#play');if(pb)pb.innerHTML='<svg class="s-icon" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/></svg>';
    return;
  }
  CV.source=cvCtx().createBufferSource();
  CV.source.buffer=CV.current;
  CV.source.connect(cvCtx().destination);
  CV.started=cvCtx().currentTime;
  CV.playing=true;
  CV.source.onended=()=>{
    CV.playing=false;
    const pb=$('#play');if(pb)pb.innerHTML='<svg class="s-icon" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/></svg>';
    cvDraw();
  };
  CV.source.start();
  const pb=$('#play');if(pb)pb.innerHTML='<svg class="s-icon" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/></svg>';
  cvDraw();
}
function cvExport(){
  if(!CV.current)return;
  // Check usage limit
  const usage=JSON.parse(localStorage.getItem('cv_usage')||'{"used":0,"limit":6,"plan":"free"}');
  if(usage.plan!=='pro'&&usage.plan!=='studio'&&usage.used>=6){
    const pm=$('#premiumModal');
    if(pm)pm.style.display='flex';
    return;
  }
  const blob=encodeWav(Array.from({length:CV.current.numberOfChannels},(_,i)=>CV.current.getChannelData(i)),CV.current.sampleRate);
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=(($('#editorName').textContent||'clean-voice').replace(/\.[^.]+$/,'')+'-clean.wav');
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),500);
  usage.used++;
  localStorage.setItem('cv_usage',JSON.stringify(usage));
  cvAddLog('Exported: '+a.download);
}
function cvAnimateWaveform(type){
  const c=$('#waveformCanvas')||$('#waveform');
  if(!c)return;
  let flashColor='rgba(122,107,240,0.15)';
  if(type==='removed')flashColor='rgba(230,66,66,0.15)';
  if(type==='noise')flashColor='rgba(74,158,255,0.15)';
  c.style.transition='background-color 0.15s ease';
  c.style.backgroundColor=flashColor;
  setTimeout(()=>{c.style.backgroundColor='transparent';},200);
}
function cvDraw(){
  const c=$('#waveform');
  if(!c||!CV.current)return;
  const rect=c.getBoundingClientRect(),d=devicePixelRatio||1,w=Math.max(1,rect.width),h=Math.max(1,rect.height);
  c.width=w*d;c.height=h*d;
  const x=c.getContext('2d');x.scale(d,d);x.clearRect(0,0,w,h);
  // Background grid
  x.strokeStyle='rgba(255,255,255,0.03)';x.lineWidth=1;
  for(let i=0;i<8;i++){let y=h*i/8;x.beginPath();x.moveTo(0,y);x.lineTo(w,y);x.stroke()}
  const data=computeMonoPeaks(CV.current),step=Math.max(1,Math.floor(data.length/w/CV.zoom));
  const dur=CV.current.duration;
  // Draw region overlays
  if(CV.regions.length>0){
    for(const r of CV.regions){
      const rx=(r.start/dur)*w,rw=Math.max(1,((r.end-r.start)/dur)*w);
      if(rx+rw<0||rx>w)continue;
      // Color by type
      let fill='rgba(230,66,66,0.12)',stroke='rgba(230,66,66,0.3)';
      const type=r.type||'silence';
      if(type==='breath'){fill='rgba(230,160,95,0.12)';stroke='rgba(230,160,95,0.3)'}
      else if(type==='noise'){fill='rgba(74,158,255,0.12)';stroke='rgba(74,158,255,0.3)'}
      else if(type==='voice'){fill='rgba(40,201,143,0.08)';stroke='rgba(40,201,143,0.2)'}
      else if(type==='enhanced'){fill='rgba(122,107,240,0.08)';stroke='rgba(122,107,240,0.2)'}
      x.fillStyle=fill;x.fillRect(rx,0,rw,h);
      x.strokeStyle=stroke;x.lineWidth=1;x.setLineDash([3,3]);
      x.strokeRect(rx,2,rw,h-4);x.setLineDash([]);
      // Label
      x.fillStyle=stroke;x.font='8px ui-monospace,monospace';x.textBaseline='top';
      const label=type.charAt(0).toUpperCase()+type.slice(1);
      x.fillText(label,rx+4,4);
    }
  }
  // Draw waveform
  x.strokeStyle='#8b7cff';x.lineWidth=1.4;x.beginPath();
  for(let i=0;i<w;i++){
    const start=Math.floor(i*step),end=Math.min(data.length,start+step);
    let peak=0;for(let j=start;j<end;j++)peak=Math.max(peak,Math.abs(data[j]));
    const y=peak*(h*0.42);
    x.moveTo(i,h/2-y);x.lineTo(i,h/2+y);
  }
  x.stroke();
  // Playhead
  if(CV.playing){
    const p=((cvCtx().currentTime-CV.started)/dur)*w;
    x.strokeStyle='#4de2ad';x.lineWidth=2;
    x.beginPath();x.moveTo(p,0);x.lineTo(p,h);x.stroke();
    x.fillStyle='#4de2ad';
    x.beginPath();x.moveTo(p-5,0);x.lineTo(p+5,0);x.lineTo(p,8);x.closePath();x.fill();
    requestAnimationFrame(cvDraw);
  }
}
function cvUpdateMeta(){
  if(!CV.current)return;
  const d=$('#duration');if(d)d.textContent=fmt(CV.current.duration);
  const s=$('#status');if(s)s.textContent=(CV.current.numberOfChannels===1?'Mono':'Stereo')+' · '+CV.current.sampleRate+'Hz · '+CV.regions.length+' edits';
  const td=$('#timeDisplay');if(td)td.textContent=CV.current?fmt(0):'0:00.000';
}
function cvAddLog(msg){
  CV.logEntries.unshift({time:Date.now(),msg});
  if(CV.logEntries.length>100)CV.logEntries.pop();
  const el=$('#logList');if(el)el.innerHTML=CV.logEntries.slice(0,50).map(e=>'<div class="log-entry"><span class="time">'+new Date(e.time).toLocaleTimeString()+'</span><span class="msg">'+e.msg+'</span></div>').join('');
  const el2=$('#logEntries');if(el2)el2.innerHTML=CV.logEntries.slice(0,50).map(e=>'<div class="log-entry"><span class="time">'+new Date(e.time).toLocaleTimeString()+'</span><span class="msg">'+e.msg+'</span></div>').join('');
}
function cvWire(){
  document.addEventListener('DOMContentLoaded',()=>{
    const f=$('#audioFile');if(f)f.addEventListener('change',e=>e.target.files[0]&&cvLoad(e.target.files[0]));
    const dz=$('#dropZone')||$('#waveformWrap');if(dz){
      dz.addEventListener('click',()=>{if(f)f.click()});
      dz.addEventListener('dragover',e=>e.preventDefault());
      dz.addEventListener('drop',e=>{e.preventDefault();e.dataTransfer.files[0]&&cvLoad(e.dataTransfer.files[0])});
    }
    // Tool category toggles
    $$('.tool-cat-header').forEach(el=>{
      el.addEventListener('click',()=>{
        const body=el.nextElementSibling;
        if(body){body.classList.toggle('open');const ch=el.querySelector('.chevron');if(ch)ch.classList.toggle('open')}
      });
    });
    // Effect sliders
    $$('.eff-ctrl input[type=range]').forEach(el=>{
      el.addEventListener('input',()=>{
        const v=el.nextElementSibling;
        if(v&&v.tagName==='SPAN'){
          let s='';const p=el.dataset.param||'';
          if(p.includes('threshold')||p.includes('floor'))s=' dB';
          else if(p.includes('attack')||p.includes('release')||p.includes('minSilence')||p.includes('padding'))s=' ms';
          else if(p.includes('strength')||p.includes('sensitivity'))s='%';
          else if(p.includes('gain')||p.includes('makeup'))s=' dB';
          else if(p.includes('ratio'))s=':1';
          v.textContent=el.value+s;
        }
      });
    });
    // Buttons
    const sr=$('#silenceRun');if(sr)sr.addEventListener('click',cvSilence);
    const nr=$('#noiseRun');if(nr)nr.addEventListener('click',cvNoise);
    const pr=$('#processRun');if(pr)pr.addEventListener('click',cvProcess);
    const ub=$('#undo');if(ub)ub.addEventListener('click',cvUndo);
    const rb=$('#redo');if(rb)rb.addEventListener('click',cvRedo);
    const pb=$('#play');if(pb)pb.addEventListener('click',cvPlay);
    const eb=$('#export');if(eb)eb.addEventListener('click',cvExport);
    const zs=$('#zoom');if(zs)zs.addEventListener('input',e=>{CV.zoom=+e.target.value;cvDraw()});
    // File input for batch
    const fi=$('#fileInput');if(fi)fi.addEventListener('change',e=>{
      const fs=e.target.files;
      if(fs.length){cvLoad(fs[0]);for(let i=0;i<fs.length;i++)addBatchFile(fs[i])}
    });
    // Keyboard shortcuts
    document.addEventListener('keydown',e=>{
      if(e.target.tagName==='INPUT'||e.target.tagName==='SELECT')return;
      if((e.ctrlKey||e.metaKey)&&e.key==='z'){e.preventDefault();if(e.shiftKey)cvRedo();else cvUndo()}
      if(e.code==='Space'){e.preventDefault();cvPlay()}
      if(e.code==='KeyO'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(f)f.click()}
      if(e.code==='KeyE'&&(e.ctrlKey||e.metaKey)){e.preventDefault();cvExport()}
    });
    window.addEventListener('resize',cvDraw);
    cvAddLog('Clean Voice Studio ready');
    cvUpdateUndoButtons();
  });
}
cvWire();