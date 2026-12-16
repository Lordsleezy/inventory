-- Payout request workflow: Jacob/Brooke request → Paul reviews (Floor) →
-- Paul tells Steve → staff confirm got paid → Paul marks paid (final).
begin;

alter table public.alert_outbox drop constraint if exists alert_outbox_kind_check;
alter table public.alert_outbox add constraint alert_outbox_kind_check
  check (kind in (
    'sale_delist', 'delist_nag', 'double_sell', 'sale_relist',
    'web_order', 'web_shipped', 'web_apology', 'pack_condition', 'return_decision',
    'dropship', 'payout_request'
  ));

create table if not exists public.portal_payout_requests (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  employee_id uuid not null,
  slot text not null check (slot in ('jacob', 'brooke')),
  status text not null check (status in (
    'requested', 'approved', 'held', 'rejected', 'staff_confirmed', 'paid', 'cancelled'
  )),
  amount_cents integer not null check (amount_cents > 0),
  paid_amount_cents integer check (paid_amount_cents is null or paid_amount_cents > 0),
  period_start date,
  period_end date,
  note text,
  review_note text,
  requested_at timestamptz not null default now(),
  requested_by uuid not null,
  reviewed_at timestamptz,
  reviewed_by uuid,
  staff_confirmed_at timestamptz,
  paid_at timestamptz,
  paid_by uuid,
  payment_id uuid references public.portal_payout_payments(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists portal_payout_requests_store_status_idx
  on public.portal_payout_requests (store_id, status, requested_at desc);

create index if not exists portal_payout_requests_employee_idx
  on public.portal_payout_requests (store_id, employee_id, requested_at desc);

-- One open request at a time per person.
create unique index if not exists portal_payout_requests_one_open_per_employee
  on public.portal_payout_requests (store_id, employee_id)
  where status in ('requested', 'approved', 'held', 'staff_confirmed');

alter table public.portal_payout_requests enable row level security;

drop policy if exists portal_payout_requests_select on public.portal_payout_requests;
create policy portal_payout_requests_select on public.portal_payout_requests
  for select to authenticated
  using (
    store_id = public.portal_store_id()
    and (
      public.portal_is_admin()
      or employee_id = auth.uid()
    )
  );

grant select on public.portal_payout_requests to authenticated;
grant all on public.portal_payout_requests to service_role;

-- Resolve jacob/brooke slot for the current user (null if neither).
create or replace function public.portal_payout_request_slot()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_name text;
begin
  if v_store is null or v_me is null or not public.is_staff() then
    return null;
  end if;
  select s.display_name into v_name
  from public.staff s
  where s.store_id = v_store and s.user_id = v_me;
  if v_name is null then
    return null;
  end if;
  if v_name ~* '\mjacob\M' or exists (
    select 1 from public.store_payout_people p
    where p.store_id = v_store and p.slot = 'jacob' and p.employee_id = v_me
  ) then
    return 'jacob';
  end if;
  if v_name ~* '\mbrooke\M' or exists (
    select 1 from public.store_payout_people p
    where p.store_id = v_store and p.slot = 'brooke' and p.employee_id = v_me
  ) then
    return 'brooke';
  end if;
  return null;
end;
$$;

revoke all on function public.portal_payout_request_slot() from public, anon;
grant execute on function public.portal_payout_request_slot() to authenticated;

create or replace function public.portal_payout_request_create(p_note text default null)
returns public.portal_payout_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_slot text;
  v_due int;
  v_row public.portal_payout_requests;
  v_who text;
  v_dollars text;
begin
  if v_store is null or v_me is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  v_slot := public.portal_payout_request_slot();
  if v_slot is null then
    raise exception 'payout_request_not_allowed' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.portal_payout_requests r
    where r.store_id = v_store and r.employee_id = v_me
      and r.status in ('requested', 'approved', 'held', 'staff_confirmed')
  ) then
    raise exception 'payout_request_already_open' using errcode = 'P0001';
  end if;

  v_due := public.portal_my_payout_due();
  if v_due is null or v_due <= 0 then
    raise exception 'payout_request_nothing_owed' using errcode = 'P0001';
  end if;

  insert into public.portal_payout_requests (
    store_id, employee_id, slot, status, amount_cents, note,
    period_start, period_end, requested_by
  ) values (
    v_store, v_me, v_slot, 'requested', v_due, nullif(btrim(coalesce(p_note, '')), ''),
    (timezone('America/Los_Angeles', now())::date - ((extract(dow from timezone('America/Los_Angeles', now()))::int + 1) % 7)),
    timezone('America/Los_Angeles', now())::date,
    v_me
  ) returning * into v_row;

  select s.display_name into v_who from public.staff s where s.store_id = v_store and s.user_id = v_me;
  v_dollars := to_char(v_due / 100.0, 'FM999999990.00');

  insert into public.alert_outbox (store_id, kind, sku, payload)
  values (
    v_store,
    'payout_request',
    upper(v_slot),
    jsonb_build_object(
      'event', 'requested',
      'request_id', v_row.id,
      'slot', v_slot,
      'who', coalesce(v_who, initcap(v_slot)),
      'amount_cents', v_due,
      'message', coalesce(v_who, initcap(v_slot)) || ' requested a payout of $' || v_dollars || '. Review in Floor → Home / Payouts.',
      'at', now()
    )
  );

  return v_row;
end;
$$;

revoke all on function public.portal_payout_request_create(text) from public, anon;
grant execute on function public.portal_payout_request_create(text) to authenticated;

create or replace function public.portal_payout_request_review(
  p_id uuid,
  p_action text,
  p_note text default null
)
returns public.portal_payout_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_row public.portal_payout_requests;
  v_next text;
begin
  if v_store is null or v_me is null or not public.portal_is_admin() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  v_next := lower(btrim(coalesce(p_action, '')));
  if v_next not in ('approve', 'hold', 'reject') then
    raise exception 'payout_request_bad_action' using errcode = '22023';
  end if;

  select * into v_row
  from public.portal_payout_requests
  where id = p_id and store_id = v_store
  for update;
  if not found then
    raise exception 'payout_request_not_found' using errcode = 'P0002';
  end if;
  if v_row.status not in ('requested', 'held', 'approved') then
    raise exception 'payout_request_bad_status' using errcode = 'P0001';
  end if;

  update public.portal_payout_requests
  set status = case v_next
        when 'approve' then 'approved'
        when 'hold' then 'held'
        else 'rejected'
      end,
      review_note = nullif(btrim(coalesce(p_note, '')), ''),
      reviewed_at = now(),
      reviewed_by = v_me,
      updated_at = now()
  where id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.portal_payout_request_review(uuid, text, text) from public, anon;
grant execute on function public.portal_payout_request_review(uuid, text, text) to authenticated;

create or replace function public.portal_payout_request_staff_confirm(p_id uuid)
returns public.portal_payout_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_row public.portal_payout_requests;
  v_who text;
  v_dollars text;
begin
  if v_store is null or v_me is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  select * into v_row
  from public.portal_payout_requests
  where id = p_id and store_id = v_store and employee_id = v_me
  for update;
  if not found then
    raise exception 'payout_request_not_found' using errcode = 'P0002';
  end if;
  if v_row.status not in ('approved', 'requested', 'held') then
    raise exception 'payout_request_bad_status' using errcode = 'P0001';
  end if;

  update public.portal_payout_requests
  set status = 'staff_confirmed',
      staff_confirmed_at = now(),
      updated_at = now()
  where id = v_row.id
  returning * into v_row;

  select s.display_name into v_who from public.staff s where s.store_id = v_store and s.user_id = v_me;
  v_dollars := to_char(v_row.amount_cents / 100.0, 'FM999999990.00');

  insert into public.alert_outbox (store_id, kind, sku, payload)
  values (
    v_store,
    'payout_request',
    upper(v_row.slot),
    jsonb_build_object(
      'event', 'staff_confirmed',
      'request_id', v_row.id,
      'slot', v_row.slot,
      'who', coalesce(v_who, initcap(v_row.slot)),
      'amount_cents', v_row.amount_cents,
      'message', coalesce(v_who, initcap(v_row.slot)) || ' confirmed they got paid ($' || v_dollars || ' requested). Mark paid in Floor when you verify.',
      'at', now()
    )
  );

  return v_row;
end;
$$;

revoke all on function public.portal_payout_request_staff_confirm(uuid) from public, anon;
grant execute on function public.portal_payout_request_staff_confirm(uuid) to authenticated;

-- Paul final step: write portal_payout_payments and close the request.
create or replace function public.portal_payout_request_mark_paid(
  p_id uuid,
  p_amount_cents integer,
  p_paid_at timestamptz default now(),
  p_note text default null
)
returns public.portal_payout_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_row public.portal_payout_requests;
  v_payment_id uuid;
  v_note text;
begin
  if v_store is null or v_me is null or not public.portal_is_admin() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'payout_request_bad_amount' using errcode = '22023';
  end if;

  select * into v_row
  from public.portal_payout_requests
  where id = p_id and store_id = v_store
  for update;
  if not found then
    raise exception 'payout_request_not_found' using errcode = 'P0002';
  end if;
  if v_row.status in ('paid', 'cancelled', 'rejected') then
    raise exception 'payout_request_bad_status' using errcode = 'P0001';
  end if;

  v_note := coalesce(
    nullif(btrim(coalesce(p_note, '')), ''),
    'Payout request ' || left(v_row.id::text, 8)
  );

  insert into public.portal_payout_payments (
    store_id, employee_id, amount_cents, paid_at, paid_by, note
  ) values (
    v_store, v_row.employee_id, p_amount_cents, coalesce(p_paid_at, now()), v_me, v_note
  ) returning id into v_payment_id;

  update public.portal_payout_requests
  set status = 'paid',
      paid_amount_cents = p_amount_cents,
      paid_at = coalesce(p_paid_at, now()),
      paid_by = v_me,
      payment_id = v_payment_id,
      updated_at = now()
  where id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.portal_payout_request_mark_paid(uuid, integer, timestamptz, text) from public, anon;
grant execute on function public.portal_payout_request_mark_paid(uuid, integer, timestamptz, text) to authenticated;

create or replace function public.portal_payout_requests_mine()
returns setof public.portal_payout_requests
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
begin
  if v_store is null or v_me is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if public.portal_payout_request_slot() is null and not public.portal_is_admin() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  return query
  select r.*
  from public.portal_payout_requests r
  where r.store_id = v_store
    and (
      public.portal_is_admin()
      or r.employee_id = v_me
    )
  order by r.requested_at desc
  limit 40;
end;
$$;

revoke all on function public.portal_payout_requests_mine() from public, anon;
grant execute on function public.portal_payout_requests_mine() to authenticated;

create or replace function public.portal_payout_requests_open()
returns setof public.portal_payout_requests
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
begin
  if v_store is null or not public.portal_is_admin() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  return query
  select r.*
  from public.portal_payout_requests r
  where r.store_id = v_store
    and r.status in ('requested', 'approved', 'held', 'staff_confirmed')
  order by
    case r.status
      when 'staff_confirmed' then 0
      when 'requested' then 1
      when 'held' then 2
      else 3
    end,
    r.requested_at asc;
end;
$$;

revoke all on function public.portal_payout_requests_open() from public, anon;
grant execute on function public.portal_payout_requests_open() to authenticated;

commit;
