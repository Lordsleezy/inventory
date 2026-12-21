-- Failed Floor sign-ins. Passwords are never stored.
-- Apps report a failure after Supabase rejects the password. Admins read the rows
-- through the login-attempt function. Anon and signed-in clients cannot read or write.

begin;

create table if not exists public.login_attempts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  identifier text not null,
  sign_in_emails text[] not null default '{}',
  error_code text,
  error_message text,
  ip text,
  user_agent text,
  app text,
  constraint login_attempts_identifier_len check (char_length(identifier) between 1 and 120),
  constraint login_attempts_app_len check (app is null or char_length(app) <= 40)
);

create index if not exists login_attempts_created_idx
  on public.login_attempts (created_at desc);

create index if not exists login_attempts_ip_created_idx
  on public.login_attempts (ip, created_at desc);

alter table public.login_attempts enable row level security;

revoke all on public.login_attempts from public, anon, authenticated;
grant select, insert on public.login_attempts to service_role;

commit;
