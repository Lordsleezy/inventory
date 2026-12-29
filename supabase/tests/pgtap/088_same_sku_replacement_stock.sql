-- Same-SKU replacement removes one unit when stock remains.
begin;
select plan(16);
set constraints all immediate;

do $$
declare
  v_store uuid; v_paul uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_paul);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values (v_paul, v_store, 'Paul', 'owner');
  perform public.seed_store_settings(v_store, 'Same SKU Store');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'online_channels', '["website"]'), (v_store, 'online_payout_pct', '30'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.store_payout_people (store_id, slot, employee_id) values (v_store, 'paul', v_paul);
  insert into public.portal_payout_rules (store_id, employee_id, method, rate) values (v_store, v_paul, 'percent_profit', 20);
  insert into public.sku_ledger (sku, issued_at, store_id)
    select x, now(), v_store from unnest(array['96001','96002','96003','96004']) x;
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, qty_on_hand, is_stocked, store_id, received_at, updated_at) values
    ('96001', 'Marshall', 'Stocked speaker', 10000, 4000, 'available', 4, true, v_store, now(), now()),
    ('96002', 'A', 'Other replacement', 10000, 1500, 'available', 1, false, v_store, now(), now()),
    ('96003', 'A', 'Empty stocked', 10000, 2000, 'available', 0, true, v_store, now(), now()),
    ('96004', 'A', 'Sold one', 5000, 1000, 'sold', 0, false, v_store, now(), now());
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty,
    shipping_cents, processing_fee_cents, processing_fee_source) values
    (v_store, '96001', 10000, 0, 'ebay', 'ebay', now(), 'RS-1', v_paul, 1, 0, 0, 'actual'),
    (v_store, '96004', 5000, 0, 'floor', 'cash', now(), 'RS-2', v_paul, 1, 0, 0, 'actual'),
    (v_store, '96003', 10000, 0, 'ebay', 'ebay', now(), 'RS-3', v_paul, 1, 0, 0, 'actual');
  insert into public.listings (store_id, sku, channel, status) values (v_store, '96001', 'ebay', 'listed');
  perform set_config('test.paul', v_paul::text, true);
  perform set_config('test.sale1', (select id::text from public.sales where receipt_no = 'RS-1'), true);
  perform set_config('test.sale2', (select id::text from public.sales where receipt_no = 'RS-2'), true);
  perform set_config('test.sale3', (select id::text from public.sales where receipt_no = 'RS-3'), true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.paul'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select throws_ok(
  format($q$select public.portal_record_replacement('96003', %s, false, 0, null)$q$, current_setting('test.sale3')),
  'P0001', 'replacement_no_stock', 'same SKU with no stock is rejected');
select is((select qty_on_hand from public.units where sku = '96003'), 0, 'rejected replacement left empty stock unchanged');
select set_config('test.cost_before', (select cost_cents::text from public.sale_ledger where receipt_no = 'RS-1'), true);

select lives_ok(
  format($q$select public.portal_record_replacement('96001', %s, false, 1040, 'same sku')$q$, current_setting('test.sale1')),
  'same SKU replacement succeeds while stock remains');
select is((select qty_on_hand from public.units where sku = '96001'), 3, 'same SKU replacement removes one unit');
select is((select state from public.units where sku = '96001'), 'available', 'remaining stock stays available');
select is((select status from public.listings where sku = '96001' and channel = 'ebay'), 'listed', 'remaining stock stays listed');
select is((select qty_removed from public.unit_dispositions where sku = '96001' and undone_at is null), 1, 'disposition records one unit removed');
select is(
  (select cost_cents from public.sale_ledger where receipt_no = 'RS-1') - current_setting('test.cost_before')::int,
  public.disposition_unit_cost((select store_id from public.units where sku = '96001'), '96001') + 1040,
  'sale cost includes one replacement unit plus the label');
select ok(exists(
  select 1 from public.web_orders w
  where w.sku = '96001' and w.payment_id like 'replacement:%' and w.status = 'paid' and w.order_no like 'REPL-%'
), 'same SKU replacement opens a ship order');

select lives_ok(
  format($q$select public.portal_record_replacement('96001', %s, false, 0, 'second')$q$, current_setting('test.sale1')),
  'a second same SKU replacement is allowed while stock remains');
select is((select qty_on_hand from public.units where sku = '96001'), 2, 'second replacement removes one more unit');

select lives_ok(format($q$select public.portal_undo_disposition(%L::uuid)$q$,
  (select id from public.unit_dispositions where sku = '96001' and note = 'second' and undone_at is null)),
  'undo restores the removed unit');
select is((select qty_on_hand from public.units where sku = '96001'), 3, 'undo puts one unit back');
select is((select state from public.units where sku = '96001'), 'available', 'undo leaves the SKU available');

select lives_ok(
  format($q$select public.portal_record_replacement('96002', %s, false, 0, null)$q$, current_setting('test.sale2')),
  'a different replacement SKU still records');
select is((select state from public.units where sku = '96002'), 'replaced', 'a different replacement SKU still leaves stock');

select * from finish();
rollback;
