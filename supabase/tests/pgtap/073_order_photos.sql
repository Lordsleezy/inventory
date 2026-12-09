-- Pack photos / working videos stay on the order; packaged needs initials.
begin;
select plan(7);

select has_function('public', 'portal_add_order_photo', array['uuid', 'text']);
select has_column('public', 'web_orders', 'packaged_initials');
select has_column('public', 'order_photos', 'kind');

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
    item_cents, shipping_cents, tax_cents, total_cents, paid_at, payment_env,
    label_storage_path, label_origin, weight_verified_at, weight_verified_lb
  ) values (
    v_store, '97301', 'ebay', 'PHOTO-1', 'paid', 'ship',
    1000, 0, 0, 1000, now(), 'live',
    'labels/97301.pdf', 'upload', now(), 2.5
  ) returning id into v_order;
  perform set_config('test.staff', v_staff::text, (1=1));  -- pragma: allowlist secret
  perform set_config('test.store', v_store::text, (1=1));  -- pragma: allowlist secret
  perform set_config('test.order', v_order::text, (1=1));  -- pragma: allowlist secret
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.staff'), (1=1));  -- pragma: allowlist secret
select set_config('request.jwt.claim.role', 'authenticated', (1=1));  -- pragma: allowlist secret

select ok(
  (public.portal_add_order_photo(
    current_setting('test.order')::uuid,
    current_setting('test.store') || '/97301/order-photos/box.jpg'
  ) ->> 'kind') = 'photo',
  'a pack photo can be saved on the order'
);

select ok(
  (public.portal_add_order_photo(
    current_setting('test.order')::uuid,
    current_setting('test.store') || '/97301/order-videos/working.mp4'
  ) ->> 'kind') = 'video',
  'a working video can be saved on the order'
);

select is(
  (select count(*)::int from public.portal_list_order_photos(current_setting('test.order')::uuid)),
  2,
  'photo and video are listed on that order'
);

select throws_ok(
  $q$select public.portal_mark_order_packaged(current_setting('test.order')::uuid)$q$,
  'P0001',
  'packaged_initials_required',
  'packaged requires initials'
);

select is(
  (public.portal_mark_order_packaged(current_setting('test.order')::uuid, 'jb') ->> 'packaged_initials'),
  'JB',
  'initials are stored uppercased on packaged'
);

select finish();
rollback;
