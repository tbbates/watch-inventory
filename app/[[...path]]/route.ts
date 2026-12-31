import { assistantGet, assistantPost } from '../../lib/assistant-settings.ts';
import { attachmentGet, attachmentPost } from '../../lib/attachments.ts';
import { exportCollection, restoreGet, restorePost } from '../../lib/backup.ts';
import { authGet, authPost } from '../../lib/auth.ts';
import { blogGet, blogSave } from '../../lib/blog.ts';
import { categoriesGet, categoriesPost } from '../../lib/categories.ts';
import { categoryExport, categoryList, chooser, itemGet, itemPost } from '../../lib/collection.ts';
import { assertOrigin, currentMember, database, homeUrl, html, HttpError, noCache, redirect, requireMember } from '../../lib/http.ts';
import { mergeGet, mergePost } from '../../lib/merge.ts';
import { iconGet, photoAction, photoGet, photosRemove, thumbnailsGet, upload } from '../../lib/media.ts';
import { InputError, safeNext, uuid } from '../../lib/model.ts';
import { accountsGet, accountsPost } from '../../lib/accounts.ts';
import { sharingGet, sharingPost } from '../../lib/sharing.ts';
import { consentGet, consentPost } from '../../lib/oauth.ts';
import { reportGet } from '../../lib/report.ts';
import { searchGet } from '../../lib/search.ts';
import { columnsPost } from '../../lib/table-columns.ts';
import { itemTagPost, tagsGet, tagsPost } from '../../lib/tags.ts';
import { itemPartPost } from '../../lib/parts.ts';
import { itemValuationPost } from '../../lib/valuations.ts';
import { itemServicePost } from '../../lib/service.ts';
import { photosGet, photosPost } from '../../lib/inbox.ts';
import { remindersGet } from '../../lib/reminders.ts';
import { itemAccuracyPost, itemWearPost, rotationGet } from '../../lib/wear.ts';
import { homePage, issuePage, privacyPage } from '../../lib/views.ts';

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
  const [section, p1, p2, p3] = parts;

  try {
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (url.pathname === '/health') return Response.json({ status: 'ok' }, { headers: noCache });
    if (url.pathname === '/cron/reminders') return await remindersGet(request);
    const auth = await authGet(request, url);
    if (auth) return auth;

    const db = await database();
    const member = await currentMember(db);
    if (member && member.mfa !== 'ok') {
      const next = safeNext(url.pathname + url.search);
      return redirect(next && next !== '/' ? `/mfa?${new URLSearchParams({ next })}` : '/mfa');
    }
    if (section === 'blog') return await blogGet(db, member, parts);
    if (section === 'media' && p2 && uuid(p2)) return await photoGet(db, member, p1, p2, url.searchParams.has('thumb'));
    if (section === 'icon' && uuid(p1)) return await iconGet(db, member, p1);

    if (section === 'oauth' && p1 === 'consent' && !p2) return await consentGet(db, member, url);
    if (section === 'privacy' && !p1) return html(privacyPage(member));
    if (!member) {
      if (!section) return html(homePage());
      throw new HttpError(401, 'Sign in with an account that has collection access.');
    }
    if (!section) return await chooser(db, member);
    if (section === 'shared' && uuid(p1) && !p2) return await chooser(db, member, p1);
    if (section === 'files' && uuid(p1) && !p2) return await attachmentGet(db, member, p1, url.searchParams.has('view'));
    if (section === 'categories') return await categoriesGet(db, member, parts, url);
    if (section === 'c' && uuid(p1)) {
      if (!p2) return await categoryList(db, member, p1, url.searchParams);
      if (p2 === 'report' && !p3) return await reportGet(db, member, p1);
      if (uuid(p2) && p3 === 'report') return await reportGet(db, member, p1, p2);
      if (p2 === 'export' && !p3) return await categoryExport(db, member, p1, url.searchParams);
      if (uuid(p2) && p3 === 'merge' && parts.length === 4) return await mergeGet(db, member, p1, p2, url);
      if (p2 === 'new' || (uuid(p2) && (!p3 || p3 === 'edit'))) return await itemGet(db, member, p1, p2, p3, url);
    }
    if (section === 'sharing' && !p1) return await sharingGet(db, member, request, url);
    if (section === 'accounts' && !p1) return await accountsGet(db, member, url);
    if (section === 'assistant' && !p1) return await assistantGet(db, member, url);
    if (section === 'photos' && !p1) return await photosGet(db, member, url);
    if (section === 'tags' && !p2) return await tagsGet(db, member, p1, url);
    if (section === 'search' && !p1) return await searchGet(db, member, url);
    if (section === 'rotation' && !p1) return await rotationGet(db, member, url);
    if (section === 'thumbnails' && !p1) return await thumbnailsGet(db, member);
    if (section === 'report' && !p1) return await reportGet(db, member);
    if (section === 'export' && !p1) return await exportCollection(db, member);
    if (section === 'restore' && !p1) return restoreGet(member);
    throw new HttpError(404, 'Check the address or go back to the collection.');
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const [section, p1, p2, p3, p4, p5] = parts;
  const uploading = parts.at(-1) === 'upload' || section === 'restore';
  try {
    // Shares normally stop at the service worker; this only runs before it is installed.
    if (url.pathname === '/photos/share') {
      return redirect(`/photos?${new URLSearchParams({ message: 'Open Zeit Safe once on this phone, then share the photos again.' })}`);
    }
    assertOrigin(request);
    if (section === 'restore' && p1 && !p2) {
      const db = await database();
      return await restorePost(db, await requireMember(db), p1, request);
    }
    const form = await request.formData();
    if (section === 'auth') return await authPost(request, url.pathname, form);

    const db = await database();
    const member = await requireMember(db);
    if (section === 'oauth' && p1 === 'consent' && !p2) return await consentPost(db, member, form);
    if (section === 'sharing') return await sharingPost(db, member, parts, form, homeUrl(request));
    if (section === 'accounts') return await accountsPost(db, member, parts, form);
    if (section === 'assistant' && !p1) return await assistantPost(db, member, form);
    if (section === 'photos' && p1 && !p2) return await photosPost(db, member, p1, form);
    if (section === 'tags' && p1 && p2 && !p3) return await tagsPost(db, member, p1, p2, form);
    if (section === 'categories') {
      if (uuid(p1) && p2 === 'upload') return await upload(db, member, 'category-icon', p1, form);
      return await categoriesPost(db, member, parts, form);
    }
    if (section === 'c' && uuid(p1)) {
      if (p2 === 'columns' && !p3) return await columnsPost(db, member, p1, form);
      if (p2 === 'attachments') return await attachmentPost(db, member, p1, null, p3 ?? '', p4 ?? '', form, url);
      if (uuid(p2) && p3 === 'attachments') return await attachmentPost(db, member, p1, p2, p4 ?? '', p5 ?? '', form, url);
      if (uuid(p2) && p3 === 'wear' && !p5) return await itemWearPost(db, member, p1, p2, p4 ?? '', form);
      if (uuid(p2) && p3 === 'accuracy') return await itemAccuracyPost(db, member, p1, p2, p4 ?? '', p5 ?? '', form);
      if (uuid(p2) && p3 === 'service') return await itemServicePost(db, member, p1, p2, p4 ?? '', p5 ?? '', form);
      if (uuid(p2) && p3 === 'valuations') return await itemValuationPost(db, member, p1, p2, p4 ?? '', p5 ?? '', form);
      if (uuid(p2) && p3 === 'tags') return await itemTagPost(db, member, p1, p2, p4 ?? '', p5 ?? '', form);
      if (uuid(p2) && p3 === 'parts') return await itemPartPost(db, member, p1, p2, p4 ?? '', p5 ?? '', form);
      if (uuid(p2) && p3 === 'upload') return await upload(db, member, 'item', p2, form);
      if (uuid(p2) && p3 === 'photos' && p4 === 'remove') return await photosRemove(db, member, p1, p2, form);
      if (uuid(p2) && p3 === 'photos' && uuid(p4)) return await photoAction(db, member, p1, p2, p4, p5);
      if (uuid(p2) && p3 === 'merge' && !p4) return await mergePost(db, member, p1, p2, form);
      if (uuid(p2) && p3 === 'journal' && uuid(p4)) return await itemPost(db, member, p1, p2, p3, form, request, p4);
      if (p2 === 'new' || uuid(p2)) return await itemPost(db, member, p1, p2, p3, form, request);
    }
    if (section === 'blog' && p1 === 'manage') {
      if (uuid(p2) && p3 === 'upload') return await upload(db, member, 'blog', p2, form);
      if (p2 === 'new' || uuid(p2)) return await blogSave(db, member, p2, p3, form);
    }
    throw new HttpError(404, 'That action is unavailable.');
  } catch (error) {
    return fail(error, uploading);
  }
}
