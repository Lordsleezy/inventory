-- Jacob and Brooke can open Receipts. Cost and profit stay off their copy.
-- Other clerks still cannot.

begin;

create or replace function public.portal_receipts(p_query text default null, p_limit integer default 100, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_name text;
  v_money boolean := public.portal_financial_access();
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 500));
  v_offset int := greatest(0, coalesce(p_offset, 0));
  v_total int;
  v_rows jsonb;
begin
  if v_store is null or auth.uid() is null then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  select s.display_name into v_name
  from public.staff s
  where s.user_id = auth.uid() and s.store_id = v_store and s.deactivated_at is null;
  if not (
    v_money
    or v_name ~* '\mjacob\M'
    or v_name ~* '\mbrooke\M'
    or exists (
      select 1 from public.store_payout_people p
      where p.store_id = v_store and p.employee_id = auth.uid() and p.slot in ('jacob', 'brooke')
    )
  ) then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  select count(*)::int into v_total
  from (
    select coalesce(s.ticket_id::text, 'sale:' || s.id::text) as ticket_key
    from public.sales s
    left join public.units u on u.store_id = s.store_id and u.sku = s.sku
    left join lateral (
      select w.order_no, w.buyer_name, w.buyer_email
      from public.web_orders w where w.sale_id = s.id order by w.created_at limit 1
    ) wo on true
    where s.store_id = v_store and s.voided_at is null
      and (
        v_q is null
        or s.receipt_no ilike '%' || v_q || '%'
        or s.sku = v_q
        or lower(s.channel) = lower(v_q)
        or u.brand ilike '%' || v_q || '%'
        or u.model ilike '%' || v_q || '%'
        or u.title ilike '%' || v_q || '%'
        or wo.order_no ilike '%' || v_q || '%'
        or wo.buyer_name ilike '%' || v_q || '%'
        or wo.buyer_email ilike '%' || v_q || '%'
      )
    group by 1

    union all

    select 'unmatched:' || o.id::text
    from public.web_orders o
    where o.store_id = v_store
      and o.sale_id is null
      and o.match_status in ('unmatched', 'already_sold')
      and (o.status = 'paid' or o.paid_at is not null)
      and coalesce(o.payment_env, 'production') <> 'sandbox'
      and lower(coalesce(o.order_no, '')) not like 'sandbox%'
      and (
        v_q is null
        or o.order_no ilike '%' || v_q || '%'
        or o.sku = v_q
        or lower(o.channel) = lower(v_q)
        or o.marketplace_title ilike '%' || v_q || '%'
        or o.buyer_name ilike '%' || v_q || '%'
        or o.buyer_email ilike '%' || v_q || '%'
      )
  ) t;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.sold_at desc), '[]'::jsonb) into v_rows
  from (
    select * from (
      select
        coalesce(s.ticket_id::text, 'sale:' || s.id::text) as ticket_key,
        coalesce(max(s.receipt_no), max(wo.order_no), min(s.id)::text) as receipt_no,
        min(s.sold_at) as sold_at,
        lower(max(s.channel)) as channel,
        max(s.payment_method) as payment_method,
        max(s.card_brand) as card_brand,
        max(s.card_last4) as card_last4,
        max(te.cash_cents) as cash_cents,
        max(te.card_cents) as card_cents,
        coalesce(
          max(st.display_name),
          case when lower(max(s.channel)) = 'floor' then 'Unknown' else initcap(max(s.channel)) end
        ) as actor_name,
        max(wo.buyer_name) as buyer_name,
        max(wo.buyer_email) as buyer_email,
        max(wo.order_no) as order_no,
        coalesce(sum(s.price_cents), 0)::int as subtotal_cents,
        coalesce(sum(s.tax_cents), 0)::int as tax_cents,
        coalesce(sum(s.card_fee_cents), 0)::int as card_fee_cents,
        coalesce(sum(s.price_cents + coalesce(s.tax_cents, 0) + coalesce(s.card_fee_cents, 0)), 0)::int as total_cents,
        coalesce(sum(coalesce(l.shipping_cents, 0)), 0)::int as shipping_cents,
        coalesce(sum(coalesce(l.channel_fee_cents, 0)), 0)::int as fee_cents,
        coalesce(sum(coalesce(l.ship_cost_cents, 0)), 0)::int as label_cents,
        coalesce(sum(coalesce(l.processing_fee_cents, 0)), 0)::int as processing_cents,
        case when v_money then coalesce(sum(coalesce(l.cost_cents, 0)), 0)::int else 0 end as cost_cents,
        case when v_money then coalesce(sum(coalesce(l.profit_cents, 0)), 0)::int else null end as profit_cents,
        false as needs_sku,
        jsonb_agg(jsonb_build_object(
          'id', s.id,
          'sku', s.sku,
          'title', coalesce(nullif(btrim(concat_ws(' ', u.brand, u.model)), ''), nullif(u.title, ''), 'Item'),
          'condition', u.condition,
          'qty', s.qty,
          'price_cents', s.price_cents,
          'tax_cents', coalesce(s.tax_cents, 0),
          'card_fee_cents', coalesce(s.card_fee_cents, 0),
          'list_price_cents', s.list_price_cents
        ) order by s.id) as lines
      from public.sales s
      left join public.sale_ledger l on l.id = s.id
      left join public.units u on u.store_id = s.store_id and u.sku = s.sku
      left join public.staff st on st.store_id = s.store_id and st.user_id = s.actor_id
      left join public.ticket_extras te on te.store_id = s.store_id and te.ticket_id = s.ticket_id
      left join lateral (
        select w.buyer_name, w.buyer_email, w.order_no
        from public.web_orders w where w.sale_id = s.id order by w.created_at limit 1
      ) wo on true
      where s.store_id = v_store and s.voided_at is null
        and (
          v_q is null
          or s.receipt_no ilike '%' || v_q || '%'
          or s.sku = v_q
          or lower(s.channel) = lower(v_q)
          or u.brand ilike '%' || v_q || '%'
          or u.model ilike '%' || v_q || '%'
          or u.title ilike '%' || v_q || '%'
          or wo.order_no ilike '%' || v_q || '%'
          or wo.buyer_name ilike '%' || v_q || '%'
          or wo.buyer_email ilike '%' || v_q || '%'
        )
      group by coalesce(s.ticket_id::text, 'sale:' || s.id::text)

      union all

      select
        'unmatched:' || o.id::text as ticket_key,
        coalesce(o.order_no, 'UNMATCHED') as receipt_no,
        coalesce(o.paid_at, o.created_at) as sold_at,
        lower(coalesce(o.channel, 'other')) as channel,
        'marketplace'::text as payment_method,
        null::text as card_brand,
        null::text as card_last4,
        null::int as cash_cents,
        null::int as card_cents,
        initcap(coalesce(o.channel, 'marketplace')) as actor_name,
        o.buyer_name,
        o.buyer_email,
        o.order_no,
        coalesce(o.item_cents, 0) as subtotal_cents,
        coalesce(o.tax_cents, 0) as tax_cents,
        0 as card_fee_cents,
        coalesce(o.total_cents, o.item_cents, 0) as total_cents,
        coalesce(o.shipping_cents, 0) as shipping_cents,
        coalesce(o.marketplace_fee_cents, 0) as fee_cents,
        coalesce(o.label_cost_cents, 0) as label_cents,
        0 as processing_cents,
        0 as cost_cents,
        null::int as profit_cents,
        true as needs_sku,
        jsonb_build_array(jsonb_build_object(
          'id', 0,
          'sku', o.sku,
          'title', coalesce(nullif(btrim(o.marketplace_title), ''), 'Unmatched marketplace sale'),
          'condition', null,
          'qty', 1,
          'price_cents', coalesce(o.item_cents, 0),
          'tax_cents', coalesce(o.tax_cents, 0),
          'card_fee_cents', 0,
          'list_price_cents', null
        )) as lines
      from public.web_orders o
      where o.store_id = v_store
        and o.sale_id is null
        and o.match_status in ('unmatched', 'already_sold')
        and (o.status = 'paid' or o.paid_at is not null)
        and coalesce(o.payment_env, 'production') <> 'sandbox'
        and lower(coalesce(o.order_no, '')) not like 'sandbox%'
        and (
          v_q is null
          or o.order_no ilike '%' || v_q || '%'
          or o.sku = v_q
          or lower(o.channel) = lower(v_q)
          or o.marketplace_title ilike '%' || v_q || '%'
          or o.buyer_name ilike '%' || v_q || '%'
          or o.buyer_email ilike '%' || v_q || '%'
        )
    ) all_rows
    order by sold_at desc
    limit v_limit offset v_offset
  ) r;

  return jsonb_build_object('total', v_total, 'rows', coalesce(v_rows, '[]'::jsonb));
end;
$$;

revoke all on function public.portal_receipts(text, integer, integer) from public, anon;
grant execute on function public.portal_receipts(text, integer, integer) to authenticated;

commit;
