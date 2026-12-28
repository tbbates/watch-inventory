import { assistants, DEFAULT_ASSISTANT, isAssistant } from './assistants.ts';
import type { Assistant } from './assistants.ts';
import { ensure, html, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, value } from './model.ts';
import type { Member } from './model.ts';
import { assistantSettings, page } from './views.ts';

export async function assistantFor(db: Database, userId: string): Promise<Assistant> {
  const row = ensure(await db.from('assistant_preferences').select('assistant').eq('user_id', userId).maybeSingle()) as
    { assistant: string } | null;
  return row && isAssistant(row.assistant) ? row.assistant : DEFAULT_ASSISTANT;
}

const connectorUrl = () => `${new URL(process.env.APP_ORIGIN || 'http://localhost:3000').origin}/mcp`;

// GET /assistant
export async function assistantGet(db: Database, member: Member, url: URL) {
  const current = await assistantFor(db, member.user_id);
  return html(page('Assistant', assistantSettings(current, connectorUrl(), url.searchParams.get('message')?.slice(0, 240)), member, true));
}

// POST /assistant
export async function assistantPost(db: Database, member: Member, form: FormData) {
  const choice = value(form, 'assistant', 20);
  if (!isAssistant(choice)) throw new InputError('Choose an assistant.');
  ensure(await db.from('assistant_preferences').upsert({ assistant: choice, updated_at: new Date().toISOString() }, { onConflict: 'user_id' }));
  return redirect(`/assistant?${new URLSearchParams({ message: `${assistants[choice].label} saved.` })}`);
}
