-- Staff request a payout. Paul confirms it was paid and the amount.
-- No staff confirm-back step.

begin;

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
  if v_row.status not in ('requested', 'approved', 'held', 'staff_confirmed') then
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
