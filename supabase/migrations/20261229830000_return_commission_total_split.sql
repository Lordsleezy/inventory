-- Returns claw commission from the refund TOTAL (not frozen profit):
-- Paul 30%, Jacob 10%, Brooke 10%. Steve absorbs the rest (no adjustment row).
-- Applies to every refunded return going forward; re-runs undoes on open refunds.

begin;

create or replace function public.return_post_commission_undo(p_return_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.returns;
  s public.sales;
  v_price int;
  v_refund int;
  v_paul uuid;
  v_jacob uuid;
  v_brooke uuid;
  v_emp uuid;
  v_pct numeric;
  v_rev int;
  v_ticket text;
  v_rows jsonb := '[]'::jsonb;
begin
  select * into r from public.returns where id = p_return_id for update;
  if not found or r.sale_id is null then
    return jsonb_build_object('ok', (1=0), 'note', 'no_sale');
  end if;
  select * into s from public.sales where id = r.sale_id and store_id = r.store_id for update;
  if not found then return jsonb_build_object('ok', (1=0), 'note', 'sale_missing'); end if;
  if s.voided_at is not null then
    return jsonb_build_object('ok', (1=0), 'note', 'sale_voided');
  end if;

  v_price := greatest(coalesce(s.price_cents, 0), 0);
  v_refund := coalesce(nullif(s.buyer_keep_refund_cents, 0), coalesce(r.refund_cents, 0));
  if v_price > 0 then v_refund := least(v_refund, v_price); end if;
  if v_refund <= 0 then
    delete from public.portal_payout_adjustments
     where return_id = r.id
       and reason like 'Refund SKU % · undoes the commission%';
    return jsonb_build_object('ok', (1=1), 'note', 'no_refund');
  end if;

  update public.sales set buyer_keep_refund_cents = v_refund where id = s.id;
  -- Keep earned sale commissions; undoes live only on portal_payout_adjustments.
  perform public.payout_refreeze_sale(s.id);
  v_ticket := coalesce(s.ticket_id::text, 'sale:' || s.id::text);
  v_paul := public.payout_slot_employee(r.store_id, 'paul');
  v_jacob := public.payout_slot_employee(r.store_id, 'jacob');
  v_brooke := public.payout_slot_employee(r.store_id, 'brooke');

  -- Drop prior undo rows for this return (including people who no longer get a cut).
  delete from public.portal_payout_adjustments
   where return_id = r.id
     and reason like 'Refund SKU % · undoes the commission%';

  for v_emp, v_pct in
    select * from (values
      (v_paul, 30::numeric),
      (v_jacob, 10::numeric),
      (v_brooke, 10::numeric)
    ) as cuts(emp, pct)
    where emp is not null
  loop
    v_rev := round(v_refund::numeric * v_pct / 100.0)::int;
    if v_rev = 0 then continue; end if;
    insert into public.portal_payout_adjustments (
      store_id, employee_id, amount_cents, reason, return_id, sale_id, ticket_key,
      sale_commission_cents, created_by
    ) values (
      r.store_id, v_emp, -v_rev,
      format(
        'Refund SKU %s · undoes the commission · %s%% of %s cents refunded · return %s',
        r.sku, trim(to_char(v_pct, '999')), v_refund, r.id::text
      ),
      r.id, s.id, v_ticket, 0, auth.uid()
    )
    on conflict (store_id, return_id, employee_id) do update set
      amount_cents = excluded.amount_cents,
      reason = excluded.reason,
      sale_id = excluded.sale_id,
      ticket_key = excluded.ticket_key,
      sale_commission_cents = 0,
      created_at = now();
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'employee_id', v_emp, 'pct', v_pct, 'undo_cents', -v_rev
    ));
  end loop;

  return jsonb_build_object(
    'ok', (1=1),
    'refund_cents', v_refund,
    'split', jsonb_build_object('paul_pct', 30, 'jacob_pct', 10, 'brooke_pct', 10, 'steve_rest', (1=1)),
    'adjustments', v_rows
  );
end $$;

revoke all on function public.return_post_commission_undo(uuid) from public, anon, authenticated;
grant execute on function public.return_post_commission_undo(uuid) to service_role;

-- Re-post undoes for every return that already carries a refund so today's
-- filter return (and other open refunds) pick up the total-% split.
do $$
declare
  r record;
begin
  for r in
    select ret.id
      from public.returns ret
      join public.sales s on s.id = ret.sale_id and s.store_id = ret.store_id
     where ret.sale_id is not null
       and s.voided_at is null
       and greatest(coalesce(s.buyer_keep_refund_cents, 0), coalesce(ret.refund_cents, 0)) > 0
     order by ret.created_at, ret.id
  loop
    perform public.return_post_commission_undo(r.id);
  end loop;
end $$;

commit;
