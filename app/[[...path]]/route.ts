import { authGet, authPost } from '../../lib/auth.ts';
import { blogGet, blogSave } from '../../lib/blog.ts';
import { browse, watchGet, watchPost } from '../../lib/collection.ts';
import { assertOrigin, currentMember, database, html, HttpError, noCache, redirect, requireMember } from '../../lib/http.ts';
import { exportCollection, photoAction, photoGet, upload } from '../../lib/media.ts';
import { InputError, uuid } from '../../lib/model.ts';
import { sharingGet, sharingPost } from '../../lib/sharing.ts';
import { issuePage } from '../../lib/views.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

function fail(error: unknown, json = false) {
  const status = error instanceof HttpError ? error.status : error instanceof InputError ? 422 : 500;
  const message = error instanceof HttpError || error instanceof InputError ? error.message : 'An unexpected error occurred. Try again.';
  if (status === 500) console.error(error);
  return json
    ? Response.json({ error: message }, { status, headers: noCache })
    : html(issuePage(status, message), status);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const [section, id, action] = parts;

  try {
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (url.pathname === '/health') return Response.json({ status: 'ok' }, { headers: noCache });
    const auth = await authGet(request, url);
    if (auth) return auth;

    const db = await database();
    const member = await currentMember(db);
    if (section === 'blog') return await blogGet(db, member, parts);
    if (section === 'media' && action && uuid(action)) return await photoGet(db, member, id, action);

    if (!member) {
      if (!section) return redirect('/sign-in');
      throw new HttpError(401, 'Sign in with an account that has collection access.');
    }
    if (!section) return await browse(db, member, url.searchParams);
    if (section === 'watches' && (id === 'new' || uuid(id)) && (!action || action === 'edit')) {
      return await watchGet(db, member, id, action, url);
    }
    if (section === 'sharing' && !id) return await sharingGet(db, member, request, url);
    if (section === 'export' && !id) return await exportCollection(db, member);
    throw new HttpError(404, 'Check the address or go back to the collection.');
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const [section, id, action, detail, operation] = parts;
  const uploading = parts.at(-1) === 'upload';
  try {
    assertOrigin(request);
    const form = await request.formData();
    if (section === 'auth') return await authPost(request, url.pathname, form);

    const db = await database();
    const member = await requireMember(db);
    if (section === 'sharing') return await sharingPost(db, member, parts, form);
    if (section === 'watches') {
      if (uuid(id) && action === 'upload') return await upload(db, member, 'watch', id, form);
      if (uuid(id) && action === 'photos' && uuid(detail)) return await photoAction(db, member, id, detail, operation);
      if (id === 'new' || uuid(id)) return await watchPost(db, member, id, action, form, request);
    }
    if (section === 'blog' && id === 'manage') {
      if (uuid(action) && detail === 'upload') return await upload(db, member, 'blog', action, form);
      if (action === 'new' || uuid(action)) return await blogSave(db, member, action, detail, form);
    }
    throw new HttpError(404, 'That action is unavailable.');
  } catch (error) {
    return fail(error, uploading);
  }
}
