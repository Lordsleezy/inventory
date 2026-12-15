-- Dropship: freight min/max band, draft status, price-sync fields.
begin;

alter table public.supplier_catalog_items
  add column if not exists ship_min_cents int not null default 0 check (ship_min_cents >= 0),
  add column if not exists ship_max_cents int not null default 0 check (ship_max_cents >= 0);

alter table public.dropship_products
  add column if not exists ship_min_cents int not null default 0 check (ship_min_cents >= 0),
  add column if not exists ship_max_cents int not null default 0 check (ship_max_cents >= 0),
  add column if not exists last_cost_sync_at timestamptz,
  add column if not exists last_price_sync_at timestamptz;

-- Allow unpublished eBay inventory/offers (draft) before going live.
alter table public.dropship_products drop constraint if exists dropship_products_status_check;
alter table public.dropship_products
  add constraint dropship_products_status_check
  check (status in ('approved', 'draft', 'listed', 'ended', 'sold_out', 'error'));

comment on column public.supplier_catalog_items.ship_min_cents is
  'Cheapest CJ freight option (USD cents) for the quote zip.';
comment on column public.supplier_catalog_items.ship_max_cents is
  'Most expensive CJ freight option (USD cents) for the quote zip.';
comment on column public.dropship_products.status is
  'draft = eBay inventory/offer unpublished; listed = live on a channel.';

commit;
