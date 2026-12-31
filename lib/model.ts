export type Role = 'owner' | 'member';
// Per-category role. Auditor sees everything; viewer sees everything but money.
export type CategoryRole = 'editor' | 'auditor' | 'viewer';
// 'owner' marks categories in the member's own collection. Role is the site role.
export type Access = CategoryRole | 'owner';
export type Sharer = { user_id: string; email: string };
export type Member = {
  user_id: string; email: string; role: Role; access: Record<string, Access>; mfa?: MfaState; sharers?: Sharer[];
};

// 'challenge': has an authenticator but this session hasn't used it.
// 'enroll': the owner has no authenticator yet and must add one.
export type MfaState = 'ok' | 'challenge' | 'enroll';
export function mfaState(role: Role | undefined, hasAuthenticator: boolean, level: string | null | undefined): MfaState {
  if (hasAuthenticator) return level === 'aal2' ? 'ok' : 'challenge';
  return role === 'owner' ? 'enroll' : 'ok';
}

export type FieldType = 'text' | 'number' | 'date' | 'money' | 'boolean' | 'select';
export type Category = {
  id: string; name: string; icon_path: string | null; icon_title: string | null; hide_name: boolean; position: number;
  tracks_accuracy?: boolean; today_action?: string | null;
};
export const todayAction = (category?: Pick<Category, 'today_action'>) => category?.today_action?.trim() || 'Wore it today';
// Custom action text means the item isn't worn, so stats say used.
export const usedWord = (category?: Pick<Category, 'today_action'>) => (category?.today_action?.trim() ? 'used' : 'worn');
export type AccuracyCheck = { id: string; item_id: string; checked_on: string; seconds_per_day: string | number; note: string | null; created_at: string };
export type CategoryField = {
  id: string; category_id: string; label: string; field_type: FieldType;
  options: string[] | null; position: number; required: boolean;
};
export type Item = {
  id: string; category_id: string; title: string; created_at: string;
  next_service_due?: string | null; warranty_ends?: string | null;
  status?: ItemStatus; acquired_from?: string | null; departed_to?: string | null; departed_on?: string | null; included?: string[];
};

export type ItemStatus = 'owned' | 'in_service' | 'loaned' | 'sold' | 'gifted' | 'wishlist';
export const statusLabels: Record<ItemStatus, string> = {
  owned: 'Owned', in_service: 'In service', loaned: 'Loaned', sold: 'Sold', gifted: 'Gifted', wishlist: 'Wishlist',
};
// Items still in hand: shown by default and counted in totals, the report and reminders.
export const heldStatuses: ItemStatus[] = ['owned', 'in_service', 'loaned'];
export const includedLabels: Record<string, string> = { box: 'Box', papers: 'Papers', links: 'Extra links', service_cards: 'Service cards' };

export const showChoices: [string, string][] = [['collection', 'Collection'], ['wishlist', 'Wishlist'], ['gone', 'Sold or gifted'], ['all', 'All']];

// Statuses a category list shows for show=; null means every status.
export function showStatuses(params: URLSearchParams): ItemStatus[] | null {
  switch (params.get('show')) {
    case 'all': return null;
    case 'wishlist': return ['wishlist'];
    case 'gone': return ['sold', 'gifted'];
    default: return heldStatuses;
  }
}
export type ServiceRecord = {
  id: string; item_id: string; serviced_on: string; serviced_by: string | null; cost: string | number | null;
  currency: string | null; work_done: string; accuracy_spd: string | number | null; created_at: string;
};
export type Tag = { id: string; name: string; owner_id?: string };

// Insurance report: the fields an insurer asks for, by label, in this order.
const reportKeys = ['Manufacturer', 'Model', 'Reference', 'Serial number', 'Purchase date', 'Purchase price', 'Current value'];

export function reportDetails(fields: CategoryField[], values: ItemValue[], current?: Valuation) {
  const byField = new Map(values.map((v) => [v.field_id, v]));
  const shown = (f: CategoryField) => displayFieldValue(f, byField.get(f.id));
  const byLabel = new Map(fields.map((f) => [f.label.toLowerCase(), f]));
  const key = reportKeys.filter((label) => byLabel.has(label.toLowerCase()) || label === 'Current value')
    .map((label): [string, string] => {
      if (label === 'Current value' && current) return [label, `${valuationAmount(current)} (${sourceLabels[current.source]}, ${dateLabel(current.as_of)})`];
      const f = byLabel.get(label.toLowerCase());
      const v = f ? shown(f) : '';
      return [label, v || (label === 'Current value' ? 'Not recorded' : '')];
    });
  const keyLabels = new Set(reportKeys.map((l) => l.toLowerCase()));
  const other = fields.filter((f) => !keyLabels.has(f.label.toLowerCase()))
    .map((f): [string, string] => [f.label, shown(f)]).filter(([, v]) => v !== '');
  return { key, other };
}

// Total of "Purchase price" money fields, per currency, sorted by currency.
export function purchaseTotals(fields: CategoryField[], values: ItemValue[]) {
  const price = new Set(fields.filter((f) => f.field_type === 'money' && f.label.toLowerCase() === 'purchase price').map((f) => f.id));
  const totals = new Map<string, number>();
  for (const v of values) {
    if (!price.has(v.field_id) || v.value_number == null) continue;
    const currency = v.value_currency || 'USD';
    totals.set(currency, Math.round(((totals.get(currency) ?? 0) + Number(v.value_number)) * 100) / 100);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b));
}

export const money = (amount: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code' }).format(amount);
export const signedMoney = (amount: number, currency: string) => (amount > 0 ? '+' : '') + money(amount, currency);

export type ValuationSource = 'appraisal' | 'market';
export const sourceLabels: Record<ValuationSource, string> = { appraisal: 'Appraisal', market: 'Market check' };
export type Valuation = {
  id: string; item_id: string; amount: string | number; currency: string; as_of: string;
  source: ValuationSource; note: string | null; created_at: string;
};
export type Price = { amount: number; currency: string };
export const valuationAmount = (v: Valuation) => money(Number(v.amount), v.currency);

// "Purchase price" money values, by item id.
export function purchasePrices(fields: CategoryField[], values: ItemValue[]) {
  const price = new Set(fields.filter((f) => f.field_type === 'money' && f.label.toLowerCase() === 'purchase price').map((f) => f.id));
  const out = new Map<string, Price>();
  for (const v of values) {
    if (price.has(v.field_id) && v.value_number != null) out.set(v.item_id!, { amount: Number(v.value_number), currency: v.value_currency || 'USD' });
  }
  return out;
}

export type ValueSummary = { rows: { currency: string; value: number; gain: number | null }[]; valued: number; atCost: number; missing: number };

// Totals per currency, no conversion. An item without a valuation counts at its
// purchase price. Gain is current value less purchase price, only for items
// valued in the currency they were bought in.
export function valueTotals(itemIds: string[], purchases: Map<string, Price>, current: Map<string, Price>): ValueSummary {
  const cents = new Map<string, { value: number; gain: number | null }>();
  const summary: ValueSummary = { rows: [], valued: 0, atCost: 0, missing: 0 };
  for (const id of itemIds) {
    const now = current.get(id);
    const paid = purchases.get(id);
    const used = now ?? paid;
    if (!used) { summary.missing++; continue; }
    if (now) summary.valued++; else summary.atCost++;
    const row = cents.get(used.currency) ?? { value: 0, gain: null };
    row.value += Math.round(used.amount * 100);
    if (now && paid && paid.currency === now.currency) row.gain = (row.gain ?? 0) + Math.round(now.amount * 100) - Math.round(paid.amount * 100);
    cents.set(used.currency, row);
  }
  summary.rows = [...cents].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, r]) => ({ currency, value: r.value / 100, gain: r.gain === null ? null : r.gain / 100 }));
  return summary;
}

const isoDate = (raw: string) => {
  const date = new Date(raw);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(+date) && date.toISOString().slice(0, 10) === raw;
};

export function serviceFromForm(form: FormData, today = new Date().toISOString().slice(0, 10)) {
  const serviced_on = value(form, 'serviced_on', 10);
  if (!isoDate(serviced_on) || serviced_on > today) throw new InputError('Enter a valid service date, today or earlier.');
  const work_done = value(form, 'work_done', 4000);
  if (!work_done) throw new InputError('Describe the work done.');
  const cost = value(form, 'cost', 20);
  const currency = cost ? value(form, 'currency', 3).toUpperCase() : '';
  if (cost && (!/^\d{1,10}(\.\d{1,2})?$/.test(cost) || !/^[A-Z]{3}$/.test(currency))) {
    throw new InputError('Enter a cost and a three-letter currency, or leave the cost empty.');
  }
  const accuracy = value(form, 'accuracy_spd', 10);
  if (accuracy && !/^[+-]?\d{1,3}(\.\d)?$/.test(accuracy)) throw new InputError('Enter accuracy as seconds per day, eg: +2.5.');
  return {
    serviced_on, serviced_by: value(form, 'serviced_by', 160) || null, cost: cost || null, currency: currency || null,
    work_done, accuracy_spd: accuracy ? accuracy.replace(/^\+/, '') : null,
  };
}

export function serviceDatesFromForm(form: FormData) {
  const date = (key: string, label: string) => {
    const raw = value(form, key, 10);
    if (raw && !isoDate(raw)) throw new InputError(`Enter a valid ${label}.`);
    return raw || null;
  };
  return { next_service_due: date('next_service_due', 'next service date'), warranty_ends: date('warranty_ends', 'warranty end date') };
}

export function statusFromForm(form: FormData) {
  const status = value(form, 'status', 20) as ItemStatus;
  if (!(status in statusLabels)) throw new InputError('Choose a status.');
  const departed_on = value(form, 'departed_on', 10);
  if (departed_on && !isoDate(departed_on)) throw new InputError('Enter a valid date it left.');
  const chosen = new Set(form.getAll('included'));
  return {
    status, acquired_from: value(form, 'acquired_from', 160) || null, departed_to: value(form, 'departed_to', 160) || null,
    departed_on: departed_on || null, included: Object.keys(includedLabels).filter((k) => chosen.has(k)),
  };
}

// Today's date where the owner lives; a UTC date would roll over in the evening.
export function todayIn(zone = process.env.APP_TIME_ZONE || 'America/Chicago', now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const daysAgo = (date: string, today: string) => Math.round((Date.parse(today) - Date.parse(date)) / 86400000);

export function wearStats(dates: string[], today: string) {
  const sorted = [...dates].sort().reverse();
  return {
    total: sorted.length, last: sorted[0] ?? null,
    last30: sorted.filter((d) => daysAgo(d, today) < 30).length,
    last90: sorted.filter((d) => daysAgo(d, today) < 90).length,
    wornToday: sorted[0] === today,
  };
}

export const signedSeconds = (n: number) => `${n > 0 ? '+' : ''}${Math.round(n * 10) / 10} s/day`;

// Average of the newest 3 checks when it runs beyond 10 s/day either way; else null.
export function accuracyWarning(checks: { seconds_per_day: string | number }[]) {
  if (checks.length < 3) return null;
  const average = checks.slice(0, 3).reduce((sum, c) => sum + Number(c.seconds_per_day), 0) / 3;
  return Math.abs(average) > 10 ? Math.round(average * 10) / 10 : null;
}

export type RotationRow = { item: Item; last: string | null; daysSince: number | null; last90: number; wornToday: boolean; accuracy: number | null };

// Never worn first, then longest since last worn.
export function rotationRows(items: Item[], wear: Map<string, string[]>, accuracy: Map<string, number>, today: string): RotationRow[] {
  return items.map((item) => {
    const stats = wearStats(wear.get(item.id) ?? [], today);
    return { item, last: stats.last, daysSince: stats.last ? daysAgo(stats.last, today) : null, last90: stats.last90,
      wornToday: stats.wornToday, accuracy: accuracy.get(item.id) ?? null };
  }).sort((a, b) => (b.daysSince ?? Infinity) - (a.daysSince ?? Infinity) || a.item.title.localeCompare(b.item.title));
}

export function accuracyFromForm(form: FormData, today = todayIn()) {
  const checked_on = value(form, 'checked_on', 10);
  if (!isoDate(checked_on) || checked_on > today) throw new InputError('Enter a valid check date, today or earlier.');
  const seconds = value(form, 'seconds_per_day', 10);
  if (!/^[+-]?\d{1,3}(\.\d)?$/.test(seconds)) throw new InputError('Enter seconds per day, eg: +2.5.');
  return { checked_on, seconds_per_day: seconds.replace(/^\+/, ''), note: value(form, 'note', 500) || null };
}

export type DueRow = { item: Item; kind: 'service' | 'warranty'; due_on: string; overdue: boolean };

const shiftDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

// Service due within 60 days or overdue; warranty ending within 60 days or ended in the last 30.
export function dueSoon(items: Item[], today: string): DueRow[] {
  const ahead = shiftDays(today, 60);
  const back = shiftDays(today, -30);
  const rows: DueRow[] = [];
  for (const item of items) {
    const service = item.next_service_due;
    const warranty = item.warranty_ends;
    if (service && service <= ahead) rows.push({ item, kind: 'service', due_on: service, overdue: service < today });
    if (warranty && warranty <= ahead && warranty >= back) rows.push({ item, kind: 'warranty', due_on: warranty, overdue: warranty < today });
  }
  return rows.sort((a, b) => a.due_on.localeCompare(b.due_on) || a.item.title.localeCompare(b.item.title));
}

export function dueText(kind: string, due_on: string, overdue: boolean) {
  const when = dateLabel(due_on);
  if (kind === 'service') return overdue ? `Service overdue since ${when}` : `Service due ${when}`;
  return overdue ? `Warranty ended ${when}` : `Warranty ends ${when}`;
}

export function valuationFromForm(form: FormData, today = new Date().toISOString().slice(0, 10)) {
  const amount = value(form, 'amount', 20);
  const currency = value(form, 'currency', 3).toUpperCase();
  const as_of = value(form, 'as_of', 10);
  const source = value(form, 'source', 20);
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount) || !/^[A-Z]{3}$/.test(currency)) {
    throw new InputError('Enter an amount and a three-letter currency.');
  }
  const date = new Date(as_of);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(as_of) || Number.isNaN(+date) || date.toISOString().slice(0, 10) !== as_of || as_of > today) {
    throw new InputError('Enter a valid as-of date, today or earlier.');
  }
  if (source !== 'appraisal' && source !== 'market') throw new InputError('Choose appraisal or market check.');
  return { amount, currency, as_of, source: source as ValuationSource, note: value(form, 'note', 500) || null };
}

// Anyone may connect Claude (the MCP connector) to their own collection.
export function canConnect(_member: Member) {
  return true;
}

// A return path for after sign-in: same origin only, no scheme, no "//" or backslash.
export function safeNext(raw: unknown) {
  return typeof raw === 'string' && raw.length <= 2000 && /^\/(?![/])[\x21-\x5b\x5d-\x7e]*$/.test(raw) ? raw : '';
}
export type ItemValue = {
  item_id?: string; field_id: string;
  value_text?: string | null; value_number?: string | null; value_date?: string | null;
  value_bool?: boolean | null; value_currency?: string | null;
};
export type ItemPhoto = { id: string; item_id: string; path: string; filename: string; is_cover: boolean; created_at: string; thumb_path?: string | null };

// Storage paths for a photo: the original and, when present, its thumbnail.
export const photoPaths = (photos: Pick<ItemPhoto, 'path' | 'thumb_path'>[]) =>
  photos.flatMap((p) => (p.thumb_path ? [p.path, p.thumb_path] : [p.path]));
export type Entry = { id: string; author_email: string; body: string; created_at: string };
export type Attachment = {
  id: string; category_id: string | null; item_id: string | null; entry_id: string | null;
  path: string | null; filename: string | null; url: string | null; label: string | null; is_cover: boolean; created_at: string;
};
export type Grant = { category_id: string; role: CategoryRole };
export type Post = {
  id: string; slug: string; title: string; body: string; published_at: string | null;
  discussion_enabled: boolean; item_id?: string | null; image_path: string | null;
};

export class InputError extends Error {}

export const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

export function value(form: FormData, key: string, limit = 160): string {
  const field = form.get(key);
  const result = typeof field === 'string' ? field.trim() : '';
  if (result.length > limit) throw new InputError('A field exceeds its maximum length.');
  return result;
}

export const uuid = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

export const canView = (member: Member, categoryId: string) =>
  canSeeMoney(member, categoryId) || member.access[categoryId] === 'viewer';
// Money: purchase prices and valuations. The database enforces this too.
export const canSeeMoney = (member: Member, categoryId: string) =>
  ['owner', 'editor', 'auditor'].includes(member.access[categoryId]);
export const visibleFields = (member: Member, categoryId: string, fields: CategoryField[]) =>
  canSeeMoney(member, categoryId) ? fields : fields.filter((f) => f.field_type !== 'money');
export const canEdit = (member: Member, categoryId: string) =>
  member.access[categoryId] === 'owner' || member.access[categoryId] === 'editor';
export const ownsCategory = (member: Member, categoryId: string) => member.access[categoryId] === 'owner';

export const dateLabel = (date: string) => new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium', timeZone: 'UTC',
}).format(new Date(date));

// Parse and validate one field's submitted value into typed columns.
// Returns null for an empty optional (non-boolean) field.
export function fieldValueFromForm(field: CategoryField, form: FormData): ItemValue | null {
  const base: ItemValue = { field_id: field.id };
  if (field.field_type === 'boolean') return { ...base, value_bool: form.has(field.id) };
  const raw = value(form, field.id, 10000);
  if (!raw) {
    if (field.required) throw new InputError(`Enter ${field.label}.`);
    return null;
  }
  switch (field.field_type) {
    case 'text':
      return { ...base, value_text: raw };
    case 'number':
      if (!/^\d{1,12}(\.\d{1,4})?$/.test(raw)) throw new InputError(`${field.label} must be a number.`);
      return { ...base, value_number: raw };
    case 'date': {
      const date = new Date(raw);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(+date) || date.toISOString().slice(0, 10) !== raw) {
        throw new InputError(`${field.label} must be a valid date.`);
      }
      return { ...base, value_date: raw };
    }
    case 'money': {
      const currency = value(form, `${field.id}_currency`, 3).toUpperCase();
      if (!/^\d{1,10}(\.\d{1,2})?$/.test(raw) || !/^[A-Z]{3}$/.test(currency)) {
        throw new InputError(`${field.label} needs an amount and a three-letter currency.`);
      }
      return { ...base, value_number: raw, value_currency: currency };
    }
    case 'select':
      if (!field.options?.includes(raw)) throw new InputError(`Choose a valid ${field.label}.`);
      return { ...base, value_text: raw };
  }
}

// Build the title plus one value row per non-empty field from a submitted item form.
export function itemFromForm(fields: CategoryField[], form: FormData): { title: string; values: ItemValue[] } {
  const title = value(form, 'title');
  if (!title) throw new InputError('Enter a name for this item.');
  const values = fields.map((field) => fieldValueFromForm(field, form)).filter((v): v is ItemValue => v !== null);
  return { title, values };
}

export function displayFieldValue(field: CategoryField, v: ItemValue | undefined): string {
  if (!v) return '';
  switch (field.field_type) {
    case 'money':
      return v.value_number == null ? '' : new Intl.NumberFormat('en-US', {
        style: 'currency', currency: v.value_currency || 'USD', currencyDisplay: 'code',
      }).format(Number(v.value_number));
    case 'number':
      return v.value_number ?? '';
    case 'date':
      return v.value_date ? dateLabel(v.value_date) : '';
    case 'boolean':
      return v.value_bool ? 'Yes' : 'No';
    default:
      return v.value_text ?? '';
  }
}

// Index an item's values by field id for rendering.
export const valuesByField = (values: ItemValue[]) => new Map(values.map((v) => [v.field_id, v]));

// Parse a sharing matrix (fields named role_<categoryId> = none|viewer|auditor|editor).
export function grantsFromForm(categoryIds: string[], form: FormData): Grant[] {
  const grants: Grant[] = [];
  for (const id of categoryIds) {
    const role = form.get(`role_${id}`);
    if (role === 'editor' || role === 'auditor' || role === 'viewer') grants.push({ category_id: id, role });
  }
  return grants;
}

// Validate a submitted link: http(s) only, so stored hrefs can never run script.
export function linkFromForm(form: FormData): { url: string; label: string | null } {
  const raw = value(form, 'url', 2000);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InputError('Enter a full URL starting with http:// or https://.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new InputError('Enter a full URL starting with http:// or https://.');
  return { url: raw, label: value(form, 'label') || null };
}

// Content-Disposition that always downloads, with an ASCII fallback name.
export function attachmentDisposition(filename: string) {
  const ascii = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// Raster images only: SVG can carry script, so it stays a download.
export const isImageName = (filename: string | null) => /\.(jpe?g|png|webp|avif|gif)$/i.test(filename ?? '');

// Search, sort and filter parameters shared by a category's list and export.
export const listKeys = ['q', 'sort', 'tag', 'show'];

// A member's saved table columns for a category.
export type ColumnChoice = { field_order: string[]; hidden: string[] };

// Fields in the saved order. Ones the choice doesn't name (added later) keep their order at the end.
export function orderFields(fields: CategoryField[], choice: ColumnChoice | null) {
  const place = new Map(choice?.field_order.map((id, i) => [id, i]));
  return [...fields].sort((a, b) => (place.get(a.id) ?? place.size) - (place.get(b.id) ?? place.size));
}

export const tableColumns = (fields: CategoryField[], choice: ColumnChoice | null) =>
  orderFields(fields, choice).filter((f) => !choice?.hidden.includes(f.id));

// The picker posts order=<field id> for every field, top to bottom, and cols=<field id> for each checked one.
export function columnsFromForm(fields: CategoryField[], form: FormData): ColumnChoice {
  const order = form.getAll('order').map(String);
  const checked = new Set(form.getAll('cols').map(String));
  const known = fields.filter((f) => order.includes(f.id)).map((f) => f.id);
  return {
    field_order: known.sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    hidden: known.filter((id) => !checked.has(id)),
  };
}
