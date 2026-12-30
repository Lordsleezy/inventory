-- eBay lots listed under a combined SKU such as "11869-11863" used to land as
-- unmatched orders: no sale, no stock change, and nothing in phone Live sales.
-- Record one sale per item in the lot, grouped on one ticket.

begin;

-- A lot ships in one box. The label cost sits on the first item only.
create or replace function public.ebay_shipping_label_ready(p_sale_id bigint)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid;
  v_channel text;
  v_sold_at timestamptz;
  v_gate timestamptz;
  v_source text;
  v_ship int;
  v_fulfillment text;
  v_has_order boolean := (1=0);
begin
  select s.store_id, lower(coalesce(s.channel, '')), s.sold_at,
         lower(split_part(coalesce(l.ship_cost_source, 'none'), '|', 1)),
         coalesce(l.ship_cost_cents, 0)
    into v_store, v_channel, v_sold_at, v_source, v_ship
    from public.sales s
    left join public.sale_ledger l on l.id = s.id
   where s.id = p_sale_id;
  if not found then
    return (1=1);
  end if;
  if v_channel is distinct from 'ebay' then
    return (1=1);
  end if;
  -- Gate unset (new/test stores): do not hold. Existing Floor store is stamped at migrate.
  v_gate := public.ebay_payout_label_gate_at(v_store);
  if v_gate is null then
    return (1=1);
  end if;
  if v_sold_at is not null and v_sold_at < v_gate then
    return (1=1);
  end if;
  select lower(coalesce(w.fulfillment, 'ship')) into v_fulfillment
    from public.web_orders w
   where w.sale_id = p_sale_id
   order by w.id desc
   limit 1;
  v_has_order := found;
  -- Pickup / local fulfillment never waits on a shipping label.
  if v_has_order and v_fulfillment is distinct from 'ship' then
    return (1=1);
  end if;
  if v_ship > 0 and v_source in ('ebay', 'marketplace', 'shippo', 'manual') then
    return (1=1);
  end if;
  if exists (
    select 1
      from public.sales me
      join public.sales peer on peer.store_id = me.store_id and peer.ticket_id = me.ticket_id
       and peer.id <> me.id and peer.voided_at is null
      join public.sale_ledger pl on pl.id = peer.id
     where me.id = p_sale_id and me.ticket_id is not null
       and coalesce(pl.ship_cost_cents, 0) > 0
       and lower(split_part(coalesce(pl.ship_cost_source, 'none'), '|', 1)) in ('ebay', 'marketplace', 'shippo', 'manual')
  ) then
    return (1=1);
  end if;
  -- Post-gate eBay with no purchased label stays held (channel-only or ship web_order).
  return (1=0);
end;
$$;

-- Turns an unmatched paid eBay order whose SKU joins several Floor SKUs into
-- real sales. Anything that is not a clean, fully available lot is left alone.
create or replace function public.floor_record_ebay_lot_sale(p_store uuid, p_order text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.web_orders;
  u public.units;
  v_sale public.sales;
  v_parts text[];
  v_n int;
  v_i int;
  v_weight bigint;
  v_total bigint := 0;
  v_cum bigint := 0;
  v_prev int := 0;
  v_upto int;
  v_share int;
  v_ticket uuid := gen_random_uuid();
  v_pay text := 'ebay:' || p_order;
  v_at timestamptz;
  v_lead bigint;
  v_sales bigint[] := '{}';
  v_sold_out text[] := '{}';
  v_payment text;
  v_even boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role_required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_store::text || ':ebay:' || p_order, 0));

  select * into o from public.web_orders
   where store_id = p_store and channel = 'ebay' and order_no = p_order and payment_id = v_pay
   for update;
  if not found or o.sale_id is not null or o.match_status <> 'unmatched' or o.status <> 'paid'
     or o.canceled_at is not null or coalesce(o.item_cents, 0) <= 0
     or o.sku !~ '^[0-9]{4,8}(-[0-9]{4,8})+$' then
    return jsonb_build_object('recorded', (1=0), 'reason', 'not_an_open_lot');
  end if;
  -- Only split an untouched order so packing and label progress stays intact.
  if o.shipped_at is not null or o.packaged_at is not null or o.delivered_at is not null
     or o.label_purchased_at is not null or o.label_uploaded_at is not null
     or o.label_url is not null or o.label_storage_path is not null
     or nullif(btrim(coalesce(o.tracking_number, '')), '') is not null then
    return jsonb_build_object('recorded', (1=0), 'reason', 'already_in_progress');
  end if;
  if exists (select 1 from public.units where sku = o.sku) then
    return jsonb_build_object('recorded', (1=0), 'reason', 'sku_exists');
  end if;
  if exists (select 1 from public.sales s where s.store_id = p_store and s.channel = 'ebay'
              and (s.payment_id = v_pay or s.payment_id like v_pay || ':%')) then
    return jsonb_build_object('recorded', (1=0), 'reason', 'sale_history_exists');
  end if;

  v_parts := string_to_array(o.sku, '-');
  v_n := cardinality(v_parts);
  if (select count(distinct x) from unnest(v_parts) x) <> v_n then
    return jsonb_build_object('recorded', (1=0), 'reason', 'duplicate_sku');
  end if;
  perform 1 from public.units where store_id = p_store and sku = any (v_parts) order by sku for update;
  if (select count(*) from public.units where store_id = p_store and sku = any (v_parts)) <> v_n then
    return jsonb_build_object('recorded', (1=0), 'reason', 'unknown_sku');
  end if;
  if exists (select 1 from public.units x where x.store_id = p_store and x.sku = any (v_parts)
              and (x.state <> 'available'
                   or (coalesce(x.is_stocked, (1=0)) and public.channel_available_qty(p_store, x.sku) < o.line_qty)
                   or (not coalesce(x.is_stocked, (1=0)) and o.line_qty <> 1))) then
    return jsonb_build_object('recorded', (1=0), 'reason', 'item_unavailable');
  end if;

  select coalesce(sum(greatest(coalesce(ask_cents, 0), 0)), 0), bool_or(coalesce(ask_cents, 0) <= 0)
    into v_total, v_even
    from public.units where store_id = p_store and sku = any (v_parts);
  if v_even then v_total := v_n; end if;

  perform set_config('floor.store_id', p_store::text, (1=1));
  v_at := coalesce(o.paid_at, o.created_at, now());

  for v_i in 1 .. v_n loop
    select * into u from public.units where store_id = p_store and sku = v_parts[v_i];
    v_weight := case when v_even then 1 else u.ask_cents end;
    v_cum := v_cum + v_weight;
    v_upto := round(o.item_cents::numeric * v_cum / v_total)::int;
    v_share := v_upto - v_prev;
    v_prev := v_upto;
    v_payment := case when v_i = 1 then v_pay else v_pay || ':lot:' || u.sku end;

    v_sale := public.finalize_sale_qty(
      p_sku => u.sku, p_channel => 'ebay', p_price_cents => v_share, p_qty => o.line_qty,
      p_payment_method => 'ebay', p_payment_id => v_payment,
      p_note => 'eBay lot ' || o.sku, p_tax_cents => 0);
    update public.sales set ticket_id = v_ticket, sold_at = v_at where id = v_sale.id;
    v_sales := v_sales || v_sale.id;

    if v_i = 1 then
      v_lead := v_sale.id;
      update public.web_orders set sku = u.sku, sale_id = v_sale.id, match_status = 'matched',
        item_cents = v_share, total_cents = v_share + coalesce(o.shipping_cents, 0) + coalesce(o.tax_cents, 0),
        updated_at = now()
       where id = o.id;
      -- One channel row carries the whole order's eBay fee and label cost.
      update public.channel_orders set sale_id = v_sale.id
       where store_id = p_store and provider = 'ebay' and order_id = p_order;
    else
      insert into public.web_orders (store_id, sku, sale_id, status, channel, fulfillment, order_no,
        paid_at, created_at, pickup_deadline, ship_by, buyer_name, buyer_email, buyer_phone,
        ship_line1, ship_line2, ship_city, ship_region, ship_postal, ship_country,
        item_cents, shipping_cents, tax_cents, total_cents, payment_id, payment_env,
        ebay_seller_username, match_status, marketplace_fee_cents, marketplace_title, line_qty)
      values (p_store, u.sku, v_sale.id, 'paid', 'ebay', o.fulfillment, o.order_no,
        o.paid_at, o.created_at, o.pickup_deadline, o.ship_by, o.buyer_name, o.buyer_email, o.buyer_phone,
        o.ship_line1, o.ship_line2, o.ship_city, o.ship_region, o.ship_postal, o.ship_country,
        v_share, 0, 0, v_share, v_payment, o.payment_env,
        o.ebay_seller_username, 'matched', 0, o.marketplace_title, o.line_qty);
    end if;

    -- The single-item eBay listing is separate from the lot, so it must end too.
    if exists (select 1 from public.units x where x.store_id = p_store and x.sku = u.sku
                and (x.state = 'sold' or coalesce(x.qty_on_hand, 0) <= 0)) then
      v_sold_out := v_sold_out || u.sku;
      insert into public.delist_tasks (store_id, sku, channel, sale_id, nag_after)
      select p_store, u.sku, 'ebay', v_sale.id, now() + interval '15 minutes'
        from public.listings l
       where l.store_id = p_store and l.sku = u.sku and l.channel = 'ebay' and l.status = 'listed'
         and not exists (select 1 from public.delist_tasks d
                          where d.store_id = p_store and d.sku = u.sku and d.channel = 'ebay' and d.completed_at is null);
    end if;
  end loop;

  return jsonb_build_object('recorded', (1=1), 'sale_id', v_lead, 'sale_ids', to_jsonb(v_sales),
    'skus', to_jsonb(v_parts), 'sold_out', to_jsonb(v_sold_out), 'ticket_id', v_ticket);
end;
$$;

revoke all on function public.floor_record_ebay_lot_sale(uuid, text) from public, anon, authenticated;
grant execute on function public.floor_record_ebay_lot_sale(uuid, text) to service_role;

-- Unmatched orders for Live sales: skip canceled orders and include the eBay fee.
create or replace function public.portal_unmatched_orders(
  p_from timestamptz,
  p_to timestamptz
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := public.portal_store_id();
begin
  if v_store is null then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(x order by x->>'at' desc)
    from (
      select jsonb_build_object(
        'id', o.id,
        'ticket_key', 'unmatched:' || o.id::text,
        'order_no', o.order_no,
        'sku', o.sku,
        'title', coalesce(
          nullif(btrim(o.marketplace_title), ''),
          nullif(btrim(u.title), ''),
          nullif(btrim(concat_ws(' ', u.brand, u.model)), ''),
          initcap(coalesce(o.channel, 'marketplace')) || ' sale'
        ),
        'channel', lower(coalesce(o.channel, 'other')),
        'at', coalesce(o.paid_at, o.created_at),
        'price_cents', coalesce(o.item_cents, 0),
        'tax_cents', coalesce(o.tax_cents, 0),
        'shipping_cents', coalesce(o.shipping_cents, 0),
        'total_cents', coalesce(o.total_cents, o.item_cents, 0),
        'buyer_name', o.buyer_name,
        'buyer_email', o.buyer_email,
        'match_status', o.match_status,
        'fee_cents', coalesce(o.marketplace_fee_cents, 0),
        'marketplace_url', case
          when lower(o.channel) = 'ebay' and o.order_no is not null
            then 'https://www.ebay.com/mesh/ord/details?orderid=' || o.order_no
          when lower(o.channel) = 'depop' and o.order_no is not null
            then 'https://www.depop.com/sellinghub/sold/'
          when lower(o.channel) = 'mercari' and o.order_no is not null
            then 'https://www.mercari.com/mypage/listings/sold/'
          else null
        end
      ) as x
      from public.web_orders o
      left join public.units u
        on u.store_id = o.store_id
       and u.sku = o.sku
       and o.sku <> 'UNMATCHED'
      where o.store_id = v_store
        and o.sale_id is null
        and o.match_status in ('unmatched', 'already_sold')
        and o.status = 'paid'
        and coalesce(o.payment_env, 'production') <> 'sandbox'
        and lower(coalesce(o.order_no, '')) not like 'sandbox%'
        and coalesce(o.paid_at, o.created_at) >= p_from
        and coalesce(o.paid_at, o.created_at) < p_to
    ) q
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.portal_unmatched_orders(timestamptz, timestamptz) from public, anon;
grant execute on function public.portal_unmatched_orders(timestamptz, timestamptz) to authenticated;

commit;
