-- A matched order shows the Floor unit title, even when the marketplace title is a different item.
begin;
select plan(3);

do $$
declare
  v_store uuid;
  v_owner uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_owner);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_owner, v_store, 'Paul', 'owner');
  perform public.seed_store_settings(v_store, 'Floor title');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.sku_ledger (store_id, sku, issued_at, label, fate)
    values (v_store, '98326', now(), 'test', 'sold');
  insert into public.units (store_id, sku, brand, model, title, ask_cents, state, qty_on_hand, received_at, updated_at)
    values (v_store, '98326', 'Bella', 'Griddle 12x24', 'Bella Griddle 12x24', 3350, 'sold', 0, now(), now());
  insert into public.web_orders (
    store_id, sku, channel, order_no, status, fulfillment,
    buyer_name, item_cents, shipping_cents, tax_cents, total_cents,
    paid_at, payment_env, match_status, marketplace_title
  ) values (
    v_store, '98326', 'ebay', '03-15607-34842', 'paid', 'ship',
    'Dacia Martin', 3350, 0, 0, 3350,
    now(), 'live', 'matched', 'Cuisinart Single Cup Hot & Cold Brew Coffee Maker'
  );
  insert into public.web_orders (
    store_id, sku, channel, order_no, status, fulfillment,
    buyer_name, item_cents, shipping_cents, tax_cents, total_cents,
    paid_at, payment_env, match_status, marketplace_title
  ) values (
    v_store, 'UNMATCHED', 'ebay', '03-15607-99999', 'paid', 'ship',
    'Dacia Martin', 1200, 0, 0, 1200,
    now(), 'live', 'unmatched', 'Marketplace only title'
  );
  perform set_config('test.owner', v_owner::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.owner'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (
    select o->>'title'
    from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = '03-15607-34842'
  ),
  'Bella Griddle 12x24',
  'matched order card uses the Floor unit title'
);

select is(
  (
    select o->>'marketplace_title'
    from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = '03-15607-34842'
  ),
  'Cuisinart Single Cup Hot & Cold Brew Coffee Maker',
  'marketplace title stays the listing text'
);

select is(
  (
    select o->>'title'
    from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = '03-15607-99999'
  ),
  'Marketplace only title',
  'unmatched order keeps the marketplace title'
);

select * from finish();
rollback;
