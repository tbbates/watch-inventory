function syncSidebarToggle() {
  const collapsed = document.documentElement.classList.contains('sidebar-collapsed');
  document.querySelector('.sidebar-toggle')?.setAttribute('aria-expanded', String(!collapsed));
}
syncSidebarToggle();

// Collection owns "/" and every category page under "/c/".
for (const link of document.querySelectorAll('.sidebar nav a')) {
  const href = link.getAttribute('href');
  const path = location.pathname;
  const here = href === '/' ? path === '/' || path.startsWith('/c/') : path === href || path.startsWith(href + '/');
  if (here) link.setAttribute('aria-current', 'page');
}

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element) || !event.target.closest('.sidebar-toggle')) return;
  const collapsed = document.documentElement.classList.toggle('sidebar-collapsed');
  try { localStorage.setItem('sidebar', collapsed ? 'collapsed' : 'open'); } catch {}
  syncSidebarToggle();
});

document.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) {
    event.preventDefault();
    return;
  }
  if (form.dataset.upload) {
    event.preventDefault();
    void uploadPhotos(form);
  }
});

document.addEventListener('toggle', (event) => {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement) || !details.open || !details.dataset.utterancesRepo) return;
  const target = details.querySelector('.discussion-embed');
  if (!target || target.firstChild) return;
  const script = document.createElement('script');
  script.src = 'https://utteranc.es/client.js';
  script.async = true;
  script.crossOrigin = 'anonymous';
  script.setAttribute('repo', details.dataset.utterancesRepo);
  script.setAttribute('issue-term', details.dataset.utterancesTerm);
  script.setAttribute('label', 'discussion');
  script.setAttribute('theme', 'preferred-color-scheme');
  target.append(script);
}, true);

document.addEventListener('htmx:responseError', (event) => {
  const form = event.detail.elt.closest('form');
  if (!form) return;
  let status = form.querySelector('.request-error');
  if (!status) {
    status = document.createElement('p');
    status.className = 'request-error notice error';
    status.setAttribute('role', 'alert');
    form.append(status);
  }
  status.textContent = event.detail.xhr.status === 401 ? 'Your session expired. Sign in and try again.'
    : 'The request could not be completed. Check your entries and try again.';
});

async function uploadRequest(url, fields) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const response = await fetch(url, { method: 'POST', body });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('The upload service is unavailable.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Upload failed.');
  return result;
}

async function uploadPhotos(form) {
  const input = form.querySelector('input[type="file"]');
  const button = form.querySelector('button');
  const progress = form.querySelector('progress');
  const status = form.querySelector('.upload-status');
  const files = Array.from(input.files);
  if (!files.length || button.disabled) return;
  button.disabled = true;
  input.disabled = true;
  progress.hidden = false;
  progress.max = files.length;
  progress.value = 0;
  let completed = 0;

  try {
    for (const file of files) {
      status.textContent = 'Uploading ' + file.name + '…';
      const { url, path } = await uploadRequest(form.dataset.upload, {
        stage: 'prepare', mime: file.type, size: String(file.size),
      });
      const body = new FormData();
      body.set('cacheControl', '0');
      body.set('', file);
      const response = await fetch(url, { method: 'PUT', body, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error('The file could not be uploaded.');
      await uploadRequest(form.dataset.upload, { stage: 'complete', path, filename: file.name });
      progress.value = ++completed;
    }
    window.location.reload();
  } catch (error) {
    status.textContent = (completed ? completed + ' file(s) saved. Reload to see them. ' : '') + error.message;
    input.value = '';
  } finally {
    button.disabled = false;
    input.disabled = false;
    progress.hidden = true;
  }
}
