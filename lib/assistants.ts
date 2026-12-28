import type { CategoryField, ItemValue } from './model.ts';

export type Assistant = 'claude' | 'chatgpt' | 'grok' | 'gemini' | 'other';
export const DEFAULT_ASSISTANT: Assistant = 'claude';

// Only Claude documents its prefill link; the others are observed to work. Copy prompt covers a broken link.
export const assistants: Record<Assistant, { label: string; url: string | null; note: string }> = {
  claude: { label: 'Claude', url: 'https://claude.ai/new?q=', note: 'Add the Zeit Safe connector in Claude first.' },
  chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com/?q=',
    note: 'Add Zeit Safe as a custom MCP connector. Some plans allow read-only connectors, so filling details and adding photos may not work.' },
  grok: { label: 'Grok', url: 'https://grok.com/?q=', note: 'Add Zeit Safe as a custom connector in Grok first.' },
  gemini: { label: 'Gemini', url: 'https://gemini.google.com/app?prompt=', note: 'Add Zeit Safe as a custom app in Gemini first.' },
  other: { label: 'Other (copy only)', url: null, note: 'Copy the prompt into any assistant connected to Zeit Safe.' },
};

export const isAssistant = (v: string): v is Assistant => Object.hasOwn(assistants, v);

export function assistantLink(a: Assistant, prompt: string) {
  const base = assistants[a].url;
  return base ? base + encodeURIComponent(prompt) : null;
}

const formats: Record<CategoryField['field_type'], string> = {
  text: 'plain text',
  number: 'digits, up to 4 decimals',
  money: 'amount in value and three-letter code in currency, eg: 12500 and USD',
  date: 'YYYY-MM-DD',
  boolean: 'true or false',
  select: 'one of the options',
};

export function itemUpdatePrompt(category: string, item: { id: string; title: string }, fields: CategoryField[], values: ItemValue[]) {
  const byField = new Map(values.map((v) => [v.field_id, v]));
  // Same rule as fill_item_fields: any saved row counts as set.
  const blank = fields.filter((f) => !byField.has(f.id))
    .map((f) => `- ${f.label}: ${formats[f.field_type]}${f.field_type === 'select' && f.options?.length ? ` (${f.options.join(', ')})` : ''}`);
  return `In Zeit Safe, item ${item.id} is ${JSON.stringify(item.title)} in my "${category}" category. `
    + 'Look at it with get_item, then use web search to find this exact item (same maker, model and reference, not a similar one).\n\n'
    + (blank.length
      ? `Fill only these blank details with fill_item_fields, in the format shown, and leave out any you can't confirm:\n${blank.join('\n')}\n\n`
      : 'All its details are set.\n\n')
    + 'Then show me up to 5 direct https links to photos of this exact item and ask which to add. '
    + "Add the ones I pick with import_photos_from_urls, then move_inbox_photos to the item's photos.";
}

export const suggestPromptText = (category: string) => `Look at my "${category}" category in Zeit Safe. `
  + 'Find its id with list_categories, then call collection_profile. Suggest about 5 lesser-known makers, artists or models '
  + 'similar in style, era or maker to what I hold, skipping anything I hold, have on my wishlist or dismissed. '
  + 'Give a one-line reason and a source link for each. Then ask which ones to save, and add those with add_wishlist_item, '
  + 'putting the reason and link in note.';
