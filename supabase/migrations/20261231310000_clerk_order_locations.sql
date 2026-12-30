begin;

-- Traci picks bay and bin orders. Jacob and Brooke pick In Store orders.
-- The pick location matches the Orders card: warehouse stock before In Store,
-- and the saved bin when a sale took the last warehouse unit.

create or replace function public.location_code_is_in_store(p_store uuid, p_code text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select lower(btrim(coalesce(b.name, ''))) = 'in store'
    from public.store_locations l
    left join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
    where l.store_id = p_store and l.code = p_code
  ), false);
$$;

create or replace function public.order_clerk_pick_code(p_store uuid, p_sku text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_codes text[] := '{}';
  v_pick text;
  v_code text;
begin
  if p_sku is null or btrim(p_sku) = '' or p_sku = 'UNMATCHED' then
    return null;
  end if;

  select coalesce(array_agg(s.location_code), '{}') into v_codes
  from public.unit_location_stock s
  where s.store_id = p_store and s.sku = p_sku;

  select p.location_code into v_pick
  from public.unit_pick_locations p
  where p.store_id = p_store and p.sku = p_sku;

  if coalesce(cardinality(v_codes), 0) = 0 and v_pick is not null then
    v_codes := array[v_pick];
  end if;

  if coalesce(cardinality(v_codes), 0) = 0 then
    select m.to_location into v_code
    from public.unit_location_moves m
    where m.store_id = p_store and m.sku = p_sku
    order by m.moved_at desc, m.id desc
    limit 1;
    if v_code is not null then
      v_codes := array[v_code];
    end if;
  end if;

  -- A sale can take the last warehouse unit while other units remain In Store.
  -- Keep the order on the bin the sold unit came from.
  if v_pick is not null
     and not public.location_code_is_in_store(p_store, v_pick)
     and coalesce(cardinality(v_codes), 0) > 0
     and not exists (
       select 1 from unnest(v_codes) as c(code)
       where not public.location_code_is_in_store(p_store, c.code)
     )
     and exists (
       select 1 from public.store_locations l
       where l.store_id = p_store and l.code = v_pick
     )
     and not (v_pick = any (v_codes))
  then
    v_codes := array[v_pick] || v_codes;
  end if;

  select c.code into v_code
  from unnest(v_codes) as c(code)
  order by public.location_code_is_in_store(p_store, c.code),
           (c.code = v_pick) desc,
           c.code
  limit 1;
  return v_code;
end $$;

create or replace function public.clerk_order_scope()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when s.display_name ~* '\mtraci\M' then 'bay'
    when s.display_name ~* '\m(jacob|brooke)\M' then 'instore'
    else null
  end
  from public.staff s
  where s.user_id = auth.uid()
    and s.deactivated_at is null
  limit 1;
$$;

create or replace function public.clerk_can_see_order(p_store uuid, p_sku text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_scope text := public.clerk_order_scope();
  v_code text;
begin
  if v_scope is null then
    return true;
  end if;
  v_code := public.order_clerk_pick_code(p_store, p_sku);
  if v_code is null then
    return false;
  end if;
  if v_scope = 'instore' then
    return public.location_code_is_in_store(p_store, v_code);
  end if;
  return not public.location_code_is_in_store(p_store, v_code);
end $$;

revoke all on function public.location_code_is_in_store(uuid, text) from public, anon;
revoke all on function public.order_clerk_pick_code(uuid, text) from public, anon;
revoke all on function public.clerk_order_scope() from public, anon;
revoke all on function public.clerk_can_see_order(uuid, text) from public, anon;

create or replace function public.portal_web_orders(p_days integer default 90)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_income_pct numeric;
  v_admin boolean := public.portal_is_admin();
  v_see_track boolean := public.portal_is_admin() or public.is_owner();
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  v_income_pct := coalesce(
    (public.store_setting(v_store, 'income_tax_pct', '25'::jsonb) #>> '{}')::numeric,
    25
  );
  return coalesce((select jsonb_agg(
    case
      when v_admin then to_jsonb(x)
      when v_see_track then to_jsonb(x)
        - 'item_cents' - 'shipping_cents' - 'tax_cents' - 'total_cents'
        - 'label_cost_cents' - 'marketplace_fee_cents' - 'fee_cents' - 'fee_source'
        - 'cost_cents' - 'profit_cents' - 'income_tax_cents'
        - 'tax_collected_cents' - 'tax_owed_cents' - 'shipping_rate'
      else to_jsonb(x)
        - 'item_cents' - 'shipping_cents' - 'tax_cents' - 'total_cents'
        - 'label_cost_cents' - 'marketplace_fee_cents' - 'fee_cents' - 'fee_source'
        - 'cost_cents' - 'profit_cents' - 'income_tax_cents'
        - 'tax_collected_cents' - 'tax_owed_cents' - 'shipping_rate'
        - 'tracking_number' - 'marketplace_tracking_number' - 'tracking_url' - 'label_url'
    end
    order by x.created_at desc) from (
    select o.id, o.order_no, o.sku, greatest(coalesce(o.line_qty, 1), 1) as line_qty, o.status, o.fulfillment, o.channel,
      o.buyer_name, o.buyer_email, o.buyer_phone,
      nullif(btrim(ebay_buyer.buyer_username), '') as buyer_username,
      o.ship_line1, o.ship_line2, o.ship_city, o.ship_region, o.ship_postal,
      o.item_cents, o.shipping_cents, o.tax_cents, o.total_cents,
      o.payment_id, o.refund_id, o.payment_env, o.created_at, o.paid_at,
      o.pickup_deadline, o.picked_up_at, o.picked_up_by,
      o.boxed_at, o.shipped_at, o.delivered_at,
      o.packaged_at, o.packaged_by, o.packaged_by_name, o.packaged_initials,
      o.shipped_by, o.shipped_by_name, o.delivered_by, o.delivered_by_name,
      o.scanned_out_at, o.scanned_out_by_name,
      o.tracking_number, o.tracking_url, o.carrier, o.service, o.shipping_rate, o.label_url,
      o.label_purchased_at, o.label_cost_cents, o.refund_requested_at,
      o.label_storage_path, o.label_file_name, o.label_mime, o.label_uploaded_at, o.label_origin,
      o.tracking_status, o.tracking_exception, o.tracking_needs_entry, o.shippo_track_id,
      o.marketplace_tracking_number, o.label_tracking_mismatch, o.ebay_seller_username,
      o.cancel_source, o.cancel_reason, o.canceled_at, o.ship_by,
      o.pack_condition, o.pack_condition_at,
      o.pack_proof_photo_path, o.pack_proof_serial, o.pack_proof_at,
      o.match_status, o.marketplace_fee_cents, o.marketplace_title,
      o.weight_verified_at, o.weight_verified_by, o.weight_verified_by_name,
      o.weight_on_file_lb, o.weight_verified_lb,
      o.ebay_weight_synced_at, o.ebay_weight_sync_ok, o.ebay_weight_sync_error, o.ebay_weight_sync_via,
      o.sale_id,
      case when o.sale_id is not null
        then coalesce(sl.ticket_id::text, 'sale:' || o.sale_id::text)
        else null end as ticket_key,
      case
        when o.sku is not null and o.sku <> 'UNMATCHED' then coalesce(
          nullif(btrim(u.title), ''),
          nullif(btrim(concat_ws(' ', u.brand, u.model)), ''),
          nullif(btrim(o.marketplace_title), ''),
          'Item'
        )
        else coalesce(
          nullif(btrim(o.marketplace_title), ''),
          nullif(btrim(u.title), ''),
          nullif(btrim(concat_ws(' ', u.brand, u.model)), ''),
          'Item'
        )
      end as title,
      coalesce(u.listed_on, '{}'::text[]) as listed_on,
      coalesce(co.fee_cents, o.marketplace_fee_cents, sl.channel_fee_cents) as fee_cents,
      coalesce(
        co.fee_source,
        case
          when co.fee_cents is null and o.marketplace_fee_cents is null and sl.fee_source is not null
            then sl.fee_source
          when co.fee_cents is null and o.marketplace_fee_cents is not null then 'estimated'
          else null
        end
      ) as fee_source,
      sl.cost_cents,
      sl.profit_cents,
      case when sl.profit_cents is null then null
        else greatest(0, round(sl.profit_cents * v_income_pct / 100.0))::int end as income_tax_cents,
      sl.tax_remitted_by,
      coalesce(sl.tax_collected_cents, o.tax_cents, 0) as tax_collected_cents,
      coalesce(sl.tax_owed_cents, 0) as tax_owed_cents,
      case
        when lower(o.channel) = 'ebay' and o.order_no is not null
          then 'https://www.ebay.com/mesh/ord/details?orderid=' || o.order_no
        when lower(o.channel) = 'amazon' and o.order_no is not null
          then 'https://sellercentral.amazon.com/orders-v3/order/' || o.order_no
        when lower(o.channel) = 'tiktok' and o.order_no is not null
          then 'https://seller-us.tiktok.com/order/detail?order_no=' || o.order_no
        when lower(o.channel) = 'depop' and o.order_no is not null
          then 'https://www.depop.com/sellinghub/sold/'
        when lower(o.channel) = 'mercari' and o.order_no is not null
          then 'https://www.mercari.com/mypage/listings/completed/'
        when lower(o.channel) in ('website','web') and o.order_no is not null
          then 'https://openboxindustries.com/account/orders/' || o.order_no
        else null
      end as marketplace_url,
      jsonb_build_object(
        'length_in', u.package_length_in,
        'width_in', u.package_width_in,
        'height_in', u.package_height_in,
        'weight_lb', u.package_weight_lb,
        'product_weight_lb', u.product_weight_lb
      ) as package
    from public.web_orders o
    left join public.units u on u.store_id = o.store_id and u.sku = o.sku
    left join public.channel_orders co
      on co.store_id = o.store_id and co.provider = o.channel and co.order_id = o.order_no
    left join lateral (
      select c.buyer_username
      from public.channel_orders c
      where c.store_id = o.store_id
        and c.provider = 'ebay'
        and c.order_id = o.order_no
        and lower(coalesce(o.channel, '')) = 'ebay'
      order by case when nullif(btrim(c.buyer_username), '') is null then 1 else 0 end,
        c.created_at desc
      limit 1
    ) ebay_buyer on true
    left join public.sale_ledger sl on sl.id = o.sale_id
    where o.store_id = v_store
      and o.created_at > now() - make_interval(days => greatest(p_days, 1))
      and (o.status in ('paid', 'refunded', 'canceled') or o.paid_at is not null)
      and coalesce(o.payment_env, 'live') <> 'sandbox'
      and lower(coalesce(o.order_no, '')) not like 'sandbox%'
      and lower(coalesce(o.ebay_seller_username, '')) <> '[REDACTED]'
      and (
        v_admin
        or (
          o.shipped_at is null
          and o.delivered_at is null
          and o.canceled_at is null
          and o.status = 'paid'
          and (
            public.order_needs_weight_verify(
              o.status, o.fulfillment, o.packaged_at, o.shipped_at, o.delivered_at,
              o.canceled_at, o.weight_verified_at,
              coalesce(o.tracking_number, o.marketplace_tracking_number), o.label_storage_path,
              coalesce(o.label_uploaded_at, o.label_purchased_at)
            )
            or not public.order_needs_label(
              o.status, o.channel, o.fulfillment, o.packaged_at, o.shipped_at, o.delivered_at,
              o.label_storage_path, o.label_origin, o.label_url, o.label_tracking_mismatch
            )
          )
        )
      )
      and public.clerk_can_see_order(v_store, o.sku)
  ) x), '[]'::jsonb);
end $$;

create or replace function public.portal_scan_out_packaged_open()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
begin
  if v_store is null or not public.is_staff() then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', o.id, 'order_no', o.order_no, 'sku', o.sku, 'title', o.marketplace_title,
      'packaged_at', o.packaged_at, 'channel', o.channel,
      'location_code', coalesce((
        select p.location_code from public.unit_pick_locations p
        join public.store_locations pl on pl.store_id = p.store_id and pl.code = p.location_code
        join public.store_bays pb on pb.store_id = pl.store_id and pb.bay_no = pl.bay_no
        where p.store_id = o.store_id and p.sku = o.sku
          and lower(btrim(coalesce(pb.name, ''))) <> 'in store'
          and exists (select 1 from public.unit_location_stock s where s.store_id = o.store_id and s.sku = o.sku)
          and not exists (
            select 1 from public.unit_location_stock s
            left join public.store_locations sl on sl.store_id = s.store_id and sl.code = s.location_code
            left join public.store_bays sb on sb.store_id = sl.store_id and sb.bay_no = sl.bay_no
            where s.store_id = o.store_id and s.sku = o.sku
              and lower(btrim(coalesce(sb.name, ''))) <> 'in store'
          )
      ), (
        select uls.location_code from public.unit_location_stock uls
        left join public.store_locations l on l.store_id = uls.store_id and l.code = uls.location_code
        left join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
        where uls.store_id = o.store_id and uls.sku = o.sku
        order by (lower(btrim(coalesce(b.name, ''))) = 'in store'), uls.quantity desc nulls last
        limit 1
      ))
    ) order by o.packaged_at desc nulls last)
    from public.web_orders o
    where o.store_id = v_store and o.status = 'paid' and o.fulfillment = 'ship'
      and o.packaged_at is not null and o.shipped_at is null and o.scanned_out_at is null
      and o.canceled_at is null and o.refund_requested_at is null
      and public.clerk_can_see_order(v_store, o.sku)), '[]'::jsonb);
end $$;

create or replace function public.portal_scan_out_lookup(p_barcode text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  o public.web_orders;
begin
  if v_store is null or not public.is_staff() then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  o := public.floor_scan_out_find(v_store, p_barcode);
  if o is null then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if not public.clerk_can_see_order(v_store, o.sku) then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if o.canceled_at is not null or o.refund_requested_at is not null then
    return jsonb_build_object('ok', false, 'error', 'not_shippable', 'order_id', o.id, 'sku', o.sku, 'title', o.marketplace_title);
  end if;
  if o.shipped_at is not null then
    return jsonb_build_object('ok', false, 'error', 'already_shipped', 'order_id', o.id, 'sku', o.sku,
      'title', o.marketplace_title, 'shipped_at', o.shipped_at, 'scanned_out_at', o.scanned_out_at);
  end if;
  if o.packaged_at is null then
    return jsonb_build_object('ok', false, 'error', 'not_packaged', 'order_id', o.id, 'sku', o.sku, 'title', o.marketplace_title);
  end if;
  return jsonb_build_object('ok', true, 'order', jsonb_build_object(
    'id', o.id, 'order_no', o.order_no, 'sku', o.sku, 'title', o.marketplace_title,
    'channel', o.channel, 'packaged_at', o.packaged_at, 'shipped_at', o.shipped_at));
end $$;

create or replace function public.portal_scan_out_today()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_day date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if v_store is null or not public.is_staff() then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', e.id, 'order_id', e.order_id, 'sku', o.sku, 'title', o.marketplace_title,
      'scanned_at', e.scanned_at, 'scanned_by_name', e.scanned_by_name, 'scan_mode', e.scan_mode)
    order by e.scanned_at desc)
    from public.shipment_scan_events e
    join public.web_orders o on o.id = e.order_id
    where e.store_id = v_store and (e.scanned_at at time zone 'America/Los_Angeles')::date = v_day
      and public.clerk_can_see_order(v_store, o.sku)), '[]'::jsonb);
end $$;

-- Staff (not admin, not owner) lose tracking digits on the order list payload.

create or replace function public.portal_scan_out_commit(p_barcode text, p_mode text default 'ship')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_norm text := public.floor_normalize_tracking(p_barcode);
  v_name text := public.disposition_actor_name(auth.uid());
  v_mode text := lower(btrim(coalesce(p_mode, 'ship')));
  v_key text;
  o public.web_orders;
begin
  if v_store is null or not public.is_staff() then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_norm is null then raise exception 'empty_barcode' using errcode = '22023'; end if;
  if v_mode not in ('ship', 'package') then raise exception 'invalid_scan_mode' using errcode = '22023'; end if;
  o := public.floor_scan_out_find(v_store, p_barcode);
  if o is null then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  select * into o from public.web_orders where id = o.id and store_id = v_store for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if not public.clerk_can_see_order(v_store, o.sku) then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if o.refund_requested_at is not null or o.canceled_at is not null then
    return jsonb_build_object('ok', false, 'error', 'not_shippable', 'order_id', o.id);
  end if;
  if v_mode = 'package' then
    if o.packaged_at is null then
      update public.web_orders set packaged_at = now(), packaged_by = auth.uid(), packaged_by_name = v_name,
        boxed_at = coalesce(boxed_at, now()), updated_at = now()
       where id = o.id;
    end if;
    v_key := 'pkg:' || o.id::text;
    insert into public.shipment_scan_events(store_id, order_id, tracking_raw, tracking_normalized, carrier, scan_mode, scanned_by, scanned_by_name)
    values (v_store, o.id, btrim(p_barcode), v_key, o.carrier, 'package', auth.uid(), v_name)
    on conflict (store_id, tracking_normalized) do nothing;
    return jsonb_build_object('ok', true, 'mode', 'package', 'order_id', o.id, 'sku', o.sku,
      'title', o.marketplace_title, 'packaged', true);
  end if;
  if o.shipped_at is not null then
    return jsonb_build_object('ok', false, 'error', 'already_shipped', 'order_id', o.id, 'sku', o.sku,
      'title', o.marketplace_title);
  end if;
  if o.packaged_at is null then
    return jsonb_build_object('ok', false, 'error', 'not_packaged', 'order_id', o.id, 'sku', o.sku,
      'title', o.marketplace_title);
  end if;
  perform public.portal_mark_order_shipped(o.id, p_barcode);
  update public.web_orders set
    scanned_out_at = now(),
    scanned_out_by = auth.uid(),
    scanned_out_by_name = v_name,
    updated_at = now()
  where id = o.id;
  v_key := case
    when public.floor_normalize_tracking(o.tracking_number) = v_norm
      or public.floor_normalize_tracking(o.marketplace_tracking_number) = v_norm
      then v_norm
    else 'sku:' || o.id::text
  end;
  insert into public.shipment_scan_events(store_id, order_id, tracking_raw, tracking_normalized, carrier, scan_mode, scanned_by, scanned_by_name)
  values (v_store, o.id, btrim(p_barcode), v_key, o.carrier, 'ship', auth.uid(), v_name);
  return jsonb_build_object('ok', true, 'mode', 'ship', 'order_id', o.id, 'shipped', true,
    'sku', o.sku, 'title', coalesce(nullif(btrim(o.marketplace_title), ''), o.sku));
end $$;

commit;
