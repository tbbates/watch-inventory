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

// Sortable tables: click a header to sort its column, again to reverse. Empty cells stay last.
document.addEventListener('click', (event) => {
  const button = event.target instanceof Element && event.target.closest('th button[data-sort]');
  if (!button) return;
  const th = button.closest('th');
  const body = th.closest('table').tBodies[0];
  const dir = th.getAttribute('aria-sort') === 'ascending' ? -1 : 1;
  for (const cell of th.parentElement.children) cell.removeAttribute('aria-sort');
  th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending');
  const key = (row) => {
    const cell = row.cells[th.cellIndex];
    return cell ? (cell.dataset.sort ?? cell.textContent.trim()) : '';
  };
  const compare = (a, b) => {
    const x = Number(a);
    const y = Number(b);
    return Number.isNaN(x) || Number.isNaN(y) ? a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) : x - y;
  };
  const rows = Array.from(body.rows).sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    return (ka === '') - (kb === '') || dir * compare(ka, kb);
  });
  body.append(...rows);
});

// Movable table columns: drag a handle in the header or the column picker, or use its arrow keys.
// Header moves save at once; picker moves save with the form.
function placeColumn(moved, target, after) {
  const row = moved.parentElement;
  if (row.tagName === 'TR') {
    const from = moved.cellIndex;
    const to = target.cellIndex;
    for (const { cells } of row.closest('table').rows) cells[to][after ? 'after' : 'before'](cells[from]);
  } else target[after ? 'after' : 'before'](moved);
}

async function saveHeaderMove(moved, target, after) {
  const form = document.querySelector('form[data-columns]');
  const status = document.querySelector('[data-columns-status]');
  const entry = (column) => form.querySelector(`[data-column="${column.dataset.column}"]`);
  placeColumn(moved, target, after);
  placeColumn(entry(moved), entry(target), after);
  // Checkbox changes not yet saved in the picker stay unsaved.
  const body = new FormData(form);
  body.delete('cols');
  for (const box of form.querySelectorAll('input[name="cols"]')) if (box.defaultChecked) body.append('cols', box.value);
  try {
    const response = await fetch(form.action, { method: 'POST', body, credentials: 'same-origin', redirect: 'manual' });
    if (response.type !== 'opaqueredirect') throw new Error();
    status.textContent = '';
  } catch {
    status.textContent = 'Column order not saved. Reload and try again.';
  }
}

function moveColumn(moved, target, after) {
  if (moved.tagName === 'TH') void saveHeaderMove(moved, target, after);
  else placeColumn(moved, target, after);
}

document.addEventListener('pointerdown', (event) => {
  const handle = event.target instanceof Element && event.target.closest('[data-move]');
  if (!handle || event.button !== 0) return;
  const moved = handle.closest('[data-column]');
  const wrap = moved.closest('.table-wrap');
  let target = null;
  let after = false;
  const clear = () => target?.classList.remove('drop-before', 'drop-after');
  const move = (e) => {
    if (wrap) {
      const box = wrap.getBoundingClientRect();
      if (e.clientX > box.right - 40) wrap.scrollLeft += 12;
      else if (e.clientX < box.left + 40) wrap.scrollLeft -= 12;
    }
    clear();
    target = null;
    for (const column of moved.parentElement.querySelectorAll(':scope > [data-column]')) {
      const box = column.getBoundingClientRect();
      const inside = wrap ? e.clientX >= box.left && e.clientX < box.right : e.clientY >= box.top && e.clientY < box.bottom;
      if (!inside || column === moved) continue;
      target = column;
      after = wrap ? e.clientX > box.left + box.width / 2 : e.clientY > box.top + box.height / 2;
      column.classList.add(after ? 'drop-after' : 'drop-before');
    }
  };
  const end = (e) => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    moved.classList.remove('moving');
    clear();
    if (e.type === 'pointerup' && target) moveColumn(moved, target, after);
  };
  handle.setPointerCapture(event.pointerId);
  moved.classList.add('moving');
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
});

document.addEventListener('keydown', (event) => {
  const handle = event.target instanceof Element && event.target.closest('[data-move]');
  if (!handle) return;
  const moved = handle.closest('[data-column]');
  const keys = moved.tagName === 'TH' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
  const after = event.key === keys[1];
  if (!after && event.key !== keys[0]) return;
  event.preventDefault();
  const target = after ? moved.nextElementSibling : moved.previousElementSibling;
  if (!target?.matches('[data-column]')) return;
  moveColumn(moved, target, after);
  handle.focus();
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
  const confirmText = event.submitter?.dataset.confirm || form.dataset.confirm;
  if (confirmText && !window.confirm(confirmText)) {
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

// The camera input uploads as soon as a photo is taken.
document.addEventListener('change', (event) => {
  const input = event.target;
  if (input instanceof HTMLInputElement && input.name === 'camera' && input.files.length) void uploadPhotos(input.form);
});

document.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('[data-thumbnails]')) void makeMissingThumbnails(event.target.closest('button'));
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

// Up to 640 px on the long edge, WebP where the browser can encode it, else JPEG.
// Null when the image cannot be decoded; the original still uploads.
async function makeThumb(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const encode = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, 0.8));
    const webp = await encode('image/webp');
    return webp?.type === 'image/webp' ? webp : await encode('image/jpeg');
  } catch {
    return null;
  }
}

async function putFile(endpoint, blob) {
  const { url, path } = await uploadRequest(endpoint, { stage: 'prepare', mime: blob.type, size: String(blob.size) });
  const body = new FormData();
  body.set('cacheControl', '0');
  body.set('', blob);
  const response = await fetch(url, { method: 'PUT', body, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error('The file could not be uploaded.');
  return path;
}

async function thumbPath(endpoint, file) {
  const thumb = await makeThumb(file);
  if (!thumb) return '';
  try {
    return await putFile(endpoint, thumb);
  } catch {
    return '';
  }
}

async function uploadPhotos(form) {
  const inputs = Array.from(form.querySelectorAll('input[type="file"]'));
  const button = form.querySelector('button');
  const progress = form.querySelector('progress');
  const status = form.querySelector('.upload-status');
  const files = inputs.flatMap((input) => Array.from(input.files));
  if (!files.length || button.disabled) return;
  button.disabled = true;
  for (const input of inputs) input.disabled = true;
  progress.hidden = false;
  progress.max = files.length;
  progress.value = 0;
  let completed = 0;

  try {
    for (const file of files) {
      status.textContent = 'Uploading ' + file.name + '…';
      const path = await putFile(form.dataset.upload, file);
      const fields = { stage: 'complete', path, filename: file.name };
      if (form.dataset.thumbs !== undefined) fields.thumb_path = await thumbPath(form.dataset.upload, file);
      await uploadRequest(form.dataset.upload, fields);
      progress.value = ++completed;
    }
    window.location.reload();
  } catch (error) {
    status.textContent = (completed ? completed + ' file(s) saved. Reload to see them. ' : '') + error.message;
    for (const input of inputs) input.value = '';
  } finally {
    button.disabled = false;
    for (const input of inputs) input.disabled = false;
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

// Owner tool: build thumbnails for photos uploaded before thumbnails existed.
async function makeMissingThumbnails(button) {
  const status = document.getElementById('thumbnail-status');
  button.disabled = true;
  let made = 0;
  let skipped = 0;
  try {
    const response = await fetch('/thumbnails');
    if (!response.ok) throw new Error('The photo list could not be loaded.');
    const pending = await response.json();
    for (const photo of pending) {
      status.textContent = 'Making thumbnails: ' + made + ' of ' + pending.length + ' done…';
      const original = await fetch('/media/item/' + photo.id);
      const thumb = original.ok ? await thumbPath(photo.upload, await original.blob()) : '';
      if (!thumb) {
        skipped++;
        continue;
      }
      await uploadRequest(photo.upload, { stage: 'complete', path: photo.path, filename: photo.filename, thumb_path: thumb });
      made++;
    }
    status.textContent = made + ' thumbnail(s) made.' + (skipped ? ' ' + skipped + ' photo(s) could not be read.' : '')
      + (pending.length === 500 ? ' Press again for more.' : '');
  } catch (error) {
    status.textContent = made + ' thumbnail(s) made. ' + error.message;
  } finally {
    button.disabled = false;
  }
}

// Photos page: make thumbnails for photos that arrived without one (eg: shared from a phone).
async function makeInboxThumbs() {
  for (const img of document.querySelectorAll('img[data-make-thumb]')) {
    try {
      const original = await fetch('/media/inbox/' + img.dataset.makeThumb);
      if (!original.ok) continue;
      const thumb = await thumbPath('/photos/upload', await original.blob());
      if (thumb) await uploadRequest('/photos/upload', { stage: 'thumb', id: img.dataset.makeThumb, thumb_path: thumb });
    } catch {}
  }
}
if (document.querySelector('img[data-make-thumb]')) void makeInboxThumbs();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Photos shared from Android wait in a cache until this page uploads them.
// An entry is deleted only after its upload completes; failures stay for a later visit.
let sharedBusy = false;
async function uploadShared(form) {
  if (sharedBusy) return;
  sharedBusy = true;
  const cache = await caches.open('shared-photos');
  const keys = await cache.keys();
  const status = form.querySelector('.upload-status');
  const rejected = Number(new URLSearchParams(location.search).get('skipped')) || 0;
  let saved = 0;
  let waiting = 0;
  for (const request of keys) {
    const response = await cache.match(request);
    if (!response) continue;
    status.textContent = 'Saving shared photo ' + (saved + waiting + 1) + ' of ' + keys.length + '…';
    try {
      const blob = await response.blob();
      const file = new File([blob], decodeURIComponent(response.headers.get('X-Filename') || 'photo'), { type: blob.type });
      const path = await putFile('/photos/upload', file);
      await uploadRequest('/photos/upload', { stage: 'complete', path, filename: file.name, thumb_path: await thumbPath('/photos/upload', file) });
      await cache.delete(request);
      saved++;
    } catch {
      waiting++;
    }
  }
  const message = saved + ' shared photo(s) saved.'
    + (waiting ? ' ' + waiting + ' waiting to retry; open Photos again later.' : '')
    + (rejected ? ' ' + rejected + ' skipped (not an image or over 20 MB).' : '');
  sharedBusy = false;
  if (!waiting) window.location.replace('/photos?' + new URLSearchParams({ message }));
  else status.textContent = message;
}
const sharedForm = document.querySelector('form[data-upload="/photos/upload"]');
if (sharedForm && 'caches' in window && new URLSearchParams(location.search).has('shared')) void uploadShared(sharedForm);
document.addEventListener('click', async (event) => {
  const button = event.target instanceof Element && event.target.closest('button[data-copy]');
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
});

// Item pages: reload when the content changed elsewhere (eg: an assistant), unless mid-edit.
const LIVE_SECONDS = 15;
const liveMarker = document.querySelector('[data-live]');
function editing() {
  const active = document.activeElement;
  if (active?.matches('input, textarea, select')) return true;
  return [...document.querySelectorAll('input, textarea, select')].some((el) =>
    el.type === 'checkbox' || el.type === 'radio' ? el.checked !== el.defaultChecked
    : el.tagName === 'SELECT' ? [...el.options].some((o) => o.selected !== o.defaultSelected)
    : el.type !== 'file' && el.value !== el.defaultValue);
}
let liveBusy = false;
async function checkLive() {
  if (liveBusy || document.visibilityState !== 'visible' || editing()) return;
  liveBusy = true;
  try {
    const response = await fetch(location.href, { cache: 'no-store', credentials: 'same-origin' });
    const stamp = response.ok && /data-live="([0-9a-f]+)"/.exec(await response.text())?.[1];
    if (stamp && stamp !== liveMarker.dataset.live && !editing()) location.reload();
  } catch {
    // Offline or signed out: try again next tick.
  } finally {
    liveBusy = false;
  }
}
if (liveMarker) {
  setInterval(checkLive, LIVE_SECONDS * 1000);
  window.addEventListener('focus', checkLive);
  document.addEventListener('visibilitychange', checkLive);
}
