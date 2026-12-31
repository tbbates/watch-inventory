import { accuracyWarning, canEdit, canSeeMoney, dateLabel, displayFieldValue, dueText, signedSeconds, todayAction, todayIn, usedWord, wearStats, escape as e, includedLabels, isImageName, listKeys, money, orderFields, showChoices, statusLabels, purchasePrices, signedMoney, sourceLabels, tableColumns, valuationAmount } from './model.ts';
import type { AccuracyCheck, Attachment, Category, RotationRow, CategoryField, ColumnChoice, DueRow, Entry, Item, ItemPhoto, ItemValue, Member, CategoryRole, Post, Price, Role, ServiceRecord, Sharer, Tag, Valuation, ValueSummary } from './model.ts';
import { assistantLink, assistants } from './assistants.ts';
import type { Assistant } from './assistants.ts';
import type { InboxPhoto } from './inbox.ts';
import type { MergeCounts } from './merge.ts';
import { Marked } from 'marked';
import { createHash } from 'node:crypto';

type Authenticator = { id: string; friendly_name?: string; created_at: string };

// Raw HTML is escaped, images are dropped, and only http(s)/mailto links survive.
const md = new Marked({ gfm: true, breaks: true, renderer: {
  html: ({ text }) => e(text),
  image: ({ text }) => e(text),
  link(token) { return /^(https?:|mailto:)/i.test(token.href) ? false : this.parser.parseInline(token.tokens); },
} });

export function markdown(source: string) {
  return md.parse(source, { async: false });
}

// Hash of the rendered content; site.js reloads when a fresh copy differs.
export function liveStamp(content: string) {
  return `<span hidden data-live="${createHash('sha256').update(content).digest('hex').slice(0, 16)}"></span>`;
}

export function page(title: string, content: string, member?: Member | null, settingsOpen = false) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="htmx-config" content='{"allowEval":false,"allowScriptTags":false,"selfRequestsOnly":true}'>
<title>${e(title)} | Zeit Safe</title><link rel="icon" type="image/png" href="/favicon.png">
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#efece3">
<link rel="stylesheet" href="/site.css"><script defer src="/htmx.js"></script><script defer src="/site.js"></script>
<script>try { if (localStorage.getItem('sidebar') === 'collapsed') document.documentElement.classList.add('sidebar-collapsed'); } catch {}</script></head>
<body><a href="#main" class="skip-link">Skip to content</a><header class="site-header">
<button type="button" class="sidebar-toggle" aria-label="Toggle sidebar" aria-controls="sidebar" aria-expanded="true">
<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
<a class="wordmark" href="/">Zeit Safe</a>
${member ? '<form class="site-search" action="/search" role="search"><input type="search" name="q" aria-label="Search the collection" placeholder="Search" maxlength="200"></form>' : ''}</header>
<div class="shell"><aside id="sidebar" class="sidebar"><nav aria-label="Main navigation">
${member ? '<a href="/">Collection</a>' : ''}<a href="/blog">Blog</a>
${member ? '<a href="/categories">Categories</a>' : ''}
${member?.sharers?.length ? `<details class="shared"><summary>Shared with me</summary>${member.sharers
  .map((s) => `<a href="/shared/${e(s.user_id)}">${e(s.email)}</a>`).join('')}</details>` : ''}
${member?.role === 'owner' ? '<a href="/accounts">Accounts</a>' : ''}
${member ? `<details class="settings"${settingsOpen ? ' open' : ''}><summary>Settings</summary><a href="/rotation">Rotation</a><a href="/photos">Photos</a><a href="/report">Insurance report</a><a href="/tags">Tags</a>
<a href="/sharing">Sharing</a><a href="/mfa">Two-factor</a>
<a href="/assistant">Assistant</a>
<form action="/auth/sign-out" method="post"><button>Sign out</button></form></details>` : '<a href="/sign-in">Sign in</a>'}
</nav></aside><main id="main" class="container">${content}<footer class="site-footer"><a href="/privacy">Privacy</a></footer></main></div></body></html>`;
}

export function homePage() {
  return page('Know your collection', `<section class="home">
  <h1>Zeit Safe</h1><p class="home-tagline">Know what you own, what it's worth, and when it needs care.</p>
  <p>A private record of a watch collection and other valuables: photos, papers, receipts and history, kept in one place.</p>
  <div class="inline-actions"><a class="button" href="/sign-in">Sign in</a><a class="button secondary" href="/blog">Read the blog</a></div>
  <ul class="home-features">
    <li><h2>Ready for the insurer</h2><p>One click prints a report of each item or the whole collection, with photos, serials, receipts and current value.</p></li>
    <li><h2>Value and care</h2><p>Track what each piece is worth over time, its service history, wear and accuracy, with email reminders when service is due.</p></li>
    <li><h2>Shared on your terms</h2><p>Invite family or a partner to view or edit only the categories you choose.</p></li>
    <li><h2>Locked down</h2><p>Two-factor sign-in, invitation-only accounts and a full backup you can download and restore.</p></li>
  </ul></section>`);
}

const contact = 'safe@zeitsafe.com';

export function privacyPage(member?: Member | null) {
  return page('Privacy', `<article class="privacy"><h1>Privacy</h1>
  <p>Zeit Safe is a private collection app. Accounts are by invitation only. Nothing here is sold or used for advertising.</p>
  <h2>What is stored</h2>
  <p>Your email address and sign-in details, and the collection itself: items, fields, photos, files and links, journal entries, values,
  service records, wear and accuracy logs, tags and blog posts.</p>
  <h2>Who can see it</h2>
  <ul><li>The collection owner sees everything.</li>
  <li>Invited members see only the categories they are given, as a viewer, auditor or editor.
    Auditors see everything in a category; viewers see everything except purchase prices and values.</li>
  <li>Apps the owner connects (eg: Claude through the Zeit Safe connector) can read the collection, add items, wishlist items,
  journal entries, tags, links and photos, and file photos from the member's inbox. When asked to list inbox photos they receive
  small previews. They cannot delete anything except photos in the member's own inbox.</li>
  <li>Photos in a member's inbox are visible only to that member until they move them.</li>
  <li>Blog posts are public once published.</li></ul>
  <h2>Services that handle it</h2>
  <ul><li><strong>Supabase</strong> stores the database and files and handles sign-in.</li>
  <li><strong>Vercel</strong> hosts the site and keeps short-lived request logs.</li>
  <li><strong>Proton Mail</strong> sends service reminder emails.</li>
  <li><strong>The chat assistant a member chooses</strong> (eg: Claude, ChatGPT, Grok or Gemini) receives a prompt with an item's
  title, category and blank detail names, or a category name, only when the member opens or pastes it. Anything else it reads
  goes through the Zeit Safe connector, as above.</li>
  <li><strong>GitHub</strong>, through utterances, loads blog comments only when you open a post's discussion.</li></ul>
  <p>Fonts and scripts are served from this site, so no other service sees your visit.</p>
  <h2>Cookies</h2>
  <p>One sign-in session cookie, and a browser setting that remembers whether the sidebar is collapsed. No tracking or analytics.</p>
  <h2>Your data</h2>
  <p>The owner can download a full backup of the collection at any time, and delete items, files or the whole collection.
  Members can ask the owner to remove their access or their account.</p>
  <h2>Contact</h2>
  <p>Questions or requests: <a href="mailto:${contact}">${contact}</a>.</p></article>`, member);
}

export function notice(message: string, error = false) {
  return message ? `<p class="notice${error ? ' error' : ''}" role="${error ? 'alert' : 'status'}">${e(message)}</p>` : '';
}

const nextField = (next: string) => next ? `<input type="hidden" name="next" value="${e(next)}">` : '';

export function authPage(mode: string, message: string, email: string, next = '') {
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
    <form action="${action}" method="post" class="stack">${mode === '/sign-in' ? nextField(next) : ''}
    ${emailField ? `<label>Email <input type="email" name="email" value="${e(email)}" autocomplete="email" required></label>` : ''}
    ${passwordField ? `<label>Password <input type="password" name="password" autocomplete="${mode === '/sign-in' ? 'current-password' : 'new-password'}"
      ${mode === '/sign-in' ? '' : 'minlength="8"'} required></label>` : ''}
    <button class="button">${button}</button></form>
    ${mode === '/sign-in' ? '<p><a href="/forgot-password">Forgot password?</a></p>' : '<p><a href="/sign-in">Back to sign in</a></p>'}</section>`);
}

export function confirmPage(hash: string, type: string, recovery: boolean) {
  const title = recovery ? 'Reset your password' : 'Confirm your email';
  return page(title, `<section class="auth-panel"><h1>${title}</h1>
    <form method="post" action="/auth/confirm" class="stack"><input type="hidden" name="token_hash" value="${e(hash)}">
    <input type="hidden" name="type" value="${e(type)}"><input type="hidden" name="recovery" value="${recovery ? '1' : ''}">
    <button class="button">Continue</button></form></section>`);
}

function option(label: string, key: string, selected: string) {
  return `<option value="${e(key)}"${key === selected ? ' selected' : ''}>${e(label)}</option>`;
}

export function issuePage(status: number, message: string, member?: Member | null) {
  const title = ({ 401: 'Sign in required', 403: 'Access denied', 404: 'Page not found' } as Record<number, string>)[status] ?? 'Request could not be completed';
  return page(title, `<section class="auth-panel"><h1>${title}</h1><p>${e(message)}</p>
    <a href="${status === 401 ? '/sign-in' : '/'}" class="button">${status === 401 ? 'Sign in' : 'Go to collection'}</a></section>`, member);
}

// ---- Categories (chooser + management) ----

export type CollectionTotals = { byCategory: Map<string, ValueSummary>; overall: ValueSummary };

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function valueNotes(s: ValueSummary) {
  return [s.atCost ? `${plural(s.atCost, 'item', 'items')} counted at purchase price` : '',
    s.missing ? `${plural(s.missing, 'item has', 'items have')} no value or purchase price` : ''].filter(Boolean).join('. ');
}

const gainText = (r: ValueSummary['rows'][number]) => r.gain === null ? '' : signedMoney(r.gain, r.currency);

function valueSummaryLine(s?: ValueSummary) {
  if (!s?.rows.length) return '';
  const notes = valueNotes(s);
  return `<details class="value-summary"><summary>Value</summary><p>${s.rows.map((r) => `<strong>${e(money(r.value, r.currency))}</strong>${r.gain === null ? ''
    : ` (${e(gainText(r))})`}`).join(', ')}${notes ? ` <span class="muted">${e(notes)}.</span>` : ''}</p></details>`;
}

// Sortable tables: site.js sorts by data-sort when present, else the cell text.
const sortButton = (label: string) => `<button type="button" class="text-button" data-sort>${e(label)}</button>`;
const sortHead = (label: string) => `<th>${sortButton(label)}</th>`;
// Drag handle; site.js moves the closest [data-column], and arrow keys move it one place.
const moveHandle = (label: string) => `<button type="button" class="move-handle" data-move aria-label="Move ${e(label)}" title="Drag to move">⠿</button>`;
const sortKey = (key: string | number | null | undefined) => key == null || key === '' ? '' : ` data-sort="${e(String(key))}"`;
const fieldSortKey = (field: CategoryField, v: ItemValue | undefined) => !v ? ''
  : field.field_type === 'money' || field.field_type === 'number' ? sortKey(v.value_number)
  : field.field_type === 'date' ? sortKey(v.value_date)
  : field.field_type === 'boolean' ? sortKey(v.value_bool ? 1 : 0) : '';

function valueTable(categories: Category[], totals?: CollectionTotals) {
  if (!totals?.overall.rows.length) return '';
  const single = (s: ValueSummary, key: 'value' | 'gain') => s.rows.length === 1 ? sortKey(s.rows[0][key]) : '';
  const cells = (s: ValueSummary) => `<td${single(s, 'value')}>${s.rows.map((r) => e(money(r.value, r.currency))).join('<br>')}</td>
    <td${single(s, 'gain')}>${s.rows.map((r) => e(gainText(r)) || '—').join('<br>')}</td>`;
  const rows = categories.flatMap((c) => {
    const s = totals.byCategory.get(c.id);
    return s?.rows.length ? [`<tr><td><a href="/c/${c.id}">${e(c.name)}</a></td>${cells(s)}</tr>`] : [];
  });
  const notes = valueNotes(totals.overall);
  return `<details class="section value-section"><summary><h2>Value</h2></summary><div class="table-wrap"><table class="value-table">
    <thead><tr>${sortHead('Category')}${sortHead('Current value')}${sortHead('Gain or loss')}</tr></thead>
    <tbody>${rows.join('')}</tbody><tfoot><tr><th>Overall</th>${cells(totals.overall)}</tr></tfoot></table></div>
    <p class="muted">Gain or loss compares current value with purchase price, for items valued in the currency they were bought in.${notes ? ` ${e(notes)}.` : ''}</p></details>`;
}

export type AccuracyAlert = { item: Item; average: number };

function dueSection(rows: DueRow[], alerts: AccuracyAlert[] = []) {
  if (!rows.length && !alerts.length) return '';
  return `<section class="section"><h2>Due soon</h2><ul class="admin-list">${rows.map((r) => `<li>
    <a href="/c/${e(r.item.category_id)}/${e(r.item.id)}#service">${e(r.item.title)}</a>
    <span class="${r.overdue ? 'overdue' : 'muted'}">${e(dueText(r.kind, r.due_on, r.overdue))}</span></li>`).join('')}${alerts.map((a) => `<li>
    <a href="/c/${e(a.item.category_id)}/${e(a.item.id)}#accuracy">${e(a.item.title)}</a>
    <span class="overdue">Running ${e(signedSeconds(a.average))} over the last 3 checks</span></li>`).join('')}</ul></section>`;
}

export function categoryGrid(member: Member, categories: Category[], totals?: CollectionTotals, due: DueRow[] = [], alerts: AccuracyAlert[] = [],
  sharer?: Sharer) {
  return `<div class="page-heading"><h1>${sharer ? `Shared by ${e(sharer.email)}` : 'My Collection'}</h1></div>
  ${categories.length ? `<div class="category-grid">${categories.map((c) => {
    const iconOnly = c.hide_name && c.icon_path;
    return `<a class="category-card" href="/c/${c.id}"${iconOnly ? ` aria-label="${e(c.name)}"` : ''}>
    ${c.icon_path ? `<div class="category-icon"><img src="/icon/${c.id}" alt="${e(c.icon_title || (iconOnly ? c.name : ''))}"${c.icon_title ? ` title="${e(c.icon_title)}"` : ''} loading="lazy"></div>` : ''}
    ${iconOnly ? '' : `<h2>${e(c.name)}</h2>`}</a>`;
  }).join('')}</div>` :
    `<div class="empty"><h2>No categories yet</h2>${sharer ? '' : '<a class="button" href="/categories/new">Add a category</a>'}</div>`}
  ${dueSection(due, alerts)}${valueTable(categories, totals)}`;
}

export function categoryManage(categories: Category[]) {
  return `<div class="page-heading"><h1>Manage categories</h1><a class="button" href="/categories/new">New category</a></div>
  ${categories.length ? `<ul class="admin-list">${categories.map((c) => `<li><a href="/categories/${c.id}">${e(c.name)}</a></li>`).join('')}</ul>`
    : '<p class="muted">No categories yet.</p>'}`;
}

const typeChoices: [string, string][] = [
  ['text', 'Text'], ['number', 'Number'], ['date', 'Date'], ['money', 'Money'], ['boolean', 'Yes/No'], ['select', 'Dropdown'],
];

export function categoryEditor(category?: Category, fields: CategoryField[] = [], message = '') {
  if (!category) {
    return `<p><a href="/categories">Back to categories</a></p><h1>New category</h1>${notice(message, !!message)}
      <form method="post" action="/categories/new" class="stack">
      <label>Name<input name="name" maxlength="80" required></label>
      <button class="button">Create category</button></form>`;
  }
  return `<p><a href="/categories">Back to categories</a></p><h1>Edit ${e(category.name)}</h1>${notice(message)}
    <form method="post" action="/categories/${category.id}" class="stack category-settings">
      <label>Name<input name="name" value="${e(category.name)}" maxlength="80" required></label>
      <label>Icon title (tooltip and alt text for the icon)<input name="icon_title" value="${e(category.icon_title ?? '')}" maxlength="120"></label>
      <label class="check"><input type="checkbox" name="hide_name"${category.hide_name && category.icon_path ? ' checked' : ''}${category.icon_path ? '' : ' disabled'}> Show only the icon (hide the name on the collection)</label>
      ${category.icon_path ? '' : '<p class="muted">Upload an icon below to turn this on.</p>'}
      <label>Today Action Text<input name="today_action" value="${e(category.today_action ?? '')}" maxlength="60" placeholder="Wore it today"></label>
      <label class="check"><input type="checkbox" name="tracks_accuracy"${category.tracks_accuracy ? ' checked' : ''}> Track accuracy in seconds per day (watches)</label>
      <button class="button secondary">Save</button></form>
    <section class="section"><h2>Icon</h2>
      ${category.icon_path ? `<div class="icon-preview"><img class="editor-image" src="/icon/${category.id}" alt="Current icon">
        <form method="post" action="/categories/${category.id}/remove-icon" data-confirm="Remove this icon?"><button class="photo-x" aria-label="Remove icon">&times;</button></form></div>`
        : '<p class="muted">No icon yet.</p>'}
      <form class="upload-form" data-upload="/categories/${category.id}/upload"><label>Upload icon
        <input type="file" name="photos" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/avif" required></label>
        <button class="button secondary">Upload</button><progress hidden></progress><p class="upload-status" role="status"></p></form></section>
    <section class="section"><h2>Fields</h2>
      ${fields.length ? `<ul class="admin-list">${fields.map((f) => `<li><span>${e(f.label)} <span class="muted">(${e(f.field_type)})</span></span>
        <form method="post" action="/categories/${category.id}/fields/${f.id}/delete" data-confirm="Remove this field and its values?">
        <button class="text-button danger">Remove</button></form></li>`).join('')}</ul>` : '<p class="muted">No fields yet.</p>'}
      <form method="post" action="/categories/${category.id}/fields" class="inline-actions">
        <label>Label<input name="label" maxlength="80" required></label>
        <label>Type<select name="field_type">${typeChoices.map(([k, l]) => option(l, k, 'text')).join('')}</select></label>
        <label>Options (dropdown, comma-separated)<input name="options" maxlength="500"></label>
        <label class="check"><input type="checkbox" name="required"> Required</label>
        <button class="button">Add field</button></form></section>
    <form class="section" method="post" action="/categories/${category.id}/delete" data-confirm="Delete this category and every item in it?">
      <button class="text-button danger">Delete category</button></form>`;
}

// ---- Items ----

const photoUrl = (photo: ItemPhoto) => `/media/item/${photo.id}`;
const thumbUrl = (photo: ItemPhoto) => `/media/item/${photo.id}${photo.thumb_path ? '?thumb' : ''}`;

function collectionLink(categoryId: string, params: URLSearchParams, updates: Record<string, string>, label: string, active = false) {
  const updated = new URLSearchParams(params);
  for (const [key, entry] of Object.entries(updates)) updated.set(key, entry);
  const href = e(`/c/${categoryId}?${updated}`);
  return `<a href="${href}" data-hx-get="${href}" data-hx-target="#collection" data-hx-select="#collection" data-hx-swap="outerHTML" data-hx-push-url="true"
    ${active ? ' aria-current="true"' : ''}>${label}</a>`;
}

export function itemList(member: Member, category: Category, fields: CategoryField[], items: Item[], values: ItemValue[], photos: ItemPhoto[], params: URLSearchParams, total: number, pageNumber: number, pageSize: number, attachments: Attachment[] = [],
  tags = new Map<string, Tag[]>(), filterTags: Tag[] = [], summary?: ValueSummary, wornToday = new Set<string>(), choice: ColumnChoice | null = null) {
  const table = params.get('view') === 'table';
  const columns = tableColumns(fields, choice);
  const exportParams = new URLSearchParams();
  for (const key of listKeys) if (params.get(key)) exportParams.set(key, params.get(key)!);
  const byItem = new Map<string, Map<string, ItemValue>>();
  for (const v of values) {
    if (!byItem.has(v.item_id!)) byItem.set(v.item_id!, new Map());
    byItem.get(v.item_id!)!.set(v.field_id, v);
  }
  const covers = new Map<string, ItemPhoto>();
  for (const p of photos) if (!covers.has(p.item_id) || p.is_cover) covers.set(p.item_id, p);
  const editable = canEdit(member, category.id);
  const listUrl = `/c/${category.id}${params.size ? `?${params}` : ''}`;
  const addButton = editable ? `<a class="button" href="/c/${category.id}/new">Add to ${e(category.name)}</a>` : '';

  const contents = !items.length
    ? `<div class="empty"><h2>${total === 0 && !params.get('q') && !params.get('tag') && !params.get('show') ? `No items in ${e(category.name)} yet` : 'No matching items'}</h2>${addButton}</div>`
    : table
      ? `<div class="table-wrap"><table><thead><tr>${sortHead('Name')}${columns.map((f) => `<th data-column="${f.id}">${moveHandle(f.label)}${sortButton(f.label)}</th>`).join('')}</tr></thead>
        <tbody>${items.map((item) => `<tr><td><a href="/c/${category.id}/${item.id}">${e(item.title)}</a>${statusBadge(item)}${tagChips(tags.get(item.id))}</td>
        ${columns.map((f) => { const v = byItem.get(item.id)?.get(f.id); return `<td${fieldSortKey(f, v)}>${e(displayFieldValue(f, v))}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`
      : `<div class="gallery">${items.map((item) => {
        const cover = covers.get(item.id);
        return `<div class="card-wrap"><a href="/c/${category.id}/${item.id}" class="watch-card"><div class="watch-frame">${cover
          ? `<img src="${thumbUrl(cover)}" alt="${e(item.title)}" loading="lazy">` : '<span class="photo-placeholder">No photo</span>'}</div>
          <div class="watch-caption"><h2>${e(item.title)}</h2>${statusBadge(item)}${tagLabels(tags.get(item.id))}</div></a>${editable && (item.status ?? 'owned') === 'owned'
          ? cornerWear(`/c/${category.id}/${item.id}`, wornToday.has(item.id), todayAction(category), listUrl) : ''}</div>`;
      }).join('')}</div>`;
  const pages = Math.ceil(total / pageSize);

  return `<div class="page-heading"><h1>${e(category.name)}</h1><div class="inline-actions">
    <a class="button secondary" href="/c/${category.id}/report">Insurance report</a>${addButton}</div></div>
  ${valueSummaryLine(summary)}
  <section id="collection" data-hx-history="false">
  <form class="filters" action="/c/${category.id}" method="get" data-hx-get="/c/${category.id}" data-hx-target="#collection" data-hx-select="#collection"
    data-hx-swap="outerHTML" data-hx-push-url="true">
    <input type="hidden" name="view" value="${table ? 'table' : 'gallery'}">
    <label class="search">Search <input type="search" name="q" value="${e(params.get('q'))}" placeholder="Name"></label>
    <label>Sort by <select name="sort">${[['Recently added', 'recent'], ['Name', 'title']]
      .map(([label, key]) => option(label, key, params.get('sort') ?? 'recent')).join('')}</select></label>
    <label>Show <select name="show">${showChoices.map(([key, label]) => option(label, key, params.get('show') ?? 'collection')).join('')}</select></label>
    ${filterTags.length ? `<label>Tag <select name="tag"><option value="">Any</option>${filterTags
      .map((t) => option(t.name, t.id, params.get('tag') ?? '')).join('')}</select></label>` : ''}
    <div class="filter-actions"><button class="button secondary">Apply</button><a href="/c/${category.id}">Clear</a></div>
  </form><div class="collection-toolbar"><p>${total} ${total === 1 ? 'item' : 'items'}</p><div class="view-switch">
    ${collectionLink(category.id, params, { view: 'gallery' }, 'Gallery', !table)}${collectionLink(category.id, params, { view: 'table' }, 'Table', table)}
  </div></div>
  ${table ? `<div class="table-tools"><details class="column-picker"><summary>Columns</summary>
    <form method="post" action="/c/${category.id}/columns" data-columns>
    ${[...listKeys, 'page'].map((key) => params.get(key) ? `<input type="hidden" name="${key}" value="${e(params.get(key))}">` : '').join('')}
    <ul>${orderFields(fields, choice).map((f) => `<li data-column="${f.id}">${moveHandle(f.label)}<input type="hidden" name="order" value="${f.id}">
      <label class="check"><input type="checkbox" name="cols" value="${f.id}"${columns.includes(f) ? ' checked' : ''}> ${e(f.label)}</label></li>`).join('')}</ul>
    <button class="button secondary">Save columns</button></form></details><span class="muted" role="status" data-columns-status></span>
    <a class="button secondary" href="${e(`/c/${category.id}/export?${exportParams}`)}" download>Export to Excel</a></div>` : ''}
  ${contents}
  ${pages > 1 ? `<nav class="pagination" aria-label="Item pages">
    ${pageNumber > 1 ? collectionLink(category.id, params, { page: String(pageNumber - 1) }, 'Previous') : ''}
    <span>Page ${pageNumber} of ${pages}</span>
    ${pageNumber < pages ? collectionLink(category.id, params, { page: String(pageNumber + 1) }, 'Next') : ''}
  </nav>` : ''}
  </section>${attachmentsSection(`/c/${category.id}/attachments`, attachments, editable)}`;
}

export function assistantSettings(current: Assistant, connector: string, message?: string) {
  const options = (Object.keys(assistants) as Assistant[]).map((a) => `<label class="check"><input type="radio" name="assistant" value="${a}"${
    a === current ? ' checked' : ''}> ${e(assistants[a].label)}</label><p><small>${e(assistants[a].note)}</small></p>`).join('');
  return `<div class="page-heading"><h1>Assistant</h1></div>${message ? notice(message) : ''}
  <p>Update from the web and Suggest similar open your chat assistant with a ready prompt. It does the work through the
  Zeit Safe connector, on your own plan.</p>
  <p>Connector URL: <code>${e(connector)}</code></p>
  <form method="post" action="/assistant">${options}<button class="button">Save</button></form>`;
}

export function askButtons(assistant: Assistant, prompt: string) {
  const link = assistantLink(assistant, prompt);
  return `<p class="inline-actions">${link ? `<a class="button secondary" href="${e(link)}" target="_blank" rel="noopener noreferrer">Ask ${
    e(assistants[assistant].label)}</a>` : ''}<button type="button" class="button secondary" data-copy="${e(prompt)}">Copy prompt</button></p>`;
}

export const suggestSection = (ask: string) => `<section id="suggestions" class="section"><h2>Similar to your collection</h2>
  <p>Ask your assistant for lesser-known makers, artists or models like the ones you hold. It can save picks to your wishlist.</p>${ask}</section>`;

function fieldInput(field: CategoryField, v?: ItemValue) {
  const id = field.id;
  if (field.field_type === 'boolean') {
    return `<label class="check"><input type="checkbox" name="${id}"${v?.value_bool ? ' checked' : ''}> ${e(field.label)}</label>`;
  }
  if (field.field_type === 'select') {
    return `<label>${e(field.label)}<select name="${id}"${field.required ? ' required' : ''}>${option('—', '', v?.value_text ?? '')}
      ${(field.options ?? []).map((o) => option(o, o, v?.value_text ?? '')).join('')}</select></label>`;
  }
  if (field.field_type === 'money') {
    return `<label>${e(field.label)}<input type="number" name="${id}" value="${e(v?.value_number ?? '')}" step="0.01" min="0" inputmode="decimal"${field.required ? ' required' : ''}></label>
      <label>${e(field.label)} currency<input name="${id}_currency" value="${e(v?.value_currency ?? 'USD')}" maxlength="3"></label>`;
  }
  const type = field.field_type === 'number' ? 'number' : field.field_type === 'date' ? 'date' : 'text';
  const raw = field.field_type === 'number' ? v?.value_number : field.field_type === 'date' ? v?.value_date : v?.value_text;
  return `<label>${e(field.label)}<input type="${type}" name="${id}" value="${e(raw ?? '')}"
    ${type === 'number' ? 'step="0.01" min="0" inputmode="decimal"' : ''} ${type === 'text' ? 'maxlength="10000"' : ''}${field.required ? ' required' : ''}></label>`;
}

export function inboxPage(photos: InboxPhoto[], items: { id: string; label: string }[], posts: { id: string; title: string }[] | null, message?: string) {
  const figures = photos.map((p) => `<figure><label><input type="checkbox" name="photo" value="${p.id}">
    <img src="/media/inbox/${p.id}?thumb" alt="${e(p.filename)}" loading="lazy"${p.thumb_path ? '' : ` data-make-thumb="${p.id}"`}></label>
    <figcaption>${e(p.filename)}</figcaption></figure>`).join('');
  const itemOptions = items.map((i) => `<option value="${i.id}">${e(i.label)}</option>`).join('');
  const blogOptions = (posts ?? []).map((p) => `<option value="blog:${p.id}">Blog image: ${e(p.title)}</option>`).join('');
  const move = photos.length ? `<form method="post" action="/photos/move" id="inbox-move">
    <div class="detail-photos">${figures}</div>
    <label>Item <select name="item"><option value="">Choose an item</option>${itemOptions}</select></label>
    <label>Add as <select name="to"><option value="photos">Item photos</option><option value="journal">New journal entry</option>
      <option value="attachment">Item attachment</option>${blogOptions}</select></label>
    <label>Journal text <input name="note" maxlength="12000" placeholder="Optional, for a new journal entry"></label>
    <button class="button">Move selected</button>
    <button class="button secondary" name="action" value="delete" data-confirm="Delete the selected photos?">Delete selected</button></form>`
    : '<p>No photos yet. Photos you add here stay private to you until you move them.</p>';
  return `<div class="page-heading"><h1>Photos</h1></div>${message ? notice(message) : ''}
  <p>Add photos here, then move them to an item, a journal entry or an attachment. Only you can see them.</p>
  ${photoUpload('/photos/upload', true)}${photoFromUrl('/photos')}${move}`;
}

export function itemForm(category: Category, fields: CategoryField[], current?: { item: Item; values: ItemValue[] }, message = '', note = '') {
  const item = current?.item;
  const byField = new Map((current?.values ?? []).map((v) => [v.field_id, v]));
  const action = item?.id ? `/c/${category.id}/${item.id}/edit` : `/c/${category.id}/new`;
  const back = item?.id ? `/c/${category.id}/${item.id}` : `/c/${category.id}`;
  return `<p><a href="${back}">${item?.id ? 'Back to item' : `Back to ${e(category.name)}`}</a></p>
    <h1>${item?.id ? 'Edit item' : `Add to ${e(category.name)}`}</h1>${notice(message, !!message)}${note ? notice(note) : ''}
    <form method="post" action="${action}" class="edit-form">
      <label>Name<input name="title" value="${e(item?.title ?? '')}" maxlength="160" required></label>
      ${fields.map((f) => fieldInput(f, byField.get(f.id))).join('')}
      <div class="span-all"><button class="button">Save item</button></div>
    </form>`;
}

export function photoUpload(endpoint: string, multiple: boolean) {
  return `<form class="upload-form" data-upload="${endpoint}"${multiple ? ' data-thumbs' : ''}><label>${multiple ? 'Add photos' : 'Upload a blog image'}
    <input type="file" name="photos" accept="image/jpeg,image/png,image/webp,image/avif,image/gif" ${multiple ? 'multiple' : ''} required></label>
    ${multiple ? '<label class="button secondary">Take a photo<input type="file" name="camera" accept="image/*" capture="environment" class="visually-hidden"></label>' : ''}
    <button class="button secondary">Upload</button><progress hidden></progress><p class="upload-status" role="status"></p>
    <noscript>Enable JavaScript to upload photos.</noscript></form>`;
}

// Server fetches the image; with an item it goes straight to that item's photos.
export function photoFromUrl(next: string, itemId?: string) {
  return `<form class="upload-form" method="post" action="/photos/url"><input type="hidden" name="next" value="${e(next)}">
    ${itemId ? `<input type="hidden" name="item" value="${itemId}">` : ''}
    <label>Photo from a URL<input type="url" name="url" placeholder="https://" maxlength="2000" required></label>
    <button class="button secondary">Add</button></form>`;
}

function photoActions(categoryId: string, item: Item, photo: ItemPhoto) {
  const base = `/c/${categoryId}/${item.id}/photos/${photo.id}`;
  return `<input class="photo-pick" type="checkbox" name="photo" value="${photo.id}" form="bulk-remove" aria-label="Select photo">
    <form class="photo-remove" method="post" action="${base}/remove" data-confirm="Remove this photo?">
      <button class="photo-x" aria-label="Remove photo">&times;</button></form>
    <form class="photo-cover" method="post" action="${base}/cover">
      <button class="text-button" ${photo.is_cover ? 'disabled' : ''}>${photo.is_cover ? 'Cover photo' : 'Set as cover'}</button></form>`;
}

function attachmentList(base: string, attachments: Attachment[], editable: boolean) {
  if (!attachments.length) return '';
  return `<ul class="attachments">${attachments.map((a) => `<li>${a.path
    ? `<a href="/files/${a.id}">${e(a.filename)}</a>`
    : `<a href="${e(a.url)}" target="_blank" rel="noopener noreferrer">${e(a.label || a.url)}</a>`}
    ${editable ? `<form method="post" action="${base}/${a.id}/remove" data-confirm="Remove this ${a.path ? 'file' : 'link'}?">
      <button class="text-button danger">Remove</button></form>` : ''}</li>`).join('')}</ul>`;
}

function attachmentForms(base: string, entryId = '') {
  return `<form class="upload-form" data-upload="${base}/upload${entryId ? `?entry=${entryId}` : ''}"><label>Add files
    <input type="file" name="files" multiple required></label>
    <button class="button secondary">Upload</button><progress hidden></progress><p class="upload-status" role="status"></p>
    <noscript>Enable JavaScript to upload files.</noscript></form>
    <form class="upload-form" method="post" action="${base}/link">${entryId ? `<input type="hidden" name="entry" value="${entryId}">` : ''}
    <label>URL<input type="url" name="url" required maxlength="2000" placeholder="https://"></label>
    <label>Label<input name="label" maxlength="160" placeholder="Optional"></label>
    <button class="button secondary">Add link</button></form>`;
}

// Journal entry attachments: images as a gallery (cover first and full width), the rest as a list.
function entryAttachments(base: string, attachments: Attachment[], editable: boolean) {
  const images = attachments.filter((a) => a.path && isImageName(a.filename))
    .sort((a, b) => Number(b.is_cover) - Number(a.is_cover));
  const others = attachments.filter((a) => !images.includes(a));
  return `${images.length ? `<div class="detail-photos entry-photos">${images.map((a) => `<figure${a.is_cover ? ' class="cover"' : ''}>
    <a href="/files/${a.id}?view" target="_blank" rel="noopener"><img src="/files/${a.id}?view" alt="${e(a.filename)}" loading="lazy"></a>
    ${editable ? `<form class="photo-remove" method="post" action="${base}/${a.id}/remove" data-confirm="Remove this image?">
      <button class="photo-x" aria-label="Remove image">&times;</button></form>
    <form class="photo-cover" method="post" action="${base}/${a.id}/cover">
      <button class="text-button" ${a.is_cover ? 'disabled' : ''}>${a.is_cover ? 'Cover image' : 'Set as cover'}</button></form>` : ''}
    </figure>`).join('')}</div>` : ''}${attachmentList(base, others, editable)}`;
}

function attachmentsSection(base: string, attachments: Attachment[], editable: boolean) {
  return `<section class="section" id="attachments"><h2>Files &amp; links</h2>
    ${attachmentList(base, attachments, editable) || '<p class="muted">No files or links yet.</p>'}
    ${editable ? attachmentForms(base) : ''}</section>`;
}

export function itemJournal(categoryId: string, item: Item, entries: Entry[], attachments: Attachment[], member: Member) {
  const editable = canEdit(member, item.category_id);
  const base = `/c/${categoryId}/${item.id}/attachments`;
  return `<section class="section" id="journal"><h2>Journal</h2>
    ${editable ? `<form method="post" action="/c/${categoryId}/${item.id}/journal" class="stack"
      data-hx-post="/c/${categoryId}/${item.id}/journal" data-hx-target="#journal" data-hx-swap="outerHTML">
      <label>New entry<textarea name="body" required maxlength="12000" rows="4"></textarea></label>
      <button class="button">Add entry</button></form>` : ''}
    ${entries.length ? `<ol class="journal-list">${entries.map((entry) => `<li id="entry-${e(entry.id)}"><time datetime="${e(entry.created_at)}">${dateLabel(entry.created_at)}</time>
      <span>${e(entry.author_email)}</span><div class="markdown">${markdown(entry.body)}</div>
      ${entryAttachments(base, attachments.filter((a) => a.entry_id === entry.id), editable)}
      ${editable ? `<details class="attach"><summary>Edit entry</summary><form method="post" action="/c/${categoryId}/${item.id}/journal/${entry.id}" class="stack">
        <textarea name="body" required maxlength="12000" rows="4" aria-label="Entry text">${e(entry.body)}</textarea>
        <button class="button secondary">Save entry</button></form></details>` : ''}
      ${editable ? `<details class="attach"><summary>Add images, files, or links</summary>${attachmentForms(base, entry.id)}</details>` : ''}</li>`).join('')}</ol>` :
      '<p class="muted">No journal entries yet.</p>'}</section>`;
}

function valueSection(base: string, history: Valuation[], paid: Price | undefined, editable: boolean) {
  const current = history[0];
  const gain = current && paid?.currency === current.currency ? Number(current.amount) - paid.amount : null;
  const today = new Date().toISOString().slice(0, 10);
  return `<section class="section" id="value"><h2>Value</h2>
    ${current ? `<p class="current-value">Current value <strong>${e(valuationAmount(current))}</strong>
      <span class="muted">as of ${e(dateLabel(current.as_of))}, ${e(sourceLabels[current.source])}</span>
      ${gain === null ? '' : `<span>${e(signedMoney(Math.round(gain * 100) / 100, current.currency))} since purchase</span>`}</p>`
      : '<p class="muted">No value recorded.</p>'}
    ${history.length ? `<div class="table-wrap"><table><thead><tr>${sortHead('As of')}${sortHead('Value')}${sortHead('Source')}${sortHead('Note')}${editable ? '<th></th>' : ''}</tr></thead>
      <tbody>${history.map((v) => `<tr><td${sortKey(v.as_of)}>${e(dateLabel(v.as_of))}</td><td${sortKey(v.amount)}>${e(valuationAmount(v))}</td><td>${e(sourceLabels[v.source])}</td><td>${e(v.note)}</td>
      ${editable ? `<td><form method="post" action="${base}/${e(v.id)}/delete" data-confirm="Delete this value?">
        <button class="text-button danger">Delete</button></form></td>` : ''}</tr>`).join('')}</tbody></table></div>` : ''}
    ${editable ? `<form method="post" action="${base}" class="inline-actions">
      <label>Amount <input type="number" name="amount" step="0.01" min="0" inputmode="decimal" required></label>
      <label>Currency <input name="currency" value="${e(current?.currency ?? paid?.currency ?? 'USD')}" maxlength="3" required></label>
      <label>As of <input type="date" name="as_of" value="${today}" max="${today}" required></label>
      <label>Source <select name="source">${option('Appraisal', 'appraisal', 'market')}${option('Market check', 'market', 'market')}</select></label>
      <label>Note <input name="note" maxlength="500" placeholder="Optional"></label>
      <button class="button secondary">Add value</button></form>` : ''}</section>`;
}

function statusBadge(item: Item) {
  return item.status && item.status !== 'owned' ? `<span class="status">${e(statusLabels[item.status])}</span>` : '';
}

function statusSection(base: string, item: Item, editable: boolean) {
  const status = item.status ?? 'owned';
  const included = item.included ?? [];
  const went = [e(item.departed_to), item.departed_on ? e(dateLabel(item.departed_on)) : ''].filter(Boolean).join(', ');
  return `<section class="section" id="status"><h2>Status and provenance</h2>
    <dl class="specs"><div><dt>Status</dt><dd>${e(statusLabels[status])}</dd></div>
    <div><dt>Came from</dt><dd>${e(item.acquired_from) || '<span class="muted">Not recorded</span>'}</dd></div>
    ${went ? `<div><dt>Went to</dt><dd>${went}</dd></div>` : ''}
    <div><dt>Included</dt><dd>${e(included.map((k) => includedLabels[k] ?? k).join(', ')) || 'Nothing recorded'}</dd></div></dl>
    ${editable ? `<details class="attach"><summary>Change status and provenance</summary><form method="post" action="${base}" class="stack">
      <label>Status <select name="status">${Object.entries(statusLabels).map(([k, l]) => option(l, k, status)).join('')}</select></label>
      <label>Came from <input name="acquired_from" value="${e(item.acquired_from)}" maxlength="160" placeholder="Optional"></label>
      <label>Went to <input name="departed_to" value="${e(item.departed_to)}" maxlength="160" placeholder="Optional"></label>
      <label>Date it left <input type="date" name="departed_on" value="${e(item.departed_on)}"></label>
      <fieldset><legend>Included</legend>${Object.entries(includedLabels).map(([k, l]) =>
        `<label class="check"><input type="checkbox" name="included" value="${k}"${included.includes(k) ? ' checked' : ''}> ${e(l)}</label>`).join('')}</fieldset>
      <button class="button secondary">Save</button></form></details>` : ''}</section>`;
}

function serviceFields(today: string, r?: ServiceRecord, tracksAccuracy = false) {
  return `<label>Date <input type="date" name="serviced_on" value="${e(r?.serviced_on ?? today)}" max="${today}" required></label>
    <label>Done by <input name="serviced_by" value="${e(r?.serviced_by)}" maxlength="160" placeholder="Optional"></label>
    <label>Cost <input type="number" name="cost" value="${e(r?.cost)}" step="0.01" min="0" inputmode="decimal" placeholder="Optional"></label>
    <label>Currency <input name="currency" value="${e(r?.currency ?? 'USD')}" maxlength="3"></label>
    ${tracksAccuracy ? `<label>Accuracy after (seconds per day) <input name="accuracy_spd" value="${e(r?.accuracy_spd)}" maxlength="10" placeholder="eg: +2.5"></label>` : ''}
    <label>Work done <textarea name="work_done" maxlength="4000" rows="3" required>${e(r?.work_done)}</textarea></label>`;
}

function serviceSection(base: string, item: Item, records: ServiceRecord[], editable: boolean, tracksAccuracy = false) {
  const today = new Date().toISOString().slice(0, 10);
  const shown = (d?: string | null) => d ? e(dateLabel(d)) : '<span class="muted">Not set</span>';
  const facts = (r: ServiceRecord) => [
    r.cost == null ? '' : money(Number(r.cost), r.currency || 'USD'),
    r.accuracy_spd == null ? '' : `${Number(r.accuracy_spd) > 0 ? '+' : ''}${Number(r.accuracy_spd)} s/day after`,
  ].filter(Boolean).join(', ');
  return `<section class="section" id="service"><h2>Service</h2>
    <dl class="specs"><div><dt>Next service due</dt><dd>${shown(item.next_service_due)}</dd></div>
    <div><dt>Warranty ends</dt><dd>${shown(item.warranty_ends)}</dd></div></dl>
    ${editable ? `<details class="attach"><summary>Change dates</summary><form method="post" action="${base}/dates" class="inline-actions">
      <label>Next service due <input type="date" name="next_service_due" value="${e(item.next_service_due)}"></label>
      <label>Warranty ends <input type="date" name="warranty_ends" value="${e(item.warranty_ends)}"></label>
      <button class="button secondary">Save dates</button></form></details>` : ''}
    ${records.length ? `<ol class="journal-list">${records.map((r) => `<li><time datetime="${e(r.serviced_on)}">${e(dateLabel(r.serviced_on))}</time>
      <span>${e(r.serviced_by)}</span><div class="markdown">${markdown(r.work_done)}</div>
      ${facts(r) ? `<p class="muted">${e(facts(r))}</p>` : ''}
      ${editable ? `<details class="attach"><summary>Edit record</summary><form method="post" action="${base}/${e(r.id)}" class="stack">
        ${serviceFields(today, r, tracksAccuracy)}<button class="button secondary">Save record</button></form>
        <form method="post" action="${base}/${e(r.id)}/delete" data-confirm="Delete this service record?">
        <button class="text-button danger">Delete record</button></form></details>` : ''}</li>`).join('')}</ol>`
      : '<p class="muted">No service records yet.</p>'}
    ${editable ? `<details class="attach"><summary>Add a service record</summary><form method="post" action="${base}" class="stack">
      ${serviceFields(today, undefined, tracksAccuracy)}<button class="button secondary">Add record</button></form></details>` : ''}</section>`;
}

const nextInput = (next: string) => (next ? `<input type="hidden" name="next" value="${e(next)}">` : '');

function wearButton(base: string, worn: boolean, label: string, next = '') {
  return worn
    ? `<span class="muted">Done: ${e(label)}</span> <form method="post" action="${base}/wear/undo" class="inline-form">${nextInput(next)}<button class="text-button">Undo</button></form>`
    : `<form method="post" action="${base}/wear">${nextInput(next)}<button class="button">${e(label)}</button></form>`;
}

// Corner toggle on gallery cards; sits beside the card link, not inside it.
function cornerWear(base: string, worn: boolean, label: string, next: string) {
  const text = worn ? `Undo: ${label}` : label;
  return `<form method="post" action="${base}/wear${worn ? '/undo' : ''}" class="corner-action">${nextInput(next)}<button class="corner-button" aria-pressed="${worn}" aria-label="${e(text)}" title="${e(text)}">
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button></form>`;
}

function wearSection(base: string, item: Item, dates: string[], editable: boolean, category: Category) {
  const label = todayAction(category);
  const used = usedWord(category);
  const s = wearStats(dates, todayIn());
  return `<section class="section" id="wear"><h2>${used === 'worn' ? 'Wear' : 'Use'}</h2>
    ${editable && (item.status ?? 'owned') === 'owned' ? wearButton(base, s.wornToday, label) : ''}
    <dl class="specs"><div><dt>Times ${used}</dt><dd>${s.total}</dd></div>
    <div><dt>Last ${used}</dt><dd>${s.last ? e(dateLabel(s.last)) : 'Never'}</dd></div>
    <div><dt>Last 30 days</dt><dd>${s.last30}</dd></div><div><dt>Last 90 days</dt><dd>${s.last90}</dd></div></dl></section>`;
}

function accuracySection(base: string, checks: AccuracyCheck[], service: ServiceRecord[], editable: boolean) {
  const today = todayIn();
  const warning = accuracyWarning(checks);
  const baseline = service.find((r) => r.accuracy_spd != null);
  return `<section class="section" id="accuracy"><h2>Accuracy</h2>
    ${warning === null ? '' : `<p class="notice error" role="status">Running ${e(signedSeconds(warning))} over the last 3 checks. It may need service.</p>`}
    <dl class="specs"><div><dt>Latest</dt><dd>${checks[0] ? `${e(signedSeconds(Number(checks[0].seconds_per_day)))}, ${e(dateLabel(checks[0].checked_on))}` : 'No checks yet'}</dd></div>
    ${baseline ? `<div><dt>After last service</dt><dd>${e(signedSeconds(Number(baseline.accuracy_spd)))}, ${e(dateLabel(baseline.serviced_on))}</dd></div>` : ''}</dl>
    ${checks.length ? `<div class="table-wrap"><table><thead><tr>${sortHead('Date')}${sortHead('Rate')}${sortHead('Note')}${editable ? '<th></th>' : ''}</tr></thead>
      <tbody>${checks.map((c) => `<tr><td${sortKey(c.checked_on)}>${e(dateLabel(c.checked_on))}</td><td${sortKey(c.seconds_per_day)}>${e(signedSeconds(Number(c.seconds_per_day)))}</td><td>${e(c.note)}</td>
      ${editable ? `<td><form method="post" action="${base}/${e(c.id)}/delete" data-confirm="Delete this check?">
        <button class="text-button danger">Delete</button></form></td>` : ''}</tr>`).join('')}</tbody></table></div>` : ''}
    ${editable ? `<form method="post" action="${base}" class="inline-actions">
      <label>Date <input type="date" name="checked_on" value="${today}" max="${today}" required></label>
      <label>Seconds per day <input name="seconds_per_day" maxlength="6" placeholder="eg: +2.5" required></label>
      <label>Note <input name="note" maxlength="500" placeholder="Optional"></label>
      <button class="button secondary">Add check</button></form>` : ''}</section>`;
}

export function rotationPage(rows: RotationRow[], categories: Category[], selected: string, member: Member) {
  const next = selected ? `/rotation?c=${selected}` : '/rotation';
  const byId = new Map(categories.map((c) => [c.id, c]));
  return `<div class="page-heading"><h1>Rotation</h1></div>
  <form method="get" action="/rotation" class="inline-actions"><label>Category <select name="c">${option('All', '', selected)}${categories
    .map((c) => option(c.name, c.id, selected)).join('')}</select></label><button class="button secondary">Show</button></form>
  ${rows.length ? `<ul class="admin-list rotation">${rows.map((r) => { const used = usedWord(byId.get(r.item.category_id)); return `<li><span><a href="/c/${e(r.item.category_id)}/${e(r.item.id)}">${e(r.item.title)}</a>
    <span class="muted">${r.daysSince === null ? `Never ${used}` : r.daysSince === 0 ? `${used === 'worn' ? 'Worn' : 'Used'} today` : `${r.daysSince} ${r.daysSince === 1 ? 'day' : 'days'} since ${used}`},
    ${r.last90} in 90 days${r.accuracy === null ? '' : `, ${e(signedSeconds(r.accuracy))}`}</span></span>
    ${canEdit(member, r.item.category_id) ? wearButton(`/c/${e(r.item.category_id)}/${e(r.item.id)}`, r.wornToday, todayAction(byId.get(r.item.category_id)), next) : ''}</li>`; }).join('')}</ul>`
    : '<p class="muted">No owned items to rotate.</p>'}`;
}

export function itemDetail(category: Category, fields: CategoryField[], item: Item, values: ItemValue[], photos: ItemPhoto[], entries: Entry[], attachments: Attachment[], member: Member, message = '', tags: Tag[] = [], allTags: Tag[] = [], valuations: Valuation[] = [], service: ServiceRecord[] = [], wear: string[] = [], accuracy: AccuracyCheck[] = [], ask = '', parts: ItemParts = { parts: [], usedIn: [], choices: [] }) {
  const byField = new Map(values.map((v) => [v.field_id, v]));
  const editable = canEdit(member, category.id);
  const specs = fields.map((f) => [f.label, displayFieldValue(f, byField.get(f.id))] as const).filter(([, val]) => val !== '');
  return `<p><a href="/c/${category.id}">Back to ${e(category.name)}</a></p>${notice(message)}
  <div class="detail-layout">
    <div><section class="photos-section"><div class="detail-photos">${photos.length ? photos.map((photo) => `<figure>
      <a href="${photoUrl(photo)}" target="_blank" rel="noopener"><img src="${thumbUrl(photo)}" alt="${e(photo.filename)}" loading="lazy"></a>
      ${editable ? photoActions(category.id, item, photo) : ''}</figure>`).join('') : '<div class="watch-frame"><span class="photo-placeholder">No photo</span></div>'}</div>
      ${editable && photos.length ? `<form id="bulk-remove" class="bulk-remove" method="post" action="/c/${category.id}/${item.id}/photos/remove" data-confirm="Remove the selected photos?">
        <button class="button secondary">Remove selected</button></form>` : ''}</section>
      ${editable ? photoUpload(`/c/${category.id}/${item.id}/upload`, true) + photoFromUrl(`/c/${category.id}/${item.id}`, item.id) : ''}
    </div><div><p class="manufacturer">${e(category.name)}</p><h1>${e(item.title)}</h1>${statusBadge(item) ? `<p>${statusBadge(item)}</p>` : ''}
      <p class="inline-actions">${editable ? `<a class="button secondary" href="/c/${category.id}/${item.id}/edit">Edit item</a>
        <a class="button secondary" href="/c/${category.id}/${item.id}/merge">Merge with another item</a>` : ''}
        <a class="button secondary" href="/c/${category.id}/${item.id}/report">Insurance report</a></p>
      ${specs.length ? `<h2>Details</h2><dl class="specs">${specs.map(([k, val]) => `<div><dt>${e(k)}</dt><dd>${e(val)}</dd></div>`).join('')}</dl>` : ''}
      ${tagsSection(`/c/${category.id}/${item.id}/tags`, tags, allTags, editable)}
      ${partsSection(`/c/${category.id}/${item.id}/parts`, parts, editable)}
      ${ask ? `<section class="section"><h2>Update from the web</h2>
        <p>Ask your assistant to fill blank details and find photos. Details already set are kept.</p>${ask}</section>` : ''}
    </div>
  </div>${statusSection(`/c/${category.id}/${item.id}/status`, item, editable)}
  ${!canSeeMoney(member, category.id) ? '' : valueSection(`/c/${category.id}/${item.id}/valuations`, valuations, purchasePrices(fields, values.map((v) => ({ ...v, item_id: item.id }))).get(item.id), editable)}
  ${wearSection(`/c/${category.id}/${item.id}`, item, wear, editable, category)}
  ${category.tracks_accuracy ? accuracySection(`/c/${category.id}/${item.id}/accuracy`, accuracy, service, editable) : ''}
  ${serviceSection(`/c/${category.id}/${item.id}/service`, item, service, editable, category.tracks_accuracy)}
  ${attachmentsSection(`/c/${category.id}/${item.id}/attachments`, attachments.filter((a) => !a.entry_id), editable)}
  ${itemJournal(category.id, item, entries, attachments, member)}
  ${editable ? `<form class="section" method="post" action="/c/${category.id}/${item.id}/delete" data-confirm="Permanently delete this item and its journal and photos?">
    <button class="text-button danger">Permanently delete item</button></form>` : ''}`;
}

// ---- Sharing (per-category roles) ----

export type Person = { user_id?: string; email: string; grants: Record<string, CategoryRole> };

function grantSelects(categories: Category[], grants: Record<string, string>) {
  return `<div class="grant-grid">${categories.map((c) => `<label>${e(c.name)}
    <select name="role_${c.id}">${option('None', 'none', grants[c.id] ?? 'none')}${option('Viewer', 'viewer', grants[c.id] ?? 'none')}${option('Auditor', 'auditor', grants[c.id] ?? 'none')}${option('Editor', 'editor', grants[c.id] ?? 'none')}</select></label>`).join('')}</div>`;
}

export function sharing(member: Member, people: Person[], invites: Person[], categories: Category[], signup: string, message: string) {
  return `<div class="page-heading"><h1>Sharing</h1><div class="inline-actions"><a class="button secondary" href="/export">Download collection</a><a class="button secondary" href="/restore">Restore collection</a>
  <button type="button" class="button secondary" data-thumbnails>Make thumbnails</button></div></div><p class="upload-status muted" id="thumbnail-status" role="status"></p>${notice(message)}
    <section class="section"><h2>Invite someone</h2><form action="/sharing/invite" method="post" class="stack">
      <label>Email<input name="email" type="email" required maxlength="254"></label>
      ${grantSelects(categories, {})}
      <button class="button">Create invitation</button></form>
      <p>The recipient gets an email with a sign-up link. If it does not arrive, share this link. They must sign up with the invited email.</p>
      <p><a href="${e(signup)}">${e(signup)}</a></p>
    </section>
    <section class="section"><h2>Members</h2><ul class="admin-list">${people.map((p) => `<li><span>${e(p.email)}</span>
      ${p.user_id === member.user_id ? '<span>Owner</span>' : `<form class="stack" method="post" action="/sharing/member/${p.user_id}/roles">
        ${grantSelects(categories, p.grants)}<div class="inline-actions"><button class="text-button">Save access</button></div></form>
        <form method="post" action="/sharing/member/${p.user_id}/revoke" data-confirm="Revoke this member’s access?"><button class="text-button danger">Revoke</button></form>`}</li>`).join('')}</ul></section>
    ${invites.length ? `<section class="section"><h2>Pending invitations</h2><ul class="admin-list">${invites.map((p) => `<li><span>${e(p.email)}</span>
      <span>${e(categories.filter((c) => p.grants[c.id]).map((c) => `${c.name}: ${p.grants[c.id]}`).join(', ') || 'no access')}</span>
      <form method="post" action="/sharing/cancel"><input type="hidden" name="email" value="${e(p.email)}">
      <button class="text-button">Cancel invitation</button></form></li>`).join('')}</ul></section>` : ''}`;
}

export type Account = { user_id: string; email: string; role: Role; disabled: boolean; last_sign_in_at: string | null };

// Site Owners manage accounts here. Collections and items stay private.
export function accountsPage(member: Member, accounts: Account[], message: string) {
  const action = (a: Account, name: string, label: string, confirm = '') =>
    `<form method="post" action="/accounts/${e(a.user_id)}/${name}"${confirm ? ` data-confirm="${e(confirm)}"` : ''}><button class="text-button${name === 'remove' ? ' danger' : ''}">${label}</button></form>`;
  return `<div class="page-heading"><h1>Accounts</h1></div>${notice(message)}
  <ul class="admin-list">${accounts.map((a) => `<li><span>${e(a.email)}</span>
    <span class="muted">${a.role === 'owner' ? 'Owner' : 'Member'}${a.disabled ? ', Disabled' : ''}${a.last_sign_in_at ? `, last sign-in ${e(dateLabel(a.last_sign_in_at))}` : ''}</span>
    ${a.user_id === member.user_id ? '<span>You</span>' : `<div class="inline-actions">
      ${a.disabled ? action(a, 'enable', 'Enable') : action(a, 'disable', 'Disable')}
      ${a.role === 'owner' ? action(a, 'member', 'Make member') : action(a, 'owner', 'Make Owner', 'Make this account a site Owner? Owners manage every account and the blog.')}
      ${action(a, 'remove', 'Remove', 'Remove this account and its whole collection? This cannot be undone.')}</div>`}</li>`).join('')}</ul>`;
}

// ---- Blog ----

export function blogIndex(posts: Post[], member: Member | null) {
  return `<div class="page-heading"><h1>Blog</h1>${member?.role === 'owner' ? '<a href="/blog/manage" class="button secondary">Manage posts</a>' : ''}</div>
    ${posts.length ? `<div class="blog-index">${posts.map((post) => `<article><time datetime="${e(post.published_at)}">${dateLabel(post.published_at!)}</time>
      <h2><a href="/blog/${e(post.slug)}">${e(post.title)}</a></h2><p>${e(post.body.slice(0, 180))}${post.body.length > 180 ? '…' : ''}</p></article>`).join('')}</div>` :
      '<p class="muted">No posts have been published yet.</p>'}`;
}

export function blogPost(post: Post, preview = false) {
  const repo = process.env.UTTERANCES_REPO ?? '';
  const configured = /^[\w.-]+\/[\w.-]+$/.test(repo);
  return `<article class="article"><p><a href="${preview ? '/blog/manage' : '/blog'}">${preview ? 'Back to posts' : 'All posts'}</a></p>
    ${preview ? '<p class="notice">Preview</p>' : ''}
    <header><h1>${e(post.title)}</h1>${post.published_at ? `<time datetime="${e(post.published_at)}">${dateLabel(post.published_at)}</time>` : ''}</header>
    ${post.image_path ? `<img class="article-image" src="/media/blog/${post.id}" alt="Image for ${e(post.title)}">` : ''}
    <div class="article-body markdown">${markdown(post.body)}</div>
    ${!preview && post.discussion_enabled && configured ? `<details class="discussion" data-utterances-repo="${e(repo)}" data-utterances-term="${e(post.slug)}">
    <summary>Discussion</summary><div class="discussion-embed"></div></details>` : ''}
    </article>`;
}

export function blogAdmin(posts: Post[]) {
  return `<div class="page-heading"><h1>Manage posts</h1><a class="button" href="/blog/manage/new">New post</a></div>
  ${posts.length ? `<ul class="admin-list">${posts.map((post) => `<li><a href="/blog/manage/${post.id}">${e(post.title)}</a>
    <span>${post.published_at ? 'Published' : 'Draft'}</span></li>`).join('')}</ul>` : '<p class="muted">No drafts yet.</p>'}`;
}

export function blogForm(post?: Post, items: { id: string; label: string }[] = [], message = '') {
  return `<p><a href="/blog/manage">Back to posts</a></p><h1>${post ? 'Edit post' : 'New post'}</h1>${notice(message)}
    <form class="stack editor" method="post" action="/blog/manage/${post?.id ?? 'new'}">
    <label>Title<input name="title" value="${e(post?.title)}" maxlength="160" required></label>
    <label>URL slug<input name="slug" value="${e(post?.slug)}" maxlength="120" pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="Generated from the title if left blank"></label>
    <label>Post<textarea name="body" rows="14" maxlength="100000" required>${e(post?.body)}</textarea></label>
    <label>Associated item <select name="item_id">${option('None', '', post?.item_id ?? '')}${items.map((item) =>
      option(item.label, item.id, post?.item_id ?? '')).join('')}</select></label>
    <label class="check"><input type="checkbox" name="discussion_enabled"${post?.discussion_enabled ? ' checked' : ''}> Enable discussion</label>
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

export function restorePage() {
  return `<div class="page-heading"><h1>Restore collection</h1></div>
  <p>Rebuild the collection from a backup ZIP made with <a href="/export">Download collection</a>.
  Restore only works while the collection has no items, blog posts, attachments or sharing. Categories with no items are replaced.</p>
  <form class="stack" data-restore><label>Backup ZIP<input type="file" accept=".zip,application/zip" required></label>
    <button class="button">Check backup</button>
    <div class="restore-report" role="status" aria-live="polite"></div>
    <progress hidden></progress></form>
  <script defer src="/fflate.js"></script>`;
}

const signOut = '<form action="/auth/sign-out" method="post"><button class="button secondary">Sign out</button></form>';
const codeField = '<label>Six-digit code <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus></label>';
const recoveryHelp = `<details><summary>Lost your authenticator?</summary>
  <p>Use a backup authenticator if you added one. Otherwise the code cannot be skipped: a member asks the owner,
  and the owner removes the lost authenticator in the Supabase dashboard (Authentication, then Users, then the user's MFA factors),
  then signs in and sets up a new one.</p></details>`;

export function mfaChallenge(factors: Authenticator[], message: string, thenPassword = false, next = '') {
  const choose = factors.length > 1
    ? `<label>Authenticator <select name="factor">${factors.map((f) => `<option value="${e(f.id)}">${e(f.friendly_name || 'Authenticator')}</option>`).join('')}</select></label>`
    : `<input type="hidden" name="factor" value="${e(factors[0]?.id ?? '')}">`;
  return page('Two-factor sign-in', `<section class="auth-panel"><h1>Two-factor sign-in</h1>${notice(message, !!message)}
    <p>Enter the code from your authenticator app.</p>
    <form action="/auth/mfa/verify" method="post" class="stack">${choose}${thenPassword ? '<input type="hidden" name="then" value="password">' : nextField(next)}
    ${codeField}<button class="button">Verify</button></form>
    ${recoveryHelp}${signOut}</section>`);
}

export function mfaEnroll(factorId: string, qr: string, secret: string, required: boolean, message: string, next = '') {
  return page('Set up two-factor', `<section class="auth-panel"><h1>Set up two-factor sign-in</h1>${notice(message, !!message)}
    ${required ? '<p>The owner account needs an authenticator app before it can open the collection.</p>' : ''}
    <ol><li>Open an authenticator app (eg: 1Password, Google Authenticator, Authy).</li>
    <li>Scan this code, or enter the key by hand.</li><li>Enter the six-digit code it shows.</li></ol>
    <img class="mfa-qr" src="${e(qr)}" alt="QR code for your authenticator app" width="200" height="200">
    <p>Key: <code class="mfa-secret">${e(secret)}</code></p>
    <form action="/auth/mfa/verify" method="post" class="stack"><input type="hidden" name="factor" value="${e(factorId)}">${nextField(next)}
    ${codeField}<button class="button">Turn on two-factor</button></form>
    <p class="muted">Add a second authenticator later, on another device, as a backup.</p>
    ${required ? signOut : '<p><a href="/mfa">Cancel</a></p>'}</section>`);
}

export function mfaSettings(member: Member | null, factors: Authenticator[], message: string) {
  const list = factors.length
    ? `<ul class="admin-list">${factors.map((f) => `<li>${e(f.friendly_name || 'Authenticator')} <span class="muted">added ${e(dateLabel(f.created_at))}</span>
      <form action="/auth/mfa/remove" method="post" data-confirm="Remove this authenticator?"><input type="hidden" name="factor" value="${e(f.id)}">
      <button class="button secondary">Remove</button></form></li>`).join('')}</ul>`
    : '<p>Two-factor sign-in is off for your account.</p>';
  return page('Two-factor', `<div class="page-heading"><h1>Two-factor sign-in</h1>
    <a class="button" href="/mfa?add=1">${factors.length ? 'Add a backup authenticator' : 'Turn on two-factor'}</a></div>${notice(message)}
    ${list}${member?.role === 'owner' ? '<p class="muted">The owner account always needs at least one authenticator.</p>' : ''}${recoveryHelp}`, member, true);
}

function tagChips(tags: Tag[] = []) {
  return tags.length ? `<ul class="tags">${tags.map((t) => `<li><a href="/tags/${e(t.id)}">${e(t.name)}</a></li>`).join('')}</ul>` : '';
}

// Inside a card that is already a link, so plain labels.
function tagLabels(tags: Tag[] = []) {
  return tags.length ? `<ul class="tags">${tags.map((t) => `<li>${e(t.name)}</li>`).join('')}</ul>` : '';
}

export type PartLink = { id: string; title: string; category_id: string; category: string };
export type ItemParts = { parts: PartLink[]; usedIn: PartLink[]; choices: PartLink[] };

const partLink = (p: PartLink) => `<a href="/c/${e(p.category_id)}/${e(p.id)}">${e(p.title)}</a> <span class="muted">${e(p.category)}</span>`;

// Choices arrive sorted by category, then title.
function partsSection(base: string, { parts, usedIn, choices }: ItemParts, editable: boolean) {
  const linked = new Set(parts.map((p) => p.id));
  const groups = Map.groupBy(choices.filter((c) => !linked.has(c.id)), (c) => c.category);
  const list = parts.length ? `<ul class="admin-list">${parts.map((p) => `<li><span>${partLink(p)}</span>${editable
    ? `<form method="post" action="${e(`${base}/${p.id}/remove`)}"><button class="text-button">Remove</button></form>` : ''}</li>`).join('')}</ul>` : '';
  const add = editable && groups.size ? `<form method="post" action="${e(base)}" class="inline-actions">
      <label>Add a part <select name="part" required><option value="">Choose an item</option>${[...groups].map(([name, items]) =>
        `<optgroup label="${e(name)}">${items.map((i) => `<option value="${e(i.id)}">${e(i.title)}</option>`).join('')}</optgroup>`).join('')}</select></label>
      <button class="button secondary">Add</button></form>` : '';
  return `${list || add ? `<section id="parts"><h2>Parts</h2>${list}${add}</section>` : ''}
    ${usedIn.length ? `<section><h2>Used in</h2><ul class="admin-list">${usedIn.map((s) => `<li><span>${partLink(s)}</span></li>`).join('')}</ul></section>` : ''}`;
}

function tagsSection(base: string, tags: Tag[], allTags: Tag[], editable: boolean) {
  if (!editable && !tags.length) return '';
  const chips = tags.map((t) => `<li><a href="/tags/${e(t.id)}">${e(t.name)}</a>${editable
    ? `<form method="post" action="${e(`${base}/${t.id}/remove`)}"><button class="tag-remove" aria-label="Remove tag ${e(t.name)}">×</button></form>` : ''}</li>`).join('');
  return `<section id="tags"><h2>Tags</h2>${tags.length ? `<ul class="tags">${chips}</ul>` : ''}
    ${editable ? `<form method="post" action="${e(base)}" class="inline-actions">
      <label>Add tags <input name="tags" list="tag-names" maxlength="500" placeholder="eg: serviced, gift" autocomplete="off"></label>
      <datalist id="tag-names">${allTags.map((t) => `<option value="${e(t.name)}">`).join('')}</datalist>
      <button class="button secondary">Add</button></form>` : ''}</section>`;
}

export function tagIndex(tags: (Tag & { count: number })[]) {
  return `<div class="page-heading"><h1>Tags</h1></div>
  ${tags.length ? `<ul class="admin-list">${tags.map((t) => `<li><a href="/tags/${e(t.id)}">${e(t.name)}</a>
    <span class="muted">${t.count} ${t.count === 1 ? 'item' : 'items'}</span></li>`).join('')}</ul>`
    : '<p class="muted">No tags yet. Add them on an item page.</p>'}`;
}

export function tagPage(member: Member, tag: Tag, items: { id: string; title: string; category_id: string; category: string }[], others: Tag[], message: string) {
  const owner = tag.owner_id === member.user_id;
  return `<p><a href="/tags">All tags</a></p><div class="page-heading"><h1>${e(tag.name)}</h1></div>${notice(message)}
  ${items.length ? `<ul class="admin-list">${items.map((i) => `<li><a href="/c/${e(i.category_id)}/${e(i.id)}">${e(i.title)}</a>
    <span class="muted">${e(i.category)}</span></li>`).join('')}</ul>` : '<p class="muted">No items you can see carry this tag.</p>'}
  ${owner ? `<section class="section"><h2>Manage tag</h2>
    <form method="post" action="/tags/${e(tag.id)}/rename" class="inline-actions"><label>Rename <input name="name" value="${e(tag.name)}" maxlength="40" required></label>
      <button class="button secondary">Rename</button></form>
    ${others.length ? `<form method="post" action="/tags/${e(tag.id)}/merge" class="inline-actions" data-confirm="Move every item to the chosen tag and delete this one?">
      <label>Merge into <select name="into">${others.map((t) => option(t.name, t.id, '')).join('')}</select></label>
      <button class="button secondary">Merge</button></form>` : ''}
    <form method="post" action="/tags/${e(tag.id)}/delete" data-confirm="Delete this tag from every item?">
      <button class="text-button danger">Delete tag</button></form></section>` : ''}`;
}

export type SearchHit = { kind: 'item' | 'journal' | 'tag'; item_id: string; entry_id: string | null; tag_id: string | null;
  category_id: string; category_name: string; title: string; snippet: string; rank: number };

// Snippets arrive escaped from search_collection; anything but <mark> is escaped again.
const safeSnippet = (snippet: string) => snippet.replace(/<(?!\/?mark>)/g, '&lt;');

export function searchPage(q: string, hits: SearchHit[]) {
  const groups = [['item', 'Items'], ['journal', 'Journal'], ['tag', 'Tags']] as const;
  const link = (h: SearchHit) => h.kind === 'tag' ? `/tags/${h.tag_id}` : `/c/${h.category_id}/${h.item_id}${h.kind === 'journal' ? `#entry-${h.entry_id}` : ''}`;
  const results = groups.map(([kind, label]) => {
    const rows = hits.filter((h) => h.kind === kind);
    return rows.length ? `<section class="section"><h2>${label}</h2><ul class="search-results">${rows.map((h) => `<li>
      <a href="${e(link(h))}">${e(h.title)}</a> <span class="muted">${e(h.category_name)}</span>
      <p>${safeSnippet(h.snippet)}</p></li>`).join('')}</ul></section>` : '';
  }).join('');
  return `<div class="page-heading"><h1>Search</h1></div>
  <form action="/search" role="search" class="inline-actions"><label>Search <input type="search" name="q" value="${e(q)}" maxlength="200" autofocus></label>
    <button class="button secondary">Search</button></form>
  ${q.length >= 2 ? results || `<p class="muted">No matches for “${e(q)}”.</p>` : '<p class="muted">Type at least two characters.</p>'}`;
}

export function consentPage(authorizationId: string, client: { name: string; uri?: string }, member: Member) {
  const site = /^https:\/\//.test(client.uri ?? '') ? ` (<a href="${e(client.uri)}" rel="noopener noreferrer">${e(client.uri)}</a>)` : '';
  const id = `<input type="hidden" name="authorization_id" value="${e(authorizationId)}">`;
  return page('Allow access', `<section class="auth-panel"><h1>Allow access</h1>
    <p><strong>${e(client.name || 'An app')}</strong>${site} wants to use Zeit Safe as ${e(member.email)}.</p>
    <ul><li>It can read the categories, items and journal you can see.</li>
    <li>It can add journal entries, links and tags where you can edit.</li>
    <li>It can't delete anything, or change items, categories or sharing.</li></ul>
    <p class="muted">Remove access any time from the app's connector settings.</p>
    <div class="inline-actions">
    <form method="post" action="/oauth/consent">${id}<input type="hidden" name="decision" value="approve"><button class="button">Allow</button></form>
    <form method="post" action="/oauth/consent">${id}<input type="hidden" name="decision" value="deny"><button class="button secondary">Deny</button></form>
    </div></section>`, member);
}

export type ReportItem = {
  item: Item; category: Category; details: { key: [string, string][]; other: [string, string][] };
  photos: ItemPhoto[]; documents: Attachment[];
};
export type Report = { title: string; generated: string; email: string; totals: [string, number][]; items: ReportItem[]; values?: ValueSummary };

const specList = (rows: [string, string][]) => rows.length
  ? `<dl class="specs">${rows.map(([k, v]) => `<div><dt>${e(k)}</dt><dd>${e(v || '—')}</dd></div>`).join('')}</dl>` : '';

function reportItem({ item, category, details, photos, documents }: ReportItem) {
  const shots = [...photos].sort((a, b) => Number(b.is_cover) - Number(a.is_cover)).slice(0, 4);
  const receipts = documents.filter((d) => d.path && isImageName(d.filename));
  const others = documents.filter((d) => !receipts.includes(d));
  return `<section class="report-item"><h2>${e(item.title)}</h2><p class="muted">${e(category.name)}</p>
    ${shots.length ? `<div class="report-photos">${shots.map((p) => `<img src="${photoUrl(p)}" alt="${e(p.filename)}">`).join('')}</div>` : ''}
    ${specList(details.key)}${specList(details.other)}
    ${documents.length ? `<h3>Receipts and documents</h3>
      ${others.length ? `<ul>${others.map((d) => d.url
        ? `<li><a href="${e(d.url)}" rel="noopener noreferrer">${e(d.label || d.url)}</a> <span class="muted">${e(d.url)}</span></li>`
        : `<li>${e(d.label || d.filename)}</li>`).join('')}</ul>` : ''}
      ${receipts.map((d) => `<figure class="report-receipt"><img src="/files/${d.id}?view" alt="${e(d.filename)}"><figcaption>${e(d.label || d.filename)}</figcaption></figure>`).join('')}` : ''}
  </section>`;
}

export function reportPage(report: Report, member: Member, settingsOpen = false) {
  const count = `${report.items.length} ${report.items.length === 1 ? 'item' : 'items'}`;
  return page(report.title, `<div class="report">
    <div class="page-heading no-print"><p class="muted">Use your browser's print dialog and choose Save as PDF.</p>
      <button type="button" class="button" data-print>Print / Save as PDF</button></div>
    <section class="report-cover"><h1>${e(report.title)}</h1>
      <dl class="specs"><div><dt>Prepared</dt><dd>${e(report.generated)}</dd></div><div><dt>Account</dt><dd>${e(report.email)}</dd></div>
      <div><dt>Items</dt><dd>${count}</dd></div>
      ${report.totals.map(([currency, amount]) => `<div><dt>Purchase total (${e(currency)})</dt><dd>${e(money(amount, currency))}</dd></div>`).join('')}
      ${(report.values?.rows ?? []).map((r) => `<div><dt>Current value (${e(r.currency)})</dt><dd>${e(money(r.value, r.currency))}</dd></div>`).join('')}</dl>
      ${report.values && valueNotes(report.values) ? `<p class="muted">${e(valueNotes(report.values))}.</p>` : ''}</section>
    ${report.items.length ? report.items.map(reportItem).join('') : '<p class="muted">No items to report.</p>'}
  </div>`, member, settingsOpen);
}

// ---- Merge items ----

export function mergePickPage(category: Category, item: Item, candidates: Item[], q: string) {
  const base = `/c/${category.id}/${item.id}/merge`;
  return `<section class="section"><p class="manufacturer">${e(category.name)}</p><h1>Merge ${e(item.title)}</h1>
  <p>Choose the item that duplicates this one. You compare them before anything changes.</p>
  <form method="get" action="${base}" class="inline-actions"><label>Find by title <input type="search" name="q" value="${e(q)}" maxlength="100"></label>
    <button class="button secondary">Search</button></form>
  ${candidates.length ? `<ul>${candidates.map((c) => `<li><a href="${base}?with=${c.id}">${e(c.title)}</a> ${statusBadge(c)}</li>`).join('')}</ul>`
    : '<p class="muted">No other items match.</p>'}
  <p><a href="/c/${category.id}/${item.id}">Back to the item</a></p></section>`;
}

type MergeSide = [Item, ItemValue[], MergeCounts];

export function mergeComparePage(category: Category, fields: CategoryField[], [a, aValues, aCounts]: MergeSide, [b, bValues, bCounts]: MergeSide) {
  const aBy = new Map(aValues.map((v) => [v.field_id, v]));
  const bBy = new Map(bValues.map((v) => [v.field_id, v]));
  const rows: [string, string, string, string][] = [
    ['title', 'Title', a.title, b.title],
    ['status', 'Status', statusLabels[a.status ?? 'owned'], statusLabels[b.status ?? 'owned']],
    ...fields.map((f): [string, string, string, string] =>
      [f.id, f.label, String(displayFieldValue(f, aBy.get(f.id))), String(displayFieldValue(f, bBy.get(f.id)))]),
  ];
  const shown = (text: string) => text === '' ? '<span class="muted">Empty</span>' : e(text);
  const choice = ([key, label, x, y]: [string, string, string, string]) => `<fieldset><legend>${e(label)}</legend>
    <label class="check"><input type="radio" name="pick:${key}" value="${a.id}"${x !== '' || y === '' ? ' checked' : ''}> ${shown(x)}</label>
    <label class="check"><input type="radio" name="pick:${key}" value="${b.id}"${x === '' && y !== '' ? ' checked' : ''}> ${shown(y)}</label></fieldset>`;
  const differing = rows.filter(([, , x, y]) => x !== y);
  const moves = (c: MergeCounts) => `${c.photos} photo(s), ${c.entries} journal entr${c.entries === 1 ? 'y' : 'ies'}, ${c.attachments} attachment(s)`;
  return `<section class="section"><p class="manufacturer">${e(category.name)}</p><h1>Merge items</h1>
  <p>The item you keep gets the other item's photos, journal, attachments, tags, values, service, accuracy checks and wear. The other item is then deleted. This can't be undone.</p>
  <form method="post" action="/c/${category.id}/${a.id}/merge" class="stack" data-confirm="Merge these items? The other item will be deleted.">
    <input type="hidden" name="with" value="${b.id}">
    <fieldset><legend>Item to keep</legend>
      <label class="check"><input type="radio" name="keep" value="${a.id}" checked> ${e(a.title)} <span class="muted">(${moves(aCounts)})</span></label>
      <label class="check"><input type="radio" name="keep" value="${b.id}"> ${e(b.title)} <span class="muted">(${moves(bCounts)})</span></label></fieldset>
    ${differing.length ? `<h2>Details that differ</h2>${differing.map(choice).join('')}` : '<p class="muted">Their details match.</p>'}
    <p class="inline-actions"><button class="button">Merge items</button><a class="button secondary" href="/c/${category.id}/${a.id}">Cancel</a></p>
  </form></section>`;
}
