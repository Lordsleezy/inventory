-- Jacob and Brooke can list receipts. Another clerk cannot.
begin;
select plan(4);

select has_function('public', 'portal_receipts', array['text', 'integer', 'integer']);

do $$
declare
  v_store uuid; v_jacob uuid := gen_random_uuid(); v_brooke uuid := gen_random_uuid(); v_other uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_jacob), (v_brooke), (v_other);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_jacob, v_store, 'Jacob', 'staff'),
    (v_brooke, v_store, 'Brooke', 'staff'),
    (v_other, v_store, 'Alex', 'staff');
  perform public.seed_store_settings(v_store, 'Receipts');
  perform set_config('test.jacob', v_jacob::text, true);
  perform set_config('test.brooke', v_brooke::text, true);
  perform set_config('test.other', v_other::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.brooke'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select is((public.portal_receipts(null, 10, 0) ->> 'total')::int, 0, 'Brooke can open receipts');

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select is((public.portal_receipts(null, 10, 0) ->> 'total')::int, 0, 'Jacob can open receipts');

select set_config('request.jwt.claim.sub', current_setting('test.other'), true);
select throws_ok(
  $q$ select public.portal_receipts(null, 10, 0) $q$,
  '42501', null,
  'another clerk cannot open receipts'
);

select finish();
rollback;
