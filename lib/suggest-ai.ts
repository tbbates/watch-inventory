import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { checkResult, providers } from './ai-providers.ts';
import type { KeyCheck, Provider } from './ai-providers.ts';
import { parseSuggestions, suggestionPrompt } from './suggest.ts';
import type { Profile, Suggestion } from './suggest.ts';

export type Credential = { provider: Provider; apiKey: string };

// Under the route's 120 second maxDuration.
const DEADLINE_MS = 100_000;

function read(text: string) {
  const parsed = parseSuggestions(text);
  if (!parsed) throw new Error('Suggestions reply was unreadable');
  return parsed;
}

async function fromAnthropic(prompt: string, apiKey: string) {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const deadline = Date.now() + DEADLINE_MS;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: prompt }];
  // pause_turn means the server-side search loop stopped early; resend to resume.
  // Web search filtering runs in a container; resumes must reuse its id.
  let container: string | undefined;
  for (let turn = 0; turn < 3; turn++) {
    const response = await client.beta.messages.create({
      model: providers.anthropic.model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 5 }],
      messages,
      ...(container ? { container } : {}),
    }, { timeout: Math.max(1000, deadline - Date.now()) });
    container = response.container?.id ?? container;
    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
    if (response.stop_reason === 'refusal') throw new Error('Request was declined');
    return response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  }
  throw new Error('Web search did not finish');
}

// OpenAI and xAI share the Responses API shape; xAI only changes the base URL.
async function fromResponses(prompt: string, provider: 'openai' | 'xai', apiKey: string) {
  const { model, baseURL } = providers[provider];
  const client = new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: DEADLINE_MS });
  const response = await client.responses.create({ model, tools: [{ type: 'web_search' }], input: prompt });
  return response.output_text;
}

// One prompt to the member's provider with web search on; returns the reply text.
export function askWithSearch({ provider, apiKey }: Credential, prompt: string): Promise<string> {
  return provider === 'anthropic' ? fromAnthropic(prompt, apiKey) : fromResponses(prompt, provider, apiKey);
}

export async function fetchSuggestions(profile: Profile, credential: Credential): Promise<Suggestion[]> {
  return read(await askWithSearch(credential, suggestionPrompt(profile)));
}

// Retrieving the fixed model is free and checks both the key and model access.
export async function checkKey(provider: Provider, apiKey: string): Promise<KeyCheck> {
  const { model, baseURL } = providers[provider];
  try {
    if (provider === 'anthropic') await new Anthropic({ apiKey, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
    else await new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
    return 'ok';
  } catch (error) {
    return checkResult((error as { status?: number }).status, provider);
  }
}
