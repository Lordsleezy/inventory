-- Cache for manufacturer carton / Code-128 SKUs (e.g. KF020315US-01XD-A002).
-- Receive looks here when a scan is not a GTIN.

create table if not exists public.manufacturer_code_cache (
  code text primary key,
  aliases text[] not null default '{}'::text[],
  payload jsonb not null default '{}'::jsonb,
  looked_up_at timestamptz not null default now()
);

create index if not exists ix_manufacturer_code_cache_aliases
  on public.manufacturer_code_cache using gin (aliases);

alter table public.manufacturer_code_cache enable row level security;
revoke all on public.manufacturer_code_cache from public, anon, authenticated;
grant select, insert, update, delete on public.manufacturer_code_cache to service_role;
