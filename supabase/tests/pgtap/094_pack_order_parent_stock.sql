-- A pack sale pulls singles off the parent SKU. Pack counts follow that pile.
begin;
select plan(10);

do $$
declare
  v_store uuid;
  v_owner uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_owner);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role)
    values (v_owner, v_store, 'Owner', 'owner');
  perform public.seed_store_settings(v_store, 'Pack parent stock');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.sku_ledger (sku, issued_at, store_id)
    select x, now(), v_store from unnest(array['97001','97002','97003']) x;
  insert into public.units (
    sku, brand, title, ask_cents, acquisition_cost_cents, state, qty_on_hand, is_stocked,
    store_id, received_at, updated_at, listing_specs
  ) values
    ('97001', 'Acme', 'Parent wipes', 500, 100, 'available', 12, true, v_store, now(), now(), '{}'::jsonb),
    ('97002', 'Acme', 'Pack of 3', 1500, 300, 'available', 4, true, v_store, now(), now(), '{"parent_sku":"97001","pack_of":3}'::jsonb),
    ('97003', 'Acme', 'Pack of 6', 2800, 600, 'available', 2, true, v_store, now(), now(), '{"parent_sku":"97001","pack_of":6}'::jsonb);
  perform set_config('test.owner', v_owner::text, true);
  perform set_config('test.store', v_store::text, true);
end $$;

select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', current_setting('test.owner'), true);

select is((select sku from public.units where store_id = current_setting('test.store')::uuid and listing_specs->>'pack_of' = '3'), '97001-3', 'pack of 3 is renamed to parent-pack');
select is(public.resolve_floor_sku('97002'), '97001-3', 'old pack SKU still resolves');
select is(public.channel_available_qty(current_setting('test.store')::uuid, '97001-3'), 4, 'pack of 3 available count is parent divided by 3');
select is(public.channel_available_qty(current_setting('test.store')::uuid, '97001-6'), 2, 'pack of 6 available count is parent divided by 6');

select lives_ok(
  $q$select public.finalize_sale_qty(
    '97002', 'ebay', 1500, 1, 'ebay', 'ebay:pack-1',
    null, null, null, null, null, 0, null
  )$q$,
  'selling one pack of 3 succeeds from the old pack SKU'
);

select is((select qty_on_hand from public.units where sku = '97001' and store_id = current_setting('test.store')::uuid), 9, 'pack sale takes 3 off the parent');
select is((select qty_on_hand from public.units where sku = '97001-3' and store_id = current_setting('test.store')::uuid), 3, 'pack of 3 count follows the parent');
select is((select qty_on_hand from public.units where sku = '97001-6' and store_id = current_setting('test.store')::uuid), 1, 'pack of 6 count follows the same parent pile');
select is((select sku from public.sales where store_id = current_setting('test.store')::uuid order by id desc limit 1), '97001-3', 'sale stays on the pack SKU');
select is((select qty from public.sales where store_id = current_setting('test.store')::uuid order by id desc limit 1), 1, 'sale qty stays the pack count');

select * from finish();
rollback;
