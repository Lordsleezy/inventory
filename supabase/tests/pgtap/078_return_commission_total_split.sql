-- Refund clawbacks are 30/10/10 of refund TOTAL for Paul/Jacob/Brooke.
-- Steve has no adjustment (residual). In-store returns hit the same split.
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
  perform public.seed_store_settings(v_store, 'Return total split');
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
  -- In-store sale: Brooke earns 0 on the sale, but still takes 10% of a refund total.
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at, receipt_no, actor_id, qty)
  values (v_store, '97401', 6500, 0, 'floor', 'cash', now(), 'RET-TOTAL-1', v_paul, 1)
  returning id into v_sale;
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
  -1950,
  'Paul clawback is 30% of the $65 refund'
);

select is(
  (select amount_cents from public.portal_payout_adjustments
    where return_id = current_setting('test.return')::uuid
      and employee_id = current_setting('test.jacob')::uuid),
  -650,
  'Jacob clawback is 10% of the $65 refund'
);

select is(
  (select amount_cents from public.portal_payout_adjustments
    where return_id = current_setting('test.return')::uuid
      and employee_id = current_setting('test.brooke')::uuid),
  -650,
  'Brooke clawback is 10% of the $65 refund even when in-store commission was 0'
);

select is(
  (select count(*)::int from public.portal_payout_adjustments
    where return_id = current_setting('test.return')::uuid
      and reason like 'Refund SKU % · undoes the commission%'),
  3,
  'only Paul/Jacob/Brooke get refund clawback rows (Steve is residual)'
);

select ok(
  (select amount_cents from public.sale_commissions
    where sale_id = current_setting('test.sale')::bigint
      and employee_id = current_setting('test.jacob')::uuid) > 0,
  'earned sale commission stays on the sale'
);

select is(
  (select buyer_keep_refund_cents from public.sales where id = current_setting('test.sale')::bigint),
  6500,
  'owner profit still drops by the refund total'
);

select * from finish();
rollback;
