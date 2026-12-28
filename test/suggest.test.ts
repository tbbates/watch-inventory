import assert from 'node:assert/strict';
import test from 'node:test';

const field = (id: string, label: string, field_type: string) =>
  ({ id, category_id: 'c', label, field_type, options: null, position: 0, required: false }) as never;
const item = (id: string, title: string, status: string) => ({ id, category_id: 'c', title, created_at: '', status }) as never;

test('buildProfile keeps held text and select values, wishlist titles and dismissals', async () => {
  const { buildProfile } = await import('../lib/suggest.ts');
  const fields = [field('f1', 'Artist', 'text'), field('f2', 'Style', 'select'), field('f3', 'Price', 'money'), field('f4', 'Bought', 'date')];
  const items = [item('i1', 'Water Lilies', 'owned'), item('i2', 'Sold One', 'sold'), item('i3', 'Haystacks', 'wishlist'), item('i4', 'Loaned', 'loaned')];
  const values = [
    { item_id: 'i1', field_id: 'f1', value_text: 'Monet' }, { item_id: 'i1', field_id: 'f2', value_text: 'Impressionism' },
    { item_id: 'i1', field_id: 'f3', value_number: '5000', value_currency: 'USD' }, { item_id: 'i1', field_id: 'f4', value_date: '2020-01-01' },
  ] as never[];
  const result = buildProfile('Paintings', fields, items, values, new Map([['i1', ['garden']]]), ['Old Pick']);
  assert.deepEqual(result, {
    category: 'Paintings',
    held: [{ title: 'Water Lilies', details: { Artist: 'Monet', Style: 'Impressionism' }, tags: ['garden'] },
      { title: 'Loaned', details: {}, tags: [] }],
    wishlist: ['Haystacks'],
    dismissed: ['Old Pick'],
  });
});
