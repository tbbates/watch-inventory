import { aiKeysConfigured, encryptKey, keyHint } from './ai-keys.ts';
import { isProvider, keyCheckMessage } from './ai-providers.ts';
import type { Provider } from './ai-providers.ts';
import { ensure, html, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, value } from './model.ts';
import type { Member } from './model.ts';
import { aiSettings, page } from './views.ts';

export type StoredCredential = { provider: Provider; key_ciphertext: string; key_hint: string };

export async function userCredential(db: Database, userId: string) {
  return ensure(await db.from('ai_credentials').select('provider, key_ciphertext, key_hint')
    .eq('user_id', userId).maybeSingle()) as StoredCredential | null;
}

const back = (message: string) => redirect(`/ai?${new URLSearchParams({ message })}`);

// GET /ai
export async function aiGet(db: Database, member: Member, url: URL) {
  const current = await userCredential(db, member.user_id);
  return html(page('AI provider', aiSettings(current, aiKeysConfigured(), url.searchParams.get('message')?.slice(0, 240)), member, true));
}

// POST /ai/save, /ai/remove
export async function aiPost(db: Database, member: Member, action: string, form: FormData) {
  if (action === 'remove') {
    ensure(await db.from('ai_credentials').delete().eq('user_id', member.user_id));
    return back('Key removed.');
  }
  if (action !== 'save') return back('That action is unavailable.');
  if (!aiKeysConfigured()) return back('AI suggestions are not set up on this site yet.');
  const provider = value(form, 'provider', 20);
  if (!isProvider(provider)) throw new InputError('Choose a provider.');
  const apiKey = value(form, 'api_key', 500);
  if (!apiKey) throw new InputError('Paste an API key.');
  const { checkKey } = await import('./suggest-ai.ts');
  const result = await checkKey(provider, apiKey);
  if (result !== 'ok') return back(keyCheckMessage(result, provider));
  ensure(await db.from('ai_credentials').upsert({
    provider, key_ciphertext: encryptKey(apiKey, member.user_id), key_hint: keyHint(apiKey), updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' }));
  return back(keyCheckMessage('ok', provider));
}
