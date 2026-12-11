-- Depleted stocked SKUs leave In stock and appear on Sold with sold qty/date.
begin;
select plan(10);

do $$
declare
  v_store uuid;
  v_owner uuid := gen_random_uuid();
  v_sku text := '12488';
begin
  insert into auth.users (id) values (v_owner);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role)
    values (v_owner, v_store, 'Owner', 'owner');
  perform public.seed_store_settings(v_store, 'Stocked sold tabs');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.sku_ledger (sku, issued_at, store_id) values (v_sku, now(), v_store);
  insert into public.units (
    sku, brand, title, ask_cents, acquisition_cost_cents, state, qty_on_hand, is_stocked,
    store_id, received_at, updated_at
  ) values (
    v_sku, 'Bose', 'SoundLink Flex SE', 9900, 4000, 'available', 4, (1=1),
    v_store, now(), now()
  );
  perform set_config('test.owner', v_owner::text, (1=1));
  perform set_config('test.store', v_store::text, (1=1));
  perform set_config('test.sku', v_sku, (1=1));
end $$;

select set_config('request.jwt.claim.role', 'authenticated', (1=1));
select set_config('request.jwt.claim.sub', current_setting('test.owner'), (1=1));

select lives_ok(
  $q$select public.finalize_sale_qty(
    current_setting('test.sku'), 'ebay', 9900, 1, 'ebay', 'ebay:flex-1',
    null, null, null, null, null, 0, null
  )$q$,
  'sell one from the stocked Flex'
);
select lives_ok(
  $q$select public.finalize_sale_qty(
    current_setting('test.sku'), 'ebay', 19800, 2, 'ebay', 'ebay:flex-2',
    null, null, null, null, null, 0, null
  )$q$,
  'sell two more from the stocked Flex'
);
select lives_ok(
  $q$select public.finalize_sale_qty(
    current_setting('test.sku'), 'ebay', 9900, 1, 'ebay', 'ebay:flex-3',
    null, null, null, null, null, 0, null
  )$q$,
  'sell the last Flex (stocked qty 0 becomes sold / out of stock)'
);

select is(
  (select qty_on_hand
     from public.units
    where store_id = current_setting('test.store')::uuid
      and sku = current_setting('test.sku')),
  0,
  'sold-out stocked SKU has zero on hand'
);
select is(
  (select state
     from public.units
    where store_id = current_setting('test.store')::uuid
      and sku = current_setting('test.sku')),
  'sold',
  'sold-out stocked SKU is sold (out of stock); receive can still revive it'
);

select is(
  (select count(*)::int
     from jsonb_array_elements(
       public.receive_inventory_list(current_setting('test.sku'), 'in_stock', (0=1), 'sku', 0, 24, 'all')->'items'
     ) x
    where x->>'sku' = current_setting('test.sku')),
  0,
  'In stock excludes a depleted stocked SKU'
);

select is(
  (select x->>'sku'
     from jsonb_array_elements(
       public.receive_inventory_list(current_setting('test.sku'), 'sold', (0=1), 'date', 0, 24, 'all')->'items'
     ) x
    where x->>'sku' = current_setting('test.sku')
    limit 1),
  '12488',
  'Sold includes the depleted stocked SKU'
);
select is(
  (select (x->>'sold_qty')::int
     from jsonb_array_elements(
       public.receive_inventory_list(current_setting('test.sku'), 'sold', (0=1), 'date', 0, 24, 'all')->'items'
     ) x
    where x->>'sku' = current_setting('test.sku')
    limit 1),
  4,
  'Sold shows the four sold pieces on the stocked SKU'
);
select ok(
  (select (x->>'sold_at') is not null
     from jsonb_array_elements(
       public.receive_inventory_list(current_setting('test.sku'), 'sold', (0=1), 'date', 0, 24, 'all')->'items'
     ) x
    where x->>'sku' = current_setting('test.sku')
    limit 1),
  'Sold includes a sold_at date for the depleted stocked SKU'
);

select is(
  (public.receive_inventory_list(current_setting('test.sku'), 'sold', (0=1), 'date', 0, 24, 'all')
    ->'totals'->>'piece_count')::int,
  4,
  'Sold piece count uses the sales qty for depleted stocked SKUs'
);

select * from finish();
rollback;
