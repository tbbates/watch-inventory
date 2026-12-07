-- Give the seeded category fields human-readable labels. The label is the
-- display name shown in forms, tables, and the category editor; field inputs
-- key off the field id, so relabeling is display-only and safe.
update public.category_fields set label = case label
  when 'manufacturer' then 'Manufacturer'
  when 'model' then 'Model'
  when 'reference' then 'Reference'
  when 'serial_number' then 'Serial number'
  when 'purchase_date' then 'Purchase date'
  when 'purchase_price' then 'Purchase price'
  when 'dial_color' then 'Dial color'
  when 'case_material' then 'Case material'
  when 'movement_type' then 'Movement type'
  when 'caliber' then 'Caliber'
  when 'lug_width' then 'Lug width (mm)'
  when 'size' then 'Size'
  when 'stone_type' then 'Stone type'
  when 'stone_size' then 'Stone size'
  else label end
where label in (
  'manufacturer', 'model', 'reference', 'serial_number', 'purchase_date', 'purchase_price',
  'dial_color', 'case_material', 'movement_type', 'caliber', 'lug_width', 'size', 'stone_type', 'stone_size'
);
