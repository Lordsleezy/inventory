-- pgTAP: location walk audit + bay scopes / no-location / defective / named.
begin;
select plan(31);

do $$
declare
  v_store uuid;
  v_admin uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_admin);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_admin, v_store, 'Paul', 'owner');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  perform public.seed_store_settings(v_store, 'Audit Store');
  insert into public.sku_ledger (sku, store_id, issued_at) values
    ('88001', v_store, now()), ('88002', v_store, now()), ('88003', v_store, now()),
    ('88004', v_store, now()), ('88005', v_store, now()), ('88006', v_store, now());
  insert into public.units (sku, store_id, title, state, qty_on_hand, is_stocked, condition, received_at, updated_at) values
    ('88001', v_store, 'Expected one', 'available', 1, (1=0), 'Used - Good', now(), now()), /* pragma: allowlist secret */
    ('88002', v_store, 'Expected two', 'available', 1, (1=0), 'Used - Good', now(), now()), /* pragma: allowlist secret */
    ('88003', v_store, 'Extra unit', 'available', 1, (1=0), 'Used - Good', now(), now()), /* pragma: allowlist secret */
    ('88004', v_store, 'No location unit', 'available', 1, (1=0), 'Used - Good', now(), now()), /* pragma: allowlist secret */
    ('88005', v_store, 'Defective unassigned', 'available', 1, (1=0), 'Defective', now(), now()), /* pragma: allowlist secret */
    ('88006', v_store, 'Rug bay unit', 'available', 1, (1=0), 'Used - Good', now(), now()); /* pragma: allowlist secret */
  perform set_config('test.store', v_store::text, (1=1));  -- pragma: allowlist secret
  perform set_config('test.admin', v_admin::text, (1=1));  -- pragma: allowlist secret
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.admin'), (1=1));  -- pragma: allowlist secret
select set_config('request.jwt.claim.role', 'authenticated', (1=1));  -- pragma: allowlist secret

select lives_ok($$select public.portal_set_bay(1, array[2, 2])$$, 'lay out bay 1');
update public.store_bays
set name = 'Bay 1'
where store_id = current_setting('test.store')::uuid and bay_no = 1;

select lives_ok($$select public.portal_set_bay(2, array[1])$$, 'lay out old bay 2');
update public.store_bays
set name = 'Old 2'
where store_id = current_setting('test.store')::uuid and bay_no = 2;

select lives_ok($$select public.portal_set_bay(3, array[1])$$, 'lay out named rug bay');
update public.store_bays
set name = 'Rug bay'
where store_id = current_setting('test.store')::uuid and bay_no = 3;

select lives_ok($$select public.portal_move_location_stock('88001', '1-1-1', 1, null)$$, 'shelve expected one');
select lives_ok($$select public.portal_move_location_stock('88002', '1-1-1', 1, null)$$, 'shelve expected two');
select lives_ok($$select public.portal_move_location_stock('88003', '2-1-1', 1, null)$$, 'shelve on old bay');
select lives_ok($$select public.portal_move_location_stock('88006', '3-1-1', 1, null)$$, 'shelve on named rug bay');

select is(
  (public.portal_audit_start(1) ->> 'id') is not null,
  (1=1),  -- pragma: allowlist secret
  'start bay-scoped walk'
);
select set_config('test.audit', (
  select id::text from public.location_audits
  where store_id = current_setting('test.store')::uuid and kind = 'location_walk' and scope_bay_no = 1
  order by started_at desc, id desc limit 1
), (1=1));  -- pragma: allowlist secret

select is(
  (select portal_audit_bin(current_setting('test.audit')::uuid, '1-1-1') ->> 'bay_name'),
  'Bay 1',
  'bin payload includes display bay name'
);

select is(
  (select jsonb_array_length(public.portal_audit_bin(current_setting('test.audit')::uuid, '1-1-1') -> 'expected')),
  2,
  'bin shows two expected units'
);

select lives_ok(
  format($q$select public.portal_audit_mark(%L::uuid, '1-1-1', '88001', 'found')$q$, current_setting('test.audit')),
  'mark expected unit found'
);

select lives_ok(
  format($q$select public.portal_audit_add_extra(%L::uuid, '1-1-1', '88003', 'belongs', null)$q$, current_setting('test.audit')),
  'add extra that belongs here'
);

select is(
  (select quantity from public.unit_location_stock
    where store_id = current_setting('test.store')::uuid and sku = '88003' and location_code = '1-1-1'),
  1,
  'belongs here moved the extra into the bin'
);

select lives_ok(
  format($q$select public.portal_audit_finish_bin(%L::uuid, '1-1-1')$q$, current_setting('test.audit')),
  'finish bin marks remaining missing'
);

select is(
  (select status from public.location_audit_marks
    where audit_id = current_setting('test.audit')::uuid and sku = '88002' and location_code = '1-1-1'),
  'missing',
  'unmarked expected unit becomes missing'
);

-- Current-bay scope excludes Old bays; no-location lists unassigned stock.
select set_config('test.audit2', (public.portal_audit_start(null, 'current') ->> 'id'), (1=1));  -- pragma: allowlist secret
select is(
  current_setting('test.audit2') <> '',
  (1=1),  -- pragma: allowlist secret
  'start current-bay walk'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(public.portal_audit_get(current_setting('test.audit2')::uuid) -> 'locations') loc
    where (loc->>'bay_name') ~* '^Old'
  ),
  0,
  'current scope omits Old bays'
);

select set_config('test.audit3', (public.portal_audit_start(null, null, 'no_location') ->> 'id'), (1=1));  -- pragma: allowlist secret
select is(
  current_setting('test.audit3') <> '',
  (1=1),  -- pragma: allowlist secret
  'start no-location audit'
);

select is(
  (select jsonb_array_length(public.portal_audit_bin(current_setting('test.audit3')::uuid, '__none__') -> 'expected')),
  1,
  'no-location audit lists the unassigned unit'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(
      public.portal_audit_bin(current_setting('test.audit3')::uuid, '__none__') -> 'expected'
    ) x
    where x->>'sku' = '88005'
  ),
  0,
  'no-location audit excludes defective stock'
);

select lives_ok(
  $$select public.portal_move_location_stock('88003', '2-1-1', 1, '1-1-1')$$,
  'put stock back on Old bay for full-store coverage'
);
select set_config('test.audit4', (public.portal_audit_start(null, 'all') ->> 'id'), (1=1));  -- pragma: allowlist secret
select is(
  (
    select count(*)::int
    from jsonb_array_elements(public.portal_audit_get(current_setting('test.audit4')::uuid) -> 'locations') loc
    where loc->>'code' = '__none__'
  ),
  1,
  'full-store walk includes no-location bucket'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(public.portal_audit_get(current_setting('test.audit4')::uuid) -> 'locations') loc
    where (loc->>'bay_name') ~* '^Old'
  ) > 0,
  (1=1),  -- pragma: allowlist secret
  'full-store walk includes Old bays that still have stock'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(public.portal_audit_get(current_setting('test.audit4')::uuid) -> 'locations') loc
    where loc->>'code' = '__defective__' and (loc->>'expected')::int = 1
  ),
  1,
  'full-store walk has its own Defective bucket'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(public.portal_audit_get(current_setting('test.audit4')::uuid) -> 'locations') loc
    where loc->>'section' = 'named' and loc->>'bay_name' = 'Rug bay'
  ),
  1,
  'full-store walk includes named/worded bays like Rug bay'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(
      public.portal_audit_bin(current_setting('test.audit4')::uuid, '__defective__') -> 'expected'
    ) x
    where x->>'sku' = '88005'
  ),
  1,
  'defective bin lists the defective unit'
);

select lives_ok(
  format($q$select public.portal_audit_delete(%L::uuid)$q$, current_setting('test.audit2')),
  'delete an unfinished audit'
);

select is(
  (
    select count(*)::int from public.location_audits
    where id = current_setting('test.audit2')::uuid
  ),
  0,
  'deleted audit is gone'
);

select lives_ok(
  format($q$select public.portal_audit_finish(%L::uuid)$q$, current_setting('test.audit4')),
  'finish full-store audit for rename'
);
select lives_ok(
  format($q$select public.portal_audit_rename(%L::uuid, 'Dec 14 rugs + trailers')$q$, current_setting('test.audit4')),
  'rename a completed audit'
);
select is(
  (select title from public.location_audits where id = current_setting('test.audit4')::uuid),
  'Dec 14 rugs + trailers',
  'renamed title persists'
);

select * from finish();
rollback;
