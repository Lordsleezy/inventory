-- In-store commissions: Paul 15% of commission profit, Jacob 20%.
-- New sales freeze these rates from portal_payout_rules. Past in-store
-- tickets without a custom override are updated and recalculated.
-- Refund commission undos are rebuilt to match the new earned amounts.

begin;

-- Prefer the payout slots so duplicate staff display names do not matter.
update public.portal_payout_rules r
   set method = 'percent_profit',
       rate = 15,
       updated_at = now()
  from public.store_payout_people p
 where p.store_id = r.store_id
   and p.employee_id = r.employee_id
   and p.slot = 'paul';

update public.portal_payout_rules r
   set method = 'percent_profit',
       rate = 20,
       updated_at = now()
  from public.store_payout_people p
 where p.store_id = r.store_id
   and p.employee_id = r.employee_id
   and p.slot = 'jacob';

insert into public.portal_payout_rules (store_id, employee_id, method, rate)
select p.store_id, p.employee_id, 'percent_profit', 15
  from public.store_payout_people p
 where p.slot = 'paul'
   and not exists (
     select 1 from public.portal_payout_rules r
      where r.store_id = p.store_id and r.employee_id = p.employee_id
   );

insert into public.portal_payout_rules (store_id, employee_id, method, rate)
select p.store_id, p.employee_id, 'percent_profit', 20
  from public.store_payout_people p
 where p.slot = 'jacob'
   and not exists (
     select 1 from public.portal_payout_rules r
      where r.store_id = p.store_id and r.employee_id = p.employee_id
   );

-- Legacy ledger_payout_rules blob, when present.
update public.store_settings s
   set value = coalesce(s.value, '{}'::jsonb)
                 || jsonb_build_object('instore_paul_pct', 15, 'instore_jacob_pct', 20)
 where s.key = 'ledger_payout_rules'
   and jsonb_typeof(s.value) = 'object';

-- Past in-store tickets: refresh frozen rules from portal_payout_rules, then recalc.
-- Leave tickets with an explicit commission override alone.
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
     where not t.online
       and not exists (
         select 1 from public.portal_commission_overrides o
          where o.store_id = t.store_id
            and o.ticket_key = t.ticket_key
       )
  loop
    perform public.payout_calc_ticket(r.store_id, r.ticket_key);
  end loop;
end $$;

-- Refund undos were sized from the old earned cut. Rebuild them.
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
