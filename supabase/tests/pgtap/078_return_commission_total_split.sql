-- Refund clawbacks undo earned commission × (refund/price), not % of refund total.
-- Brooke with 0 in-store commission gets no clawback row.
begin;
select plan(6);
set constraints all immediate;

do $$
declare
  v_store uuid;
  v_paul uuid := gen_random_uuid();
  v_jacob uuid := gen_random_uuid();
  v_brooke uuid := gen_random_uuid();
  v_sale bigint;
  v_return uuid;
begin
  insert into auth.users (id) values (v_paul), (v_jacob), (v_brooke);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner'),
    (v_jacob, v_store, 'Jacob', 'staff'),
    (v_brooke, v_store, 'Brooke', 'staff');
  perform public.seed_store_settings(v_store, 'Return earned clawback');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.store_settings (store_id, key, value) values
    (v_store, 'online_channels', '["website","ebay"]'),
    (v_store, 'online_payout_pct', '30'),
    (v_store, 'online_jacob_pct', '10'),
    (v_store, 'online_brooke_pct', '10'),
    (v_store, 'online_payout_employee_id', to_jsonb(v_paul::text))
  on conflict (store_id, key) do update set value = excluded.value;
  insert into public.store_payout_people (store_id, slot, employee_id) values
    (v_store, 'paul', v_paul),
    (v_store, 'jacob', v_jacob),
    (v_store, 'brooke', v_brooke);
  insert into public.portal_payout_rules (store_id, employee_id, method, rate) values
    (v_store, v_paul, 'percent_profit', 10),
    (v_store, v_jacob, 'percent_profit', 20),
    (v_store, v_brooke, 'percent_profit', 0);
  insert into public.sku_ledger (sku, issued_at, store_id) values ('97401', now(), v_store);
  insert into public.units (sku, brand, title, ask_cents, acquisition_cost_cents, state, store_id, received_at, updated_at)
  values ('97401', 'Hayward', 'Pool filter', 6999, 2000, 'sold', v_store, now(), now());
  -- In-store: Paul 10% of $45 profit = $4.50, Jacob 20% = $9.00, Brooke $0.
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty)
  values (v_store, '97401', 6500, 0, 'floor', 'cash', now(), 'RET-EARN-1', v_paul, 1)
  returning id into v_sale;
  perform public.payout_snapshot_sale(v_sale);
  insert into public.returns (store_id, sku, sale_id, channel, reason, status, refund_cents, refunded_at, created_at)
  values (v_store, '97401', v_sale, 'floor', 'other', 'received', 6500, now(), now())
  returning id into v_return;
  update public.sales set buyer_keep_refund_cents = 6500 where id = v_sale;
  perform public.return_post_commission_undo(v_return);
  perform set_config('test.store', v_store::text, (1=1));
  perform set_config('test.paul', v_paul::text, (1=1));
  perform set_config('test.jacob', v_jacob::text, (1=1));
  perform set_config('test.brooke', v_brooke::text, (1=1));
  perform set_config('test.return', v_return::text, (1=1));
  perform set_config('test.sale', v_sale::text, (1=1));
end $$;

select is(
  (select amount_cents from public.portal_payout_adjustments
    where return_id = current_setting('test.return')::uuid
      and employee_id = current_setting('test.paul')::uuid),
  -450,
  'Paul clawback is his earned in-store commission on a full refund'
);

select is(
  (select amount_cents from public.portal_payout_adjustments
    where return_id = current_setting('test.return')::uuid
      and employee_id = current_setting('test.jacob')::uuid),
  -900,
  'Jacob clawback is his earned in-store commission on a full refund'
);

select is(
  (select count(*)::int from public.portal_payout_adjustments
    where return_id = current_setting('test.return')::uuid
      and employee_id = current_setting('test.brooke')::uuid
      and reason like 'Refund SKU % · undoes the commission%'),
  0,
  'Brooke with $0 earned commission is not clawed'
);

select is(
  (select count(*)::int from public.portal_payout_adjustments
    where return_id = current_setting('test.return')::uuid
      and reason like 'Refund SKU % · undoes the commission%'),
  2,
  'only people who earned commission get clawback rows'
);

select ok(
  (select amount_cents from public.sale_commissions
    where sale_id = current_setting('test.sale')::bigint
      and employee_id = current_setting('test.jacob')::uuid) > 0,
  'earned sale commission stays on the sale (undo is the clawback line)'
);

select is(
  (select buyer_keep_refund_cents from public.sales where id = current_setting('test.sale')::bigint),
  6500,
  'owner profit still drops by the refund total'
);

select * from finish();
rollback;
