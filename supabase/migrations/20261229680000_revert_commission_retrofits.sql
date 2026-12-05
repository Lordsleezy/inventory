-- Revert the Dec 4 commission retrofits.
-- Restore online commissions to the pre-Dec-4 mix:
--   * older online tickets keep Jacob at 0%
--   * newer online tickets stay Paul 25% / Jacob 5%
-- Restore in-store commissions to Paul 20% / Jacob 10%.
-- Recalculate frozen tickets and rebuild refund commission undos.

begin;

insert into public.store_settings (store_id, key, value)
select s.id, 'online_payout_pct', '25'::jsonb from public.stores s
on conflict (store_id, key) do update set value = excluded.value;

insert into public.store_settings (store_id, key, value)
select s.id, 'online_jacob_pct', '5'::jsonb from public.stores s
on conflict (store_id, key) do update set value = excluded.value;

update public.sale_payout_tickets t
   set online_pct = 25,
       online_jacob_pct = 5
 where t.online
   and (t.online_pct is distinct from 25 or coalesce(t.online_jacob_pct, 0) is distinct from 5)
   and not exists (
     select 1 from public.portal_commission_overrides o
      where o.store_id = t.store_id
        and o.ticket_key = t.ticket_key
   );

-- The 25/5 launch on Nov 9 only applied to new online sales.
-- Older frozen online tickets should still carry Jacob 0%, except the
-- explicit Tramontina cookware fix (sale:198) that intentionally moved to 25/5.
update public.sale_payout_tickets t
   set online_pct = 25,
       online_jacob_pct = 0
 where t.online
   and t.ticket_key <> 'sale:198'
   and exists (
     select 1
       from public.sales s
      where s.store_id = t.store_id
        and s.id::text = replace(t.ticket_key, 'sale:', '')
        and s.voided_at is null
        and s.sold_at < '2026-11-10T01:32:54Z'::timestamptz
   )
   and not exists (
     select 1 from public.portal_commission_overrides o
      where o.store_id = t.store_id
        and o.ticket_key = t.ticket_key
   );

update public.portal_payout_rules r
   set method = 'percent_profit',
       rate = 20,
       updated_at = now()
  from public.store_payout_people p
 where p.store_id = r.store_id
   and p.employee_id = r.employee_id
   and p.slot = 'paul';

update public.portal_payout_rules r
   set method = 'percent_profit',
       rate = 10,
       updated_at = now()
  from public.store_payout_people p
 where p.store_id = r.store_id
   and p.employee_id = r.employee_id
   and p.slot = 'jacob';

insert into public.portal_payout_rules (store_id, employee_id, method, rate)
select p.store_id, p.employee_id, 'percent_profit', 20
  from public.store_payout_people p
 where p.slot = 'paul'
   and not exists (
     select 1 from public.portal_payout_rules r
      where r.store_id = p.store_id and r.employee_id = p.employee_id
   );

insert into public.portal_payout_rules (store_id, employee_id, method, rate)
select p.store_id, p.employee_id, 'percent_profit', 10
  from public.store_payout_people p
 where p.slot = 'jacob'
   and not exists (
     select 1 from public.portal_payout_rules r
      where r.store_id = p.store_id and r.employee_id = p.employee_id
   );

update public.store_settings s
   set value = coalesce(s.value, '{}'::jsonb)
                 || jsonb_build_object('instore_paul_pct', 20, 'instore_jacob_pct', 10)
 where s.key = 'ledger_payout_rules'
   and jsonb_typeof(s.value) = 'object';

update public.sale_payout_tickets t
   set rules = coalesce((
         select jsonb_agg(jsonb_build_object(
                  'employee_id', r.employee_id,
                  'method', r.method,
                  'rate', r.rate
                ) order by r.employee_id)
           from public.portal_payout_rules r
          where r.store_id = t.store_id
       ), '[]'::jsonb)
 where not t.online
   and not exists (
     select 1 from public.portal_commission_overrides o
      where o.store_id = t.store_id
        and o.ticket_key = t.ticket_key
   );

do $$
declare
  r record;
begin
  for r in
    select t.store_id, t.ticket_key
      from public.sale_payout_tickets t
     where not exists (
       select 1 from public.portal_commission_overrides o
        where o.store_id = t.store_id
          and o.ticket_key = t.ticket_key
     )
  loop
    perform public.payout_calc_ticket(r.store_id, r.ticket_key);
  end loop;
end $$;

-- Freeze defaults for future tickets go back to the pre-retrofit fallback.
create or replace function public.payout_freeze_ticket_config(p_store uuid, p_ticket text, p_channel text, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare v_emp_text text;
begin
  v_emp_text := nullif(public.store_setting(p_store, 'online_payout_employee_id', 'null'::jsonb) #>> '{}', '');
  insert into public.sale_payout_tickets (store_id, ticket_key, channel, online, online_pct, online_jacob_pct, online_employee_id,
    rules, slots, sku_rates, source)
  values (p_store, p_ticket, lower(coalesce(p_channel, '')),
    exists(select 1 from jsonb_array_elements_text(public.store_setting(p_store, 'online_channels', '["website"]'::jsonb)) c
      where lower(c) = lower(coalesce(p_channel, ''))),
    coalesce((public.store_setting(p_store, 'online_payout_pct', '25'::jsonb) #>> '{}')::numeric, 0),
    coalesce((public.store_setting(p_store, 'online_jacob_pct', '0'::jsonb) #>> '{}')::numeric, 0),
    case when v_emp_text ~* '^[0-9a-f-]{36}$' then v_emp_text::uuid end,
    coalesce((select jsonb_agg(jsonb_build_object('employee_id', r.employee_id, 'method', r.method, 'rate', r.rate)
      order by r.employee_id) from public.portal_payout_rules r where r.store_id = p_store), '[]'::jsonb),
    coalesce((select jsonb_object_agg(p.slot, p.employee_id) from public.store_payout_people p where p.store_id = p_store), '{}'::jsonb),
    '{}'::jsonb, p_source)
  on conflict (store_id, ticket_key) do nothing;
end $$;

-- Jacob return commission hits only count from 2026-11-20 onward (last 2 weeks
-- as of the Dec 4 cleanup). Older return undoes are wiped and stay wiped even
-- if this rebuild runs again. Future returns still claw his frozen online cut
-- (store setting online_jacob_pct = 5).
create or replace function public.return_post_commission_undo(p_return_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.returns;
  s public.sales;
  v_price int;
  v_refund int;
  v_frac numeric;
  v_emp uuid;
  v_jacob uuid;
  v_full int;
  v_rev int;
  v_ticket text;
  v_rows jsonb := '[]'::jsonb;
  v_jacob_undo_after timestamptz := '2026-11-20T00:00:00Z'::timestamptz;
begin
  select * into r from public.returns where id = p_return_id for update;
  if not found or r.sale_id is null then
    return jsonb_build_object('ok', (1=0), 'note', 'no_sale');
  end if;
  select * into s from public.sales where id = r.sale_id and store_id = r.store_id for update;
  if not found then return jsonb_build_object('ok', (1=0), 'note', 'sale_missing'); end if;
  if s.voided_at is not null then
    return jsonb_build_object('ok', (1=0), 'note', 'sale_voided');
  end if;

  v_price := greatest(coalesce(s.price_cents, 0), 0);
  -- The caller already stored how much of this sale was refunded.
  v_refund := coalesce(nullif(s.buyer_keep_refund_cents, 0), coalesce(r.refund_cents, 0));
  if v_price > 0 then v_refund := least(v_refund, v_price); end if;
  if v_refund <= 0 then
    delete from public.portal_payout_adjustments
     where return_id = r.id
       and reason like 'Refund SKU % · undoes the commission%';
    return jsonb_build_object('ok', (1=1), 'note', 'no_refund');
  end if;

  update public.sales set buyer_keep_refund_cents = v_refund where id = s.id;
  perform public.payout_refreeze_sale(s.id);
  v_frac := case when v_price <= 0 then 1 else v_refund::numeric / v_price::numeric end;
  v_ticket := coalesce(s.ticket_id::text, 'sale:' || s.id::text);
  v_jacob := public.payout_slot_employee(r.store_id, 'jacob');

  for v_emp in
    select distinct x from (
      select c.employee_id as x
        from public.sale_commissions c
       where c.sale_id = s.id and coalesce(c.amount_cents, 0) > 0
      union
      select public.payout_slot_employee(r.store_id, 'paul')
      union
      select v_jacob
    ) people
    where x is not null
  loop
    if v_emp is not distinct from v_jacob
       and coalesce(r.created_at, '-infinity'::timestamptz) < v_jacob_undo_after
    then
      delete from public.portal_payout_adjustments
       where store_id = r.store_id
         and return_id = r.id
         and employee_id = v_emp
         and reason like 'Refund SKU % · undoes the commission%';
      continue;
    end if;

    v_full := coalesce(
      (select c.amount_cents from public.sale_commissions c
        where c.sale_id = s.id and c.employee_id = v_emp),
      public.sale_commission_cents(r.store_id, s.id, v_emp)
    );
    if v_full is null or v_full <= 0 then continue; end if;
    v_rev := round(v_full * v_frac)::int;
    if v_rev = 0 then continue; end if;
    insert into public.portal_payout_adjustments (
      store_id, employee_id, amount_cents, reason, return_id, sale_id, ticket_key,
      sale_commission_cents, created_by
    ) values (
      r.store_id, v_emp, -v_rev,
      format('Refund SKU %s · undoes the commission · %s cents refunded · return %s', r.sku, v_refund, r.id::text),
      r.id, s.id, v_ticket, 0, auth.uid()
    )
    on conflict (store_id, return_id, employee_id) do update set
      amount_cents = excluded.amount_cents,
      reason = excluded.reason,
      sale_id = excluded.sale_id,
      ticket_key = excluded.ticket_key,
      sale_commission_cents = 0,
      created_at = now();
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'employee_id', v_emp, 'earned_cents', v_full, 'undo_cents', -v_rev
    ));
  end loop;
  return jsonb_build_object('ok', (1=1), 'refund_cents', v_refund, 'adjustments', v_rows);
end $$;

revoke all on function public.return_post_commission_undo(uuid) from public, anon, authenticated;
grant execute on function public.return_post_commission_undo(uuid) to service_role;

do $$
declare
  r record;
begin
  for r in
    select distinct a.return_id
      from public.portal_payout_adjustments a
     where a.return_id is not null
       and a.reason like 'Refund SKU % · undoes the commission%'
  loop
    perform public.return_post_commission_undo(r.return_id);
  end loop;
end $$;

-- Belt-and-suspenders: wipe any Jacob return undoes still sitting on pre-cutoff returns.
delete from public.portal_payout_adjustments a
 using public.returns r, public.store_payout_people p
 where a.return_id = r.id
   and a.store_id = r.store_id
   and p.store_id = a.store_id
   and p.employee_id = a.employee_id
   and p.slot = 'jacob'
   and a.reason like 'Refund SKU % · undoes the commission%'
   and coalesce(r.created_at, '-infinity'::timestamptz) < '2026-11-20T00:00:00Z'::timestamptz;

commit;
