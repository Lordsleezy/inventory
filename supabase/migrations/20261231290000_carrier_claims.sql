-- Admin USPS claim desk. Claims stay in Floor; filing on USPS is recorded here.
begin;

create table if not exists public.carrier_claims (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  order_id uuid not null references public.web_orders(id) on delete cascade,
  order_no text,
  sku text,
  channel text,
  claim_type text not null check (claim_type in ('lost', 'damaged')),
  status text not null default 'needs_info' check (status in ('needs_info', 'waiting', 'ready', 'filed', 'paid', 'denied')),
  tracking_number text,
  service text,
  mailed_on date,
  item_title text,
  buyer_name text,
  ship_line1 text,
  ship_city text,
  ship_region text,
  ship_postal text,
  sale_cents integer,
  postage_cents integer,
  claim_cents integer,
  label_path text,
  receipt_path text,
  proof_note text,
  usps_claim_number text,
  note text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  filed_at timestamptz
);

create unique index if not exists carrier_claims_one_open_order
  on public.carrier_claims (store_id, order_id)
  where status in ('needs_info', 'waiting', 'ready', 'filed');

create index if not exists carrier_claims_store_status_idx
  on public.carrier_claims (store_id, status, created_at desc);

alter table public.carrier_claims enable row level security;

drop policy if exists carrier_claims_admin on public.carrier_claims;
create policy carrier_claims_admin on public.carrier_claims
  for all to authenticated
  using (
    store_id = public.portal_store_id()
    and public.portal_is_admin()
  )
  with check (
    store_id = public.portal_store_id()
    and public.portal_is_admin()
  );

grant select, insert, update on public.carrier_claims to authenticated;
grant all on public.carrier_claims to service_role;

insert into storage.buckets (id, name, public, file_size_limit)
values ('claim-files', 'claim-files', false, 8388608) -- pragma: allowlist secret
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit; -- pragma: allowlist secret

drop policy if exists claim_files_read on storage.objects;
create policy claim_files_read on storage.objects for select to authenticated
  using (
    bucket_id = 'claim-files'
    and public.portal_is_admin()
    and split_part(name, '/', 1) = public.portal_store_id()::text
  );

drop policy if exists claim_files_upload on storage.objects;
create policy claim_files_upload on storage.objects for insert to authenticated
  with check (
    bucket_id = 'claim-files'
    and public.portal_is_admin()
    and split_part(name, '/', 1) = public.portal_store_id()::text
  );

commit;
