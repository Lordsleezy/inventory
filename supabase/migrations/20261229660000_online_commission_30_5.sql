-- Online commissions: Paul 30% of commission profit, Jacob 5%.
-- Applies to new sales (store setting) and retroactively to past online
-- sale tickets, unless a portal_commission_overrides row locks a custom split.
-- After rates move, refund commission undos are rebuilt so the reversing
-- lines match the new earned amounts.

begin;

insert into public.store_settings (store_id, key, value)
select s.id, 'online_payout_pct', '30'::jsonb from public.stores s
on conflict (store_id, key) do update set value = excluded.value;

insert into public.store_settings (store_id, key, value)
select s.id, 'online_jacob_pct', '5'::jsonb from public.stores s
on conflict (store_id, key) do update set value = excluded.value;

-- Past online sales: move frozen rates to 30/5, then recalc commissions.
-- Leave tickets with an explicit commission override alone.
update public.sale_payout_tickets t
   set online_pct = 30,
       online_jacob_pct = 5
 where t.online
   and (t.online_pct is distinct from 30 or coalesce(t.online_jacob_pct, 0) is distinct from 5)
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
     where t.online
       and t.online_pct = 30
       and coalesce(t.online_jacob_pct, 0) = 5
       and not exists (
         select 1 from public.portal_commission_overrides o
          where o.store_id = t.store_id
            and o.ticket_key = t.ticket_key
       )
  loop
    perform public.payout_calc_ticket(r.store_id, r.ticket_key);
  end loop;
end $$;

-- Refund undos were sized from the old earned cut. Rebuild them from the
-- new commissions so a full refund still clears Paul/Jacob's share.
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

-- Freeze defaults match the live store setting (fallback only if unset).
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
    coalesce((public.store_setting(p_store, 'online_payout_pct', '30'::jsonb) #>> '{}')::numeric, 0),
    coalesce((public.store_setting(p_store, 'online_jacob_pct', '5'::jsonb) #>> '{}')::numeric, 0),
    case when v_emp_text ~* '^[0-9a-f-]{36}$' then v_emp_text::uuid end,
    coalesce((select jsonb_agg(jsonb_build_object('employee_id', r.employee_id, 'method', r.method, 'rate', r.rate)
      order by r.employee_id) from public.portal_payout_rules r where r.store_id = p_store), '[]'::jsonb),
    coalesce((select jsonb_object_agg(p.slot, p.employee_id) from public.store_payout_people p where p.store_id = p_store), '{}'::jsonb),
    '{}'::jsonb, p_source)
  on conflict (store_id, ticket_key) do nothing;
end $$;

commit;
