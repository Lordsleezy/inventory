-- Traci sees bay and bin orders. Jacob and Brooke see every open order
-- on Weigh, Pack, and Ship. Owners still see both. An order with no
-- location stays off Traci's list. Needs label stays admin-only.
begin;
select plan(23);

do $$
declare
  v_store uuid;
  v_owner uuid := gen_random_uuid();
  v_traci uuid := gen_random_uuid();
  v_jacob uuid := gen_random_uuid();
  v_brooke uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_owner), (v_traci), (v_jacob), (v_brooke), (v_other);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_owner, v_store, 'Owner', 'owner'),
    (v_traci, v_store, 'Traci', 'staff'),
    (v_jacob, v_store, 'Jacob', 'staff'),
    (v_brooke, v_store, 'Brooke', 'staff'),
    (v_other, v_store, 'Pat', 'staff');
  perform public.seed_store_settings(v_store, 'Clerk order locations');
  insert into public.store_bays (store_id, bay_no, row_bins, name) values
    (v_store, 91, array[1], 'Bay 1'),
    (v_store, 92, array[0], 'In Store');
  insert into public.store_locations (store_id, code, bay_no, row_no, bin_no) values
    (v_store, '91-1-1', 91, 1, 1),
    (v_store, '92-1', 92, 1, null);
  insert into public.sku_ledger (sku, issued_at, store_id) values
    ('98101', now(), v_store),
    ('98102', now(), v_store),
    ('98103', now(), v_store),
    ('98104', now(), v_store),
    ('98105', now(), v_store),
    ('98106', now(), v_store),
    ('98107', now(), v_store),
    ('98108', now(), v_store),
    ('98109', now(), v_store);
  insert into public.units (
    sku, brand, title, ask_cents, acquisition_cost_cents, state, qty_on_hand, store_id, received_at, updated_at
  ) values
    ('98101', 'Bay', 'Bay bin item', 2000, 500, 'available', 1, v_store, now(), now()),
    ('98102', 'Store', 'In store item', 2000, 500, 'available', 1, v_store, now(), now()),
    ('98103', 'Both', 'Split stock item', 2000, 500, 'available', 2, v_store, now(), now()),
    ('98104', 'None', 'No location item', 2000, 500, 'available', 1, v_store, now(), now()),
    ('98105', 'Bay', 'Bay weigh item', 2000, 500, 'available', 1, v_store, now(), now()),
    ('98106', 'Store', 'Store weigh item', 2000, 500, 'available', 1, v_store, now(), now()),
    ('98107', 'Bay', 'Bay pack item', 2000, 500, 'available', 1, v_store, now(), now()),
    ('98108', 'Store', 'Store pack item', 2000, 500, 'available', 1, v_store, now(), now()),
    ('98109', 'Bay', 'Bay label item', 2000, 500, 'available', 1, v_store, now(), now());
  insert into public.unit_location_stock (store_id, sku, location_code, quantity) values
    (v_store, '98101', '91-1-1', 1),
    (v_store, '98102', '92-1', 1),
    (v_store, '98103', '91-1-1', 1),
    (v_store, '98103', '92-1', 1),
    (v_store, '98105', '91-1-1', 1),
    (v_store, '98106', '92-1', 1),
    (v_store, '98107', '91-1-1', 1),
    (v_store, '98108', '92-1', 1),
    (v_store, '98109', '91-1-1', 1);
  insert into public.web_orders (
    store_id, sku, channel, order_no, status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents, label_cost_cents, marketplace_fee_cents,
    marketplace_title, packaged_at, tracking_number, payment_env
  ) values
    (v_store, '98101', 'ebay', 'LOC-BAY', 'paid', 'ship', 2000, 0, 0, 2000, 400, 200,
      'Bay bin item', now(), '9400111899223344556601', 'production'),
    (v_store, '98102', 'ebay', 'LOC-STORE', 'paid', 'ship', 2000, 0, 0, 2000, 400, 200,
      'In store item', now(), '9400111899223344556602', 'production'),
    (v_store, '98103', 'ebay', 'LOC-BOTH', 'paid', 'ship', 2000, 0, 0, 2000, 400, 200,
      'Split stock item', now(), '9400111899223344556603', 'production'),
    (v_store, '98104', 'ebay', 'LOC-NONE', 'paid', 'ship', 2000, 0, 0, 2000, 400, 200,
      'No location item', now(), '9400111899223344556604', 'production');
  insert into public.web_orders (
    store_id, sku, channel, order_no, status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents, label_cost_cents, marketplace_fee_cents,
    marketplace_title, payment_env, weight_verified_at, label_storage_path, label_origin
  ) values
    (v_store, '98105', 'ebay', 'WEIGH-BAY', 'paid', 'ship', 2000, 0, 0, 2000, 0, 200,
      'Bay weigh item', 'production', null, null, null),
    (v_store, '98106', 'ebay', 'WEIGH-STORE', 'paid', 'ship', 2000, 0, 0, 2000, 0, 200,
      'Store weigh item', 'production', null, null, null),
    (v_store, '98107', 'ebay', 'PACK-BAY', 'paid', 'ship', 2000, 0, 0, 2000, 400, 200,
      'Bay pack item', 'production', now(), 'labels/pack-bay.pdf', 'upload'),
    (v_store, '98108', 'ebay', 'PACK-STORE', 'paid', 'ship', 2000, 0, 0, 2000, 400, 200,
      'Store pack item', 'production', now(), 'labels/pack-store.pdf', 'upload'),
    (v_store, '98109', 'ebay', 'LABEL-BAY', 'paid', 'ship', 2000, 0, 0, 2000, 0, 200,
      'Bay label item', 'production', now(), null, null);
  perform set_config('test.owner', v_owner::text, true);
  perform set_config('test.traci', v_traci::text, true);
  perform set_config('test.jacob', v_jacob::text, true);
  perform set_config('test.brooke', v_brooke::text, true);
  perform set_config('test.other', v_other::text, true);
end $$;

select set_config('request.jwt.claim.role', 'authenticated', true);

select set_config('request.jwt.claim.sub', current_setting('test.traci'), true);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'LOC-%'),
  'LOC-BAY,LOC-BOTH',
  'Traci sees bay orders, including a SKU that also has In Store stock'
);
select is(
  (public.portal_scan_out_lookup('98102')->>'error'),
  'not_found',
  'Traci cannot scan an In Store order'
);

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'LOC-%'),
  'LOC-BAY,LOC-BOTH,LOC-NONE,LOC-STORE',
  'Jacob sees every open order'
);
select is(
  (public.portal_scan_out_lookup('98101')->>'error'),
  null,
  'Jacob can scan a bay order'
);

select set_config('request.jwt.claim.sub', current_setting('test.brooke'), true);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'LOC-%'),
  'LOC-BAY,LOC-BOTH,LOC-NONE,LOC-STORE',
  'Brooke sees every open order'
);

select set_config('request.jwt.claim.sub', current_setting('test.other'), true);
select is(
  (select count(*) from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'LOC-%')::int,
  4,
  'another clerk still sees every open order'
);

select set_config('request.jwt.claim.sub', current_setting('test.owner'), true);
select is(
  (select count(*) from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'LOC-%')::int,
  4,
  'owner still sees every open order'
);

-- Last warehouse unit sold: remaining stock is In Store, saved pick is the bin.
delete from public.unit_location_stock where sku = '98103' and location_code = '91-1-1';
insert into public.unit_pick_locations (store_id, sku, location_code)
select store_id, '98103', '91-1-1' from public.web_orders where order_no = 'LOC-BOTH';

select set_config('request.jwt.claim.sub', current_setting('test.traci'), true);
select ok(
  exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = 'LOC-BOTH'
  ),
  'Traci still sees the order whose sold unit came from a bin'
);
select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select ok(
  exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = 'LOC-BOTH'
  ),
  'Jacob still sees an order that picks from a bin'
);

select set_config('request.jwt.claim.sub', current_setting('test.traci'), true);
select is(
  (select count(*) from jsonb_array_elements(public.portal_scan_out_packaged_open()) o
    where o->>'order_no' like 'LOC-%')::int,
  2,
  'Traci scan-out list is the bay orders'
);
select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_scan_out_packaged_open()) o
    where o->>'order_no' like 'LOC-%'),
  'LOC-BAY,LOC-BOTH,LOC-NONE,LOC-STORE',
  'Jacob scan-out list is every packaged order'
);

select set_config('request.jwt.claim.sub', current_setting('test.brooke'), true);
select is(
  (public.portal_scan_out_lookup('98101')->>'error'),
  null,
  'Brooke can scan a bay order'
);
select is(
  (select shipped_at is null from public.web_orders where order_no = 'LOC-BAY')::text,
  'true',
  'looking up a bay order does not ship it'
);

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select is(
  (public.portal_scan_out_lookup('98104')->>'error'),
  null,
  'Jacob can scan an order with no location'
);
select set_config('request.jwt.claim.sub', current_setting('test.traci'), true);
select is(
  (public.portal_scan_out_lookup('98104')->>'error'),
  'not_found',
  'Traci cannot scan an order with no location'
);

select set_config('request.jwt.claim.sub', current_setting('test.brooke'), true);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'WEIGH-%'),
  'WEIGH-BAY,WEIGH-STORE',
  'Brooke sees bay and In Store orders on Weigh'
);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'PACK-%'),
  'PACK-BAY,PACK-STORE',
  'Brooke sees bay and In Store orders on Pack'
);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'LOC-%'),
  'LOC-BAY,LOC-BOTH,LOC-NONE,LOC-STORE',
  'Brooke sees bay and In Store orders on Ship'
);
select ok(
  not exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = 'LABEL-BAY'
  ),
  'Brooke still does not see a bay order that is waiting on a label'
);

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'WEIGH-%'),
  'WEIGH-BAY,WEIGH-STORE',
  'Jacob sees bay and In Store orders on Weigh'
);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'PACK-%'),
  'PACK-BAY,PACK-STORE',
  'Jacob sees bay and In Store orders on Pack'
);

select set_config('request.jwt.claim.sub', current_setting('test.traci'), true);
select is(
  (select string_agg(o->>'order_no', ',' order by o->>'order_no')
     from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' like 'WEIGH-%' or o->>'order_no' like 'PACK-%'),
  'PACK-BAY,WEIGH-BAY',
  'Traci sees bay orders on Weigh and Pack, not In Store'
);
select ok(
  not exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = 'LABEL-BAY'
  ),
  'Traci still does not see a bay order that is waiting on a label'
);

select finish();
rollback;
