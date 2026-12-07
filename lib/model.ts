export type Role = 'owner' | 'editor' | 'viewer';
export type Member = { user_id: string; email: string; role: Role };
export type Watch = ReturnType<typeof watchValues> & { id: string; created_at: string };
export type Photo = { id: string; watch_id: string; path: string; filename: string; is_cover: boolean; created_at: string };
export type Entry = { id: string; author_email: string; body: string; created_at: string };
export type Post = {
  id: string;
  slug: string;
  title: string;
  body: string;
  published_at: string | null;
  discussion_enabled: boolean;
  discord_channel_id: string | null;
  watch_id?: string | null;
  image_path: string | null;
};

export class InputError extends Error {}

export const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

export function value(form: FormData, key: string, limit = 160): string {
  const field = form.get(key);
  const result = typeof field === 'string' ? field.trim() : '';
  if (result.length > limit) throw new InputError('A field exceeds its maximum length.');
  return result;
}

export function watchValues(form: FormData) {
  const manufacturer = value(form, 'manufacturer');
  const model = value(form, 'model');
  const purchaseDate = value(form, 'purchase_date');
  const purchasePrice = value(form, 'purchase_price');
  const currency = value(form, 'currency', 3).toUpperCase();
  const lugWidth = value(form, 'lug_width');

  if (!manufacturer || !model) throw new InputError('Enter a manufacturer and model.');
  if (purchaseDate) {
    const date = new Date(purchaseDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate) || Number.isNaN(+date) || date.toISOString().slice(0, 10) !== purchaseDate) {
      throw new InputError('Enter a valid purchase date.');
    }
  }
  if (purchasePrice && (!/^\d{1,10}(\.\d{1,2})?$/.test(purchasePrice) || !/^[A-Z]{3}$/.test(currency))) {
    throw new InputError('Enter a price and a three-letter currency code.');
  }
  if (lugWidth && (!/^\d{1,2}(\.\d{1,2})?$/.test(lugWidth) || Number(lugWidth) <= 0)) {
    throw new InputError('Enter a lug width greater than zero in millimeters.');
  }

  return {
    manufacturer,
    model,
    reference: value(form, 'reference') || null,
    serial_number: value(form, 'serial_number') || null,
    purchase_date: purchaseDate || null,
    purchase_price: purchasePrice || null,
    currency: purchasePrice ? currency : null,
    dial_color: value(form, 'dial_color') || null,
    case_material: value(form, 'case_material') || null,
    movement_type: value(form, 'movement_type') || null,
    caliber: value(form, 'caliber') || null,
    lug_width: lugWidth || null,
  };
}

export const canEdit = (member: Member) => member.role === 'owner' || member.role === 'editor';
export const uuid = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
export const discordId = (id: string) => /^\d{16,21}$/.test(id);

export const dateLabel = (date: string) => new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium', timeZone: 'UTC',
}).format(new Date(date));

export function purchaseLabel(watch: Watch) {
  if (watch.purchase_price == null) return '';
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: watch.currency || 'USD', currencyDisplay: 'code',
  }).format(Number(watch.purchase_price));
}
