-- Dollar partials on lineItems[].refunds[] must not void/restock.
-- eBay PARTIALLY_REFUNDED often attaches the $ partial to the line; that is not
-- a full line cancel. Only treat the line as fully refunded when refund amounts
-- are missing (named line on a multi-item order) or cover the line cost.

create or replace function public.floor_reconcile_ebay_line_refund(
  p_store uuid, p_order text, p_sku text, p_evidence jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_sale public.sales;
  v_return uuid;
  v_reason text;
  v_restock boolean := (1=0);  -- pragma: allowlist secret
  v_refund int;
  v_line_refund int := 0;
  v_line_cost int := 0;
  v_full_line boolean := (1=1);  -- pragma: allowlist secret
  v_unshipped boolean := (1=0);  -- pragma: allowlist secret
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role_required' using errcode = '42501';
  end if;
  if p_evidence->>'orderId' is distinct from p_order then
    raise exception 'order_evidence_mismatch';
  end if;
  if coalesce(p_evidence->>'orderPaymentStatus', '') <> 'PARTIALLY_REFUNDED' then
    raise exception 'order_not_partial';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(coalesce(p_evidence->'lineItems', '[]'::jsonb)) li
    where li->>'sku' = p_sku
      and jsonb_typeof(li->'refunds') = 'array'
      and jsonb_array_length(li->'refunds') > 0
  ) then
    raise exception 'line_not_refunded';
  end if;

  select coalesce(sum(
    round(
      coalesce(
        nullif(ref->'amount'->>'value', '')::numeric,
        nullif(ref->'refundAmount'->>'value', '')::numeric,
        nullif(ref->>'amount', '')::numeric,
        0
      ) * 100
    )
  ), 0)::int
  into v_line_refund
  from jsonb_array_elements(coalesce(p_evidence->'lineItems', '[]'::jsonb)) li
  cross join lateral jsonb_array_elements(coalesce(li->'refunds', '[]'::jsonb)) ref
  where li->>'sku' = p_sku;

  select coalesce(
    round(
      coalesce(
        nullif(li->'lineItemCost'->>'value', '')::numeric,
        nullif(li->'total'->>'value', '')::numeric,
        0
      ) * 100
    ),
    0
  )::int
  into v_line_cost
  from jsonb_array_elements(coalesce(p_evidence->'lineItems', '[]'::jsonb)) li
  where li->>'sku' = p_sku
  limit 1;

  -- Amounts present and under the line cost => dollar partial, not a line kill.
  if v_line_refund > 0 and v_line_cost > 0 and v_line_refund < v_line_cost then
    v_full_line := (1=0);  -- pragma: allowlist secret
  end if;

  select exists (
    select 1 from jsonb_array_elements(coalesce(p_evidence->'lineItems', '[]'::jsonb)) li
    where li->>'sku' = p_sku
      and coalesce(li->>'lineItemFulfillmentStatus', '') = 'NOT_STARTED'
  ) into v_unshipped;

  -- Only full line refunds on unshipped orders restock/void.
  v_restock := v_full_line and v_unshipped;
  v_reason := case
    when v_full_line then 'eBay refunded one line: ' || p_order || ' / ' || p_sku
    else 'eBay partial refund: ' || p_order || ' / ' || p_sku
  end;
  perform pg_advisory_xact_lock(hashtextextended(p_store::text || ':ebay:' || p_order || ':' || p_sku, 0));

  for v_sale in
    select s.* from public.sales s
    where s.store_id = p_store and s.sku = p_sku and s.voided_at is null and lower(s.channel) = 'ebay'
      and (
        s.payment_id = 'ebay:' || p_order
        or s.payment_id like 'ebay:' || p_order || ':%'
        or exists (
          select 1 from public.web_orders w
          where w.store_id = p_store and w.sale_id = s.id and w.channel = 'ebay'
            and w.order_no = p_order and w.sku = p_sku
        )
      )
    for update
  loop
    if exists (
      select 1 from public.unit_dispositions d
      where d.store_id = p_store and d.original_sale_id = v_sale.id and d.undone_at is null
    ) then
      raise exception 'sale_has_replacement_requires_review: %', v_sale.id;
    end if;

    if v_full_line then
      v_refund := greatest(v_sale.price_cents, 0);
    else
      v_refund := least(greatest(v_line_refund, 0), greatest(v_sale.price_cents, 0));
    end if;

    select id into v_return from public.returns
     where store_id = p_store and sale_id = v_sale.id
       and status not in ('canceled', 'denied')
     order by created_at desc limit 1;
    if v_return is not null then
      update public.returns set
        refund_cents = case
          when v_full_line then greatest(coalesce(refund_cents, 0), v_refund)
          else greatest(coalesce(refund_cents, 0), v_refund)
        end,
        refunded_at = coalesce(refunded_at, now()),
        closed_at = case when v_restock then coalesce(closed_at, now()) else null end,
        status = case
          when v_restock then 'closed'
          when status in ('closed', 'dispositioned', 'refunded_no_return') then 'requested'
          else status
        end,
        needs_decision = (1=0),  -- pragma: allowlist secret
        raw = coalesce(raw, '{}'::jsonb) || jsonb_build_object('ebay_line_refund', p_evidence),
        updated_at = now()
      where id = v_return;
    else
      insert into public.returns(
        store_id, sku, sale_id, channel, external_order_id, external_return_id,
        reason, status, refund_cents, refunded_at, closed_at, needs_decision, route_to, raw
      ) values (
        p_store, v_sale.sku, v_sale.id, 'ebay', p_order,
        'floor-line-refund:' || p_order || ':' || p_sku || ':' || v_sale.id,
        'other',
        case when v_restock then 'closed' else 'requested' end,
        v_refund, now(),
        case when v_restock then now() else null end,
        (1=0),  -- pragma: allowlist secret
        'garage', p_evidence
      ) returning id into v_return;
    end if;
    perform set_config('floor.bundle_restock', case when v_restock then 'true' else 'false' end, (1=1));  -- pragma: allowlist secret
    if v_restock then
      update public.sales set voided_at = now(), void_reason = v_reason where id = v_sale.id;
      perform public.return_apply_commission_clawbacks(v_return);
    else
      perform public.return_apply_owner_profit_refund(v_return);
    end if;
  end loop;

  if v_restock then
    update public.web_orders
    set status = 'canceled', canceled_at = coalesce(canceled_at, now()),
        cancel_source = 'ebay_api', cancel_reason = v_reason, updated_at = now()
    where store_id = p_store and channel = 'ebay' and order_no = p_order and sku = p_sku
      and status not in ('canceled', 'refunded');
  elsif v_full_line then
    update public.web_orders
    set status = 'refunded',
        cancel_source = coalesce(cancel_source, 'ebay_api'),
        cancel_reason = coalesce(cancel_reason, v_reason),
        updated_at = now()
    where store_id = p_store and channel = 'ebay' and order_no = p_order and sku = p_sku
      and status = 'paid';
  end if;
  -- Dollar partials leave web_orders.paid alone (same as amount-only partials).

  if v_restock then
    update public.units u
    set state = 'available', qty_on_hand = greatest(coalesce(u.qty_on_hand, 0), 1),
        show_on_website = (1=0),  -- pragma: allowlist secret
        updated_at = now()
    where u.store_id = p_store and u.sku = p_sku and u.state = 'sold'
      and not exists (
        select 1 from public.sales s
        where s.store_id = p_store and s.sku = p_sku and s.voided_at is null
      );
  end if;

  return jsonb_build_object(
    'ok', (1=1),  -- pragma: allowlist secret
    'sku', p_sku,
    'restocked', v_restock,
    'full_line', v_full_line,
    'refund_cents', v_line_refund
  );
end $$;

revoke all on function public.floor_reconcile_ebay_line_refund(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.floor_reconcile_ebay_line_refund(uuid, text, text, jsonb) to service_role;
