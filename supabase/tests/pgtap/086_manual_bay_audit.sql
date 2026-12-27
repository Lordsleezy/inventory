-- pgTAP: manual bay audit flags wrong-place SKUs and missing expected stock.
begin;
select plan(14);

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
  perform public.seed_store_settings(v_store, 'Manual Audit Store');
  insert into public.sku_ledger (sku, store_id, issued_at) values
    ('88101', v_store, now()), ('88102', v_store, now()), ('88103', v_store, now()),
    ('88104', v_store, now());
  insert into public.units (sku, store_id, title, state, qty_on_hand, is_stocked, condition, received_at, updated_at) values
    ('88101', v_store, 'Belongs in bay 1', 'available', 1, (1=0), 'Used - Good', now(), now()), /* pragma: allowlist secret */
    ('88102', v_store, 'Should be in bay 1', 'available', 1, (1=0), 'Used - Good', now(), now()), /* pragma: allowlist secret */
    ('88103', v_store, 'Lives in bay 2', 'available', 1, (1=0), 'Used - Good', now(), now()), /* pragma: allowlist secret */
    ('88104', v_store, 'Unassigned unit', 'available', 1, (1=0), 'Used - Good', now(), now()); /* pragma: allowlist secret */
  perform set_config('test.store', v_store::text, (1=1));  -- pragma: allowlist secret
  perform set_config('test.admin', v_admin::text, (1=1));  -- pragma: allowlist secret
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.admin'), (1=1));  -- pragma: allowlist secret
select set_config('request.jwt.claim.role', 'authenticated', (1=1));  -- pragma: allowlist secret

select lives_ok($$select public.portal_set_bay(1, array[1])$$, 'lay out bay 1');
select lives_ok($$select public.portal_set_bay(2, array[1])$$, 'lay out bay 2');
select lives_ok($$select public.portal_move_location_stock('88101', '1-1-1', 1, null)$$, 'shelve found unit in bay 1');
select lives_ok($$select public.portal_move_location_stock('88102', '1-1-1', 1, null)$$, 'shelve missing unit in bay 1');
select lives_ok($$select public.portal_move_location_stock('88103', '2-1-1', 1, null)$$, 'shelve wrong-place unit in bay 2');

select set_config('test.audit', (public.portal_audit_start(1, null, 'manual') ->> 'id'), (1=1));  -- pragma: allowlist secret
select is(
  current_setting('test.audit') <> '',
  (1=1),  -- pragma: allowlist secret
  'start manual bay audit'
);

select is(
  (public.portal_audit_manual_scan(current_setting('test.audit')::uuid, '88101') ->> 'status'),
  'found',
  'SKU that belongs in the bay is found'
);

select is(
  (public.portal_audit_manual_scan(current_setting('test.audit')::uuid, '88103') ->> 'extra_action'),
  'wrong',
  'SKU from another bay is flagged wrong place'
);

select is(
  (public.portal_audit_manual_scan(current_setting('test.audit')::uuid, '88104') ->> 'note'),
  'no_location',
  'unassigned SKU found in the bay is flagged wrong place'
);

select is(
  (public.portal_audit_manual_scan(current_setting('test.audit')::uuid, '88999') ->> 'extra_action'),
  'not_in_floor',
  'unknown SKU is flagged not in Floor'
);

select throws_ok(
  format($q$select public.portal_audit_manual_set_bay(%L::uuid, 2)$q$, current_setting('test.audit')),
  'P0001',
  'bay_locked',
  'bay stays locked after the first SKU'
);

select lives_ok(
  format($q$select public.portal_audit_manual_finish(%L::uuid)$q$, current_setting('test.audit')),
  'finish manual bay audit'
);

select is(
  (
    select count(*)::int
    from jsonb_array_elements(public.portal_audit_manual_state(current_setting('test.audit')::uuid) -> 'missing') x
    where x->>'sku' = '88102'
  ),
  1,
  'expected SKU that was not entered is missing'
);

select is(
  (public.portal_audit_manual_state(current_setting('test.audit')::uuid) ->> 'status'),
  'done',
  'manual audit finishes after missing check'
);

select * from finish();
rollback;
