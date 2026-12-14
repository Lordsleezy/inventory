-- Dropship hub: stage CJ catalog picks + target marketplaces before publish.
-- No live listing, no supplier orders. Infrastructure for the browse/select desk.
begin;

create table if not exists public.dropship_hub_selections (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  catalog_item_id uuid not null references public.supplier_catalog_items(id) on delete cascade,
  channels text[] not null default '{}'::text[],
  status text not null default 'staged'
    check (status in ('staged', 'ready', 'published', 'removed')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  unique (store_id, catalog_item_id),
  constraint dropship_hub_channels_ok check (
    channels <@ array['ebay', 'website', 'tiktok', 'amazon', 'etsy']::text[]
  )
);

create index if not exists dropship_hub_selections_store_status_idx
  on public.dropship_hub_selections (store_id, status, updated_at desc);

alter table public.dropship_hub_selections enable row level security;

drop policy if exists dropship_hub_selections_admin on public.dropship_hub_selections;
create policy dropship_hub_selections_admin on public.dropship_hub_selections
  for all using (store_id = public.portal_store_id() and public.portal_is_admin())
  with check (store_id = public.portal_store_id() and public.portal_is_admin());

revoke all on public.dropship_hub_selections from public, anon;
grant select, insert, update, delete on public.dropship_hub_selections to authenticated;
grant all on public.dropship_hub_selections to service_role;

commit;
