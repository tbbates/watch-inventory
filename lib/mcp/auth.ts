import type { AuthInfo } from '@modelcontextprotocol/server';
import { databaseForToken } from '../http.ts';
import type { Database } from '../http.ts';
import type { CategoryRole, Member } from '../model.ts';

export type McpAuth = AuthInfo & { extra: { member: Member; userId: string } };

// Member as the token sees it. An owner token for a client never approved from a
// two-factor session has no owner rights; refusing it makes the app sign in again.
async function memberForToken(db: Database, userId: string): Promise<Member | null> {
  const { data, error } = await db.from('members').select('user_id,email,role').eq('user_id', userId).maybeSingle();
  if (error || !data) return null;
  const access: Member['access'] = {};
  if (data.role === 'owner') {
    const rights = await db.rpc('has_owner_rights');
    if (rights.error || rights.data !== true) return null;
  } else {
    const grants = await db.from('member_categories').select('category_id,role').eq('user_id', userId);
    if (grants.error) return null;
    for (const g of grants.data ?? []) access[g.category_id] = g.role as CategoryRole;
  }
  return { user_id: data.user_id, email: data.email, role: data.role as Member['role'], access, mfa: 'ok' };
}

// withMcpAuth verifier: a Supabase access token issued to an OAuth client, for a member.
export async function verifyZeitSafeToken(_req: Request, token?: string): Promise<McpAuth | undefined> {
  if (!token) return undefined;
  const db = databaseForToken(token);
  const { data, error } = await db.auth.getClaims(token);
  const claims = data?.claims;
  if (error || !claims?.sub || claims.aud !== 'authenticated' || typeof claims.client_id !== 'string') return undefined;
  const member = await memberForToken(db, claims.sub);
  if (!member) return undefined;
  return { token, clientId: claims.client_id, scopes: [], expiresAt: claims.exp, extra: { member, userId: claims.sub } };
}
