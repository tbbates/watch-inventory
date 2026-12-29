import type { EmailOtpType } from '@supabase/supabase-js';
import { currentMember, database, homeUrl, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, mfaState, safeNext, uuid, value } from './model.ts';
import { authPage, confirmPage, mfaChallenge, mfaEnroll, mfaSettings, page } from './views.ts';

const forms = new Set(['/sign-in', '/accept-invite', '/forgot-password', '/new-password']);

export function signInError(code: string | undefined) {
  return code === 'user_banned' ? 'This account is disabled.' : 'Sign-in failed. Check your email and password.';
}

function formRedirect(path: string, message: string, next = '') {
  return redirect(`${path}?${new URLSearchParams(next ? { message, next } : { message })}`);
}

async function claimAccess(db: Awaited<ReturnType<typeof database>>, next = '') {
  const { data: role, error } = await db.rpc('claim_collection_invite');
  if (error) throw new HttpError(503, 'Collection access could not be checked. Try signing in again.');
  return redirect(role ? next || '/' : '/access-pending');
}

const qrPrefix = 'data:image/svg+xml;utf-8,';

async function authenticators(db: Database) {
  const { data: { user } } = await db.auth.getUser();
  const totp = (user?.factors ?? []).filter((f) => f.factor_type === 'totp');
  return { user, totp, verified: totp.filter((f) => f.status === 'verified') };
}

// Unverified factors are left over from an abandoned setup; clear them, then start a new one.
async function enrollPage(db: Database, count: number, message = '', next = '') {
  const { totp } = await authenticators(db);
  for (const f of totp.filter((f) => f.status !== 'verified')) await db.auth.mfa.unenroll({ factorId: f.id });
  const { data, error } = await db.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Authenticator ${count + 1}` });
  if (error || !data) throw new HttpError(503, 'Two-factor setup is unavailable. Try again later.');
  const svg = data.totp.qr_code.startsWith(qrPrefix) ? data.totp.qr_code.slice(qrPrefix.length) : '';
  return html(mfaEnroll(data.id, qrPrefix + encodeURIComponent(svg), data.totp.secret, count === 0, message, next));
}

// GET /mfa: challenge, forced or optional setup, or the list of authenticators.
async function mfaGet(url: URL) {
  const db = await database();
  const { user, verified } = await authenticators(db);
  if (!user) return redirect('/sign-in');
  const member = await currentMember(db);
  const message = url.searchParams.get('message')?.slice(0, 240) || '';
  const level = (await db.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel;
  const state = mfaState(member?.role, verified.length > 0, level);
  const next = safeNext(url.searchParams.get('next'));
  if (state === 'challenge') return html(mfaChallenge(verified, message, url.searchParams.get('then') === 'password', next));
  if (state === 'enroll' || url.searchParams.has('add')) return enrollPage(db, verified.length, message, next);
  return html(mfaSettings(member, verified, message));
}

async function mfaPost(path: string, form: FormData) {
  const db = await database();
  const factorId = value(form, 'factor', 36);
  if (!uuid(factorId)) throw new InputError('Choose an authenticator.');
  if (path === '/auth/mfa/verify') {
    const code = value(form, 'code', 10).replace(/\s/g, '');
    const { error } = /^\d{6}$/.test(code) ? await db.auth.mfa.challengeAndVerify({ factorId, code }) : { error: true };
    const then = value(form, 'then', 10) === 'password' ? 'password' : '';
    const next = safeNext(value(form, 'next', 2000));
    if (!error) return redirect(then ? '/new-password' : next || '/');
    const message = 'That code did not match. Check the time on your phone and try the newest code.';
    const { verified } = await authenticators(db);
    if (verified.some((f) => f.id === factorId)) {
      return redirect(`/mfa?${new URLSearchParams(then ? { message, then } : next ? { message, next } : { message })}`);
    }
    // A failed setup: start again with a new code to scan.
    return enrollPage(db, verified.length, message + ' Scan this new code; the previous one no longer works.', next);
  }
  if (path === '/auth/mfa/remove') {
    const member = await currentMember(db);
    const { verified } = await authenticators(db);
    if (!member || member.mfa !== 'ok') throw new HttpError(401, 'Finish two-factor sign-in, then try again.');
    if (member.role === 'owner' && verified.length <= 1) {
      return formRedirect('/mfa', 'The owner must keep at least one authenticator. Add another before removing this one.');
    }
    const { error } = await db.auth.mfa.unenroll({ factorId });
    return formRedirect('/mfa', error ? 'The authenticator could not be removed. Sign in again and retry.' : 'Authenticator removed.');
  }
  throw new HttpError(404, 'That action is unavailable.');
}

export async function authGet(request: Request, url: URL) {
  if (url.pathname === '/mfa') return mfaGet(url);
  if (url.pathname === '/access-pending') {
    const db = await database();
    if (!(await db.auth.getUser()).data.user) return redirect('/sign-in');
    return html(page('Collection access', '<section class="auth-panel"><h1>Collection access</h1><p>Ask the owner to invite the email address you used to sign in. Sign in again after you receive an invitation.</p><form method="post" action="/auth/sign-out"><button class="button">Sign out</button></form></section>'));
  }
  if (forms.has(url.pathname)) {
    if (url.pathname === '/new-password') {
      const db = await database();
      const { user, verified } = await authenticators(db);
      if (!user) return redirect('/forgot-password');
      // Supabase needs an aal2 session to change the password once an authenticator exists.
      const level = (await db.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel;
      if (verified.length && level !== 'aal2') return redirect('/mfa?then=password');
    }
    return html(authPage(url.pathname, url.searchParams.get('message')?.slice(0, 240) || '', url.searchParams.get('email')?.slice(0, 254) || '',
      safeNext(url.searchParams.get('next'))));
  }
  if (url.pathname !== '/auth/confirm') return null;
  const type = url.searchParams.get('type') ?? '';
  const hash = url.searchParams.get('token_hash');
  const recovery = type === 'recovery' || url.searchParams.get('recovery') === '1';
  // Email link scanners open links before the person does. Spend the
  // one-time token only on the form post, which scanners do not send.
  if (hash && otpTypes.has(type)) return html(confirmPage(hash, type, recovery));
  const code = url.searchParams.get('code');
  const db = await database();
  return finishConfirm(db, code ? await db.auth.exchangeCodeForSession(code) : null, recovery);
}

const otpTypes = new Set(['signup', 'email', 'invite', 'recovery']);

async function finishConfirm(db: Awaited<ReturnType<typeof database>>, result: { error: unknown } | null, recovery: boolean) {
  if (!result || result.error) return formRedirect('/sign-in', 'The link expired or has already been used.');
  if (recovery) return redirect('/new-password');
  return claimAccess(db);
}

export async function authPost(request: Request, path: string, form: FormData) {
  if (path.startsWith('/auth/mfa/')) return mfaPost(path, form);
  const db = await database();
  const email = value(form, 'email', 254).toLowerCase();
  const rawPassword = form.get('password');
  const password = typeof rawPassword === 'string' ? rawPassword : '';
  const redirectTo = `${homeUrl(request)}/auth/confirm`;

  switch (path) {
    case '/auth/confirm': {
      const type = value(form, 'type', 20);
      const hash = value(form, 'token_hash', 200);
      const result = hash && otpTypes.has(type) ? await db.auth.verifyOtp({ type: type as EmailOtpType, token_hash: hash }) : null;
      return finishConfirm(db, result, type === 'recovery' || value(form, 'recovery', 1) === '1');
    }
    case '/auth/sign-in': {
      const next = safeNext(value(form, 'next', 2000));
      const { error } = await db.auth.signInWithPassword({ email, password });
      if (error) return formRedirect('/sign-in', signInError(error.code), next);
      return claimAccess(db, next);
    }
    case '/auth/sign-out': {
      await db.auth.signOut({ scope: 'local' });
      return redirect('/sign-in');
    }
    case '/auth/sign-up': {
      if (password.length < 8) throw new InputError('Use at least eight characters for your password.');
      const { data, error } = await db.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
      // The database refuses sign-ups without an invitation (require_invite trigger).
      if (error?.status === 500) return formRedirect('/accept-invite', 'This email has no invitation. Ask the owner to invite it, then sign up with that address.');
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
