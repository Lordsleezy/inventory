-- Depop provides the outbound label. Ledger ship cost and profit ignore it.
begin;
select plan(8);
set constraints all immediate;

do $$
declare
  v_store uuid; v_paul uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_paul);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner');
  perform public.seed_store_settings(v_store, 'Depop Label Store');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'commission_store_absorbs_fees', to_jsonb((1=0))),
    (v_store, 'online_channels', '["website","ebay","depop"]'),
    (v_store, 'online_payout_pct', '30'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.sku_ledger (sku, issued_at, store_id) values ('97085', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at) values
    ('97085', 'Dove', 'Soap bars', 1300, 900, 'available', v_store, now(), now());
  perform set_config('test.paul', v_paul::text, (1=1));
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.paul'), (1=1));
select set_config('request.jwt.claim.role', 'authenticated', (1=1));

select is(public.ledger_ship_cents('depop', 854), 0, 'Depop ship cents are zero');
select is(public.ledger_ship_cents('mercari', 854), 0, 'Mercari ship cents stay zero');
select is(public.ledger_ship_cents('ebay', 854), 854, 'eBay ship cents stay on the sale');

select lives_ok(
  $q$select public.portal_depop_record_sale('97085', 1300, 115, 1185, (now() at time zone 'America/Los_Angeles')::date, null)$q$,
  'owner records a Depop sale');

select is((select ship_cost_cents from public.sale_ledger where sku = '97085'), 0, 'a new Depop sale has no ship cost');
select is((select profit_cents from public.sale_ledger where sku = '97085'), 285, 'profit is sale - fee - cost');

update public.channel_orders set baked_ship_cents = 854, ship_label_cents = 900 where sku = '97085';
update public.web_orders set label_cost_cents = 900, label_uploaded_at = now() where sku = '97085';

select is((select ship_cost_cents from public.sale_ledger where sku = '97085'), 0, 'a typed or estimated Depop label stays out of ship cost');
select is((select profit_cents from public.sale_ledger where sku = '97085'), 285, 'profit still ignores the Depop label');

select * from finish();
rollback;
