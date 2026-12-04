-- Online sales pay Paul 30% and Jacob 5%. Past online tickets without a
-- custom override are moved to 30/5 and commissions recalculated.
begin;
select plan(6);
set constraints all immediate;

create temporary table test_ids (
  store_id uuid,
  paul_id uuid,
  jacob_id uuid,
  old_sale_id bigint
) on commit drop;

do $$
declare
  v_store uuid; v_paul uuid := gen_random_uuid(); v_jacob uuid := gen_random_uuid();
  v_old bigint;
begin
  insert into auth.users (id) values (v_paul), (v_jacob);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner'), (v_jacob, v_store, 'Jacob', 'staff');
  perform public.seed_store_settings(v_store, 'Online 30/5');
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'online_channels', '["website"]'),
    (v_store, 'online_payout_pct', '25'),
    (v_store, 'online_jacob_pct', '5'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.store_payout_people (store_id, slot, employee_id) values
    (v_store, 'paul', v_paul), (v_store, 'jacob', v_jacob);
  insert into public.portal_payout_rules (store_id, employee_id, method, rate) values
    (v_store, v_paul, 'percent_profit', 20), (v_store, v_jacob, 'percent_profit', 10);
  insert into public.sku_ledger (sku, issued_at, store_id) values
    ('97201', now(), v_store), ('97202', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at) values
    ('97201', 'A', 'Past online', 10000, 2000, 'sold', v_store, now(), now()),
    ('97202', 'A', 'New online', 10000, 2000, 'sold', v_store, now(), now());
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
    shipping_cents, processing_fee_cents, processing_fee_source) values
    (v_store, '97201', 10000, 0, 'website', 'card', now(), 'OC30-1', null, 1, 0, 0, 'actual')
  returning id into v_old;
  insert into test_ids(store_id, paul_id, jacob_id, old_sale_id)
  values (v_store, v_paul, v_jacob, v_old);
end $$;

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.paul_id),
  2000, 'past online sale starts at Paul 25%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.jacob_id),
  400, 'past online sale starts at Jacob 5%');

-- Simulate the 30/5 retrofit migration against this store.
update public.store_settings s
   set value = '30'::jsonb
  from test_ids t
 where s.store_id = t.store_id and s.key = 'online_payout_pct';
update public.store_settings s
   set value = '5'::jsonb
  from test_ids t
 where s.store_id = t.store_id and s.key = 'online_jacob_pct';
update public.sale_payout_tickets p
   set online_pct = 30, online_jacob_pct = 5
  from test_ids t
 where p.store_id = t.store_id and p.online;
select public.payout_calc_ticket(t.store_id, 'sale:' || t.old_sale_id) from test_ids t;

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.paul_id),
  2400, 'retrofit raises past online sale to Paul 30%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.jacob_id),
  400, 'retrofit keeps Jacob at 5%');

insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
  shipping_cents, processing_fee_cents, processing_fee_source)
select t.store_id, '97202', 10000, 0, 'website', 'card', now(), 'OC30-2', null, 1, 0, 0, 'actual'
  from test_ids t;

select is((select c.amount_cents from public.sale_commissions c
  join public.sales s on s.id = c.sale_id
  join test_ids t on t.paul_id = c.employee_id
  where s.sku = '97202'),
  2400, 'new online sale: Paul 30%');
select is((select c.amount_cents from public.sale_commissions c
  join public.sales s on s.id = c.sale_id
  join test_ids t on t.jacob_id = c.employee_id
  where s.sku = '97202'),
  400, 'new online sale: Jacob 5%');

select * from finish();
rollback;
