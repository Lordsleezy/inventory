-- A dollar partial attached to lineItems[].refunds[] must not void/restock,
-- even when fulfillment is NOT_STARTED (the diaper / price-concession case).
begin;
select plan(6);
set constraints all immediate;

do $$
declare
  s uuid;
  v_paul uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_paul);
  insert into public.stores default values returning id into s;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, s, 'Paul', 'owner');
  perform public.seed_store_settings(s, 'Partial line refund store');
  perform public.pgtap_sync_owner_portal_admins(s);
  insert into public.store_settings (store_id, key, value) values
    (s, 'online_channels', '["website","ebay","mercari"]'),
    (s, 'online_payout_pct', '25'),
    (s, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.sku_ledger (sku, issued_at, store_id) values ('12547', now(), s);
  insert into public.units (sku, store_id, title, state, qty_on_hand, ask_cents, acquisition_cost_cents, received_at, updated_at)
  values ('12547', s, 'Kudos diapers', 'sold', 1, 6499, 900, now(), now());
  insert into public.sales (store_id, sku, price_cents, channel, payment_method, payment_id, receipt_no, qty, sold_at)
  values (s, '12547', 5000, 'ebay', 'ebay', 'ebay:25-15522-21685', 'R-00392', 1, now());
  insert into public.web_orders (
    store_id, sku, sale_id, channel, order_no, status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents
  )
  select s, sku, id, 'ebay', '25-15522-21685', 'paid', 'ship', price_cents, 0, 0, price_cents
  from public.sales where store_id = s and sku = '12547';
  perform public.payout_snapshot_sale(id) from public.sales where store_id = s;
  perform set_config('partial_line.store', s::text, true);
end $$;

select set_config('request.jwt.claim.role', 'service_role', true);

select lives_ok(
  $q$select public.floor_reconcile_ebay_line_refund(
    current_setting('partial_line.store')::uuid,
    '25-15522-21685',
    '12547',
    '{"orderId":"25-15522-21685","orderPaymentStatus":"PARTIALLY_REFUNDED","cancelStatus":{"cancelState":"NONE_REQUESTED"},"lineItems":[{"sku":"12547","lineItemCost":{"value":"50.0"},"total":{"value":"50.0"},"lineItemFulfillmentStatus":"NOT_STARTED","refunds":[{"amount":{"value":"10.0"},"refundId":"5213203201"}]}],"paymentSummary":{"refunds":[{"amount":{"value":"8.65"}}]}}'
  )$q$,
  'dollar partial on an unshipped line reconciles'
);

select ok(
  (select voided_at is null from public.sales where sku = '12547'),
  'partial does not void the sale'
);
select is(
  (select state from public.units where sku = '12547'),
  'sold',
  'partial does not restock'
);
select is(
  (select status from public.web_orders where sku = '12547'),
  'paid',
  'partial leaves the order paid'
);
select is(
  (select refund_cents from public.returns where sku = '12547'),
  1000,
  'partial stores the $10 refund'
);
select is(
  (select buyer_keep_refund_cents from public.sales where sku = '12547'),
  1000,
  'partial cuts owner profit by $10'
);

select * from finish();
rollback;
