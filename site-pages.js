/* Shared helpers for secondary pages (projects, profile, settings, billing). */
function sp(s){ return document.querySelector(s); }

// Standalone escape (site-pages.js does not load dsp.js).
function esc(value){
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ---- projects (local metadata only; audio stays on this device) ------------- */

function projectId(){
  return (crypto && crypto.randomUUID) ? crypto.randomUUID() :
    'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function projects(){ return JSON.parse(localStorage.getItem('cv_projects') || '[]'); }
function saveProjects(v){ localStorage.setItem('cv_projects', JSON.stringify(v)); }
function findProject(id){ return projects().find(p => p.id === id) || null; }
function updateProject(id, patch){
  const ps = projects();
  const i = ps.findIndex(p => p.id === id);
  if (i < 0) return null;
  ps[i] = Object.assign({}, ps[i], patch, { updated: Date.now() });
  saveProjects(ps);
  return ps[i];
}
function addProject(name, extra){
  const ps = projects();
  const p = Object.assign({
    id: projectId(),
    name: String(name || '').trim() || 'Untitled project',
    notes: '',
    settings: {},
    createdAt: Date.now(),
    updated: Date.now()
  }, extra || {});
  ps.unshift(p);
  saveProjects(ps);
  return p;
}
function removeProject(id){
  saveProjects(projects().filter(p => p.id !== id));
}

function fmtSize(bytes){
  if (!bytes && bytes !== 0) return '';
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB'
    : bytes >= 1024 ? Math.round(bytes / 1024) + ' KB' : bytes + ' B';
}

function renderProjects(){
  const ps = projects(), list = sp('#projectList');
  if (!list) return;
  list.innerHTML = ps.length ? ps.map(p =>
    '<article class="cv-row cv-project" data-id="' + esc(p.id) + '">' +
      '<span class="cv-project-icon">◈</span>' +
      '<div class="cv-project-body">' +
        '<strong>' + esc(p.name) + '</strong>' +
        (p.notes ? '<div class="cv-project-notes">' + esc(p.notes) + '</div>' : '') +
        '<small>Updated ' + new Date(p.updated).toLocaleString() +
          (p.duration ? ' · ' + formatDur(p.duration) : '') +
          (p.sourceName ? ' · ' + esc(p.sourceName) : '') +
        '</small>' +
      '</div>' +
      '<span class="cv-project-actions">' +
        '<a class="cv-btn" href="editor.html?project=' + encodeURIComponent(p.id) + '">Open</a>' +
        '<button class="cv-btn" data-act="rename">Rename</button>' +
        '<button class="cv-btn" data-act="export">Export</button>' +
        '<button class="cv-btn danger" data-act="delete">Delete</button>' +
      '</span>' +
    '</article>'
  ).join('') : '<div class="cv-card"><h2>No saved projects</h2>' +
    '<p>Create a project to keep a local record of your edits. Audio files are never uploaded, ' +
    'so project data is metadata only: name, notes, and the editor settings you used.</p></div>';

  list.querySelectorAll('[data-act]').forEach(btn => btn.onclick = e => {
    e.preventDefault();
    e.stopPropagation();
    const id = btn.closest('.cv-project').dataset.id;
    const act = btn.dataset.act;
    if (act === 'delete'){
      if (confirm('Delete project "' + (findProject(id) || {}).name + '"? This only removes local metadata.')) {
        removeProject(id); renderProjects();
      }
    } else if (act === 'rename'){
      const p = findProject(id); if (!p) return;
      const name = prompt('Project name', p.name);
      if (name && name.trim()){ updateProject(id, { name: name.trim() }); renderProjects(); }
    } else if (act === 'export'){
      exportProject(id);
    }
  });
}

function formatDur(sec){
  sec = Math.max(0, Number(sec) || 0);
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}

function exportProject(id){
  const p = findProject(id); if (!p) return;
  const blob = new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (p.name || 'project').replace(/[\\/:*?"<>|]+/g, '_') + '.cleanvoice.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
}

function importProjects(file){
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const data = JSON.parse(e.target.result);
      const arr = Array.isArray(data) ? data : [data];
      const ps = projects();
      let added = 0;
      for (const raw of arr){
        if (!raw || typeof raw !== 'object' || !raw.name) continue;
        const existing = raw.id && ps.find(p => p.id === raw.id);
        const p = Object.assign({
          id: projectId(), name: 'Untitled project', notes: '', settings: {},
          createdAt: Date.now(), updated: Date.now()
        }, raw, { updated: Date.now() });
        if (existing) Object.assign(existing, p);
        else { ps.unshift(p); added++; }
      }
      saveProjects(ps);
      renderProjects();
      const note = sp('#projectNote');
      if (note) note.textContent = added + (added === 1 ? ' project' : ' projects') + ' imported' + (ps.length ? ', ' + ps.length + ' total.' : '.');
    } catch (err) {
      const note = sp('#projectNote');
      if (note) note.textContent = 'Import failed: the file is not valid project JSON.';
      console.error(err);
    }
  };
  reader.onerror = () => {
    const note = sp('#projectNote');
    if (note) note.textContent = 'Could not read that file.';
  };
  reader.readAsText(file);
}

document.addEventListener('DOMContentLoaded', () => {
  if (document.body.dataset.page !== 'projects') return;
  renderProjects();
  const nb = sp('#newProject');
  if (nb) nb.onclick = () => {
    const name = prompt('Project name');
    if (name){
      addProject(name);
      renderProjects();
      const note = sp('#projectNote');
      if (note) note.textContent = 'Project created. Open it in the editor to save settings back to it.';
    }
  };
  const imp = sp('#importProject');
  const impInput = sp('#importInput');
  if (imp && impInput) imp.onclick = () => impInput.click();
  if (impInput) impInput.addEventListener('change', e => {
    if (e.target.files[0]) importProjects(e.target.files[0]);
    e.target.value = '';
  });
});
