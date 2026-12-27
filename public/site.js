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
  if (event.target instanceof Element && event.target.closest('[data-print]')) window.print();
});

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
  if (form.dataset.restore !== undefined) {
    event.preventDefault();
    void restoreCollection(form);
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

async function restoreRequest(stage, body) {
  const response = await fetch('/restore/' + stage, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({ error: 'The restore service is unavailable.' }));
  if (!response.ok) throw Object.assign(new Error(result.error || 'Restore failed.'), { status: response.status });
  return result;
}

const restoreLabels = {
  categories: 'Categories', fields: 'Fields', items: 'Items', values: 'Field values', photos: 'Item photos',
  journal: 'Journal entries', attachments: 'Attachments and journal images', blog_posts: 'Blog posts',
  invites: 'Pending invitations', grants_restored: 'Sharing grants',
  grants_as_invites: 'Grants turned into invitations (account no longer exists)', grants_skipped: 'Grants skipped (no email)',
};

function showRestoreCounts(report, counts, fileCount) {
  const list = document.createElement('dl');
  for (const [key, label] of Object.entries(restoreLabels)) {
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = String(counts[key] ?? 0);
    list.append(term, detail);
  }
  const files = document.createElement('p');
  files.textContent = fileCount + ' stored file(s) will be uploaded.';
  const removed = document.createElement('p');
  removed.textContent = counts.removed_categories?.length
    ? 'These empty categories will be replaced: ' + counts.removed_categories.join(', ') + '.'
    : 'No existing categories will be replaced.';
  report.replaceChildren('Dry run: nothing has changed yet.', list, files, removed);
}

async function restoreCollection(form) {
  const input = form.querySelector('input[type="file"]');
  const button = form.querySelector('button');
  const report = form.querySelector('.restore-report');
  const progress = form.querySelector('progress');
  if (button.disabled || !input.files.length) return;
  button.disabled = true;
  try {
    if (!form.restoreState) {
      report.textContent = 'Reading backup…';
      const files = fflate.unzipSync(new Uint8Array(await input.files[0].arrayBuffer()));
      if (!files['inventory.json']) throw new Error('This ZIP has no inventory.json.');
      const manifest = JSON.parse(fflate.strFromU8(files['inventory.json']));
      const types = files['storage.json'] ? JSON.parse(fflate.strFromU8(files['storage.json'])) : {};
      const names = Object.keys(files).filter((name) => name.startsWith('storage/'));
      const state = { files, manifest, types, names, mode: 'apply' };
      try {
        showRestoreCounts(report, await restoreRequest('check', { manifest }), names.length);
        button.textContent = 'Restore now';
      } catch (error) {
        if (error.status !== 409) throw error;
        report.textContent = error.message + ' If an earlier restore stopped while uploading files, upload the missing files now.';
        state.mode = 'files';
        button.textContent = 'Upload missing files';
      }
      form.restoreState = state;
      input.disabled = true;
      return;
    }

    const { files, manifest, types, names, mode } = form.restoreState;
    if (mode === 'apply') {
      report.textContent = 'Restoring records…';
      await restoreRequest('apply', { manifest });
      form.restoreState.mode = 'files';
    }
    progress.hidden = false;
    progress.max = names.length;
    progress.value = 0;
    for (let i = 0; i < names.length; i += 50) {
      const objects = names.slice(i, i + 50).map((name) => {
        const [, bucket, ...path] = name.split('/');
        return { bucket, path: path.join('/') };
      });
      const { uploads } = await restoreRequest('files', { objects });
      for (const { name, url } of uploads) {
        report.textContent = 'Uploading ' + name.split('/').pop() + '…';
        const body = new FormData();
        body.set('cacheControl', '0');
        body.set('', new Blob([files[name]], { type: types[name] || 'application/octet-stream' }));
        const response = await fetch(url, { method: 'PUT', body, credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!response.ok) {
          throw new Error('A file could not be uploaded. Choose the same backup again to upload the rest.');
        }
      }
      progress.value = Math.min(i + 50, names.length);
    }
    const link = document.createElement('a');
    link.href = '/';
    link.textContent = 'Open the collection';
    report.replaceChildren('Restore complete. ', link);
    button.hidden = true;
  } catch (error) {
    report.textContent = error.message;
    if (form.restoreState?.mode === 'files') {
      input.disabled = false;
      form.restoreState = null;
      button.textContent = 'Check backup';
    }
  } finally {
    button.disabled = false;
    progress.hidden = true;
  }
}
