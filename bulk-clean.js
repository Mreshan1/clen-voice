/* Bulk cleaning uses the same real browser audio pipeline as the editor.
   esc() and formatTime() come from dsp.js (loaded before this file). */
let batchFiles = [], batchResults = [];
function bq(s){ return document.querySelector(s); }

function renderBatch(){
  const list = bq('#batchList');
  list.innerHTML = batchFiles.map((f, i) =>
    '<article class="cv-row"><span>🎙</span><div><strong>' + esc(f.name) +
    '</strong><br><small>' + (f.size / 1048576).toFixed(1) + ' MB · ' +
    (batchResults[i] && batchResults[i].newDuration ? formatTime(batchResults[i].newDuration) : 'Queued') +
    '</small></div><span class="right" id="batchStatus' + i + '">' +
    (batchResults[i] ? 'Complete' : 'Queued') + '</span></article>'
  ).join('');
  bq('#batchCount').textContent = batchFiles.length + ' files queued';
}

async function runBatch(){
  if (!batchFiles.length) return;
  const run = bq('#runBatch');
  run.disabled = true;
  batchResults = [];
  const ctx = getSharedAudioContext();
  for (let i = 0; i < batchFiles.length; i++){
    const st = bq('#batchStatus' + i);
    if (st) st.textContent = 'Processing…';
    try {
      batchResults[i] = await cleanAudioFile(batchFiles[i], ctx, {
        strength: bq('#strength').value,
        reduceNoise: bq('#reduceNoise').checked,
        normalize: bq('#normalizeBatch').checked
      });
      if (st) st.textContent = 'Complete';
    } catch (e) {
      if (st) st.textContent = 'Could not decode';
    }
    renderBatch();
  }
  run.disabled = false;
  bq('#downloadAll').disabled = !batchResults.some(Boolean);
}

function downloadBatch(){
  batchResults.forEach((r, i) => {
    if (!r) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(r.blob);
    a.download = batchFiles[i].name.replace(/\.[^.]+$/, '') + '-clean.wav';
    setTimeout(() => URL.revokeObjectURL(a.href), 2000 + i * 250);
    setTimeout(() => a.click(), i * 250);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const inp = bq('#bulkFiles'), drop = bq('#bulkDrop');
  const add = files => {
    batchFiles.push(...[...files].filter(f => f.type.startsWith('audio/')));
    renderBatch();
  };
  inp.onchange = e => add(e.target.files);
  drop.onclick = () => inp.click();
  drop.ondragover = e => e.preventDefault();
  drop.ondrop = e => { e.preventDefault(); add(e.dataTransfer.files); };
  bq('#runBatch').onclick = runBatch;
  bq('#downloadAll').onclick = downloadBatch;
  renderBatch();
});
