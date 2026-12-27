-- A unit with both a stock photo and a real photo is not ready until the photos are checked and match.
begin;
select plan(3);
do $$ declare s uuid; owner_id uuid := gen_random_uuid(); begin
  insert into auth.users(id) values (owner_id);
  insert into public.stores default values returning id into s;
  insert into public.staff(user_id, store_id, display_name, role) values (owner_id, s, 'Owner', 'owner');
  perform public.seed_store_settings(s, 'Photo match');
  insert into public.sku_ledger(sku, store_id, issued_at) values ('97001', s, now());
  insert into public.units(sku, store_id, title, brand, model, category, condition, state, qty_on_hand, ask_cents, listing_body, package_weight_lb, package_length_in, package_width_in, package_height_in, received_at, updated_at)
  values ('97001', s, 'Checked pillow', 'Acme', 'Pillow', 'Pillows', 'New', 'available', 1, 1200, 'Body', 1, 8, 6, 4, now(), now());
  insert into public.photos(store_id, sku, path, source) values
    (s, '97001', 'p/97001-stock.jpg', 'stock'),
    (s, '97001', 'p/97001-camera.jpg', 'camera');
  perform set_config('photo.store', s::text, true);
end $$;
select ok('photo_match' = any(public.unit_listing_gaps(u)), 'unchecked stock and real photos are not ready')
  from public.units u where u.sku = '97001';
update public.units
   set listing_specs = coalesce(listing_specs, '{}'::jsonb) || '{"photo_match":{"status":"mismatch"}}'::jsonb
 where sku = '97001';
select ok('photo_match' = any(public.unit_listing_gaps(u)), 'a stock photo that does not match the real photo is not ready')
  from public.units u where u.sku = '97001';
update public.units
   set listing_specs = coalesce(listing_specs, '{}'::jsonb) || '{"photo_match":{"status":"match"}}'::jsonb
 where sku = '97001';
select ok(not ('photo_match' = any(public.unit_listing_gaps(u))), 'matching photos clear the photo check')
  from public.units u where u.sku = '97001';
select * from finish();
rollback;
