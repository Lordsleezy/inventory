-- Staff must still see a weight-verified eBay peer while a linked line needs weight.
begin;
select plan(4);
set constraints all immediate;

do $$
declare
  v_store uuid; v_paul uuid := gen_random_uuid(); v_jacob uuid := gen_random_uuid();
  v_a uuid; v_b uuid;
begin
  insert into auth.users (id) values (v_paul), (v_jacob);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner'),
    (v_jacob, v_store, 'Jacob', 'staff');
  perform public.seed_store_settings(v_store, 'Bundle Staff Weight');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.sku_ledger (sku, issued_at, store_id) values ('98001', now(), v_store), ('98002', now(), v_store);
  insert into public.units (
    sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at,
    product_weight_lb, package_weight_lb, dims_source
  ) values
    ('98001', 'Test', 'headphones', 10000, 4000, 'available', v_store, now(), now(), 1.9, 1.9, 'estimated'),
    ('98002', 'Test', 'comics', 2000, 500, 'available', v_store, now(), now(), 0.5, 0.5, 'estimated');

  -- In Store stock keeps this fixture visible if a later location rule hides bay orders.
  insert into public.store_bays (store_id, bay_no, row_bins, name)
    values (v_store, 90, array[0], 'In Store');
  insert into public.store_locations (store_id, code, bay_no, row_no, bin_no)
    values (v_store, '90-1', 90, 1, null);
  insert into public.unit_location_stock (store_id, sku, location_code, quantity)
    select v_store, sku, '90-1', 1 from unnest(array['98001', '98002']) as sku;

  insert into public.web_orders (
    id, store_id, sku, status, fulfillment, channel, buyer_name,
    ship_line1, ship_city, ship_region, ship_postal, ship_country,
    item_cents, shipping_cents, tax_cents, total_cents, paid_at, created_at, updated_at,
    order_no, payment_env, marketplace_title
  ) values
    (gen_random_uuid(), v_store, '98001', 'paid', 'ship', 'ebay', 'Remus Test',
     '1 Main', 'Town', 'CA', '90001', 'US', 10000, 0, 0, 10000, now(), now(), now(),
     'E-HPHONES', 'live', 'headphones'),
    (gen_random_uuid(), v_store, '98002', 'paid', 'ship', 'ebay', 'Remus Test',
     '1 Main', 'Town', 'CA', '90001', 'US', 2000, 0, 0, 2000, now(), now(), now(),
     'E-COMICS', 'live', 'comics');

  select id into v_a from public.web_orders where store_id = v_store and sku = '98001';
  select id into v_b from public.web_orders where store_id = v_store and sku = '98002';
  -- Same buyer and address already auto-bundles these two open orders.
  insert into public.bundle_links (store_id, order_id, peer_id) values
    (v_store, v_a, v_b), (v_store, v_b, v_a)
  on conflict do nothing;

  -- Headphones already verified (Needs label); comics still need weight.
  update public.web_orders set
    weight_verified_at = now(),
    weight_verified_lb = 4.55,
    weight_verified_by_name = 'Jacob'
  where id = v_a;

  perform set_config('test.paul', v_paul::text, (1=1));
  perform set_config('test.jacob', v_jacob::text, (1=1));
  perform set_config('test.a', v_a::text, (1=1));
  perform set_config('test.b', v_b::text, (1=1));
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), (1=1));
select set_config('request.jwt.claim.role', 'authenticated', (1=1));

select ok(
  exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'sku' = '98002'
  ),
  'clerk sees comics while they need weight'
);

select ok(
  exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'sku' = '98001'
  ),
  'clerk still sees verified headphones because they are bundled with comics that need weight'
);

select lives_ok(
  $q$select public.portal_verify_order_weight(current_setting('test.b')::uuid, 5.05, (1=0))$q$,
  'verifying comics applies box weight across the open bundle'
);

select is(
  (select weight_verified_lb::text from public.web_orders where sku = '98001'),
  '5.05',
  'headphones pick up the shared box weight'
);

select * from finish();
rollback;
