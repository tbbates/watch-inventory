import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { suggestPromptText } from '../assistants.ts';
import { databaseForToken, HttpError } from '../http.ts';
import type { Database } from '../http.ts';
import { deleteInboxPhotos, listInbox, moveInboxPhotos, previewOf, saveToInbox } from '../inbox.ts';
import type { MoveTarget } from '../inbox.ts';
import { canEdit, canView, displayFieldValue, fieldValueFromForm, InputError, itemFromForm } from '../model.ts';
import type { CategoryField, ItemValue, Member } from '../model.ts';
import { picksFromLabels } from '../merge.ts';
import { checkImageUrl, fetchImage, FetchRefused, filenameFromUrl } from '../photo-fetch.ts';
import { addWishlistItem, loadProfile } from '../suggest.ts';
import type { McpAuth } from './auth.ts';

export const MAX_ENTRY = 12000;
const uuid = z.guid();
const text = (max: number) => z.string().max(max).refine((s) => s.trim() !== '', 'Write something first.');

const source = z.object({
  kind: z.literal('plaud'),
  recording_id: z.string().min(1).max(64).describe('Plaud file id, such as f_… or of_…'),
  recorded_at: z.string().datetime({ offset: true }).describe('Plaud start_at'),
  duration_ms: z.number().int().nonnegative().optional(),
  title: z.string().max(255).optional().describe('Recording name, shown as the source label'),
}).optional().describe('Where the text came from. With a source, repeating the call never makes a second copy.');

const fieldEntry = z.object({
  field: z.string().min(1).max(100).describe('Field label in this category, eg: "Reference"'),
  value: z.string().max(10000).describe('Dates as YYYY-MM-DD, booleans as true or false, money as the amount'),
  currency: z.string().max(3).optional().describe('Three-letter currency for money fields, eg: USD'),
});

export const schemas = {
  none: z.object({}),
  tagsList: z.object({ category_id: uuid.optional() }),
  search: z.object({
    query: z.string().min(2).max(200),
    kinds: z.array(z.enum(['item', 'journal', 'tag'])).optional(),
    category_id: uuid.optional(),
    limit: z.number().int().min(1).max(25).default(10),
  }),
  find: z.object({
    query: z.string().min(2).max(200),
    category_id: uuid.optional(),
    tags: z.array(z.string().max(40)).max(10).optional().describe('Only items carrying all of these tags'),
    limit: z.number().int().min(1).max(25).default(10),
  }),
  item: z.object({ item_id: uuid }),
  entries: z.object({
    item_id: uuid,
    limit: z.number().int().min(1).max(50).default(10),
    before: z.string().datetime({ offset: true }).optional().describe('Only entries dated before this'),
  }),
  entry: z.object({ entry_id: uuid }),
  create: z.object({
    item_id: uuid,
    body: text(MAX_ENTRY).describe('Markdown, at most 12,000 characters'),
    source,
    entry_date: z.string().datetime({ offset: true }).optional().describe('Defaults to the recording start, else now'),
  }),
  append: z.object({ entry_id: uuid, text: text(MAX_ENTRY), source }),
  tags: z.object({ item_id: uuid, tags: z.array(z.string().min(1).max(40)).min(1).max(10) }),
  link: z.object({
    entry_id: uuid,
    url: z.string().max(2000).regex(/^https?:\/\/\S+$/i, 'Use an http or https address.'),
    label: z.string().max(200).optional(),
  }),
  profile: z.object({ category_id: uuid }),
  wishlist: z.object({
    category_id: uuid,
    title: text(160).describe('Name of the maker, artist or model'),
    note: text(MAX_ENTRY).optional().describe('Why it was suggested and a source link. Becomes the first journal entry.'),
  }),
  owned: z.object({
    category_id: uuid,
    title: text(160).describe('Name as the owner says it, eg: "Tudor Black Bay 58"'),
    status: z.enum(['owned', 'in_service', 'loaned']).default('owned'),
    fields: z.array(fieldEntry).max(50).optional(),
    tags: z.array(z.string().min(1).max(40)).max(10).optional(),
    note: text(MAX_ENTRY).optional().describe('Becomes the first journal entry'),
  }),
  inbox: z.object({
    limit: z.number().int().min(1).max(10).default(10),
    before: z.string().datetime({ offset: true }).optional().describe('Only photos added before this'),
  }),
  importUrls: z.object({ urls: z.array(z.string().max(2000)).min(1).max(5) }),
  move: z.object({
    photo_ids: z.array(uuid).min(1).max(20),
    target: z.union([
      z.strictObject({ item_id: uuid, entry_id: uuid }).describe('Attach to an existing journal entry'),
      z.strictObject({ item_id: uuid, as: z.literal('attachment') }).describe('Add as an item attachment'),
      z.strictObject({ item_id: uuid }).describe("Add to the item's photos"),
      z.strictObject({ post_id: uuid }).describe('Set a blog post image (owner, one photo)'),
    ]),
  }),
  deletePhotos: z.object({ photo_ids: z.array(uuid).min(1).max(50) }),
  merge: z.object({
    keep_item_id: uuid,
    drop_item_id: uuid,
    take_from_drop: z.array(z.string().min(1).max(100)).max(100).default([])
      .describe('Details whose value should come from the dropped item, by label as get_item shows them, plus "title" or "status". Others keep the kept item\'s value; empty ones are filled from the dropped item.'),
  }),
  fill: z.object({ item_id: uuid, fields: z.array(fieldEntry).min(1).max(50) }),
  part: z.object({ setup_id: uuid.describe('The setup, eg: a rod and reel combo item'), part_id: uuid.describe('The item that goes in it') }),
};

export const appendFits = (current: string, addition: string) => current.length + 2 + addition.length <= MAX_ENTRY;

export function plainSnippet(html: string) {
  return html.replace(/<\/?mark>/g, '**').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

export const itemLink = (origin: string, category: string, item: string) => `${origin}/c/${category}/${item}#journal`;
export const entryLink = (origin: string, category: string, item: string, entry: string) => `${origin}/c/${category}/${item}#entry-${entry}`;

export const fieldList = (fields: CategoryField[]) => fields.map((f) =>
  f.field_type === 'select' && f.options?.length ? `${f.label} (${f.options.join(', ')})` : f.label).join('; ') || 'none';

// Same shape the web item form posts, so itemFromForm validates it.
export function fieldsForm(fields: CategoryField[], title: string, entries: { field: string; value: string; currency?: string }[]) {
  const form = new FormData();
  form.set('title', title.trim());
  const byLabel = new Map(fields.map((f) => [f.label.trim().toLowerCase(), f]));
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = entry.field.trim().toLowerCase();
    const field = byLabel.get(key);
    if (!field) throw new InputError(`No field named "${entry.field.trim()}". Fields: ${fieldList(fields)}.`);
    if (seen.has(key)) throw new InputError(`"${field.label}" is given twice.`);
    seen.add(key);
    const raw = entry.value.trim();
    if (field.field_type === 'boolean') {
      if (raw.toLowerCase() === 'true') form.set(field.id, 'on');
      else if (raw.toLowerCase() !== 'false') throw new InputError(`${field.label} must be true or false.`);
      continue;
    }
    form.set(field.id, raw);
    if (field.field_type === 'money') form.set(`${field.id}_currency`, (entry.currency ?? '').trim());
  }
  return form;
}

export type FillEntry = z.infer<typeof fieldEntry>;

// Blank fields only. Each entry goes through the web form's parser; one bad entry doesn't stop the rest.
export function fillFromEntries(fields: CategoryField[], existing: ItemValue[], entries: FillEntry[]) {
  const set = new Set(existing.map((v) => v.field_id));
  const byLabel = new Map(fields.map((f) => [f.label.trim().toLowerCase(), f]));
  const seen = new Set<string>();
  const rows: ItemValue[] = [];
  const filled: string[] = [];
  const skipped: string[] = [];
  const rejected: { field: string; reason: string }[] = [];
  for (const entry of entries) {
    const key = entry.field.trim().toLowerCase();
    const field = byLabel.get(key);
    const reject = (reason: string) => rejected.push({ field: entry.field.trim(), reason });
    if (!field) {
      reject(`No field named "${entry.field.trim()}". Fields: ${fieldList(fields)}.`);
      continue;
    }
    if (seen.has(key)) {
      reject(`"${field.label}" is given twice.`);
      continue;
    }
    seen.add(key);
    if (set.has(field.id)) {
      skipped.push(field.label);
      continue;
    }
    try {
      const row = fieldValueFromForm({ ...field, required: false }, fieldsForm(fields, 'x', [entry]));
      if (!row) {
        reject(`No value given for ${field.label}.`);
        continue;
      }
      rows.push(row);
      filled.push(field.label);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      reject(error.message);
    }
  }
  return { rows, filled, skipped, rejected };
}

type MoveInput = z.infer<typeof schemas.move>['target'];
export function toMoveTarget(t: MoveInput): MoveTarget {
  if ('post_id' in t) return { kind: 'blog', post_id: t.post_id };
  if ('entry_id' in t) return { kind: 'journal', item_id: t.item_id, entry_id: t.entry_id };
  if ('as' in t) return { kind: 'attachment', item_id: t.item_id };
  return { kind: 'photos', item_id: t.item_id };
}

class ToolError extends Error {}

type Block = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
class ToolContent {
  content: Block[];
  constructor(content: Block[]) {
    this.content = content;
  }
}

// Readable message for a failed Supabase call. RLS refusals arrive as 42501.
function check<T>(result: { data: T; error: { code?: string; message: string } | null }, what: string): T {
  if (!result.error) return result.data;
  const code = result.error.code ?? '';
  if (code === '42501') throw new ToolError(`You don't have edit access for ${what}.`);
  if (code === '22001') throw new ToolError('Entries are limited to 12,000 characters.');
  if (code === 'P0002') throw new ToolError('That entry is not on this item.');
  if (code === '22023') throw new ToolError(result.error.message);
  throw new ToolError(`Couldn't ${what}. Try again.`);
}

type Ctx = { db: Database; member: Member; origin: string };
type Snapshot = Record<string, unknown> | unknown[];

const json = (value: Snapshot) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });

async function itemRow(db: Database, id: string) {
  const row = check(await db.from('items').select('id, title, category_id, categories(name)').eq('id', id).maybeSingle(), 'read that item') as
    { id: string; title: string; category_id: string; categories: { name: string } | null } | null;
  if (!row) throw new ToolError('No item with that id is visible to you.');
  return row;
}

async function entryRow(db: Database, id: string) {
  const row = check(await db.from('journal_entries').select('id, item_id, body, created_at, author_email, items(category_id, title)')
    .eq('id', id).maybeSingle(), 'read that entry') as
    { id: string; item_id: string; body: string; created_at: string; author_email: string; items: { category_id: string; title: string } | null } | null;
  if (!row || !row.items) throw new ToolError('No journal entry with that id is visible to you.');
  return row;
}

async function tagsOf(db: Database, itemIds: string[]) {
  const byItem = new Map<string, string[]>();
  if (!itemIds.length) return byItem;
  const rows = check(await db.from('item_tags').select('item_id, tags(name)').in('item_id', itemIds), 'read tags') as
    unknown as { item_id: string; tags: { name: string } | null }[];
  for (const r of rows ?? []) if (r.tags) byItem.set(r.item_id, [...(byItem.get(r.item_id) ?? []), r.tags.name].sort());
  return byItem;
}

type SourceRow = { entry_id: string; item_id: string; kind: string; ref: string; recorded_at: string | null; title: string | null };

async function sourcesOf(db: Database, entryIds: string[]) {
  if (!entryIds.length) return [] as SourceRow[];
  return (check(await db.from('journal_sources').select('entry_id, item_id, kind, ref, recorded_at, title').in('entry_id', entryIds), 'read sources') ?? []) as SourceRow[];
}

const excerpt = (body: string) => (body.length > 300 ? `${body.slice(0, 300)}…` : body);

async function searchHits(ctx: Ctx, args: { query: string; kinds?: string[]; category_id?: string; limit: number }) {
  return (check(await ctx.db.rpc('search_collection', {
    q: args.query, kinds: args.kinds ?? null, category_id: args.category_id ?? null, max: args.limit,
  }), 'search') ?? []) as { kind: string; item_id: string; entry_id: string | null; tag_id: string | null;
    category_id: string; category_name: string; title: string; snippet: string }[];
}

// Values of the fields people usually ask about, matched by label.
async function summaryFields(db: Database, itemIds: string[]) {
  const out = new Map<string, Record<string, string>>();
  if (!itemIds.length) return out;
  const values = (check(await db.from('item_values').select('item_id, value_text, category_fields!inner(label)').in('item_id', itemIds)
    .not('value_text', 'is', null), 'read item details') ?? []) as unknown as { item_id: string; value_text: string; category_fields: { label: string } }[];
  for (const v of values) {
    const key = v.category_fields.label.toLowerCase().replace(/\s+number$/, '');
    if (!['manufacturer', 'brand', 'model', 'reference', 'ref'].includes(key)) continue;
    const name = key === 'brand' ? 'manufacturer' : key === 'ref' ? 'reference' : key;
    out.set(v.item_id, { ...(out.get(v.item_id) ?? {}), [name]: v.value_text });
  }
  return out;
}

export const tools = {
  async list_categories(ctx: Ctx) {
    const rows = (check(await ctx.db.from('categories').select('id, name').order('position'), 'list categories') ?? []) as { id: string; name: string }[];
    return rows.map((c) => ({ id: c.id, name: c.name, role: ctx.member.role === 'owner' ? 'owner' : ctx.member.access[c.id] ?? 'viewer' }));
  },

  async list_tags(ctx: Ctx, { category_id }: z.infer<typeof schemas.tagsList>) {
    let query = ctx.db.from('item_tags').select('tag_id, tags(name), items!inner(category_id)');
    if (category_id) query = query.eq('items.category_id', category_id);
    const rows = (check(await query, 'list tags') ?? []) as unknown as { tag_id: string; tags: { name: string } | null }[];
    const counts = new Map<string, number>();
    for (const r of rows) if (r.tags) counts.set(r.tags.name, (counts.get(r.tags.name) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, items]) => ({ name, items }));
  },

  async search_collection(ctx: Ctx, args: z.infer<typeof schemas.search>) {
    return (await searchHits(ctx, args)).map((h) => ({
      kind: h.kind, item_id: h.item_id, item: h.title, category: h.category_name,
      ...(h.entry_id ? { entry_id: h.entry_id } : {}), snippet: plainSnippet(h.snippet),
      link: h.entry_id ? entryLink(ctx.origin, h.category_id, h.item_id, h.entry_id) : itemLink(ctx.origin, h.category_id, h.item_id),
    }));
  },

  async find_items(ctx: Ctx, args: z.infer<typeof schemas.find>) {
    const hits = await searchHits(ctx, { query: args.query, kinds: ['item'], category_id: args.category_id, limit: args.tags?.length ? 50 : args.limit });
    const seen = new Map<string, (typeof hits)[number]>();
    for (const h of hits) if (!seen.has(h.item_id)) seen.set(h.item_id, h);
    const ids = [...seen.keys()];
    const [tags, fields] = await Promise.all([tagsOf(ctx.db, ids), summaryFields(ctx.db, ids)]);
    const wanted = (args.tags ?? []).map((t) => t.trim().toLowerCase());
    return ids.filter((id) => wanted.every((t) => (tags.get(id) ?? []).some((n) => n.toLowerCase() === t)))
      .slice(0, args.limit).map((id) => {
        const h = seen.get(id)!;
        return { item_id: id, category_id: h.category_id, category: h.category_name, title: h.title,
          ...fields.get(id), tags: tags.get(id) ?? [], link: itemLink(ctx.origin, h.category_id, id) };
      });
  },

  async get_item(ctx: Ctx, { item_id }: z.infer<typeof schemas.item>) {
    const item = await itemRow(ctx.db, item_id);
    const [fields, values, tags, entries] = await Promise.all([
      ctx.db.from('category_fields').select('*').eq('category_id', item.category_id).order('position'),
      ctx.db.from('item_values').select('*').eq('item_id', item_id),
      tagsOf(ctx.db, [item_id]),
      ctx.db.from('journal_entries').select('id, created_at, author_email, body', { count: 'exact' }).eq('item_id', item_id)
        .order('created_at', { ascending: false }).limit(3),
    ]);
    const byField = new Map(((check(values, 'read item details') ?? []) as ItemValue[]).map((v) => [v.field_id, v]));
    const details = Object.fromEntries(((check(fields, 'read item details') ?? []) as CategoryField[])
      .map((f) => [f.label, displayFieldValue(f, byField.get(f.id))]).filter(([, v]) => v !== ''));
    const recent = (check(entries, 'read the journal') ?? []) as { id: string; created_at: string; author_email: string; body: string }[];
    return { item_id, title: item.title, category_id: item.category_id, category: item.categories?.name ?? '', details,
      tags: tags.get(item_id) ?? [], journal_entries: entries.count ?? recent.length,
      newest_entries: recent.map((e) => ({ entry_id: e.id, date: e.created_at, author: e.author_email, excerpt: excerpt(e.body) })),
      link: itemLink(ctx.origin, item.category_id, item_id) };
  },

  async list_journal_entries(ctx: Ctx, { item_id, limit, before }: z.infer<typeof schemas.entries>) {
    const item = await itemRow(ctx.db, item_id);
    let query = ctx.db.from('journal_entries').select('id, created_at, author_email, body').eq('item_id', item_id)
      .order('created_at', { ascending: false }).limit(limit);
    if (before) query = query.lt('created_at', before);
    const rows = (check(await query, 'read the journal') ?? []) as { id: string; created_at: string; author_email: string; body: string }[];
    const sources = await sourcesOf(ctx.db, rows.map((r) => r.id));
    return rows.map((r) => ({ entry_id: r.id, date: r.created_at, author: r.author_email, excerpt: excerpt(r.body),
      sources: sources.filter((s) => s.entry_id === r.id).map((s) => ({ kind: s.kind, recording_id: s.ref, recorded_at: s.recorded_at, title: s.title })),
      link: entryLink(ctx.origin, item.category_id, item_id, r.id) }));
  },

  async read_journal_entry(ctx: Ctx, { entry_id }: z.infer<typeof schemas.entry>) {
    const entry = await entryRow(ctx.db, entry_id);
    const sources = await sourcesOf(ctx.db, [entry_id]);
    // Other visible items filed from the same recording.
    const siblings = sources.length ? (check(await ctx.db.from('journal_sources').select('kind, ref, item_id, entry_id, items(title, category_id)')
      .in('ref', sources.map((s) => s.ref)).neq('item_id', entry.item_id), 'read sources') ?? []) as unknown as
      { kind: string; ref: string; item_id: string; entry_id: string; items: { title: string; category_id: string } | null }[] : [];
    const attachments = (check(await ctx.db.from('attachments').select('id, url, label, filename').eq('entry_id', entry_id), 'read attachments') ?? []) as
      { id: string; url: string | null; label: string | null; filename: string | null }[];
    return { entry_id, item_id: entry.item_id, item: entry.items!.title, date: entry.created_at, author: entry.author_email, body: entry.body,
      sources: sources.map((s) => ({ kind: s.kind, recording_id: s.ref, recorded_at: s.recorded_at, title: s.title,
        also_filed_on: siblings.filter((o) => o.kind === s.kind && o.ref === s.ref && o.items).map((o) => ({
          item_id: o.item_id, item: o.items!.title, entry_id: o.entry_id, link: entryLink(ctx.origin, o.items!.category_id, o.item_id, o.entry_id) })) })),
      links: attachments.filter((a) => a.url).map((a) => ({ url: a.url, label: a.label })),
      files: attachments.filter((a) => a.filename).map((a) => a.filename),
      link: entryLink(ctx.origin, entry.items!.category_id, entry.item_id, entry_id) };
  },

  async create_journal_entry(ctx: Ctx, { item_id, body, source: s, entry_date }: z.infer<typeof schemas.create>) {
    const item = await itemRow(ctx.db, item_id);
    const rows = check(await ctx.db.rpc('add_journal_text', {
      p_item_id: item_id, p_entry_id: null, p_text: body, p_kind: s?.kind ?? null, p_ref: s?.recording_id ?? null,
      p_recorded_at: s?.recorded_at ?? null, p_title: s?.title ?? null, p_entry_date: entry_date ?? null,
    }), `this item's journal`) as { entry_id: string; changed: boolean }[];
    const [row] = rows;
    return { entry_id: row.entry_id, created: row.changed, link: entryLink(ctx.origin, item.category_id, item_id, row.entry_id),
      ...(row.changed ? {} : { note: 'This recording was already filed on this item; returned the existing entry.' }) };
  },

  async append_to_journal_entry(ctx: Ctx, { entry_id, text: addition, source: s }: z.infer<typeof schemas.append>) {
    const entry = await entryRow(ctx.db, entry_id);
    if (!appendFits(entry.body, addition)) {
      throw new ToolError(`That would make the entry ${entry.body.length + 2 + addition.length} characters; the limit is 12,000. Create a new entry instead.`);
    }
    const rows = check(await ctx.db.rpc('add_journal_text', {
      p_item_id: entry.item_id, p_entry_id: entry_id, p_text: addition, p_kind: s?.kind ?? null, p_ref: s?.recording_id ?? null,
      p_recorded_at: s?.recorded_at ?? null, p_title: s?.title ?? null,
    }), `this item's journal`) as { entry_id: string; changed: boolean }[];
    const after = await entryRow(ctx.db, rows[0].entry_id);
    return { entry_id: rows[0].entry_id, appended: rows[0].changed, length: after.body.length,
      link: entryLink(ctx.origin, entry.items!.category_id, entry.item_id, rows[0].entry_id),
      ...(rows[0].changed ? {} : { note: 'This recording was already filed on this item; nothing was added.' }) };
  },

  async add_item_tags(ctx: Ctx, { item_id, tags }: z.infer<typeof schemas.tags>) {
    await itemRow(ctx.db, item_id);
    const rows = (check(await ctx.db.rpc('add_item_tags', { p_item_id: item_id, p_names: tags }), 'tag this item') ?? []) as
      { name: string; created: boolean }[];
    const now = await tagsOf(ctx.db, [item_id]);
    return { item_id, tags: now.get(item_id) ?? [], new_tags: rows.filter((r) => r.created).map((r) => r.name) };
  },

  async add_item_part(ctx: Ctx, { setup_id, part_id }: z.infer<typeof schemas.part>) {
    const setup = await itemRow(ctx.db, setup_id);
    if (!canEdit(ctx.member, setup.category_id)) throw new ToolError('You have read-only access to this category.');
    const part = await itemRow(ctx.db, part_id);
    const { error } = await ctx.db.from('item_parts').insert({ setup_id, part_id });
    if (error?.code === '23514') throw new ToolError('An item cannot be a part of itself.');
    if (error && error.code !== '23505') check({ data: null, error }, 'this setup');
    return { setup: setup.title, part: part.title, link: `${ctx.origin}/c/${setup.category_id}/${setup_id}#parts` };
  },

  async add_journal_link(ctx: Ctx, { entry_id, url, label }: z.infer<typeof schemas.link>) {
    const entry = await entryRow(ctx.db, entry_id);
    const row = check(await ctx.db.from('attachments').insert({ item_id: entry.item_id, entry_id, url, label: label ?? null })
      .select('id').single(), 'add a link to this entry') as { id: string };
    return { attachment_id: row.id, link: entryLink(ctx.origin, entry.items!.category_id, entry.item_id, entry_id) };
  },

  async collection_profile(ctx: Ctx, { category_id }: z.infer<typeof schemas.profile>) {
    if (!canView(ctx.member, category_id)) throw new ToolError('No category with that id is visible to you.');
    return (await loadProfile(ctx.db, category_id)).profile;
  },

  async add_wishlist_item(ctx: Ctx, { category_id, title, note }: z.infer<typeof schemas.wishlist>) {
    if (!canEdit(ctx.member, category_id)) throw new ToolError(`You don't have edit access for this category.`);
    const id = await addWishlistItem(ctx.db, category_id, title.trim(), note);
    return { item_id: id, status: 'wishlist', link: itemLink(ctx.origin, category_id, id) };
  },

  async add_owned_item(ctx: Ctx, { category_id, title, status, fields: entries, tags, note }: z.infer<typeof schemas.owned>) {
    if (!canEdit(ctx.member, category_id)) throw new ToolError(`You don't have edit access for this category.`);
    const fieldRows = (check(await ctx.db.from('category_fields').select('*').eq('category_id', category_id).order('position'),
      'read this category') ?? []) as CategoryField[];
    let parsed;
    try {
      parsed = itemFromForm(fieldRows, fieldsForm(fieldRows, title, entries ?? []));
    } catch (error) {
      if (error instanceof InputError) throw new ToolError(error.message);
      throw error;
    }
    const item = check(await ctx.db.from('items').insert({ category_id, title: parsed.title, status }).select('id').single(),
      'add to this category') as { id: string };
    // The item exists now: a failed step must not make the caller retry and add it twice.
    const steps: [string, () => PromiseLike<{ error: { code?: string } | null }>][] = [];
    if (parsed.values.length) steps.push(['details', () => ctx.db.from('item_values').insert(parsed.values.map((v) => ({ ...v, item_id: item.id })))]);
    if (tags?.length) steps.push(['tags', () => ctx.db.rpc('add_item_tags', { p_item_id: item.id, p_names: tags })]);
    if (note) steps.push(['journal note', () => ctx.db.from('journal_entries').insert({ item_id: item.id, body: note })]);
    const failed: string[] = [];
    for (const [step, run] of steps) {
      try {
        const { error } = await run();
        if (!error) continue;
        console.error(`add_owned_item ${step} failed: ${error.code ?? 'unknown'}`);
      } catch {
        console.error(`add_owned_item ${step} failed: thrown`);
      }
      failed.push(step);
    }
    return { item_id: item.id, status, link: itemLink(ctx.origin, category_id, item.id), photos_link: `${ctx.origin}/photos`,
      ...(failed.length ? { warning: `Added, but couldn't save its ${failed.join(', ')}. Don't add it again; add the missing part on the item page.` } : {}) };
  },

  async list_inbox_photos(ctx: Ctx, { limit, before }: z.infer<typeof schemas.inbox>) {
    const photos = await listInbox(ctx.db, limit, before);
    const blocks: Block[] = [{ type: 'text', text: JSON.stringify(photos.map((p) => ({
      photo_id: p.id, filename: p.filename, added: p.created_at, bytes: p.size })), null, 2) }];
    for (const p of photos) {
      const preview = await previewOf(ctx.db, p);
      blocks.push(preview ? { type: 'text', text: `Preview of ${p.id}:` } : { type: 'text', text: `No preview for ${p.id} (too large).` });
      if (preview) blocks.push({ type: 'image', ...preview });
    }
    return new ToolContent(blocks);
  },

  async import_photos_from_urls(ctx: Ctx, { urls }: z.infer<typeof schemas.importUrls>) {
    const results = [];
    for (const raw of urls) {
      try {
        // fetchImage does not validate; checkImageUrl must run first.
        const url = checkImageUrl(raw);
        const { bytes, mime } = await fetchImage(url);
        const id = await saveToInbox(ctx.db, ctx.member.user_id, bytes, mime, filenameFromUrl(url, mime));
        results.push({ url: raw, saved: true, photo_id: id });
      } catch (error) {
        results.push({ url: raw, saved: false, reason: error instanceof FetchRefused ? error.message : "Couldn't save it. Try again." });
      }
    }
    return { results, photos_link: `${ctx.origin}/photos` };
  },

  async move_inbox_photos(ctx: Ctx, { photo_ids, target }: z.infer<typeof schemas.move>) {
    let results;
    try {
      results = await moveInboxPhotos(ctx.db, ctx.member, photo_ids, toMoveTarget(target));
    } catch (error) {
      if (error instanceof HttpError) throw new ToolError(error.message);
      throw error;
    }
    return results.map((r) => ({ photo_id: r.photo_id, moved: r.moved, ...(r.reason ? { reason: r.reason } : {}),
      ...(r.warning ? { warning: r.warning } : {}),
      ...(r.moved && r.post_id ? { link: `${ctx.origin}/blog/manage/${r.post_id}` } : {}),
      ...(r.moved && r.entry_id ? { link: entryLink(ctx.origin, r.category_id!, r.item_id!, r.entry_id) } : {}),
      ...(r.moved && r.item_id && !r.entry_id ? { link: itemLink(ctx.origin, r.category_id!, r.item_id) } : {}) }));
  },

  async delete_inbox_photos(ctx: Ctx, { photo_ids }: z.infer<typeof schemas.deletePhotos>) {
    return { deleted: await deleteInboxPhotos(ctx.db, photo_ids) };
  },

  async merge_items(ctx: Ctx, { keep_item_id, drop_item_id, take_from_drop }: z.infer<typeof schemas.merge>) {
    const item = await itemRow(ctx.db, keep_item_id);
    if (!canEdit(ctx.member, item.category_id)) throw new ToolError(`You don't have edit access for this category.`);
    const fields = (check(await ctx.db.from('category_fields').select('*').eq('category_id', item.category_id), 'read item details') ?? []) as CategoryField[];
    let picks;
    try {
      picks = picksFromLabels(take_from_drop, fields);
    } catch (error) {
      throw new ToolError((error as Error).message);
    }
    check(await ctx.db.rpc('merge_items', { p_keep: keep_item_id, p_drop: drop_item_id, p_picks: picks }), 'merge these items');
    return { item_id: keep_item_id, merged: drop_item_id, link: itemLink(ctx.origin, item.category_id, keep_item_id) };
  },

  async fill_item_fields(ctx: Ctx, { item_id, fields: entries }: z.infer<typeof schemas.fill>) {
    const item = await itemRow(ctx.db, item_id);
    if (!canEdit(ctx.member, item.category_id)) throw new ToolError('You have read-only access to this category.');
    const [fieldRes, valueRes] = await Promise.all([
      ctx.db.from('category_fields').select('*').eq('category_id', item.category_id).order('position'),
      ctx.db.from('item_values').select('*').eq('item_id', item_id),
    ]);
    const fieldRows = (check(fieldRes, 'read item details') ?? []) as CategoryField[];
    const values = (check(valueRes, 'read item details') ?? []) as ItemValue[];
    const { rows, filled, skipped, rejected } = fillFromEntries(fieldRows, values, entries);
    if (rows.length) check(await ctx.db.from('item_values').insert(rows.map((r) => ({ ...r, item_id }))), 'fill these details');
    return { item_id, link: itemLink(ctx.origin, item.category_id, item_id), filled, skipped, rejected };
  },
};

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
const write = (idempotent: boolean) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: idempotent, openWorldHint: false });

export const definitions: { name: keyof typeof tools; title: string; description: string; input: z.ZodObject; annotations: object }[] = [
  { name: 'list_categories', title: 'List categories', input: schemas.none, annotations: read,
    description: 'Categories you can see, with your role in each (owner, editor, auditor, viewer). Viewers do not see prices or values.' },
  { name: 'list_tags', title: 'List tags', input: schemas.tagsList, annotations: read,
    description: 'Tags on items you can see, with how many items carry each. Optionally for one category.' },
  { name: 'search_collection', title: 'Search the collection', input: schemas.search, annotations: read,
    description: 'Search item titles, field values (eg: a partial reference like "311.30"), journal entries and tags. '
      + 'Use when a name does not match a title, for example a nickname kept in a tag or mentioned in an older entry.' },
  { name: 'find_items', title: 'Find items', input: schemas.find, annotations: read,
    description: 'Find items by title or field values, optionally only those carrying given tags. '
      + 'If more than one item matches, list them and ask which one is meant before writing anything.' },
  { name: 'get_item', title: 'Get an item', input: schemas.item, annotations: read,
    description: 'An item with its field values, tags, journal entry count and newest three entries.' },
  { name: 'list_journal_entries', title: 'List journal entries', input: schemas.entries, annotations: read,
    description: 'Journal entries for an item, newest first, with the first 300 characters and their sources.' },
  { name: 'read_journal_entry', title: 'Read a journal entry', input: schemas.entry, annotations: read,
    description: 'The full markdown of one entry, its sources (with other items filed from the same recording) and its links and files.' },
  { name: 'create_journal_entry', title: 'Create a journal entry', input: schemas.create, annotations: write(true),
    description: 'Add a markdown entry to one item\'s journal (at most 12,000 characters). Write a summary in the owner\'s voice, '
      + 'not a raw transcript, and put the recording\'s date in the first line. When a recording covers several items, '
      + 'file one entry per item holding only what was said about that item, with the same source on each; end each with '
      + '"Also discussed:" and full https links to the other items. Show the drafts and get a go-ahead first unless told to '
      + 'just write. Pass source for Plaud recordings: repeating the call returns the existing entry with created false.' },
  { name: 'append_to_journal_entry', title: 'Append to a journal entry', input: schemas.append, annotations: write(true),
    description: 'Add text to the end of an existing entry, after a blank line. Refuses to grow an entry past 12,000 characters. '
      + 'With a source, repeating the call adds nothing.' },
  { name: 'add_item_tags', title: 'Tag an item', input: schemas.tags, annotations: write(true),
    description: 'Add up to 10 tags to an item. Existing tags are reused, matching names without regard to case. Tags cannot be removed or renamed here.' },
  { name: 'add_item_part', title: 'Add a part to a setup', input: schemas.part, annotations: write(true),
    description: 'Link an item as a part of a setup item (eg: a reel in a rod and reel combo). The setup is an ordinary item, '
      + 'often in a Setups category; parts may come from any category and sit in several setups. Adding an existing part does nothing. '
      + 'Parts cannot be removed here.' },
  { name: 'add_journal_link', title: 'Add a link to an entry', input: schemas.link, annotations: write(false),
    description: 'Attach an http or https link, with an optional label, to a journal entry.' },
  { name: 'collection_profile', title: 'Profile a category', input: schemas.profile, annotations: read,
    description: 'One category in a single call: held items (owned, in service, loaned) with their text and choice field values '
      + 'and tags, wishlist titles, and names the collector dismissed as suggestions. Use before suggesting similar items.' },
  { name: 'add_wishlist_item', title: 'Add to the wishlist', input: schemas.wishlist, annotations: write(false),
    description: 'Create a wishlist item in a category. Put why it was suggested and a source link in note; it becomes the '
      + 'first journal entry. Show the suggestions and get a go-ahead before adding.' },
  { name: 'add_owned_item', title: 'Add an owned item', input: schemas.owned, annotations: write(false),
    description: 'Record an item the owner has (owned, in service or loaned) with its field values by label, optional tags '
      + 'and a first journal note. An unknown label returns the list of field labels and choices. Confirm the details first. '
      + 'For the owner\'s own photos, send them photos_link, then file the photos with list_inbox_photos and move_inbox_photos.' },
  { name: 'list_inbox_photos', title: 'List inbox photos', input: schemas.inbox, annotations: read,
    description: 'Photos waiting in the signed-in member\'s private inbox, newest first, with small previews to tell them apart.' },
  { name: 'import_photos_from_urls', title: 'Import photos from URLs', input: schemas.importUrls,
    annotations: { ...write(false), openWorldHint: true },
    description: 'Download up to 5 public https image URLs (eg: a dealer listing) into the inbox. JPEG, PNG, WebP, AVIF or GIF up to 20 MB. '
      + 'Only for photos already online; photos attached in this chat can\'t be passed here, so send photos_link instead.' },
  { name: 'move_inbox_photos', title: 'File inbox photos', input: schemas.move, annotations: write(false),
    description: 'Move inbox photos to an item\'s photos, an existing journal entry, an item attachment, or (owner, one photo) a blog '
      + 'post image. Say which photos go where and get a go-ahead first.' },
  { name: 'delete_inbox_photos', title: 'Delete inbox photos', input: schemas.deletePhotos, annotations: destructive,
    description: 'Permanently delete photos from the inbox. Only when the owner asks.' },
  { name: 'merge_items', title: 'Merge two items', input: schemas.merge, annotations: { ...destructive, idempotentHint: false },
    description: 'Merge a duplicate into another item in the same category: photos, journal, attachments, tags, setup parts, values, service, '
      + 'accuracy checks and wear move to the kept item, then the duplicate is deleted. Cannot be undone; show both items '
      + 'with get_item and get a go-ahead first.' },
  { name: 'fill_item_fields', title: 'Fill blank details', input: schemas.fill, annotations: write(true),
    description: 'Fill blank details on an item by label, as get_item and add_owned_item use them. Details that already have a '
      + 'value are skipped, never overwritten; the title never changes. Dates as YYYY-MM-DD, booleans as true or false, money '
      + 'as the amount in value with the three-letter code in currency. Returns which details were filled, skipped and rejected with reasons.' },
];

function origin() {
  return new URL(process.env.APP_ORIGIN || 'http://localhost:3000').origin;
}

export function registerZeitSafeTools(server: McpServer) {
  for (const def of definitions) {
    server.registerTool(def.name, { title: def.title, description: def.description, inputSchema: def.input, annotations: def.annotations },
      async (args: Record<string, unknown>, ctx: { http?: { authInfo?: unknown } }) => {
        const auth = ctx.http?.authInfo as McpAuth | undefined;
        if (!auth) return { isError: true, content: [{ type: 'text' as const, text: 'Not signed in.' }] };
        const started = Date.now();
        try {
          const run = tools[def.name] as (c: Ctx, a: Record<string, unknown>) => Promise<Snapshot | ToolContent>;
          const result = await run({ db: databaseForToken(auth.token), member: auth.extra.member, origin: origin() }, args);
          console.info(JSON.stringify({ mcp: def.name, user: auth.extra.userId, client: auth.clientId, ok: true, ms: Date.now() - started }));
          return result instanceof ToolContent ? { content: result.content } : json(result);
        } catch (error) {
          const message = error instanceof ToolError ? error.message : 'Something went wrong. Try again.';
          if (!(error instanceof ToolError)) console.error(error);
          console.info(JSON.stringify({ mcp: def.name, user: auth.extra.userId, client: auth.clientId, ok: false, ms: Date.now() - started }));
          return { isError: true, content: [{ type: 'text' as const, text: message }] };
        }
      });
  }
  server.registerPrompt('suggest_similar', {
    title: 'Suggest similar items',
    description: 'Lesser-known makers, artists or models similar to what a category already holds.',
    argsSchema: z.object({ category: z.string().max(100).describe('Category name, eg: Watches') }),
  }, ({ category }: { category: string }) => ({
    messages: [{ role: 'user' as const, content: { type: 'text' as const, text: suggestPromptText(category) } }],
  }));
}

export const toolNames = definitions.map((d) => d.name);

export const instructions = 'Zeit Safe is a private collection of valuables. Items live in categories; each item has a markdown journal. '
  + 'To file a recording: find the item with find_items (or search_collection for nicknames), confirm the match when there is more '
  + 'than one, draft the entry, then create_journal_entry with the recording as source. One entry per item.'
  + ' To suggest similar items, use collection_profile, then add_wishlist_item for the ones the owner picks.'
  + ' To record an item the owner has, use add_owned_item. Photos attached in chat can\'t reach Zeit Safe: send the photos_link, '
  + 'then use list_inbox_photos and move_inbox_photos; use import_photos_from_urls only for photos already online.'
  + ' To merge duplicates, show both with get_item, get a go-ahead, then use merge_items.'
  + ' To fill blank details on an item (eg: after a web search), use fill_item_fields.';
