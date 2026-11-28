begin;
select no_plan();
do $$ declare s uuid; owner_id uuid := gen_random_uuid(); begin
  insert into auth.users(id) values (owner_id);
  insert into public.stores default values returning id into s;
  insert into public.staff(user_id, store_id, display_name, role) values
    (owner_id, s, 'Owner', 'owner');
  perform public.seed_store_settings(s, 'Reassign bins');
  perform public.pgtap_sync_owner_portal_admins(s);
  perform set_config('loc.owner', owner_id::text, true);
  perform set_config('loc.store', s::text, true);
  insert into public.sku_ledger(sku, store_id, issued_at) values
    ('97001', s, now()), ('97002', s, now());
  insert into public.units(sku, store_id, title, state, qty_on_hand, is_stocked, received_at, updated_at) values
    ('97001', s, 'Trailer move A', 'available', 3, true, now(), now()),
    ('97002', s, 'Trailer move B', 'available', 2, true, now(), now());
end $$;

select set_config('request.jwt.claim.sub', current_setting('loc.owner'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select lives_ok($$select public.portal_set_bay(3, array[2, 0])$$, 'source bay');
select lives_ok($$select public.portal_set_bay(12, array[2, 0])$$, 'trailer bay');
select lives_ok($$select public.portal_move_location_stock('97001', '3-1-1', 3, null)$$, 'shelve A');
select lives_ok($$select public.portal_move_location_stock('97002', '3-2', 2, null)$$, 'shelve B on floor');

select is(
  (select public.portal_reassign_location_stock(
    '[{"from":"3-1-1","to":"12-1-1"},{"from":"3-2","to":"12-2"}]'::jsonb
  )->>'moved_units'),
  '5',
  'reassign moves every unit in the mapped bins'
);

select is(
  (select coalesce(sum(quantity), 0)::int from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and location_code = '3-1-1'),
  0,
  'source bin is empty after reassign'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and sku = '97001' and location_code = '12-1-1'),
  3,
  'SKU lands on the trailer bin'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and sku = '97002' and location_code = '12-2'),
  2,
  'floor stock lands on the matching trailer floor'
);

select throws_ok(
  $$select public.portal_reassign_location_stock('[{"from":"12-1-1","to":"12-1-1"}]'::jsonb)$$,
  '22023', 'pair_same_location',
  'same from and to is rejected'
);

select throws_ok(
  $$select public.portal_reassign_location_stock('[{"from":"12-1-1","to":"99-1-1"}]'::jsonb)$$,
  'P0002', 'location_not_found',
  'missing destination is rejected'
);

select * from finish();
rollback;
