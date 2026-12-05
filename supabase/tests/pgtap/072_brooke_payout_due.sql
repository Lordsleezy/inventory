-- Brooke can read her own payout due. A different clerk cannot.
begin;
select plan(4);

select has_function('public', 'portal_my_payout_due', array[]::text[]);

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
  perform public.seed_store_settings(v_store, 'Brooke payout');
  insert into public.store_payout_people (store_id, slot, employee_id) values
    (v_store, 'jacob', v_jacob),
    (v_store, 'brooke', v_brooke);
  perform set_config('test.jacob', v_jacob::text, true);
  perform set_config('test.brooke', v_brooke::text, true);
  perform set_config('test.other', v_other::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.brooke'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select is(public.portal_my_payout_due(), 0, 'Brooke sees a payout due, even at zero');

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select is(public.portal_my_payout_due(), 0, 'Jacob still sees his payout due');

select set_config('request.jwt.claim.sub', current_setting('test.other'), true);
select is(public.portal_my_payout_due(), null, 'another clerk does not see a payout due');

select finish();
rollback;
