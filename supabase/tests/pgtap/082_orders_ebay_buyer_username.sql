-- Orders list returns the eBay buyer username without replacing the ship-to name.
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
  perform public.seed_store_settings(v_store, 'Buyer username');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.web_orders (
    store_id, sku, channel, order_no, status, fulfillment,
    buyer_name, item_cents, shipping_cents, tax_cents, total_cents,
    paid_at, payment_env, marketplace_title
  ) values (
    v_store, '98282', 'ebay', '07-15594-17934', 'paid', 'ship',
    'Ryan Huguenin', 2199, 0, 0, 2199,
    now(), 'live', 'Oral-B brush heads'
  );
  insert into public.channel_orders (
    store_id, provider, order_id, sku, buyer_username
  ) values (
    v_store, 'ebay', '07-15594-17934', '98282', 'voltage_electronics'
  );
  perform set_config('test.owner', v_owner::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.owner'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select is(
  (
    select o->>'buyer_username'
    from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = '07-15594-17934'
  ),
  'voltage_electronics',
  'orders list includes the eBay buyer username'
);

select is(
  (
    select o->>'buyer_name'
    from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = '07-15594-17934'
  ),
  'Ryan Huguenin',
  'orders list still includes the ship-to name'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'order_no' = '07-15594-17934'
  ),
  1,
  'joining the eBay username does not duplicate the order'
);

select * from finish();
rollback;
