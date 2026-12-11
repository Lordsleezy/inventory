-- In-store commissions: Paul 20% / Jacob 20% / Brooke 10% of commission profit.
-- Steve's remainder is 50% in store (matches online remainder after 30/10/10).
-- New sales freeze these rates from portal_payout_rules.
-- Past sale_payout_tickets keep the rates they were frozen with (no retrofit).

begin;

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
       rate = 20,
       updated_at = now()
  from public.store_payout_people p
 where p.store_id = r.store_id
   and p.employee_id = r.employee_id
   and p.slot = 'jacob';

update public.portal_payout_rules r
   set method = 'percent_profit',
       rate = 10,
       updated_at = now()
  from public.store_payout_people p
 where p.store_id = r.store_id
   and p.employee_id = r.employee_id
   and p.slot = 'brooke';

insert into public.portal_payout_rules (store_id, employee_id, method, rate)
select p.store_id, p.employee_id, 'percent_profit', 20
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

insert into public.portal_payout_rules (store_id, employee_id, method, rate)
select p.store_id, p.employee_id, 'percent_profit', 10
  from public.store_payout_people p
 where p.slot = 'brooke'
   and not exists (
     select 1 from public.portal_payout_rules r
      where r.store_id = p.store_id and r.employee_id = p.employee_id
   );

update public.store_settings s
   set value = coalesce(s.value, '{}'::jsonb)
                 || jsonb_build_object(
                      'instore_paul_pct', 20,
                      'instore_jacob_pct', 20,
                      'instore_brooke_pct', 10
                    )
 where s.key = 'ledger_payout_rules'
   and jsonb_typeof(s.value) = 'object';

commit;
