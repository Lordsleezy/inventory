-- New online sales: Paul 30% / Jacob 10% / Brooke 10%.
-- Past online tickets keep whatever rates they were frozen with.
-- A full refund claws each person's earned commission (not % of refund total).
begin;
select plan(8);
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
  v_new bigint;
begin
  insert into auth.users (id) values (v_paul), (v_jacob), (v_brooke);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner'),
    (v_jacob, v_store, 'Jacob', 'staff'),
    (v_brooke, v_store, 'Brooke', 'staff');
  perform public.seed_store_settings(v_store, 'Online 30/10/10');
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'online_channels', '["website"]'),
    (v_store, 'online_payout_pct', '25'),
    (v_store, 'online_jacob_pct', '5'),
    (v_store, 'online_brooke_pct', '0'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.store_payout_people (store_id, slot, employee_id) values
    (v_store, 'paul', v_paul),
    (v_store, 'jacob', v_jacob),
    (v_store, 'brooke', v_brooke);
  insert into public.portal_payout_rules (store_id, employee_id, method, rate) values
    (v_store, v_paul, 'percent_profit', 20),
    (v_store, v_jacob, 'percent_profit', 10),
    (v_store, v_brooke, 'percent_profit', 0);
  insert into public.sku_ledger (sku, issued_at, store_id) values
    ('97301', now(), v_store), ('97302', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at) values
    ('97301', 'A', 'Past online', 10000, 2000, 'sold', v_store, now(), now()),
    ('97302', 'A', 'New online', 10000, 2000, 'sold', v_store, now(), now());
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
    shipping_cents, processing_fee_cents, processing_fee_source) values
    (v_store, '97301', 10000, 0, 'website', 'card', now(), 'OC301010-1', null, 1, 0, 0, 'actual')
  returning id into v_old;
  insert into test_ids(store_id, paul_id, jacob_id, brooke_id, old_sale_id)
  values (v_store, v_paul, v_jacob, v_brooke, v_old);
end $$;

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.paul_id),
  2000, 'past online sale starts at Paul 25%');
select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.jacob_id),
  400, 'past online sale starts at Jacob 5%');
select is((select coalesce(sum(amount_cents), 0)::int from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.brooke_id),
  0, 'past online sale has no Brooke cut');

-- Flip store settings to the new rule without touching the frozen past ticket.
update public.store_settings s
   set value = '30'::jsonb
  from test_ids t
 where s.store_id = t.store_id and s.key = 'online_payout_pct';
update public.store_settings s
   set value = '10'::jsonb
  from test_ids t
 where s.store_id = t.store_id and s.key = 'online_jacob_pct';
update public.store_settings s
   set value = '10'::jsonb
  from test_ids t
 where s.store_id = t.store_id and s.key = 'online_brooke_pct';

do $$
declare
  v_new bigint;
begin
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
    shipping_cents, processing_fee_cents, processing_fee_source)
  select t.store_id, '97302', 10000, 0, 'website', 'card', now(), 'OC301010-2', null, 1, 0, 0, 'actual'
    from test_ids t
  returning id into v_new;
  update test_ids set new_sale_id = v_new;
end $$;

select is((select c.amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.new_sale_id and c.employee_id = t.paul_id),
  2400, 'new online sale: Paul 30%');
select is((select c.amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.new_sale_id and c.employee_id = t.jacob_id),
  800, 'new online sale: Jacob 10%');
select is((select c.amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.new_sale_id and c.employee_id = t.brooke_id),
  800, 'new online sale: Brooke 10%');

select is((select amount_cents from public.sale_commissions c, test_ids t
  where c.sale_id = t.old_sale_id and c.employee_id = t.paul_id),
  2000, 'past online sale stays Paul 25% after settings change');

-- Full refund claws each person's earned commission (Paul $24 / Jacob $8 / Brooke $8).
insert into public.returns (store_id, sku, sale_id, channel, reason, status, refund_cents, refunded_at, created_at)
select t.store_id, '97302', t.new_sale_id, 'website', 'other', 'refunded_no_return', 10000, now(), now()
  from test_ids t;
update public.sales s
   set buyer_keep_refund_cents = 10000
  from test_ids t
 where s.id = t.new_sale_id;
select public.return_post_commission_undo(r.id)
  from public.returns r
  join test_ids t on t.new_sale_id = r.sale_id;

select is((
  select jsonb_object_agg(a.employee_id::text, a.amount_cents)
    from public.portal_payout_adjustments a
    join test_ids t on t.new_sale_id = a.sale_id
   where a.reason like 'Refund SKU % · undoes the commission%'
), (
  select jsonb_build_object(
    t.paul_id::text, -2400,
    t.jacob_id::text, -800,
    t.brooke_id::text, -800
  ) from test_ids t
), 'return undo claws earned commission, not % of refund total');

select * from finish();
rollback;
