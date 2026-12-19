-- Staff confirm only after Paul approves. Paul marks paid only after staff confirm.
-- Existing staff_confirmed rows (already confirmed) can still be marked paid.

begin;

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
  if v_row.status is distinct from 'approved' then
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
  if v_row.status is distinct from 'staff_confirmed' then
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

commit;
