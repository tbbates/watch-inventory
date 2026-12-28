import { createHash } from 'node:crypto';
import { z } from 'zod';
import { aiKeysConfigured, decryptKey } from './ai-keys.ts';
import { userCredential } from './ai-settings.ts';
import { ensure, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { canEdit, displayFieldValue, heldStatuses, InputError, value } from './model.ts';
import type { CategoryField, Item, ItemValue, Member } from './model.ts';
import { tagsForItems } from './tags.ts';
import { suggestionsPanel } from './views.ts';

export type ProfileItem = { title: string; details: Record<string, string>; tags: string[] };
export type Profile = { category: string; held: ProfileItem[]; wishlist: string[]; dismissed: string[] };
export type Suggestion = { name: string; reason: string; source_url: string };
export type CachedSuggestions = { items_hash: string; suggestions: Suggestion[]; created_at: string };

export const MIN_HELD = 3;
export const RERUN_MS = 10 * 60 * 1000;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const isHeld = (i: Pick<Item, 'status'>) => heldStatuses.includes(i.status ?? 'owned');

// Only text and select values leave the app; prices and dates stay here.
export function buildProfile(category: string, fields: CategoryField[], items: Item[], values: ItemValue[],
  tags: Map<string, string[]>, dismissed: string[]): Profile {
  const shared = fields.filter((f) => f.field_type === 'text' || f.field_type === 'select');
  const byItem = new Map<string, Map<string, ItemValue>>();
  for (const v of values) {
    if (!byItem.has(v.item_id!)) byItem.set(v.item_id!, new Map());
    byItem.get(v.item_id!)!.set(v.field_id, v);
  }
  const held = items.filter(isHeld).map((i) => ({
    title: i.title,
    details: Object.fromEntries(shared.map((f) => [f.label, displayFieldValue(f, byItem.get(i.id)?.get(f.id))]).filter(([, v]) => v !== '')),
    tags: tags.get(i.id) ?? [],
  }));
  return { category, held, wishlist: items.filter((i) => i.status === 'wishlist').map((i) => i.title), dismissed };
}

export function itemsHash(items: Pick<Item, 'id' | 'status'>[], dismissed: string[]) {
  const keys = items.flatMap((i) => (i.status === 'wishlist' ? [`w:${i.id}`] : isHeld(i) ? [`h:${i.id}`] : [])).sort();
  const names = dismissed.map((n) => `d:${norm(n)}`).sort();
  return createHash('sha256').update([...keys, ...names].join('\n')).digest('hex');
}

export function filterSuggestions(list: Suggestion[], profile: Profile) {
  const taken = new Set([...profile.held.map((h) => h.title), ...profile.wishlist, ...profile.dismissed].map(norm));
  const seen = new Set<string>();
  return list.filter((s) => {
    const key = norm(s.name);
    if (!key || taken.has(key) || seen.has(key) || !/^https?:\/\/\S+$/i.test(s.source_url)) return false;
    seen.add(key);
    return true;
  });
}

const reply = z.object({
  suggestions: z.array(z.object({
    name: z.string().trim().min(1).max(160),
    reason: z.string().trim().min(1).max(500),
    source_url: z.string().trim().max(2000),
  })),
});

// The reply is JSON in plain text; take the outermost object and validate it.
export function parseSuggestions(text: string): Suggestion[] | null {
  const named = text.indexOf('{"suggestions"');
  const start = named >= 0 ? named : text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = reply.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data.suggestions : null;
  } catch {
    return null;
  }
}

export function decideRun(cached: Pick<CachedSuggestions, 'items_hash' | 'created_at'> | null, hash: string, now = Date.now()) {
  if (!cached) return 'run';
  if (now - Date.parse(cached.created_at) < RERUN_MS) return 'wait';
  return cached.items_hash === hash ? 'cached' : 'run';
}

export function suggestionPrompt(profile: Profile) {
  return `Here is the "${profile.category}" category of a private collection, as JSON:\n\n${JSON.stringify(profile, null, 2)}\n\n`
    + 'Suggest up to 5 makers, artists or models the collector may not know, similar in style, era, technique or maker to the held items. '
    + 'Prefer lesser-known names over famous ones. Skip anything named in held, wishlist or dismissed. '
    + 'Use web search to confirm each one exists, and give a page about it as source_url. '
    + 'Reply with only this JSON and nothing else: '
    + '{"suggestions":[{"name":"...","reason":"one sentence on why it fits this collection","source_url":"https://..."}]}';
}

// ponytail: first 200 held and wishlist items only; page through them if a category outgrows that.
export async function loadProfile(db: Database, categoryId: string) {
  const [category, fields, items, dismissals] = await Promise.all([
    db.from('categories').select('name').eq('id', categoryId).maybeSingle(),
    db.from('category_fields').select('*').eq('category_id', categoryId).order('position'),
    db.from('items').select('id, title, status').eq('category_id', categoryId)
      .in('status', [...heldStatuses, 'wishlist']).order('created_at').limit(200),
    db.from('suggestion_dismissals').select('name').eq('category_id', categoryId).order('created_at'),
  ]);
  const cat = ensure(category) as { name: string } | null;
  if (!cat) throw new HttpError(404, 'This category could not be found.');
  const rows = (ensure(items) ?? []) as Item[];
  const ids = rows.map((r) => r.id);
  const values = ids.length ? (ensure(await db.from('item_values').select('*').in('item_id', ids)) ?? []) as ItemValue[] : [];
  const tags = new Map([...await tagsForItems(db, ids)].map(([id, list]) => [id, list.map((t) => t.name)]));
  const dismissed = ((ensure(dismissals) ?? []) as { name: string }[]).map((d) => d.name);
  return { profile: buildProfile(cat.name, (ensure(fields) ?? []) as CategoryField[], rows, values, tags, dismissed), hash: itemsHash(rows, dismissed) };
}

export async function cachedSuggestions(db: Database, categoryId: string) {
  return ensure(await db.from('category_suggestions').select('items_hash, suggestions, created_at')
    .eq('category_id', categoryId).maybeSingle()) as CachedSuggestions | null;
}

export async function addWishlistItem(db: Database, categoryId: string, title: string, note?: string) {
  const item = ensure(await db.from('items').insert({ category_id: categoryId, title, status: 'wishlist' }).select('id').single()) as { id: string };
  if (note) ensure(await db.from('journal_entries').insert({ item_id: item.id, body: note }));
  return item.id;
}

// Dismissing the same name twice is fine.
export async function dismissSuggestion(db: Database, categoryId: string, name: string) {
  const { error } = await db.from('suggestion_dismissals').insert({ category_id: categoryId, name });
  if (error && error.code !== '23505') ensure({ data: null, error });
}

// ponytail: loads the profile on each category view once a cache exists or an editor can run; cache held counts if list pages slow down.
export async function suggestionsPanelFor(db: Database, member: Member, categoryId: string, note = '') {
  const editable = canEdit(member, categoryId);
  const [cached, credential] = await Promise.all([
    cachedSuggestions(db, categoryId),
    editable && aiKeysConfigured() ? userCredential(db, member.user_id) : Promise.resolve(null),
  ]);
  const needsKey = editable && aiKeysConfigured() && !credential;
  if (!cached && !credential && !needsKey) return '';
  const { profile } = await loadProfile(db, categoryId);
  return suggestionsPanel({ categoryId, editable, enabled: !!credential && profile.held.length >= MIN_HELD, needsKey,
    suggestions: cached ? filterSuggestions(cached.suggestions, profile) : null, note });
}

async function runSuggestions(db: Database, member: Member, categoryId: string) {
  const stored = aiKeysConfigured() ? await userCredential(db, member.user_id) : null;
  if (!stored) throw new HttpError(400, 'Add your AI provider key in Settings first.');
  let apiKey: string;
  try {
    apiKey = decryptKey(stored.key_ciphertext, member.user_id);
  } catch {
    return 'Your saved AI key can no longer be read. Save it again in Settings.';
  }
  const [{ profile, hash }, cached] = await Promise.all([loadProfile(db, categoryId), cachedSuggestions(db, categoryId)]);
  if (profile.held.length < MIN_HELD) throw new HttpError(400, `Add at least ${MIN_HELD} items before asking for suggestions.`);
  const decision = decideRun(cached, hash);
  if (decision === 'wait') return 'Suggestions were updated in the last few minutes. Try again shortly.';
  if (decision === 'cached') return 'Nothing has changed since the last suggestions.';
  const claimed = ensure(await db.rpc('claim_suggestion_run', { p_category_id: categoryId })) as boolean;
  if (!claimed) return 'Suggestions were updated in the last few minutes. Try again shortly.';
  let found: Suggestion[];
  try {
    const { fetchSuggestions } = await import('./suggest-ai.ts');
    const credential = { provider: stored.provider, apiKey };
    found = filterSuggestions(await fetchSuggestions(profile, credential), profile).slice(0, 5);
  } catch (error) {
    const { name, status, message } = error as { name?: string; status?: number; message?: string };
    console.error('Suggestions run failed', stored.provider, name, status, message);
    await releaseRun(db, categoryId, cached);
    return `Couldn't get suggestions. Try again.`;
  }
  ensure(await db.from('category_suggestions').update({ items_hash: hash, suggestions: found }).eq('category_id', categoryId));
  return found.length ? '' : 'No new suggestions this time.';
}

// A failed run doesn't count toward the wait: restore the old row, or drop the placeholder.
async function releaseRun(db: Database, categoryId: string, cached: CachedSuggestions | null) {
  const rows = db.from('category_suggestions');
  const { error } = cached
    ? await rows.update({ created_at: cached.created_at }).eq('category_id', categoryId)
    : await rows.delete().eq('category_id', categoryId);
  if (error) console.error('Could not release suggestions run', error.code);
}

// POST /c/<category>/suggestions[/wishlist|/dismiss]
export async function suggestionsPost(db: Database, member: Member, categoryId: string, action: string, form: FormData, request: Request) {
  if (!canEdit(member, categoryId)) throw new HttpError(403, 'You have read-only access to this category.');
  let note = '';
  if (action === 'wishlist') {
    const name = value(form, 'name', 160);
    if (!name) throw new InputError('Choose a suggestion first.');
    const reason = value(form, 'reason', 500);
    const source = value(form, 'source_url', 2000);
    const link = /^https?:\/\/\S+$/i.test(source) ? `\n\nSource: <${source.replace(/>/g, '%3E')}>` : '';
    await addWishlistItem(db, categoryId, name, `Suggested as similar to this collection.\n\n${reason}${link}`);
    note = `Added ${name} to the wishlist.`;
  } else if (action === 'dismiss') {
    const name = value(form, 'name', 200);
    if (!name) throw new InputError('Choose a suggestion first.');
    await dismissSuggestion(db, categoryId, name);
  } else if (action === '') {
    note = await runSuggestions(db, member, categoryId);
  } else throw new HttpError(404, 'That action is unavailable.');
  if (request.headers.get('HX-Request') !== 'true') return redirect(`/c/${categoryId}#suggestions`);
  return html(await suggestionsPanelFor(db, member, categoryId, note));
}
