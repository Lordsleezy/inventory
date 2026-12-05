-- Jacob and Brooke can record cash taken from the safe and paid to Steve.
-- They still cannot touch Square or any other account.

begin;

create or replace function public.portal_safe_clerk()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_name text;
begin
  if v_store is null or auth.uid() is null then return false; end if;
  if public.portal_financial_access() then return true; end if;
  select s.display_name into v_name
  from public.staff s
  where s.user_id = auth.uid() and s.store_id = v_store and s.deactivated_at is null;
  if v_name is null then return false; end if;
  return v_name ~* '\mjacob\M'
    or v_name ~* '\mbrooke\M'
    or exists (
      select 1 from public.store_payout_people p
      where p.store_id = v_store and p.employee_id = auth.uid() and p.slot in ('jacob', 'brooke')
    );
end;
$$;

create or replace function public.portal_safe_pay_steve(p_amount_cents integer, p_note text default '', p_at timestamptz default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_steve uuid;
  v_at timestamptz := coalesce(p_at, now());
  v_note text := btrim(coalesce(p_note, ''));
  v_id uuid;
begin
  if v_store is null or not public.portal_safe_clerk() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'amount_required' using errcode = '22023';
  end if;
  select s.user_id into v_steve
  from public.staff s
  left join auth.users u on u.id = s.user_id
  where s.store_id = v_store
    and s.deactivated_at is null
    and (s.display_name ~* '\msteve\M' or lower(coalesce(u.email, '')) = 'steve@steve.com')
  order by (s.role = 'owner') desc, s.user_id
  limit 1;
  if v_steve is null then
    raise exception 'steve_not_found' using errcode = 'P0001';
  end if;
  v_id := public.money_write_entry(v_store, null, 'safe', 'out', p_amount_cents, 'person_payout', v_note, v_at, v_steve, auth.uid(), null);
  insert into public.portal_payout_payments(store_id, employee_id, amount_cents, paid_at, paid_by, note, withdrawal_source, withdrawal_id)
  values (v_store, v_steve, p_amount_cents, v_at, auth.uid(), nullif(v_note, ''), 'safe', v_id);
  update public.portal_payout_payments set paid_at = v_at
  where store_id = v_store and withdrawal_source = 'safe' and withdrawal_id = v_id;
  return v_id;
end;
$$;

create or replace function public.portal_safe_steve_payments()
returns table (amount_cents integer, paid_at timestamptz, note text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_steve uuid;
begin
  if v_store is null or not public.portal_safe_clerk() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  select s.user_id into v_steve
  from public.staff s
  left join auth.users u on u.id = s.user_id
  where s.store_id = v_store
    and s.deactivated_at is null
    and (s.display_name ~* '\msteve\M' or lower(coalesce(u.email, '')) = 'steve@steve.com')
  order by (s.role = 'owner') desc, s.user_id
  limit 1;
  return query
  select c.amount_cents, coalesce(c.occurred_at, c.created_at), c.note
  from public.store_cash_movements c
  where c.store_id = v_store
    and c.voided_at is null
    and c.kind = 'owner_take'
    and c.reason = 'person_payout'
    and c.person_id = v_steve
  order by coalesce(c.occurred_at, c.created_at) desc
  limit 8;
end;
$$;

-- The payout stamp only trusts portal_store_id(), which is null for staff.
-- A safe clerk recording cash to Steve is in the store; other clerks still cannot insert.
create or replace function public.portal_payment_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  if public.portal_store_id() is distinct from new.store_id
     and not (public.current_store_id() = new.store_id and public.portal_safe_clerk()) then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.staff s
    where s.store_id = new.store_id and s.user_id = new.employee_id and s.deactivated_at is null
  ) then
    raise exception 'active_employee_required' using errcode = '22023';
  end if;
  new.paid_by := auth.uid();
  if new.paid_at is null then new.paid_at := now(); end if;
  new.legacy_ticket_key := null;
  if new.note is not null then new.note := left(btrim(new.note), 500); end if;
  return new;
end $$;

revoke all on function public.portal_safe_clerk() from public, anon;
revoke all on function public.portal_safe_pay_steve(integer, text, timestamptz) from public, anon;
revoke all on function public.portal_safe_steve_payments() from public, anon;
grant execute on function public.portal_safe_clerk() to authenticated;
grant execute on function public.portal_safe_pay_steve(integer, text, timestamptz) to authenticated;
grant execute on function public.portal_safe_steve_payments() to authenticated;

commit;
