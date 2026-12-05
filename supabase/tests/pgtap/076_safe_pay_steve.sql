-- Jacob and Brooke can record cash paid to Steve. Another clerk cannot.
begin;
select plan(5);

select has_function('public', 'portal_safe_pay_steve', array['integer', 'text', 'timestamptz']);

do $$
declare
  v_store uuid;
  v_jacob uuid := gen_random_uuid();
  v_brooke uuid := gen_random_uuid();
  v_steve uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_jacob), (v_brooke), (v_steve), (v_other);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_jacob, v_store, 'Jacob', 'staff'),
    (v_brooke, v_store, 'Brooke', 'staff'),
    (v_steve, v_store, 'Steve', 'owner'),
    (v_other, v_store, 'Alex', 'staff');
  perform public.seed_store_settings(v_store, 'Pay Steve');
  perform set_config('test.jacob', v_jacob::text, true);
  perform set_config('test.brooke', v_brooke::text, true);
  perform set_config('test.other', v_other::text, true);
  perform set_config('test.steve', v_steve::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.brooke'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select ok(public.portal_safe_pay_steve(2500, 'cash', now()) is not null, 'Brooke can record cash paid to Steve');

select is(public.portal_safe_cash_cents(), -2500::bigint, 'the safe cash total drops by that amount');

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select ok(public.portal_safe_pay_steve(1000, '', now()) is not null, 'Jacob can record cash paid to Steve');

select set_config('request.jwt.claim.sub', current_setting('test.other'), true);
select throws_ok(
  $q$ select public.portal_safe_pay_steve(100, '', now()) $q$,
  '42501', null,
  'another clerk cannot record a safe payout'
);

select finish();
rollback;
