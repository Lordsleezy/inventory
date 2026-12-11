-- New in-store sales: Paul 20% / Jacob 20% / Brooke 10%.
-- Past in-store tickets keep whatever rates they were frozen with.
begin;
select plan(6);
set constraints all immediate;

create temporary table test_ids (
  store_id uuid,
  paul_id uuid,
  jacob_id uuid,
  brooke_id uuid,
  old_sale_id bigint,
  new_sale_id bigint
) on commit drop;

do $$
declare
  v_store uuid;
  v_paul uuid := gen_random_uuid();
  v_jacob uuid := gen_random_uuid();
  v_brooke uuid := gen_random_uuid();
  v_old bigint;
begin
  insert into auth.users (id) values (v_paul), (v_jacob), (v_brooke);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner'),
    (v_jacob, v_store, 'Jacob', 'staff'),
    (v_brooke, v_store, 'Brooke', 'staff');
  perform public.seed_store_settings(v_store, 'In-store 20/20/10');
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'online_channels', '["website"]'),
    (v_store, 'online_payout_pct', '30'),
    (v_store, 'online_jacob_pct', '10'),
    (v_store, 'online_brooke_pct', '10'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.store_payout_people (store_id, slot, employee_id) values
    (v_store, 'paul', v_paul),
    (v_store, 'jacob', v_jacob),
    (v_store, 'brooke', v_brooke);
  insert into public.portal_payout_rules (store_id, employee_id, method, rate) values
    (v_store, v_paul, 'percent_profit', 10),
    (v_store, v_jacob, 'percent_profit', 20),
    (v_store, v_brooke, 'percent_profit', 0);
  insert into public.sku_ledger (sku, issued_at, store_id) values
    ('98001', now(), v_store), ('98002', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at) values
    ('98001', 'A', 'Past in-store', 10000, 2000, 'sold', v_store, now(), now()),
    ('98002', 'A', 'New in-store', 10000, 2000, 'sold', v_store, now(), now());
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
    shipping_cents, processing_fee_cents, processing_fee_source) values
    (v_store, '98001', 10000, 0, 'floor', 'cash', now(), 'IS202010-1', v_paul, 1, 0, 0, 'actual')
  returning id into v_old;
  insert into test_ids(store_id, paul_id, jacob_id, brooke_id, old_sale_id)
  values (v_store, v_paul, v_jacob, v_brooke, v_old);
end $$;

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.paul_id),
  800, 'past in-store sale starts at Paul 10%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.jacob_id),
  1600, 'past in-store sale starts at Jacob 20%');
select is((select coalesce(sum(amount_cents), 0)::int from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.brooke_id),
  0, 'past in-store sale has no Brooke cut');

-- Flip rules for new freezes without touching the frozen past ticket.
update public.portal_payout_rules r
   set rate = 20
  from test_ids t
 where r.store_id = t.store_id and r.employee_id = t.paul_id;
update public.portal_payout_rules r
   set rate = 20
  from test_ids t
 where r.store_id = t.store_id and r.employee_id = t.jacob_id;
update public.portal_payout_rules r
   set rate = 10
  from test_ids t
 where r.store_id = t.store_id and r.employee_id = t.brooke_id;

do $$
declare
  v_new bigint;
begin
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
    shipping_cents, processing_fee_cents, processing_fee_source)
  select t.store_id, '98002', 10000, 0, 'floor', 'cash', now(), 'IS202010-2', t.paul_id, 1, 0, 0, 'actual'
    from test_ids t
  returning id into v_new;
  update test_ids set new_sale_id = v_new;
end $$;

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.new_sale_id and c.employee_id = t.paul_id),
  1600, 'new in-store sale freezes Paul 20%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.new_sale_id and c.employee_id = t.jacob_id),
  1600, 'new in-store sale freezes Jacob 20%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.new_sale_id and c.employee_id = t.brooke_id),
  800, 'new in-store sale freezes Brooke 10%');

select * from finish();
rollback;
