-- Admin can move a Needs label order back to Verify weight.
begin;
select plan(5);
set constraints all immediate;

do $$
declare
  v_store uuid; v_paul uuid := gen_random_uuid(); v_jacob uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_paul), (v_jacob);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner'),
    (v_jacob, v_store, 'Jacob', 'staff');
  perform public.seed_store_settings(v_store, 'Weight Step Store');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.sku_ledger (sku, issued_at, store_id) values ('97102', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at)
    values ('97102', 'TEST', 'weight step lamp', 2200, 500, 'available', v_store, now(), now());
  perform set_config('test.paul', v_paul::text, true); -- pragma: allowlist secret
  perform set_config('test.jacob', v_jacob::text, true); -- pragma: allowlist secret
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.paul'), true); -- pragma: allowlist secret
select set_config('request.jwt.claim.role', 'authenticated', true); -- pragma: allowlist secret

select ok(
  (public.portal_depop_record_sale('97102', 2200, 220, 1980, (now() at time zone 'America/Los_Angeles')::date, null) ->> 'order_id') is not null,
  'Depop sale creates an order'
);

update public.web_orders
  set weight_verified_at = now(),
      weight_verified_lb = 2.14,
      weight_verified_by_name = 'Paul'
  where sku = '97102';

select is(
  (public.portal_order_step_back((select id from public.web_orders where sku = '97102'))) ->> 'to',
  'verify_weight',
  'admin step-back from needs label lands on verify weight'
);

select ok(
  (select weight_verified_at is null and weight_verified_lb is null
     from public.web_orders where sku = '97102'),
  'saved weight is cleared'
);

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true); -- pragma: allowlist secret
select throws_ok(
  $q$select public.portal_order_step_back((select id from public.web_orders where sku = '97102'))$q$,
  '42501',
  'portal_access_denied',
  'staff cannot step an order back'
);

select set_config('request.jwt.claim.sub', current_setting('test.paul'), true); -- pragma: allowlist secret
select throws_ok(
  $q$select public.portal_order_step_back((select id from public.web_orders where sku = '97102'))$q$,
  '22023',
  'no_completed_step_to_undo',
  'verify weight has nothing left to undo'
);

select * from finish();
rollback;
