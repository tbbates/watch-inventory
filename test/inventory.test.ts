import assert from 'node:assert/strict';
import test from 'node:test';

test('watch input preserves identifiers, optional fields, and decimal prices', async () => {
  const { watchValues } = await import('../lib/model.ts');
  const form = new FormData();
  form.set('manufacturer', '  Seiko  ');
  form.set('model', 'Alpinist');
  form.set('serial_number', '000123');
  form.set('purchase_price', '1200.01');
  form.set('currency', 'usd');
  const watch = watchValues(form);
  assert.equal(watch.manufacturer, 'Seiko');
  assert.equal(watch.serial_number, '000123');
  assert.equal(watch.reference, null);
  assert.equal(watch.purchase_price, '1200.01');
  assert.equal(watch.currency, 'USD');
});

test('invalid dates and negative or over-precise prices are rejected', async () => {
  const { watchValues } = await import('../lib/model.ts');
  for (const [name, value] of [['purchase_date', '2026-02-30'], ['purchase_price', '-1'], ['purchase_price', '10.001']]) {
    const form = new FormData();
    form.set('manufacturer', 'Seiko');
    form.set('model', 'Alpinist');
    form.set('currency', 'USD');
    form.set(name, value);
    assert.throws(() => watchValues(form));
  }
});

test('HTML output escapes journal text and user-provided attributes', async () => {
  const { escape } = await import('../lib/model.ts');
  assert.equal(escape('<a title="x&y">Bob' + "'s" + '</a>'), '&lt;a title=&quot;x&amp;y&quot;&gt;Bob&#39;s&lt;/a&gt;');
});

const samplePost = {
  id: '11111111-1111-1111-1111-111111111111', slug: 'my-first-watch', title: 'My First Watch',
  body: 'Body text', published_at: '2026-01-01T00:00:00.000Z', discussion_enabled: true,
  discord_channel_id: null, watch_id: null, image_path: null,
};

test('published post embeds utterances discussion keyed by slug, not Discord', async () => {
  const { blogPost } = await import('../lib/views.ts');
  process.env.UTTERANCES_REPO = 'tbbates/watch-inventory';
  const out = blogPost(samplePost);
  assert.match(out, /data-utterances-repo="tbbates\/watch-inventory"/);
  assert.match(out, /data-utterances-term="my-first-watch"/);
  assert.doesNotMatch(out, /discord|widgetbot/i);
});

test('discussion is omitted when disabled or when the repo is unset', async () => {
  const { blogPost } = await import('../lib/views.ts');
  process.env.UTTERANCES_REPO = 'tbbates/watch-inventory';
  assert.doesNotMatch(blogPost({ ...samplePost, discussion_enabled: false }), /discussion-embed/);
  delete process.env.UTTERANCES_REPO;
  assert.doesNotMatch(blogPost(samplePost), /discussion-embed/);
});
