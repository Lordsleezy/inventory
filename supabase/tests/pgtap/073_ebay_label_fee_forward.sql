-- Forward-only: fees reduce new commissions; unlabeled post-gate eBay still pays;
-- buying a label refreezes payouts (including grandfathered Nest-era sales).
begin;
select plan(12);
set constraints all immediate;

do $$
declare
  v_store uuid;
  v_paul uuid := gen_random_uuid();
  v_past bigint;
  v_new bigint;
  v_order uuid;
begin
  insert into auth.users (id) values (v_paul);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role)
    values (v_paul, v_store, 'Paul', 'owner');
  insert into public.portal_admins (user_id, store_id) values (v_paul, v_store);
  perform public.seed_store_settings(v_store, 'Label fee forward');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'online_channels', '["ebay"]'),
    (v_store, 'online_payout_pct', '30'),
    (v_store, 'online_jacob_pct', '0'),
    (v_store, 'online_brooke_pct', '0'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text)),
    (v_store, 'commission_store_absorbs_fees', to_jsonb((1=1))),
    (v_store, 'ebay_payout_label_gate_at', to_jsonb('2026-12-05T09:20:00Z'::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.store_payout_people (store_id, slot, employee_id)
    values (v_store, 'paul', v_paul)
  on conflict (store_id, slot) do update set employee_id = excluded.employee_id;
  insert into public.portal_payout_rules (store_id, employee_id, method, rate)
    values (v_store, v_paul, 'percent_profit', 20)
  on conflict (store_id, employee_id) do update set method = excluded.method, rate = excluded.rate;
  insert into public.sku_ledger (sku, issued_at, store_id) values
    ('98001', now(), v_store), ('98002', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at) values
    ('98001', 'Google', 'Nest past', 14499, 3100, 'sold', v_store, now(), now()),
    ('98002', 'A', 'New unlabeled', 6000, 860, 'sold', v_store, now(), now());

  -- Past Nest-era sale: fees absorbed on freeze, payable without a label.
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty, shipping_cents, payment_id)
    values (v_store, '98001', 14499, 0, 'ebay', 'ebay', '2026-11-27T06:35:15Z', 'NEST-1', v_paul, 1, 0, 'ebay:17-15470-72688')
    returning id into v_past;
  insert into public.channel_orders (
    store_id, provider, order_id, sale_id, sku, item_cents, fee_cents, fee_source, ship_label_cents, ship_label_source
  ) values (
    v_store, 'ebay', '17-15470-72688', v_past, '98001', 14499, 1480, 'actual', null, null
  );
  perform public.payout_refreeze_ticket(v_store, 'sale:' || v_past);
  update public.sale_payout_tickets
     set absorb_fees = (1=1)
   where store_id = v_store and ticket_key = 'sale:' || v_past;
  perform public.payout_calc_ticket(v_store, 'sale:' || v_past);

  insert into public.web_orders (
    store_id, channel, order_no, payment_id, sku, sale_id, status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents, pack_condition
  ) values (
    v_store, 'ebay', '17-15470-72688', 'ebay:17-15470-72688', '98001', v_past,
    'paid', 'ship', 14499, 0, 0, 14499, 'ok'
  ) returning id into v_order;

  -- New policy for freezes after the gate.
  update public.store_settings
     set value = to_jsonb((1=0))
   where store_id = v_store and key = 'commission_store_absorbs_fees';

  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty, shipping_cents, payment_id)
    values (v_store, '98002', 6000, 0, 'ebay', 'ebay', '2026-12-06T12:00:00Z', 'NEW-1', v_paul, 1, 0, 'ebay:18-15507-58964')
    returning id into v_new;
  insert into public.channel_orders (
    store_id, provider, order_id, sale_id, sku, item_cents, fee_cents, fee_source, ship_label_cents, ship_label_source
  ) values (
    v_store, 'ebay', '18-15507-58964', v_new, '98002', 6000, 864, 'actual', null, null
  );
  insert into public.web_orders (
    store_id, channel, order_no, payment_id, sku, sale_id, status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents, pack_condition
  ) values (
    v_store, 'ebay', '18-15507-58964', 'ebay:18-15507-58964', '98002', v_new,
    'paid', 'ship', 6000, 0, 0, 6000, 'ok'
  );
  perform public.payout_refreeze_ticket(v_store, 'sale:' || v_new);

  perform set_config('test.store', v_store::text, (1=1));
  perform set_config('test.paul', v_paul::text, (1=1));
  perform set_config('test.past', v_past::text, (1=1));
  perform set_config('test.new', v_new::text, (1=1));
  perform set_config('test.order', v_order::text, (1=1));
end $$;

select ok(
  public.ebay_shipping_label_ready(current_setting('test.past')::bigint),
  'past Nest-era eBay is label-ready without a purchased label'
);

select is(
  (select absorb_fees from public.sale_payout_tickets
    where store_id = current_setting('test.store')::uuid
      and ticket_key = 'sale:' || current_setting('test.past')),
  (1=1),
  'past Nest ticket keeps absorb_fees on'
);

select is(
  (select fees_cents from public.sale_payout_lines
    where sale_id = current_setting('test.past')::bigint),
  1480,
  'past Nest payout line stores marketplace fees for absorb math'
);

select is(
  (select amount_cents from public.sale_commissions
    where sale_id = current_setting('test.past')::bigint
      and employee_id = current_setting('test.paul')::uuid),
  round((14499 - 3100) * 0.30)::int,
  'past Nest sale still absorbs marketplace fees (1480 not deducted)'
);

select ok(
  not public.ebay_shipping_label_ready(current_setting('test.new')::bigint),
  'post-gate unlabeled eBay is not label-ready'
);

select is(
  (select amount_cents from public.sale_commissions
    where sale_id = current_setting('test.new')::bigint
      and employee_id = current_setting('test.paul')::uuid),
  round((6000 - 864 - 860) * 0.30)::int,
  'post-gate unlabeled eBay commission pays without a label'
);

select is(
  (select absorb_fees from public.sale_payout_tickets
    where store_id = current_setting('test.store')::uuid
      and ticket_key = 'sale:' || current_setting('test.new')),
  (1=0),
  'new freeze stamps absorb_fees off'
);

select set_config('request.jwt.claim.sub', current_setting('test.paul'), (1=1));
select set_config('request.jwt.claim.role', 'authenticated', (1=1));

select lives_ok(
  format('select public.portal_set_order_label_cost(%L::uuid, 690)', current_setting('test.order')),
  'recording a Nest label cost succeeds'
);

select is(
  (select coalesce(ship_cost_cents, 0) from public.sale_ledger where id = current_setting('test.past')::bigint),
  690,
  'Nest label lands on the sale ledger'
);

select is(
  (select amount_cents from public.sale_commissions
    where sale_id = current_setting('test.past')::bigint
      and employee_id = current_setting('test.paul')::uuid),
  round((14499 - 690 - 3100) * 0.30)::int,
  'Nest label purchase updates the frozen payout'
);

do $$
begin
  update public.channel_orders
     set ship_label_cents = 500, ship_label_source = 'ebay'
   where sale_id = current_setting('test.new')::bigint;
  perform public.payout_refreeze_ticket(
    current_setting('test.store')::uuid,
    'sale:' || current_setting('test.new')
  );
end $$;

select ok(
  public.ebay_shipping_label_ready(current_setting('test.new')::bigint),
  'post-gate eBay becomes ready after a real label'
);

select is(
  (select amount_cents from public.sale_commissions
    where sale_id = current_setting('test.new')::bigint
      and employee_id = current_setting('test.paul')::uuid),
  round((6000 - 864 - 500 - 860) * 0.30)::int,
  'new sale commissions deduct marketplace fees and label'
);

select * from finish();
rollback;
