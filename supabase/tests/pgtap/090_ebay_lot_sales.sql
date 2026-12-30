-- An eBay lot with a combined SKU records every item as one ticket.
begin;
select no_plan();

do $$
declare s uuid; owner_id uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (owner_id);
  insert into public.stores default values returning id into s;
  insert into public.staff (user_id, store_id, display_name, role) values (owner_id, s, 'Owner', 'owner');
  insert into public.portal_admins (user_id, store_id) values (owner_id, s);
  perform public.seed_store_settings(s, 'eBay lot test');
  perform public.pgtap_sync_owner_portal_admins(s);
  insert into public.store_settings (store_id, key, value)
  values (s, 'ebay_payout_label_gate_at', to_jsonb((now() - interval '10 days')::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.sku_ledger (sku, store_id, issued_at)
  select x, s, now() from unnest(array['94101','94102','94103','94104']) x;
  insert into public.units (sku, store_id, title, state, qty_on_hand, ask_cents, acquisition_cost_cents, received_at, updated_at) values
    ('94101', s, 'Accent rug', 'available', 1, 3000, 500, now(), now()),
    ('94102', s, 'Runner rug', 'available', 1, 2000, 500, now(), now()),
    ('94103', s, 'Spare rug', 'available', 1, 2000, 500, now(), now()),
    ('94104', s, 'Gone rug', 'sold', 1, 2000, 500, now(), now());
  insert into public.listings (store_id, sku, channel, status, listing_id) values (s, '94102', 'ebay', 'listed', 'lot-peer');
  insert into public.channel_orders (store_id, provider, order_id, sku, item_cents, fee_cents)
  values (s, 'ebay', 'LOT-1', '94101-94102', 4001, 520);
  insert into public.web_orders (store_id, sku, channel, order_no, payment_id, status, match_status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents, marketplace_fee_cents, paid_at,
    buyer_name, ship_line1, ship_city, ship_region, ship_postal) values
    (s, '94101-94102', 'ebay', 'LOT-1', 'ebay:LOT-1', 'paid', 'unmatched', 'ship', 4001, 0, 0, 4001, 520,
     now() - interval '3 hours', 'Pat Buyer', '1 Main St', 'Reno', 'NV', '89501'),
    (s, '94103-94104', 'ebay', 'LOT-2', 'ebay:LOT-2', 'paid', 'unmatched', 'ship', 3000, 0, 0, 3000, 390,
     now() - interval '2 hours', 'Sam Buyer', '2 Main St', 'Reno', 'NV', '89501'),
    (s, '94103-94999', 'ebay', 'LOT-3', 'ebay:LOT-3', 'canceled', 'unmatched', 'ship', 3000, 0, 0, 3000, 390,
     now() - interval '2 hours', 'Lee Buyer', '3 Main St', 'Reno', 'NV', '89501');
  perform set_config('lot_test.store', s::text, (1=1));
  perform set_config('lot_test.owner', owner_id::text, (1=1));
end $$;

select set_config('request.jwt.claim.role', 'service_role', (1=1));
select set_config('request.jwt.claim.sub', '', (1=1));

select is(public.floor_record_ebay_lot_sale(current_setting('lot_test.store')::uuid, 'LOT-1')->>'recorded', 'true', 'lot is recorded');
select is((select count(*)::int from public.sales where store_id = current_setting('lot_test.store')::uuid), 2, 'one sale per item');
select is((select count(distinct ticket_id)::int from public.sales where store_id = current_setting('lot_test.store')::uuid and ticket_id is not null), 1, 'items share one ticket');
select is((select sum(price_cents)::int from public.sales where store_id = current_setting('lot_test.store')::uuid), 4001, 'shares add up to the lot price');
select is((select price_cents from public.sales where sku = '94101'), 2401, 'price splits by asking price');
select is((select count(*)::int from public.units where sku in ('94101','94102') and state = 'sold'), 2, 'both items leave stock');
select ok((select bool_and(sold_at < now() - interval '2 hours') from public.sales where store_id = current_setting('lot_test.store')::uuid), 'sale keeps the order time');
select is((select count(*)::int from public.web_orders where order_no = 'LOT-1' and match_status = 'matched' and sale_id is not null), 2, 'each item has an order row');
select is((select sum(channel_fee_cents)::int from public.sale_ledger where store_id = current_setting('lot_test.store')::uuid), 520, 'eBay fee counted once');
select ok(exists (select 1 from public.delist_tasks where sku = '94102' and channel = 'ebay' and completed_at is null), 'single-item eBay listing is queued to end');
select is(public.floor_record_ebay_lot_sale(current_setting('lot_test.store')::uuid, 'LOT-1')->>'reason', 'not_an_open_lot', 'retry does nothing');
select is(public.floor_record_ebay_lot_sale(current_setting('lot_test.store')::uuid, 'LOT-2')->>'reason', 'item_unavailable', 'lot with a sold item stays unmatched');
select is((select state from public.units where sku = '94103'), 'available', 'nothing is sold from a blocked lot');

select ok(not public.ebay_shipping_label_ready((select id from public.sales where sku = '94102')), 'payout waits for a label');
select public.channel_order_update(current_setting('lot_test.store')::uuid, 'ebay', 'LOT-1', p_fee_cents => 600, p_fee_source => 'actual', p_ship_label_cents => 1500, p_ship_label_source => 'ebay');
select is((select sum(ship_cost_cents)::int from public.sale_ledger where store_id = current_setting('lot_test.store')::uuid), 1500, 'label counted once');
select ok(public.ebay_shipping_label_ready((select id from public.sales where sku = '94102')), 'one label releases the whole lot');

select set_config('request.jwt.claim.role', 'authenticated', (1=1));
select set_config('request.jwt.claim.sub', current_setting('lot_test.owner'), (1=1));
select is(jsonb_array_length(public.portal_unmatched_orders(now() - interval '1 day', now() + interval '1 day')), 1, 'only the open unmatched order remains');
select is(public.portal_unmatched_orders(now() - interval '1 day', now() + interval '1 day')->0->>'fee_cents', '390', 'unmatched order carries its fee');
select throws_ok($q$select public.floor_record_ebay_lot_sale(current_setting('lot_test.store')::uuid, 'LOT-2')$q$, '42501', 'service_role_required', 'only the sync records lots');

select set_config('request.jwt.claim.role', 'service_role', (1=1));
select set_config('request.jwt.claim.sub', '', (1=1));
select lives_ok($q$select public.floor_reconcile_ebay_reversal(current_setting('lot_test.store')::uuid, 'LOT-1', '{"orderId":"LOT-1","cancelStatus":{"cancelState":"CANCELED"},"orderFulfillmentStatus":"NOT_STARTED"}')$q$, 'lot can be canceled');
select is((select count(*)::int from public.units where sku in ('94101','94102') and state = 'available'), 2, 'cancel returns both items');

select * from finish();
rollback;
