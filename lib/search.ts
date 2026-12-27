import { ensure, html } from './http.ts';
import type { Database } from './http.ts';
import type { Member } from './model.ts';
import { page, searchPage } from './views.ts';
import type { SearchHit } from './views.ts';

// GET /search?q=
export async function searchGet(db: Database, member: Member, url: URL) {
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
  const hits = q.length >= 2
    ? (ensure(await db.rpc('search_collection', { q, max: 50 })) ?? []) as SearchHit[]
    : [];
  return html(page(q ? `Search: ${q}` : 'Search', searchPage(q, hits), member));
}
