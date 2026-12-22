-- Receive quantity may be as high as 9999, including an add onto existing stock.
begin;
select no_plan();

do $$
declare s uuid; clerk_id uuid := gen_random_uuid(); req uuid := gen_random_uuid(); photo text;
begin
  perform set_config('pgtap.require_photo_test', 'on', true);
  insert into auth.users(id) values (clerk_id);
  insert into public.stores default values returning id into s;
  insert into public.staff(user_id, store_id, display_name, role) values (clerk_id, s, 'Phone clerk', 'staff');
  perform public.seed_store_settings(s, 'Receive quantity cap');
  perform public.pgtap_sync_owner_portal_admins(s);
  photo := s::text || '/receive/' || clerk_id::text || '/' || req::text || '/actual.jpg';
  insert into storage.objects(bucket_id, name) values ('unit-photos', photo);
  perform set_config('receive.store', s::text, true);
  perform set_config('receive.clerk', clerk_id::text, true);
  perform set_config('receive.request', req::text, true);
  perform set_config('receive.photo', photo, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('receive.clerk'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select ok(
  position('quantity_must_be_1_to_9999' in pg_get_functiondef('public.portal_receive_stocked_commit(uuid,jsonb,text[],jsonb)'::regprocedure)) > 0,
  'stocked receive accepts the 9999 cap');
select ok(
  position('p_quantity>100 then' in pg_get_functiondef('public.portal_stock_receive_add(uuid,text,integer,text)'::regprocedure)) = 0
  and position('p_quantity>9999' in pg_get_functiondef('public.portal_stock_receive_add(uuid,text,integer,text)'::regprocedure)) > 0,
  'adding received stock accepts the 9999 cap');

select throws_ok(
  $q$select public.portal_receive_stocked_commit(
    gen_random_uuid(),
    '{"p_quantity":10000,"p_title":"Too many","p_condition":"New","p_length":1,"p_width":1,"p_height":1,"p_weight":1}'::jsonb,
    array[current_setting('receive.photo')],
    '{}'::jsonb)$q$,
  '22023',
  'quantity_must_be_1_to_9999',
  'a receive quantity above 9999 is rejected');

select set_config('receive.result', public.portal_receive_stocked_commit(
  current_setting('receive.request')::uuid,
  '{"p_quantity":101,"p_brand":"Example","p_model":"Case","p_title":"Example Phone Case","p_condition":"New","p_ask_cents":1200,"p_length":4,"p_width":3,"p_height":1,"p_weight":1}'::jsonb,
  array[current_setting('receive.photo')],
  '{}'::jsonb)::text, true);

select is(
  (select qty_on_hand from public.units where store_id = current_setting('receive.store')::uuid and sku = current_setting('receive.result')::jsonb #>> '{skus,0}'),
  101,
  'a clerk can receive 101 of one item onto a single stocked SKU');
select ok(
  (select is_stocked from public.units where store_id = current_setting('receive.store')::uuid and sku = current_setting('receive.result')::jsonb #>> '{skus,0}'),
  'quantity 101 is stored as stocked inventory');

select set_config('receive.add', gen_random_uuid()::text, true);
select is(
  (public.portal_stock_receive_add(current_setting('receive.add')::uuid, current_setting('receive.result')::jsonb #>> '{skus,0}', 250, null)->>'quantity')::int,
  351,
  'a clerk can add 250 more onto that stocked SKU');

select throws_ok(
  $q$select public.portal_stock_receive_add(gen_random_uuid(), current_setting('receive.result')::jsonb #>> '{skus,0}', 10000, null)$q$,
  '22023',
  'invalid_stock_quantity',
  'adding more than 9999 onto stock is rejected');

select * from finish();
rollback;
