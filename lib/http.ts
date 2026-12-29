import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { mfaState } from './model.ts';
import type { Access, CategoryRole, Member, Sharer } from './model.ts';

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const noCache = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

export function html(content: string, status = 200) {
  return new Response(content, {
    status,
    headers: { ...noCache, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'same-origin' },
  });
}

export function redirect(location: string) {
  return new Response(null, { status: 303, headers: { ...noCache, Location: location } });
}

export const homeUrl = (request: Request) => new URL(process.env.APP_ORIGIN || request.url).origin;

export function assertOrigin(request: Request) {
  const origin = request.headers.get('origin') ?? '';
  if (origin !== homeUrl(request) && origin !== new URL(request.url).origin) {
    throw new HttpError(403, 'Reload the page and try again.');
  }
}

export async function database() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new HttpError(503, 'This installation is waiting for its Supabase configuration.');
  // Imported here so tests can load this module outside Next.
  const { cookies } = await import('next/headers');
  const cookieStore = await cookies();
  return createServerClient(url, key, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (values) => {
        for (const { name, value, options } of values) {
          cookieStore.set(name, value, { ...options, httpOnly: true });
        }
      },
    },
  });
}

export type Database = Awaited<ReturnType<typeof database>>;

// For the MCP route: a client that acts as the bearer of an OAuth access token, so RLS
// sees the same user. No cookies, no session storage, no refresh.
export function databaseForToken(token: string) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new HttpError(503, 'This installation is waiting for its Supabase configuration.');
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }) as unknown as Database;
}

export async function currentMember(db: Database): Promise<Member | null> {
  const { data: { user } } = await db.auth.getUser();
  if (!user) return null;
  const { data, error } = await db.from('members').select('user_id,email,role')
    .eq('user_id', user.id).maybeSingle();
  if (error) throw new HttpError(503, 'The collection is temporarily unavailable.');
  if (!data) return null;
  const shared = await memberAccess(db, user.id);
  if (!shared) throw new HttpError(503, 'The collection is temporarily unavailable.');
  const { data: aal } = await db.auth.mfa.getAuthenticatorAssuranceLevel();
  const hasAuthenticator = (user.factors ?? []).some((f) => f.status === 'verified');
  const role = data.role as Member['role'];
  return { user_id: data.user_id, email: data.email, role, ...shared, mfa: mfaState(role, hasAuthenticator, aal?.currentLevel) };
}

// A member's categories: their own as 'owner', plus grants. Sharers are the
// owners of categories shared with them, for the Shared with me menu.
export async function memberAccess(db: Database, userId: string): Promise<{ access: Record<string, Access>; sharers: Sharer[] } | null> {
  const [owned, grants] = await Promise.all([
    db.from('categories').select('id').eq('owner_id', userId),
    db.from('member_categories').select('category_id,role').eq('user_id', userId),
  ]);
  if (owned.error || grants.error) return null;
  const access: Record<string, Access> = {};
  for (const g of grants.data ?? []) access[g.category_id] = g.role as CategoryRole;
  for (const c of owned.data ?? []) access[c.id] = 'owner';
  const sharedIds = (grants.data ?? []).map((g) => g.category_id as string);
  if (!sharedIds.length) return { access, sharers: [] };
  const cats = await db.from('categories').select('owner_id').in('id', sharedIds);
  if (cats.error) return null;
  const ownerIds = [...new Set((cats.data ?? []).map((c) => c.owner_id as string))].filter((id) => id !== userId);
  if (!ownerIds.length) return { access, sharers: [] };
  const people = await db.from('members').select('user_id,email').in('user_id', ownerIds).order('email');
  if (people.error) return null;
  return { access, sharers: (people.data ?? []) as Sharer[] };
}

export async function requireMember(db: Database) {
  const member = await currentMember(db);
  if (!member) throw new HttpError(401, 'Sign in with an account that has collection access.');
  if (member.mfa !== 'ok') throw new HttpError(401, 'Finish two-factor sign-in, then try again.');
  return member;
}

// Site Owners run the blog and manage accounts.
export function requireSiteOwner(member: Member) {
  if (member.role !== 'owner') throw new HttpError(403, 'Only a site Owner can make that change.');
}

// Category settings, sharing and other owner-only changes to one category.
export function requireCategoryOwner(member: Member, categoryId: string) {
  if (member.access[categoryId] !== 'owner') throw new HttpError(403, 'Only the owner of this category can make that change.');
}

export function ensure<T>(result: { data: T; error: { message: string; code?: string } | null }): T {
  if (result.error) {
    console.error('Supabase request failed', result.error.code);
    if (result.error.code === '23505') throw new HttpError(409, 'That value is already in use.');
    if (result.error.code === '42501') throw new HttpError(403, 'You do not have access to make that change.');
    throw new HttpError(503, 'The request could not be completed. Try again.');
  }
  return result.data;
}
