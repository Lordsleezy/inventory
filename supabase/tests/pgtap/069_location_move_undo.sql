begin;
select no_plan();
do $$ declare s uuid; owner_id uuid := gen_random_uuid(); begin
  insert into auth.users(id) values (owner_id);
  insert into public.stores default values returning id into s;
  insert into public.staff(user_id, store_id, display_name, role) values
    (owner_id, s, 'Owner', 'owner');
  perform public.seed_store_settings(s, 'Move stock undo');
  perform public.pgtap_sync_owner_portal_admins(s);
  perform set_config('loc.owner', owner_id::text, true);
  perform set_config('loc.store', s::text, true);
  insert into public.sku_ledger(sku, store_id, issued_at) values
    ('97101', s, now()), ('97102', s, now()), ('97103', s, now());
  insert into public.units(sku, store_id, title, state, qty_on_hand, is_stocked, received_at, updated_at) values
    ('97101', s, 'Move A', 'available', 3, true, now(), now()),
    ('97102', s, 'Move B', 'available', 2, true, now(), now()),
    ('97103', s, 'Already there', 'available', 4, true, now(), now());
end $$;

select set_config('request.jwt.claim.sub', current_setting('loc.owner'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select lives_ok($$select public.portal_set_bay(1, array[2, 2, 2])$$, 'old bay');
select lives_ok($$select public.portal_set_bay(4, array[2])$$, 'named bay stays named');
update public.store_bays
set name = 'Rugs and Mats'
where store_id = current_setting('loc.store')::uuid and bay_no = 4;

select lives_ok(
  $$select public.floor_apply_move_stock_bays(current_setting('loc.store')::uuid)$$,
  'rename unnamed bays and add Bay 1-15'
);

select is(
  (select name from public.store_bays where store_id = current_setting('loc.store')::uuid and bay_no = 1),
  'Old 1',
  'unnamed bay 1 is shown as Old 1'
);

select is(
  (select name from public.store_bays where store_id = current_setting('loc.store')::uuid and bay_no = 4),
  'Rugs and Mats',
  'a bay that already has a name is left alone'
);

select is(
  (select count(*)::int from public.store_bays
    where store_id = current_setting('loc.store')::uuid and name = 'Bay 1'),
  1,
  'Bay 1 is created once'
);

select cmp_ok(
  (select bay_no from public.store_bays
    where store_id = current_setting('loc.store')::uuid and name = 'Bay 1'),
  '>',
  1,
  'Bay 1 gets a new bay number'
);

select is(
  (select (row_bins = array[2, 2, 2, 2, 2]) from public.store_bays
    where store_id = current_setting('loc.store')::uuid and name = 'Bay 1'),
  true,
  'Bay 1 is 5 rows of 2 bins'
);

select is(
  (select count(*)::int from public.store_locations l
    join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
    where l.store_id = current_setting('loc.store')::uuid and b.name = 'Bay 1'),
  10,
  'Bay 1 has ten bins'
);

select lives_ok(
  $$select public.floor_apply_move_stock_bays(current_setting('loc.store')::uuid)$$,
  'applying the layout again does not duplicate bays'
);

select is(
  (select count(*)::int from public.store_bays
    where store_id = current_setting('loc.store')::uuid and name like 'Bay %'),
  15,
  'still fifteen new bays'
);

select lives_ok($$select public.portal_move_location_stock('97101', '1-1-1', 3, null)$$, 'shelve A');
select lives_ok($$select public.portal_move_location_stock('97102', '1-1-2', 2, null)$$, 'shelve B');
select lives_ok($$select public.portal_move_location_stock('97103', '1-2-1', 4, null)$$, 'shelve C on the destination');

select throws_ok(
  $$select public.portal_reassign_location_stock(
    '[{"from":"1-1-1","to":"1-2-1"},{"from":"1-1-2","to":"99-9-9"}]'::jsonb
  )$$,
  'P0002', 'location_not_found',
  'a bad pair rejects the whole move'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and sku = '97101' and location_code = '1-1-1'),
  3,
  'the first pair stays put when a later pair fails'
);

select is(
  (select count(*)::int from public.location_stock_moves
    where store_id = current_setting('loc.store')::uuid),
  0,
  'a failed move writes no log'
);

select lives_ok(
  $$select public.portal_reassign_location_stock('[{"from":"1-1-1","to":"1-2-1"}]'::jsonb)$$,
  'combine onto a bin that already holds another SKU'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and sku = '97101' and location_code = '1-2-1'),
  3,
  'moved SKU lands on the occupied bin'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and sku = '97103' and location_code = '1-2-1'),
  4,
  'the SKU already in that bin stays'
);

select is(
  (select jsonb_array_length(public.portal_recent_location_moves())),
  1,
  'the move shows up in recent moves'
);

select lives_ok(
  $$select public.portal_undo_location_move(
    (public.portal_recent_location_moves() -> 0 ->> 'id')::uuid
  )$$,
  'undo puts the stock back'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and sku = '97101' and location_code = '1-1-1'),
  3,
  'undo restores the source bin'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('loc.store')::uuid and sku = '97103' and location_code = '1-2-1'),
  4,
  'undo leaves the other SKU in the destination'
);

select is(
  (select jsonb_array_length(public.portal_recent_location_moves())),
  0,
  'an undone move leaves the recent list'
);

select lives_ok(
  $$select public.portal_reassign_location_stock('[{"from":"1-1-1","to":"1-2-1"}]'::jsonb)$$,
  'move again'
);

update public.unit_location_stock
set quantity = quantity + 1
where store_id = current_setting('loc.store')::uuid and sku = '97101' and location_code = '1-2-1';

select throws_ok(
  $$select public.portal_undo_location_move(
    (public.portal_recent_location_moves() -> 0 ->> 'id')::uuid
  )$$,
  'P0001', 'stock_changed',
  'undo stops once that stock has moved again'
);

select * from finish();
rollback;
