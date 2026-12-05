-- Pack photos are optional and stay on the order.
begin;
select plan(3);

select has_function('public', 'portal_add_order_photo', array['uuid', 'text']);

do $$
declare
  v_store uuid; v_staff uuid := gen_random_uuid(); v_order uuid;
begin
  insert into auth.users (id) values (v_staff);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_staff, v_store, 'Brooke', 'staff');
  perform public.seed_store_settings(v_store, 'Order photos');
  insert into public.web_orders (
    store_id, sku, channel, order_no, status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents, paid_at, payment_env
  ) values (
    v_store, '97301', 'ebay', 'PHOTO-1', 'paid', 'ship',
    1000, 0, 0, 1000, now(), 'live'
  ) returning id into v_order;
  perform set_config('test.staff', v_staff::text, true);
  perform set_config('test.store', v_store::text, true);
  perform set_config('test.order', v_order::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.staff'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select ok(
  (public.portal_add_order_photo(
    current_setting('test.order')::uuid,
    current_setting('test.store') || '/97301/order-photos/box.jpg'
  ) ->> 'path') like '%/order-photos/box.jpg',
  'a pack photo can be saved on the order'
);

select is(
  (select count(*)::int from public.portal_list_order_photos(current_setting('test.order')::uuid)),
  1,
  'the photo is listed on that order'
);

select finish();
rollback;
