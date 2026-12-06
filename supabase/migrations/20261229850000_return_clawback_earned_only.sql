-- Fix return clawbacks: undo only the commission that was earned on the sale
-- (pro-rated by refund/price). Never claw 30/10/10 of the refund dollar total —
-- that made Paul/Jacob/Brooke balances deeply negative after ~20 returns.
-- Rebuilds pre-refund earnings (clear keep-refund → refreeze → snapshot), then
-- re-applies the refund and posts earned×frac undoes. Jacob pre-2026-11-20 amnesty kept.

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
  v_frac numeric;
  v_emp uuid;
  v_jacob uuid;
  v_full int;
  v_rev int;
  v_ticket text;
  v_rows jsonb := '[]'::jsonb;
  v_jacob_undo_after timestamptz := '2026-11-20T00:00:00Z'::timestamptz;
  v_earned jsonb := '{}'::jsonb;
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

  -- Rebuild full (pre-refund) commissions, snapshot them, then stamp the
  -- keep-refund for owner profit — but do NOT refreeze again. Refreezing would
  -- zero the sale commissions and stacking undoes on top double-counts.
  update public.sales set buyer_keep_refund_cents = 0 where id = s.id;
  perform public.payout_refreeze_sale(s.id);

  select coalesce(jsonb_object_agg(c.employee_id::text, c.amount_cents), '{}'::jsonb)
    into v_earned
    from public.sale_commissions c
   where c.sale_id = s.id
     and coalesce(c.amount_cents, 0) > 0;

  update public.sales set buyer_keep_refund_cents = v_refund where id = s.id;

  v_frac := case when v_price <= 0 then 1 else v_refund::numeric / v_price::numeric end;
  v_ticket := coalesce(s.ticket_id::text, 'sale:' || s.id::text);
  v_jacob := public.payout_slot_employee(r.store_id, 'jacob');

  delete from public.portal_payout_adjustments
   where return_id = r.id
     and reason like 'Refund SKU % · undoes the commission%';

  for v_emp in
    select distinct (key)::uuid
      from jsonb_each_text(v_earned)
  loop
    if v_emp is not distinct from v_jacob
       and coalesce(r.created_at, '-infinity'::timestamptz) < v_jacob_undo_after
    then
      continue;
    end if;

    v_full := coalesce((v_earned->>v_emp::text)::int, 0);
    if v_full <= 0 then continue; end if;
    v_rev := round(v_full::numeric * v_frac)::int;
    if v_rev = 0 then continue; end if;

    insert into public.portal_payout_adjustments (
      store_id, employee_id, amount_cents, reason, return_id, sale_id, ticket_key,
      sale_commission_cents, created_by
    ) values (
      r.store_id, v_emp, -v_rev,
      format(
        'Refund SKU %s · undoes the commission · %s cents refunded · return %s',
        r.sku, v_refund, r.id::text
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
      'employee_id', v_emp, 'earned_cents', v_full, 'undo_cents', -v_rev
    ));
  end loop;

  return jsonb_build_object(
    'ok', (1=1),
    'refund_cents', v_refund,
    'frac', v_frac,
    'adjustments', v_rows
  );
end $$;

revoke all on function public.return_post_commission_undo(uuid) from public, anon, authenticated;
grant execute on function public.return_post_commission_undo(uuid) to service_role;

-- Re-post every refunded return so live drops the oversized total-% claws.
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
