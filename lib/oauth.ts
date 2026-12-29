import { html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { canConnect, safeNext, value } from './model.ts';
import type { Member } from './model.ts';
import { consentPage } from './views.ts';

const validId = (id: string) => /^[\w-]{1,100}$/.test(id);
const expired = () => new HttpError(404, 'This request has expired. Start again from the app you are connecting.');

function allowed(member: Member | null) {
  if (!member) throw new HttpError(403, 'Only collection members can connect apps.');
  if (!canConnect(member)) throw new HttpError(403, 'Connecting an app needs edit access to at least one category.');
  return member;
}

// Owner rights through the app's token need this record; see session_ok() in the multi_collection migration.
async function recordApproval(db: Database, clientId: string) {
  const { error } = await db.rpc('record_oauth_approval', { p_client_id: clientId });
  if (error) throw new HttpError(403, 'Finish two-factor sign-in, then start again from the app.');
}

// GET /oauth/consent?authorization_id=. Supabase Auth sends the browser here.
// The route has already sent members without full two-factor sign-in to /mfa.
export async function consentGet(db: Database, member: Member | null, url: URL) {
  const id = url.searchParams.get('authorization_id') ?? '';
  if (!validId(id)) throw expired();
  if (!(await db.auth.getUser()).data.user) {
    return redirect(`/sign-in?${new URLSearchParams({ next: safeNext(url.pathname + url.search) })}`);
  }
  const who = allowed(member);
  const { data, error } = await db.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) throw expired();
  // Already approved before: Supabase answers with the client's redirect.
  if ('redirect_url' in data) return redirect(data.redirect_url);
  return html(consentPage(id, data.client, who));
}

// POST /oauth/consent: decision approve or deny.
export async function consentPost(db: Database, member: Member, form: FormData) {
  const id = value(form, 'authorization_id', 100);
  if (!validId(id)) throw expired();
  allowed(member);
  const { data } = await db.auth.oauth.getAuthorizationDetails(id);
  if (!data) throw expired();
  if (!('client' in data)) return redirect(data.redirect_url);
  if (value(form, 'decision', 10) === 'approve') {
    await recordApproval(db, data.client.id);
    const { data: done, error } = await db.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true });
    if (error || !done) throw expired();
    return redirect(done.redirect_url);
  }
  const { data: done, error } = await db.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
  if (error || !done) throw expired();
  return redirect(done.redirect_url);
}
