import assert from 'node:assert/strict';
import test from 'node:test';

const fields = [
  { id: 'f1', category_id: 'c', label: 'Reference', field_type: 'text', options: null, position: 0, required: false },
  { id: 'f2', category_id: 'c', label: 'Dial', field_type: 'select', options: ['Black', 'Blue'], position: 1, required: false },
  { id: 'f3', category_id: 'c', label: 'Bought', field_type: 'date', options: null, position: 2, required: false },
] as const;

test('assistantLink encodes the prompt per assistant, none for other', async () => {
  const { assistantLink } = await import('../lib/assistants.ts');
  const prompt = 'a&b #1\nc é';
  const enc = encodeURIComponent(prompt);
  assert.equal(assistantLink('claude', prompt), `https://claude.ai/new?q=${enc}`);
  assert.equal(assistantLink('chatgpt', prompt), `https://chatgpt.com/?q=${enc}`);
  assert.equal(assistantLink('grok', prompt), `https://grok.com/?q=${enc}`);
  assert.equal(assistantLink('gemini', prompt), `https://gemini.google.com/app?prompt=${enc}`);
  assert.equal(assistantLink('other', prompt), null);
});

test('isAssistant accepts known names only', async () => {
  const { isAssistant, DEFAULT_ASSISTANT } = await import('../lib/assistants.ts');
  assert.ok(isAssistant('grok'));
  assert.ok(!isAssistant('toString'));
  assert.ok(!isAssistant('anthropic'));
  assert.equal(DEFAULT_ASSISTANT, 'claude');
});

test('itemUpdatePrompt names the item, only blank fields and the tools', async () => {
  const { itemUpdatePrompt } = await import('../lib/assistants.ts');
  const text = itemUpdatePrompt('Watches', { id: 'i1', title: 'Black Bay "58"' }, fields as never, [{ field_id: 'f1', value_text: '79030N' }]);
  assert.match(text, /item i1/);
  assert.match(text, /"Black Bay \\"58\\""/);
  assert.match(text, /"Watches"/);
  assert.ok(!text.includes('- Reference'));
  assert.match(text, /- Dial: one of the options \(Black, Blue\)/);
  assert.match(text, /- Bought: YYYY-MM-DD/);
  for (const tool of ['get_item', 'fill_item_fields', 'import_photos_from_urls', 'move_inbox_photos']) assert.ok(text.includes(tool), tool);
  assert.ok(text.length < 14000);
});

test('itemUpdatePrompt says so when no details are blank', async () => {
  const { itemUpdatePrompt } = await import('../lib/assistants.ts');
  const values = fields.map((f) => ({ field_id: f.id, value_text: 'x' }));
  const text = itemUpdatePrompt('Watches', { id: 'i1', title: 'BB58' }, fields as never, values);
  assert.match(text, /All its details are set/);
  assert.ok(!text.includes('fill_item_fields'));
});

test('assistantSettings checks the current choice and shows the connector URL', async () => {
  const { assistantSettings } = await import('../lib/views.ts');
  const out = assistantSettings('grok', 'https://zs.test/mcp', 'Grok saved.');
  assert.match(out, /value="grok" checked/);
  assert.ok(!/value="claude" checked/.test(out));
  assert.match(out, /https:\/\/zs\.test\/mcp/);
  assert.match(out, /Grok saved\./);
  assert.match(out, /read-only connectors/);
});

test('assistantPost refuses an unknown assistant before touching the database', async () => {
  const { assistantPost } = await import('../lib/assistant-settings.ts');
  const form = new FormData();
  form.set('assistant', 'anthropic');
  await assert.rejects(assistantPost({} as never, { user_id: 'u' } as never, form), /Choose an assistant/);
});

test('assistantFor falls back to Claude without a saved row', async () => {
  const { assistantFor } = await import('../lib/assistant-settings.ts');
  const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) };
  assert.equal(await assistantFor(db as never, 'u'), 'claude');
});

test('askButtons links to the assistant and always offers Copy prompt', async () => {
  const { askButtons } = await import('../lib/views.ts');
  const out = askButtons('claude', 'Find "x" & <y>');
  assert.match(out, /href="https:\/\/claude\.ai\/new\?q=Find%20%22x%22%20%26%20%3Cy%3E"/);
  assert.match(out, />Ask Claude</);
  assert.match(out, /target="_blank" rel="noopener noreferrer"/);
  assert.match(out, /data-copy="Find &quot;x&quot; &amp; &lt;y&gt;"/);
  const other = askButtons('other', 'p');
  assert.ok(!other.includes('<a '));
  assert.match(other, /Copy prompt/);
});

test('item page shows the ask section when given buttons; edit form never does', async () => {
  const { itemDetail, itemForm } = await import('../lib/views.ts');
  const category = { id: 'c', name: 'Watches' } as never;
  const item = { id: 'i', category_id: 'c', title: 'BB58', created_at: '' } as never;
  const editor = { user_id: 'm', email: 'm', role: 'member', access: { c: 'editor' } } as never;
  const detail = (ask?: string) => itemDetail(category, [], item, [], [], [], [], editor, '', [], [], [], [], [], [], ask);
  assert.ok(!detail().includes('Update from the web'));
  assert.match(detail('<p>ASK</p>'), /Update from the web[\s\S]*<p>ASK<\/p>/);
  assert.ok(!itemForm(category, [], { item, values: [] }).includes('Update from the web'));
});

test('suggestSection wraps the buttons', async () => {
  const { suggestSection } = await import('../lib/views.ts');
  assert.match(suggestSection('<p>ASK</p>'), /id="suggestions"[\s\S]*Similar to your collection[\s\S]*<p>ASK<\/p>/);
});

test('itemUpdatePrompt money format, photo cap and empty options', async () => {
  const { itemUpdatePrompt } = await import('../lib/assistants.ts');
  const list = [
    { id: 'm1', category_id: 'c', label: 'Price', field_type: 'money', options: null, position: 0, required: false },
    { id: 's1', category_id: 'c', label: 'Strap', field_type: 'select', options: [], position: 1, required: false },
  ];
  const text = itemUpdatePrompt('Watches', { id: 'i1', title: 'BB58' }, list as never, []);
  assert.ok(text.includes('- Price: amount in value and three-letter code in currency, eg: 12500 and USD'));
  assert.ok(text.includes('up to 5') && !text.includes('up to 6'));
  assert.match(text, /- Strap: one of the options\n/);
  assert.ok(!text.includes('()'));
});
