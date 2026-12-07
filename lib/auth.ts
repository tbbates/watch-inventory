import type { EmailOtpType } from '@supabase/supabase-js';
import { database, homeUrl, html, HttpError, redirect } from './http.ts';
import { InputError, value } from './model.ts';
import { authPage, page } from './views.ts';

const forms = new Set(['/sign-in', '/accept-invite', '/forgot-password', '/new-password']);

function formRedirect(path: string, message: string) {
  return redirect(`${path}?${new URLSearchParams({ message })}`);
}

async function claimAccess(db: Awaited<ReturnType<typeof database>>) {
  const { data: role, error } = await db.rpc('claim_collection_invite');
  if (error) throw new HttpError(503, 'Collection access could not be checked. Try signing in again.');
  return redirect(role ? '/' : '/access-pending');
}

export async function authGet(request: Request, url: URL) {
  if (url.pathname === '/access-pending') {
    const db = await database();
    if (!(await db.auth.getUser()).data.user) return redirect('/sign-in');
    return html(page('Collection access', '<section class="auth-panel"><h1>Collection access</h1><p>Ask the owner to invite the email address you used to sign in. Sign in again after you receive an invitation.</p><form method="post" action="/auth/sign-out"><button class="button">Sign out</button></form></section>'));
  }
  if (forms.has(url.pathname)) {
    if (url.pathname === '/new-password') {
      const db = await database();
      if (!(await db.auth.getUser()).data.user) return redirect('/forgot-password');
    }
    return html(authPage(url.pathname, url.searchParams.get('message')?.slice(0, 240) || '', url.searchParams.get('email')?.slice(0, 254) || ''));
  }
  if (url.pathname !== '/auth/confirm') return null;
  const db = await database();
  const type = url.searchParams.get('type') as EmailOtpType | null;
  const hash = url.searchParams.get('token_hash');
  const code = url.searchParams.get('code');
  const recovery = type === 'recovery' || url.searchParams.get('recovery') === '1';
  const result = hash && type && ['signup', 'email', 'invite', 'recovery'].includes(type)
    ? await db.auth.verifyOtp({ type, token_hash: hash })
    : code ? await db.auth.exchangeCodeForSession(code) : null;
  if (!result || result.error) return formRedirect('/sign-in', 'The link expired or has already been used.');
  if (recovery) return redirect('/new-password');
  return claimAccess(db);
}

export async function authPost(request: Request, path: string, form: FormData) {
  const db = await database();
  const email = value(form, 'email', 254).toLowerCase();
  const rawPassword = form.get('password');
  const password = typeof rawPassword === 'string' ? rawPassword : '';
  const redirectTo = `${homeUrl(request)}/auth/confirm`;

  switch (path) {
    case '/auth/sign-in': {
      const { error } = await db.auth.signInWithPassword({ email, password });
      if (error) return formRedirect('/sign-in', 'Sign-in failed. Check your email and password.');
      return claimAccess(db);
    }
    case '/auth/sign-out': {
      await db.auth.signOut({ scope: 'local' });
      return redirect('/sign-in');
    }
    case '/auth/sign-up': {
      if (password.length < 8) throw new InputError('Use at least eight characters for your password.');
      const { data, error } = await db.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
      if (error) return formRedirect('/accept-invite', 'Account creation failed. Check your details or try signing in.');
      if (data.session) {
        return claimAccess(db);
      }
      return formRedirect('/sign-in', 'Check your email for a confirmation link, then sign in.');
    }
    case '/auth/reset': {
      await db.auth.resetPasswordForEmail(email, { redirectTo: `${redirectTo}?recovery=1` });
      return formRedirect('/sign-in', 'If the address has an account, a password reset link will arrive by email.');
    }
    case '/auth/password': {
      if (password.length < 8) throw new InputError('Use at least eight characters for your password.');
      const { error } = await db.auth.updateUser({ password });
      if (error) return formRedirect('/new-password', 'The password could not be saved. Try a different password or request a new link.');
      return redirect('/');
    }
    default:
      throw new HttpError(404, 'That action is unavailable.');
  }
}
