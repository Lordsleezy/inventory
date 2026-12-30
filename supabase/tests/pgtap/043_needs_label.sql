-- Needs label orders are visible to an owner and hidden from a clerk.
-- Before weight verify, clerks still see the order under Verify weight.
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
  perform public.seed_store_settings(v_store, 'Needs Label Store');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'commission_store_absorbs_fees', 'false'),
    (v_store, 'online_channels', '["website","ebay","depop"]'),
    (v_store, 'online_payout_pct', '30'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.sku_ledger (sku, issued_at, store_id) values ('97022', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at)
    values ('97022', 'ACHIM', 'second curtain', 1190, 400, 'available', v_store, now(), now());

  insert into public.store_bays (store_id, bay_no, row_bins, name)
    values (v_store, 90, array[0], 'In Store');
  insert into public.store_locations (store_id, code, bay_no, row_no, bin_no)
    values (v_store, '90-1', 90, 1, null);
  insert into public.unit_location_stock (store_id, sku, location_code, quantity)
    select v_store, sku, '90-1', 1 from unnest(array['97022']) as sku;
  perform set_config('test.paul', v_paul::text, true);
  perform set_config('test.jacob', v_jacob::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.paul'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select ok(
  (public.portal_depop_record_sale('97022', 1190, 119, 1071, (now() at time zone 'America/Los_Angeles')::date, null) ->> 'order_id') is not null,
  'owner can record an unlabeled Depop sale'
);
select ok(
  exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'sku' = '97022'
  ),
  'admin order list includes the order'
);

select set_config('request.jwt.claim.sub', current_setting('test.jacob'), true);
select lives_ok(
  $q$select public.portal_verify_order_weight((select id from public.web_orders where sku = '97022'), 1.25, false)$q$,
  'clerk verifies weight first'
);
select ok(
  not exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'sku' = '97022'
  ),
  'clerk order list hides Needs label after weight verify'
);

update public.web_orders
  set label_storage_path = 'labels/97022.pdf', label_origin = 'upload'
  where sku = '97022';

select ok(
  exists (
    select 1 from jsonb_array_elements(public.portal_web_orders(30)) o
    where o->>'sku' = '97022'
  ),
  'clerk sees the order once the label is attached'
);

select * from finish();
rollback;
