import { canEdit, dateLabel, escape as e, purchaseLabel } from './model.ts';
import type { Entry, Member, Photo, Post, Watch } from './model.ts';

export function page(title: string, content: string, member?: Member | null) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="htmx-config" content='{"allowEval":false,"allowScriptTags":false,"selfRequestsOnly":true}'>
<title>${e(title)} | Watch Inventory</title><link rel="stylesheet" href="/site.css"><script defer src="/htmx.js"></script><script defer src="/site.js"></script></head>
<body><a href="#main" class="skip-link">Skip to content</a><header class="site-header"><div class="header-inner">
<a class="wordmark" href="/">Watch Inventory</a>
<nav aria-label="Main navigation">
${member ? '<a href="/">Collection</a>' : ''}<a href="/blog">Blog</a>
${member?.role === 'owner' ? '<a href="/sharing">Sharing</a>' : ''}
${member ? '<form action="/auth/sign-out" method="post"><button class="text-button">Sign out</button></form>' : '<a href="/sign-in">Sign in</a>'}
</nav></div></header><main id="main" class="container">${content}</main></body></html>`;
}

export function notice(message: string, error = false) {
  return message ? `<p class="notice${error ? ' error' : ''}" role="${error ? 'alert' : 'status'}">${e(message)}</p>` : '';
}

export function authPage(mode: string, message: string, email: string) {
  const modes: Record<string, [string, string, string]> = {
    '/sign-in': ['Sign in', '/auth/sign-in', 'Sign in'],
    '/accept-invite': ['Accept your invitation', '/auth/sign-up', 'Create account'],
    '/forgot-password': ['Reset your password', '/auth/reset', 'Send reset link'],
    '/new-password': ['Choose a new password', '/auth/password', 'Save password'],
  };
  const [title, action, button] = modes[mode];
  const emailField = mode !== '/new-password';
  const passwordField = mode !== '/forgot-password';
  return page(title, `<section class="auth-panel"><h1>${title}</h1>${notice(message)}
    <form action="${action}" method="post" class="stack">
    ${emailField ? `<label>Email <input type="email" name="email" value="${e(email)}" autocomplete="email" required></label>` : ''}
    ${passwordField ? `<label>Password <input type="password" name="password" autocomplete="${mode === '/sign-in' ? 'current-password' : 'new-password'}"
      ${mode === '/sign-in' ? '' : 'minlength="8"'} required></label>` : ''}
    <button class="button">${button}</button></form>
    ${mode === '/sign-in' ? '<p><a href="/forgot-password">Forgot password?</a></p>' : '<p><a href="/sign-in">Back to sign in</a></p>'}</section>`);
}

const filterFields = [
  ['manufacturer', 'Manufacturer'],
  ['movement_type', 'Movement'],
  ['dial_color', 'Dial color'],
  ['case_material', 'Case material'],
  ['lug_width', 'Lug width (mm)'],
] as const;

export type FilterOptions = Record<string, (string | number)[]>;

function option(label: string, key: string, selected: string) {
  return `<option value="${e(key)}"${key === selected ? ' selected' : ''}>${e(label)}</option>`;
}

function photoUrl(photo: Photo) {
  return `/media/watch/${photo.id}`;
}

function watchCard(watch: Watch, photo?: Photo) {
  return `<a href="/watches/${watch.id}" class="watch-card">
    <div class="watch-frame">${photo ? `<img src="${photoUrl(photo)}" alt="${e(watch.manufacturer)} ${e(watch.model)}" loading="lazy">` : '<span class="photo-placeholder">No photo</span>'}</div>
    <div class="watch-caption"><span class="manufacturer">${e(watch.manufacturer)}</span>
    <h2>${e(watch.model)}</h2>${watch.reference ? `<p class="muted">${e(watch.reference)}</p>` : ''}</div></a>`;
}

function collectionLink(params: URLSearchParams, updates: Record<string, string>, label: string, active = false) {
  const updated = new URLSearchParams(params);
  for (const [key, entry] of Object.entries(updates)) updated.set(key, entry);
  const href = e(`/?${updated}`);
  return `<a href="${href}" data-hx-get="${href}" data-hx-target="#collection" data-hx-select="#collection" data-hx-swap="outerHTML" data-hx-push-url="true"
    ${active ? ' aria-current="true"' : ''}>${label}</a>`;
}

export function collection(member: Member, watches: Watch[], photos: Photo[], params: URLSearchParams, options: FilterOptions, total: number, pageNumber: number, pageSize: number) {
  const table = params.get('view') === 'table';
  const covers = new Map<string, Photo>();
  for (const photo of photos) if (!covers.has(photo.watch_id) || photo.is_cover) covers.set(photo.watch_id, photo);
  const contents = !watches.length ? `<div class="empty"><h2>${total === 0 && !params.get('q') && !filterFields.some(([field]) => params.get(field)) ? 'Start your collection' : 'No matching watches'}</h2>
      ${canEdit(member) ? '<a class="button" href="/watches/new">Add a watch</a>' : ''}</div>` :
    table ? `<div class="table-wrap"><table><thead><tr><th>Watch</th><th>Reference</th><th>Serial number</th><th>Purchased</th><th>Price</th><th>Lug width</th></tr></thead>
      <tbody>${watches.map((watch) => `<tr><td><a href="/watches/${watch.id}">${e(watch.manufacturer)} ${e(watch.model)}</a></td>
      <td>${e(watch.reference)}</td><td>${e(watch.serial_number)}</td><td>${watch.purchase_date ? dateLabel(watch.purchase_date) : ''}</td>
      <td>${e(purchaseLabel(watch))}</td><td>${watch.lug_width ? `${e(watch.lug_width)} mm` : ''}</td></tr>`).join('')}</tbody></table></div>` :
    `<div class="gallery">${watches.map((watch) => watchCard(watch, covers.get(watch.id))).join('')}</div>`;
  const pages = Math.ceil(total / pageSize);

  return `<div class="page-heading"><h1>My Collection</h1>
  ${canEdit(member) ? '<a class="button" href="/watches/new">Add a watch</a>' : ''}</div>
  <section id="collection" data-hx-history="false">
  <form class="filters" action="/" method="get" data-hx-get="/" data-hx-target="#collection" data-hx-select="#collection"
    data-hx-swap="outerHTML" data-hx-push-url="true">
    <input type="hidden" name="view" value="${table ? 'table' : 'gallery'}">
    <label class="search">Search <input type="search" name="q" value="${e(params.get('q'))}" placeholder="Model, reference, or serial number"></label>
    ${filterFields.map(([key, label]) => {
      const selected = params.get(key) || '';
      const entries = [...new Set([...(options[key] ?? []).map(String), ...(selected ? [selected] : [])])];
      return `<label>${label}<select name="${key}">${option('Any', '', selected)}${entries.map((entry) => option(entry, entry, selected)).join('')}</select></label>`;
    }).join('')}
    <label>Sort by <select name="sort">
      ${[['Recently added', 'recent'], ['Manufacturer', 'manufacturer'], ['Model', 'model'], ['Purchase date', 'date'], ['Purchase price', 'price']]
        .map(([label, key]) => option(label, key, params.get('sort') ?? 'recent')).join('')}
    </select></label>
    <div class="filter-actions"><button class="button secondary">Apply</button><a href="/">Clear</a></div>
  </form><div class="collection-toolbar"><p>${total} ${total === 1 ? 'watch' : 'watches'}</p><div class="view-switch">
    ${collectionLink(params, { view: 'gallery' }, 'Gallery', !table)}${collectionLink(params, { view: 'table' }, 'Table', table)}
  </div></div>
  ${contents}
  ${pages > 1 ? `<nav class="pagination" aria-label="Collection pages">
    ${pageNumber > 1 ? collectionLink(params, { page: String(pageNumber - 1) }, 'Previous') : ''}
    <span>Page ${pageNumber} of ${pages}</span>
    ${pageNumber < pages ? collectionLink(params, { page: String(pageNumber + 1) }, 'Next') : ''}
  </nav>` : ''}
  </section>`;
}

const watchFields = [
  ['manufacturer', 'Manufacturer', 'text'], ['model', 'Model', 'text'],
  ['reference', 'Reference number', 'text'], ['serial_number', 'Serial number', 'text'],
  ['dial_color', 'Dial color', 'text'], ['case_material', 'Case material', 'text'],
  ['movement_type', 'Movement type', 'text'], ['caliber', 'Caliber', 'text'],
  ['lug_width', 'Lug width (mm)', 'number'], ['purchase_date', 'Purchase date', 'date'],
  ['purchase_price', 'Purchase price', 'number'], ['currency', 'Currency', 'text'],
] as const;

export function watchForm(watch: Partial<Watch> | null, options: FilterOptions, message = '') {
  const action = watch?.id ? `/watches/${watch.id}/edit` : '/watches/new';
  return `<p><a href="${watch?.id ? `/watches/${watch.id}` : '/'}">${watch?.id ? 'Back to watch' : 'Back to collection'}</a></p>
    <h1>${watch?.id ? 'Edit watch' : 'Add a watch'}</h1>${notice(message, true)}
    <form method="post" action="${action}" class="edit-form">
      ${watchFields.map(([key, label, type]) => {
        const list = options[key]?.length > 0;
        return `<label>${label}<input type="${type}" name="${key}" value="${e(watch?.[key] ?? (key === 'currency' ? 'USD' : ''))}"
          ${key === 'manufacturer' || key === 'model' ? 'required' : ''}
          ${type === 'number' ? 'step="0.01" min="0" inputmode="decimal"' : ''}
          ${type === 'text' ? `maxlength="${key === 'currency' ? 3 : 160}"` : ''}
          ${list ? `list="options-${key}"` : ''}></label>
          ${list ? `<datalist id="options-${key}">${options[key].map((entry) => `<option value="${e(entry)}"></option>`).join('')}</datalist>` : ''}`;
      }).join('')}
      <div class="span-all"><button class="button">Save watch</button></div>
    </form>`;
}

function photoUpload(endpoint: string, multiple: boolean) {
  return `<form class="upload-form" data-upload="${endpoint}"><label>${multiple ? 'Add photos' : 'Upload a blog image'}
    <input type="file" name="photos" accept="image/jpeg,image/png,image/webp,image/avif,image/gif" ${multiple ? 'multiple' : ''} required></label>
    <button class="button secondary">Upload</button><progress hidden></progress><p class="upload-status" role="status"></p>
    <noscript>Enable JavaScript to upload photos.</noscript></form>`;
}

function photoActions(watch: Watch, photo: Photo) {
  return `<div class="inline-actions"><form method="post" action="/watches/${watch.id}/photos/${photo.id}/cover">
    <button class="text-button" ${photo.is_cover ? 'disabled' : ''}>${photo.is_cover ? 'Cover photo' : 'Set as cover'}</button></form>
    <form method="post" action="/watches/${watch.id}/photos/${photo.id}/remove" data-confirm="Remove this photo?">
    <button class="text-button">Remove</button></form></div>`;
}

function specList(values: [string, unknown][]) {
  return `<dl class="specs">${values.filter(([, entry]) => entry !== null && entry !== '').map(([key, entry]) =>
    `<div><dt>${key}</dt><dd>${e(entry)}</dd></div>`).join('')}</dl>`;
}

export function watchJournal(watch: Watch, entries: Entry[], member: Member) {
  return `<section class="section" id="journal"><h2>Journal</h2>
    ${canEdit(member) ? `<form method="post" action="/watches/${watch.id}/journal" class="stack"
      data-hx-post="/watches/${watch.id}/journal" data-hx-target="#journal" data-hx-swap="outerHTML">
      <label>New entry<textarea name="body" required maxlength="12000" rows="4"></textarea></label>
      <button class="button">Add entry</button></form>` : ''}
    ${entries.length ? `<ol class="journal-list">${entries.map((entry) => `<li><time datetime="${e(entry.created_at)}">${dateLabel(entry.created_at)}</time>
      <span>${e(entry.author_email)}</span><p class="prose">${e(entry.body)}</p></li>`).join('')}</ol>` :
      '<p class="muted">No journal entries yet.</p>'}</section>`;
}

export function watchDetail(watch: Watch, photos: Photo[], entries: Entry[], member: Member, message = '') {
  return `<p><a href="/">Back to collection</a></p>${notice(message)}
  <div class="detail-layout">
    <div><div class="detail-photos">${photos.length ? photos.map((photo) => `<figure>
      <a href="${photoUrl(photo)}" target="_blank" rel="noopener"><img src="${photoUrl(photo)}" alt="${e(photo.filename)}"></a>
      ${canEdit(member) ? photoActions(watch, photo) : ''}</figure>`).join('') : '<div class="watch-frame"><span class="photo-placeholder">No photo</span></div>'}</div>
      ${canEdit(member) ? photoUpload(`/watches/${watch.id}/upload`, true) : ''}
    </div><div><p class="manufacturer">${e(watch.manufacturer)}</p><h1>${e(watch.model)}</h1>
      ${canEdit(member) ? `<p><a class="button secondary" href="/watches/${watch.id}/edit">Edit watch</a></p>` : ''}
      <h2>Specifications</h2>${specList([['Reference', watch.reference], ['Dial color', watch.dial_color],
        ['Case material', watch.case_material], ['Movement', watch.movement_type], ['Caliber', watch.caliber],
        ['Lug width', watch.lug_width ? `${watch.lug_width} mm` : null]])}
      <h2>Ownership</h2>${specList([['Serial number', watch.serial_number], ['Purchase date', watch.purchase_date ? dateLabel(watch.purchase_date) : null],
        ['Purchase price', purchaseLabel(watch)]])}
    </div>
  </div>${watchJournal(watch, entries, member)}
  ${member.role === 'owner' ? `<form class="section" method="post" action="/watches/${watch.id}/delete" data-confirm="Permanently delete this watch and its journal and photos?">
    <button class="text-button danger">Permanently delete watch</button></form>` : ''}`;
}

export function issuePage(status: number, message: string, member?: Member | null) {
  const title = ({ 401: 'Sign in required', 403: 'Access denied', 404: 'Page not found' } as Record<number, string>)[status] ?? 'Request could not be completed';
  return page(title, `<section class="auth-panel"><h1>${title}</h1><p>${e(message)}</p>
    <a href="${status === 401 ? '/sign-in' : '/'}" class="button">${status === 401 ? 'Sign in' : 'Go to collection'}</a></section>`, member);
}

export function blogIndex(posts: Post[], member: Member | null) {
  return `<div class="page-heading"><h1>Blog</h1>${member?.role === 'owner' ? '<a href="/blog/manage" class="button secondary">Manage posts</a>' : ''}</div>
    ${posts.length ? `<div class="blog-index">${posts.map((post) => `<article><time datetime="${e(post.published_at)}">${dateLabel(post.published_at!)}</time>
      <h2><a href="/blog/${e(post.slug)}">${e(post.title)}</a></h2><p>${e(post.body.slice(0, 180))}${post.body.length > 180 ? '…' : ''}</p></article>`).join('')}</div>` :
      '<p class="muted">No posts have been published yet.</p>'}`;
}

export function blogPost(post: Post, preview = false) {
  const server = process.env.DISCORD_SERVER_ID ?? '';
  const channel = post.discord_channel_id || process.env.DISCORD_DEFAULT_CHANNEL_ID || '';
  const configured = /^\d{16,21}$/.test(server) && /^\d{16,21}$/.test(channel);
  const embed = `https://e.widgetbot.io/channels/${server}/${channel}`;
  const link = `https://discord.com/channels/${server}/${channel}`;
  const invite = process.env.DISCORD_INVITE_URL || '';
  const inviteValid = /^https:\/\/(?:discord\.gg\/|discord\.com\/invite\/)[\w-]+\/?$/.test(invite);
  return `<article class="article"><p><a href="${preview ? '/blog/manage' : '/blog'}">${preview ? 'Back to posts' : 'All posts'}</a></p>
    ${preview ? '<p class="notice">Preview</p>' : ''}
    <header><h1>${e(post.title)}</h1>${post.published_at ? `<time datetime="${e(post.published_at)}">${dateLabel(post.published_at)}</time>` : ''}</header>
    ${post.image_path ? `<img class="article-image" src="/media/blog/${post.id}" alt="Watch featured in ${e(post.title)}">` : ''}
    <div class="article-body prose">${e(post.body)}</div>
    ${!preview && post.discussion_enabled && configured ? `<details class="discussion" data-discord-embed="${embed}">
    <summary>Discussion</summary><div class="inline-actions"><a href="${link}" target="_blank" rel="noopener">Open in Discord</a>
    ${inviteValid ? `<a href="${e(invite)}" target="_blank" rel="noopener">Join the Discord server</a>` : ''}</div><div class="discussion-embed"></div></details>` : ''}
    </article>`;
}

export function blogAdmin(posts: Post[]) {
  return `<div class="page-heading"><h1>Manage posts</h1><a class="button" href="/blog/manage/new">New post</a></div>
  ${posts.length ? `<ul class="admin-list">${posts.map((post) => `<li><a href="/blog/manage/${post.id}">${e(post.title)}</a>
    <span>${post.published_at ? 'Published' : 'Draft'}</span></li>`).join('')}</ul>` : '<p class="muted">No drafts yet.</p>'}`;
}

export function blogForm(post?: Post, watches: Pick<Watch, 'id' | 'manufacturer' | 'model'>[] = [], message = '') {
  return `<p><a href="/blog/manage">Back to posts</a></p><h1>${post ? 'Edit post' : 'New post'}</h1>${notice(message)}
    <form class="stack editor" method="post" action="/blog/manage/${post?.id ?? 'new'}">
    <label>Title<input name="title" value="${e(post?.title)}" maxlength="160" required></label>
    <label>URL slug<input name="slug" value="${e(post?.slug)}" maxlength="120" pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="Generated from the title if left blank"></label>
    <label>Post<textarea name="body" rows="14" maxlength="100000" required>${e(post?.body)}</textarea></label>
    <label>Associated watch <select name="watch_id">${option('None', '', post?.watch_id ?? '')}${watches.map((watch) =>
      option(`${watch.manufacturer} ${watch.model}`, watch.id, post?.watch_id ?? '')).join('')}</select></label>
    <label class="check"><input type="checkbox" name="discussion_enabled"${post?.discussion_enabled ? ' checked' : ''}> Enable Discord discussion</label>
    <label>Discord channel ID (optional)<input name="discord_channel_id" value="${e(post?.discord_channel_id)}" inputmode="numeric" maxlength="21"></label>
    <div class="inline-actions"><button class="button" name="intent" value="save">${post?.published_at ? 'Save changes' : 'Save draft'}</button>
      ${post ? `<a href="/blog/manage/${post.id}/preview">Preview</a>
        ${post.published_at ? '<button class="button secondary" name="intent" value="unpublish">Unpublish</button>' :
          '<button class="button secondary" name="intent" value="publish">Publish</button>'}` : ''}
    </div></form>
    ${post ? `<section class="section"><h2>Public image</h2>
      ${post.image_path ? `<img class="editor-image" src="/media/blog/${post.id}" alt="Current blog image">
        <form method="post" action="/blog/manage/${post.id}/remove-image"><button class="text-button">Remove image</button></form>` : ''}
      ${photoUpload(`/blog/manage/${post.id}/upload`, false)}</section>` : ''}`;
}

export function sharing(member: Member, members: Member[], invites: { email: string; role: string }[], signup: string, message: string) {
  const role = (selected: string) => `<select name="role" aria-label="Access level">${option('Viewer', 'viewer', selected)}${option('Editor', 'editor', selected)}</select>`;
  return `<div class="page-heading"><h1>Sharing</h1><a class="button secondary" href="/export">Download collection</a></div>${notice(message)}
    <section class="section"><h2>Invite someone</h2><form action="/sharing/invite" method="post" class="inline-actions">
      <label>Email<input name="email" type="email" required maxlength="254"></label><label>Access${role('viewer')}</label>
      <button class="button">Create invitation</button></form>
      <p>After creating an invitation, share this link with the recipient. They must sign up with the invited email.</p>
      <p><a href="${e(signup)}">${e(signup)}</a></p>
    </section>
    <section class="section"><h2>Members</h2><ul class="admin-list">${members.map((entry) => `<li><span>${e(entry.email)}</span>
      ${entry.user_id === member.user_id ? '<span>Owner</span>' : `<div class="inline-actions">
        <form class="inline-actions" method="post" action="/sharing/member/${entry.user_id}/role">${role(entry.role)}<button class="text-button">Save role</button></form>
        <form method="post" action="/sharing/member/${entry.user_id}/revoke" data-confirm="Revoke this member’s access?"><button class="text-button danger">Revoke</button></form></div>`}</li>`).join('')}</ul></section>
    ${invites.length ? `<section class="section"><h2>Pending invitations</h2><ul class="admin-list">${invites.map((entry) => `<li><span>${e(entry.email)}</span>
      <span>${e(entry.role)}</span><form method="post" action="/sharing/cancel"><input type="hidden" name="email" value="${e(entry.email)}">
      <button class="text-button">Cancel invitation</button></form></li>`).join('')}</ul></section>` : ''}`;
}
