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

commit;
