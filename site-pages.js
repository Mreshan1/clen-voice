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

function projects(){ return JSON.parse(localStorage.getItem('cv_projects') || '[]'); }
function saveProjects(v){ localStorage.setItem('cv_projects', JSON.stringify(v)); }

function renderProjects(){
  const ps = projects(), list = sp('#projectList');
  list.innerHTML = ps.length ? ps.map((p, i) =>
    '<article class="cv-row"><span>◈</span><div><strong>' + esc(p.name) +
    '</strong><br><small>Saved ' + new Date(p.updated).toLocaleString() +
    '</small></div><a class="cv-btn right" href="editor.html">Open</a>' +
    '<button class="cv-btn danger" data-del="' + i + '">Delete</button></article>'
  ).join('') : '<div class="cv-card"><h2>No saved projects</h2>' +
    '<p>Create a project to keep a local list of your edits. Audio files are never uploaded.</p></div>';
  document.querySelectorAll('[data-del]').forEach(x => x.onclick = () => {
    ps.splice(+x.dataset.del, 1);
    saveProjects(ps);
    renderProjects();
  });
}

document.addEventListener('DOMContentLoaded', () => {
  if (document.body.dataset.page === 'projects'){
    renderProjects();
    sp('#newProject').onclick = () => {
      const name = prompt('Project name');
      if (name){
        const ps = projects();
        ps.unshift({ name: name.trim(), updated: Date.now() });
        saveProjects(ps);
        renderProjects();
      }
    };
  }
});
