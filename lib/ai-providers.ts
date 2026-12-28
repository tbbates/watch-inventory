export type Provider = 'anthropic' | 'openai' | 'xai';
export type KeyCheck = 'ok' | 'bad_key' | 'no_model' | 'unreachable';

export const providers: Record<Provider, { label: string; model: string; baseURL?: string }> = {
  anthropic: { label: 'Anthropic (Claude)', model: 'claude-opus-5-5' },
  openai: { label: 'OpenAI (ChatGPT)', model: 'gpt-6.3-astra' },
  xai: { label: 'xAI (Grok)', model: 'grok-4.7', baseURL: 'https://api.x.ai/v1' },
};

export const isProvider = (value: string): value is Provider => Object.hasOwn(providers, value);

// xAI answers a bad key with 400; the others use 401 or 403.
export function checkResult(status: number | undefined, provider: Provider): KeyCheck {
  if (status === 401 || status === 403 || (provider === 'xai' && status === 400)) return 'bad_key';
  return status === 404 ? 'no_model' : 'unreachable';
}

export function keyCheckMessage(result: KeyCheck, provider: Provider) {
  const { label, model } = providers[provider];
  switch (result) {
    case 'ok': return `${label} key saved.`;
    case 'bad_key': return `${label} did not accept that key, or it can't read models. Check it and try again.`;
    case 'no_model': return `That key works, but ${model} isn't available to it. Check the account's model access.`;
    default: return `Couldn't reach ${label.split(' (')[0]} to check the key. Try again shortly.`;
  }
}
