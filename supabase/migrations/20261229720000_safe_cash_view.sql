-- Jacob and Brooke can read the safe cash total. Nothing else on the Safe tab.

begin;

create or replace function public.portal_safe_cash_cents()
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_name text;
  v_in bigint;
  v_out bigint;
  v_deposits bigint;
begin
  if v_store is null or auth.uid() is null or not exists (
    select 1 from public.staff s
    where s.user_id = auth.uid() and s.store_id = v_store and s.deactivated_at is null
  ) then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  select s.display_name into v_name
  from public.staff s
  where s.user_id = auth.uid() and s.store_id = v_store and s.deactivated_at is null;

  if not (
    public.portal_financial_access()
    or v_name ~* '\mjacob\M'
    or v_name ~* '\mbrooke\M'
    or exists (
      select 1 from public.store_payout_people p
      where p.store_id = v_store
        and p.employee_id = auth.uid()
        and p.slot in ('jacob', 'brooke')
    )
  ) then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  -- Same Safe cash figure as the owner Safe tab: register cash plus cash put in, minus cash taken out.
  select coalesce(sum(te.cash_cents), 0)
    + coalesce((
      select sum(amount_cents) from public.store_cash_movements
      where store_id = v_store and kind = 'owner_put' and voided_at is null
    ), 0)
  into v_in
  from public.ticket_extras te
  where te.store_id = v_store
    and exists (
      select 1 from public.sales s
      where s.store_id = v_store and s.ticket_id = te.ticket_id and s.voided_at is null
    );

  select coalesce(sum(amount_cents), 0) into v_out
  from public.store_cash_movements
  where store_id = v_store and kind <> 'owner_put' and voided_at is null;

  select coalesce(sum(amount_cents), 0) into v_deposits
  from public.platform_deposits
  where store_id = v_store and platform = 'safe' and voided_at is null;

  return v_in - v_out + v_deposits;
end;
$$;

revoke all on function public.portal_safe_cash_cents() from public, anon;
grant execute on function public.portal_safe_cash_cents() to authenticated;

commit;
