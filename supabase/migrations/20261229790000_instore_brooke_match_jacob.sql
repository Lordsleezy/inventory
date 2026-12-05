-- In-store commissions: Brooke matches Jacob at 20% of commission profit.
-- Online stays Paul 30 / Jacob 10 / Brooke 10.
-- Past online tickets keep frozen rates. Recent in-store tickets (from the day
-- Brooke became a peer) are refrozen so she gets the same cut as Jacob.

begin;

update public.portal_payout_rules r
   set method = 'percent_profit',
       rate = 20,
       updated_at = now()
  from public.store_payout_people p
 where p.store_id = r.store_id
   and p.employee_id = r.employee_id
   and p.slot = 'brooke';

insert into public.portal_payout_rules (store_id, employee_id, method, rate)
select p.store_id, p.employee_id, 'percent_profit', 20
  from public.store_payout_people p
 where p.slot = 'brooke'
   and not exists (
     select 1 from public.portal_payout_rules r
      where r.store_id = p.store_id and r.employee_id = p.employee_id
   );

update public.store_settings s
   set value = coalesce(s.value, '{}'::jsonb)
                 || jsonb_build_object(
                      'instore_paul_pct', 10,
                      'instore_jacob_pct', 20,
                      'instore_brooke_pct', 20
                    )
 where s.key = 'ledger_payout_rules'
   and jsonb_typeof(s.value) = 'object';

-- The Dec 5 floor sale froze Brooke at 0% and paid Jacob only — that widened
-- their owed gap. Refreeze same-day in-store tickets under the matched rates.
do $$
declare
  r record;
begin
  for r in
    select distinct t.store_id, t.ticket_key
      from public.sale_payout_tickets t
      join public.sales s
        on s.store_id = t.store_id
       and coalesce(s.ticket_id::text, 'sale:' || s.id::text) = t.ticket_key
     where coalesce(t.online, (1=0)) = (1=0)
       and lower(coalesce(s.channel, '')) = 'floor'
       and s.voided_at is null
       -- America/Los_Angeles midnight Dec 5 = 08:00 UTC
       and s.sold_at >= timestamptz '2026-12-05 08:00:00+00'
  loop
    perform public.payout_refreeze_ticket(r.store_id, r.ticket_key);
  end loop;
end $$;

commit;
