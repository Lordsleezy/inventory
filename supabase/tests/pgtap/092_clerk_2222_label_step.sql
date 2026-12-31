-- Clock login 2222 sees weighed eBay orders on her Label tab and moves them
-- to Pack with Next. Depop orders and other clerks keep the admin-only rule.
begin;
select plan(18);

do $$
declare
  v_store uuid;
  v_owner uuid := gen_random_uuid();
  v_traci uuid := gen_random_uuid();
  v_jacob uuid := gen_random_uuid();
  v_sku text;
begin
  insert into auth.users (id) values (v_owner), (v_traci), (v_jacob);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_owner, v_store, 'Owner', 'owner'),
    (v_traci, v_store, 'Traci', 'staff'),
    (v_jacob, v_store, 'Jacob', 'staff');
  perform public.seed_store_settings(v_store, 'Clerk label step');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.store_bays (store_id, bay_no, row_bins, name) values
    (v_store, 91, array[1], 'Bay 1'),
    (v_store, 92, array[0], 'In Store');
  insert into public.store_locations (store_id, code, bay_no, row_no, bin_no) values
    (v_store, '91-1-1', 91, 1, 1),
    (v_store, '92-1', 92, 1, null);
  foreach v_sku in array array['98201', '98202', '98203', '98204', '98205'] loop
    insert into public.sku_ledger (sku, issued_at, store_id) values (v_sku, now(), v_store);
    insert into public.units (
      sku, brand, title, ask_cents, acquisition_cost_cents, state, qty_on_hand, store_id, received_at, updated_at
    ) values (v_sku, 'Bay', 'Item ' || v_sku, 2000, 500, 'available', 1, v_store, now(), now());
    insert into public.unit_location_stock (store_id, sku, location_code, quantity)
    values (v_store, v_sku, case when v_sku = '98204' then '92-1' else '91-1-1' end, 1);
  end loop;
  perform set_config('floor.depop_manual', 'on', (1=1));
  insert into public.web_orders (
    store_id, sku, channel, order_no, status, fulfillment, buyer_name,
    item_cents, shipping_cents, tax_cents, total_cents, marketplace_title, payment_env, weight_verified_at, weight_verified_lb
  ) values
    (v_store, '98201', 'ebay', 'CL-EBAY', 'paid', 'ship', 'Pat Buyer', 2000, 0, 0, 2000, 'Item', 'live', now(), 2),
    (v_store, '98202', 'depop', 'CL-DEPOP', 'paid', 'ship', 'Depop buyer', 2000, 0, 0, 2000, 'Item', 'live', now(), 2),
    (v_store, '98203', 'ebay', 'CL-WEIGH', 'paid', 'ship', 'Sam Buyer', 2000, 0, 0, 2000, 'Item', 'live', null, null),
    (v_store, '98204', 'ebay', 'CL-STORE', 'paid', 'ship', 'Lee Buyer', 2000, 0, 0, 2000, 'Item', 'live', now(), 2),
    (v_store, '98205', 'ebay', 'CL-COST', 'paid', 'ship', 'Kim Buyer', 2000, 0, 0, 2000, 'Item', 'live', now(), 2);
  perform set_config('floor.depop_manual', '', (1=1));
  perform set_config('test.owner', v_owner::text, (1=1));
  perform set_config('test.traci', v_traci::text, (1=1));
  perform set_config('test.jacob', v_jacob::text, (1=1));
end $$;

create function pg_temp.as_user(p_who text, p_email text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', current_setting('test.' || p_who), (1=1));
  select set_config('request.jwt.claim.role', 'authenticated', (1=1));
  select set_config('request.jwt.claims', jsonb_build_object('email', p_email)::text, (1=1));
$$;
create function pg_temp.oid_of(p_no text) returns uuid language sql as $$
  select id from public.web_orders where order_no = p_no;
$$;
create function pg_temp.listed() returns text language sql as $$
  select coalesce(string_agg(o->>'order_no', ',' order by o->>'order_no'), '')
  from jsonb_array_elements(public.portal_web_orders(30)) o where o->>'order_no' like 'CL-%';
$$;

select pg_temp.as_user('jacob', '1111@employees.floor.local');
select is(pg_temp.listed(), 'CL-WEIGH', 'another clerk does not see orders waiting on a label');
select throws_ok($q$select public.portal_clerk_label_done(array[pg_temp.oid_of('CL-EBAY')])$q$,
  '42501', 'portal_access_denied', 'another clerk cannot tap Next');

select pg_temp.as_user('owner', 'owner@example.com');
select throws_ok($q$select public.portal_clerk_label_done(array[pg_temp.oid_of('CL-EBAY')])$q$,
  '42501', 'portal_access_denied', 'an admin cannot tap Next');

select pg_temp.as_user('traci', '2222@employees.floor.local');
select is(pg_temp.listed(), 'CL-COST,CL-EBAY,CL-WEIGH', '2222 sees weighed eBay bay orders and no Depop order');
select throws_ok($q$select public.portal_mark_order_packaged(pg_temp.oid_of('CL-EBAY'), 'T')$q$,
  'P0001', 'label_required', 'packing still needs Next first');
select throws_ok($q$select public.portal_clerk_label_done(array[pg_temp.oid_of('CL-DEPOP')])$q$,
  'P0001', 'order_not_ready_for_label', 'Depop orders stay with admins');
select throws_ok($q$select public.portal_clerk_label_done(array[pg_temp.oid_of('CL-WEIGH')])$q$,
  'P0001', 'order_not_ready_for_label', 'an unweighed order cannot skip ahead');
select throws_ok($q$select public.portal_clerk_label_done(array[pg_temp.oid_of('CL-STORE')])$q$,
  'P0001', 'order_not_found', 'an In Store order is out of reach');
select is((public.portal_clerk_label_done(array[pg_temp.oid_of('CL-EBAY')])->>'moved')::int, 1, 'Next moves the order');
select is((public.portal_clerk_label_done(array[pg_temp.oid_of('CL-EBAY')])->>'moved')::int, 0, 'a second tap changes nothing');
select is((select o->>'clerk_label_done_by_name' from jsonb_array_elements(public.portal_web_orders(30)) o
  where o->>'order_no' = 'CL-EBAY'), 'Traci', 'the list says who tapped Next');

select pg_temp.as_user('jacob', '1111@employees.floor.local');
select is(pg_temp.listed(), 'CL-EBAY,CL-WEIGH', 'the moved order is in Pack for other clerks too');

select pg_temp.as_user('owner', 'owner@example.com');
select is(public.portal_order_step_back(pg_temp.oid_of('CL-EBAY'))->>'to', 'needs_label', 'an admin can undo Next');
select ok((select clerk_label_done_at is null from public.web_orders where order_no = 'CL-EBAY'), 'undo clears the stamp');

select pg_temp.as_user('traci', '2222@employees.floor.local');
select public.portal_clerk_label_done(array[pg_temp.oid_of('CL-EBAY'), pg_temp.oid_of('CL-COST')]);
select lives_ok($q$select public.portal_mark_order_packaged(pg_temp.oid_of('CL-EBAY'), 'T')$q$, 'the order can be packed');
select lives_ok($q$select public.portal_mark_order_shipped(pg_temp.oid_of('CL-EBAY'))$q$, 'and shipped');

select pg_temp.as_user('owner', 'owner@example.com');
select lives_ok($q$select public.portal_set_order_label_cost(pg_temp.oid_of('CL-COST'), 750)$q$, 'an admin can add the label cost later');
update public.web_orders set label_storage_path = 'labels/cl.pdf', label_origin = 'upload', label_uploaded_at = now()
  where order_no = 'CL-DEPOP';
select pg_temp.as_user('traci', '2222@employees.floor.local');
select is(pg_temp.listed(), 'CL-COST,CL-DEPOP,CL-WEIGH', 'a Depop order reaches 2222 once its label is uploaded');

select finish();
rollback;
