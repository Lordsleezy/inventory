-- Packing labels: packers ask Floor for the cheapest Pirate Ship label.
-- The Pirate Ship browser runs on a separate label computer. Packers never see it.

begin;

create table if not exists public.packing_label_workers (
  store_id uuid primary key references public.stores(id) on delete cascade,
  secret_hash text,
  last_seen_at timestamptz,
  status text not null default 'offline' check (status in ('online', 'needs_login', 'offline')),
  detail text,
  updated_at timestamptz not null default now()
);

create table if not exists public.packing_label_jobs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  order_id uuid not null references public.web_orders(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'quoting', 'quoted', 'buying', 'bought', 'failed')),
  weight_lb numeric not null check (weight_lb > 0),
  length_in numeric not null check (length_in > 0),
  width_in numeric not null check (width_in > 0),
  height_in numeric not null check (height_in > 0),
  cheapest_carrier text,
  cheapest_service text,
  cheapest_cents integer,
  tracking_number text,
  label_path text,
  error text,
  claimed_at timestamptz,
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists packing_label_jobs_store_status
  on public.packing_label_jobs (store_id, status, created_at);

alter table public.packing_label_workers enable row level security;
alter table public.packing_label_jobs enable row level security;
revoke all on public.packing_label_workers from public, anon, authenticated;
revoke all on public.packing_label_jobs from public, anon, authenticated;
grant all on public.packing_label_workers, public.packing_label_jobs to service_role;

commit;
