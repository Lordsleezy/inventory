-- In-store sales pay Paul 15% and Jacob 20%. Past in-store tickets without a
-- custom override are moved to those rates and commissions recalculated.
begin;
select plan(4);
set constraints all immediate;

create temporary table test_ids (
  store_id uuid,
  paul_id uuid,
  jacob_id uuid,
  sale_id bigint
) on commit drop;

do $$
declare
  v_store uuid; v_paul uuid := gen_random_uuid(); v_jacob uuid := gen_random_uuid();
  v_sale bigint;
begin
  insert into auth.users (id) values (v_paul), (v_jacob);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner'), (v_jacob, v_store, 'Jacob', 'staff');
  perform public.seed_store_settings(v_store, 'In-store 15/20');
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'online_channels', '["website"]'),
    (v_store, 'online_payout_pct', '30'),
    (v_store, 'online_jacob_pct', '5'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.store_payout_people (store_id, slot, employee_id) values
    (v_store, 'paul', v_paul), (v_store, 'jacob', v_jacob);
  insert into public.portal_payout_rules (store_id, employee_id, method, rate) values
    (v_store, v_paul, 'percent_profit', 20), (v_store, v_jacob, 'percent_profit', 10);
  insert into public.sku_ledger (sku, issued_at, store_id) values ('97301', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at) values
    ('97301', 'A', 'Past in-store', 10000, 2000, 'sold', v_store, now(), now());
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
    shipping_cents, processing_fee_cents, processing_fee_source) values
    (v_store, '97301', 10000, 0, 'floor', 'cash', now(), 'IS15-1', v_paul, 1, 0, 0, 'actual')
  returning id into v_sale;
  insert into test_ids(store_id, paul_id, jacob_id, sale_id)
  values (v_store, v_paul, v_jacob, v_sale);
end $$;

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.sale_id and c.employee_id = t.paul_id),
  1600, 'past in-store sale starts at Paul 20%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.sale_id and c.employee_id = t.jacob_id),
  800, 'past in-store sale starts at Jacob 10%');

update public.portal_payout_rules r
   set rate = 15
  from test_ids t
 where r.store_id = t.store_id and r.employee_id = t.paul_id;
update public.portal_payout_rules r
   set rate = 20
  from test_ids t
 where r.store_id = t.store_id and r.employee_id = t.jacob_id;
update public.sale_payout_tickets p
   set rules = coalesce((
         select jsonb_agg(jsonb_build_object(
                  'employee_id', r.employee_id,
                  'method', r.method,
                  'rate', r.rate
                ) order by r.employee_id)
           from public.portal_payout_rules r
          where r.store_id = p.store_id
       ), '[]'::jsonb)
  from test_ids t
 where p.store_id = t.store_id and not p.online;
select public.payout_calc_ticket(t.store_id, 'sale:' || t.sale_id) from test_ids t;

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.sale_id and c.employee_id = t.paul_id),
  1200, 'retrofit moves past in-store sale to Paul 15%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.sale_id and c.employee_id = t.jacob_id),
  1600, 'retrofit moves past in-store sale to Jacob 20%');

select * from finish();
rollback;
