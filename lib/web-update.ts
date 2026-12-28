import { z } from 'zod';
import { aiKeysConfigured, decryptKey } from './ai-keys.ts';
import { userCredential } from './ai-settings.ts';
import { getCategory, getFields, getItem } from './collection.ts';
import { ensure, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { moveInboxPhotos, saveToInbox } from './inbox.ts';
import { canEdit, displayFieldValue, fieldValueFromForm, InputError } from './model.ts';
import type { CategoryField, ItemValue, Member } from './model.ts';
import { checkImageUrl, fetchImage, filenameFromUrl } from './photo-fetch.ts';
import { page, webUpdatePicker } from './views.ts';

export const DIRECT_IMAGES = 6;
const MAX_IMAGES = 20;

const formats: Record<CategoryField['field_type'], string> = {
  text: 'plain text',
  number: 'digits, up to 4 decimals',
  money: 'amount and three-letter currency, eg: 12500 USD',
  date: 'YYYY-MM-DD',
  boolean: 'yes or no',
  select: 'one of the options',
};

export function webUpdatePrompt(category: string, title: string, fields: CategoryField[], values: ItemValue[]) {
  const byField = new Map(values.map((v) => [v.field_id, v]));
  const current = Object.fromEntries(fields.flatMap((f) => {
    const shown = displayFieldValue(f, byField.get(f.id));
    return shown ? [[f.label, shown]] : [];
  }));
  const wanted = fields.filter((f) => !byField.has(f.id))
    .map((f) => `- ${f.label}: ${formats[f.field_type]}${f.field_type === 'select' ? ` (${(f.options ?? []).join(', ')})` : ''}`);
  return `An item in the "${category}" category of a private collection is titled ${JSON.stringify(title)}.\n`
    + `Its known details, as JSON:\n${JSON.stringify(current, null, 2)}\n\n`
    + `Use web search to find this exact item (same maker, model and reference, not a similar one). `
    + `Fill in only these missing details, in the format shown, and leave out any you can't confirm:\n${wanted.join('\n') || '- none'}\n\n`
    + 'Also give up to 20 direct https links to photos of this exact item (image files, not pages), best first. '
    + 'Reply with only this JSON and nothing else: '
    + '{"values":{"<detail name>":"..."},"images":["https://..."],"source_url":"https://..."}';
}

const reply = z.object({ values: z.record(z.string(), z.unknown()).default({}), images: z.array(z.unknown()).default([]) });

export function parseWebUpdate(text: string): { values: Record<string, string>; images: string[] } | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = reply.safeParse(JSON.parse(text.slice(start, end + 1)));
    if (!parsed.success) return null;
    const values = Object.fromEntries(Object.entries(parsed.data.values).filter((e): e is [string, string] => typeof e[1] === 'string'));
    return { values, images: parsed.data.images.filter((u): u is string => typeof u === 'string') };
  } catch {
    return null;
  }
}

// Runs each proposed value through the item form's own parser; blank fields only.
export function valuesToFill(fields: CategoryField[], existing: ItemValue[], proposed: Record<string, string>): ItemValue[] {
  const set = new Set(existing.map((v) => v.field_id));
  const byLabel = new Map(Object.entries(proposed).map(([k, v]) => [k.trim().toLowerCase(), v.trim()]));
  const out: ItemValue[] = [];
  for (const f of fields) {
    const raw = byLabel.get(f.label.toLowerCase());
    if (raw === undefined || set.has(f.id)) continue;
    const form = new FormData();
    if (f.field_type === 'boolean') {
      if (!/^(yes|true|no|false)$/i.test(raw)) continue;
      if (/^(yes|true)$/i.test(raw)) form.set(f.id, 'on');
    } else if (f.field_type === 'money') {
      const m = raw.match(/^(\d+(?:\.\d{1,2})?)\s*([A-Za-z]{3})$/);
      if (!m) continue;
      form.set(f.id, m[1]);
      form.set(`${f.id}_currency`, m[2]);
    } else if (f.field_type === 'select') {
      const option = f.options?.find((o) => o.toLowerCase() === raw.toLowerCase());
      if (!option) continue;
      form.set(f.id, option);
    } else form.set(f.id, raw);
    try {
      const row = fieldValueFromForm({ ...f, required: false }, form);
      if (row) out.push(row);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
    }
  }
  return out;
}

export function splitImages(urls: string[]) {
  const kept = [...new Set(urls.map((u) => u.trim()))].filter((u) => {
    try {
      return new URL(u).protocol === 'https:';
    } catch {
      return false;
    }
  }).slice(0, MAX_IMAGES);
  return kept.length > DIRECT_IMAGES ? { direct: [], pick: kept } : { direct: kept, pick: [] };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const back = (categoryId: string, itemId: string, message: string, edit = false) =>
  redirect(`/c/${categoryId}/${itemId}${edit ? '/edit' : ''}?${new URLSearchParams({ message })}`);

function requireEdit(member: Member, categoryId: string) {
  if (!canEdit(member, categoryId)) throw new HttpError(403, 'You have read-only access to this category.');
}

// Downloads in parallel (each fetch times out at 10s), then files them as the item's photos.
async function addPhotos(db: Database, member: Member, itemId: string, urls: string[]) {
  const saved = await Promise.allSettled(urls.map(async (raw) => {
    // fetchImage does not validate; checkImageUrl must run first.
    const url = checkImageUrl(raw);
    const { bytes, mime } = await fetchImage(url);
    return saveToInbox(db, member.user_id, bytes, mime, filenameFromUrl(url, mime));
  }));
  const ids = saved.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!ids.length) return 0;
  const moved = await moveInboxPhotos(db, member, ids, { kind: 'photos', item_id: itemId });
  return moved.filter((r) => r.moved).length;
}

// POST /c/<category>/<item>/web-update
export async function webUpdatePost(db: Database, member: Member, categoryId: string, itemId: string) {
  requireEdit(member, categoryId);
  const stored = aiKeysConfigured() ? await userCredential(db, member.user_id) : null;
  if (!stored) return back(categoryId, itemId, 'Add your AI provider key in Settings first.', true);
  let apiKey: string;
  try {
    apiKey = decryptKey(stored.key_ciphertext, member.user_id);
  } catch {
    return back(categoryId, itemId, 'Your saved AI key can no longer be read. Save it again in Settings.', true);
  }
  const [category, fields, item] = await Promise.all([getCategory(db, categoryId), getFields(db, categoryId), getItem(db, itemId, categoryId)]);
  const values = (ensure(await db.from('item_values').select('*').eq('item_id', itemId)) ?? []) as ItemValue[];
  const claimed = ensure(await db.rpc('claim_item_web_update', { p_item_id: itemId })) as boolean;
  if (!claimed) return back(categoryId, itemId, 'This item was updated from the web in the last few minutes. Try again shortly.', true);
  let found: ReturnType<typeof parseWebUpdate>;
  try {
    const { askWithSearch } = await import('./suggest-ai.ts');
    found = parseWebUpdate(await askWithSearch({ provider: stored.provider, apiKey }, webUpdatePrompt(category.name, item.title, fields, values)));
  } catch (error) {
    const { name, status, message } = error as { name?: string; status?: number; message?: string };
    console.error('Web update failed', stored.provider, name, status, message);
    found = null;
  }
  if (!found) return back(categoryId, itemId, `Couldn't update from the web. Try again.`, true);
  const rows = valuesToFill(fields, values, found.values);
  if (rows.length) ensure(await db.from('item_values').insert(rows.map((r) => ({ ...r, item_id: itemId }))));
  const filled = rows.length ? `Filled ${plural(rows.length, 'detail')}.` : '';
  const { direct, pick } = splitImages(found.images);
  if (pick.length) return html(page('Choose photos', webUpdatePicker(category, item, pick, filled || 'No new details found.'), member));
  const added = await addPhotos(db, member, itemId, direct);
  const summary = [filled, added ? `Added ${plural(added, 'photo')}.` : ''].filter(Boolean).join(' ');
  return back(categoryId, itemId, summary || 'Nothing new found.', true);
}

// POST /c/<category>/<item>/web-update/photos with the ticked url values.
export async function webUpdatePhotosPost(db: Database, member: Member, categoryId: string, itemId: string, form: FormData) {
  requireEdit(member, categoryId);
  const urls = [...new Set(form.getAll('url').filter((v): v is string => typeof v === 'string'))];
  if (urls.length > DIRECT_IMAGES) throw new InputError('Choose up to 6 photos.');
  const added = await addPhotos(db, member, itemId, urls);
  return back(categoryId, itemId, added ? `Added ${plural(added, 'photo')}.` : 'No photos added.');
}
