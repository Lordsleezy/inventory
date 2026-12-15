-- Gallery + variation map for DS- eBay inventory item groups / CJ vid routing.
alter table public.dropship_products
  add column if not exists listing_meta jsonb not null default '{}'::jsonb;

comment on column public.dropship_products.listing_meta is
  'eBay group key, gallery URLs, and variants[{ebaySku,cjVid,color,size,price_cents}] for multi-SKU CJ products.';
