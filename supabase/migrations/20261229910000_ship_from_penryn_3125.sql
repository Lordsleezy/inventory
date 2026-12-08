-- Shipping label return / ship-from address: 3125 Penryn Rd Suite 320.
update public.store_settings
set value = jsonb_set(
  jsonb_set(coalesce(value, '{}'::jsonb), '{street1}', '"3125 Penryn Rd"'),
  '{street2}',
  '"Suite 320"'
)
where key = 'ship_from';
