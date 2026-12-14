-- Multi-SKU website checkout: one web_orders row, N web_order_items, one Square payment.
-- Single-SKU begin_online_checkout stays as a thin wrapper. Mixed carts: whole-order pickup
-- if any line is pickup-only (enforced in rates + begin).

begin;

create table if not exists public.web_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.web_orders(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  sku text not null,
  reservation_id uuid references public.reservations(id),
  sale_id bigint references public.sales(id),
  qty int not null default 1 check (qty >= 1 and qty <= 999),
  unit_cents int not null check (unit_cents >= 0),
  title text,
  created_at timestamptz not null default now(),
  unique (order_id, sku)
);
create index if not exists web_order_items_store_sku_idx on public.web_order_items (store_id, sku);
create index if not exists web_order_items_reservation_idx on public.web_order_items (reservation_id);
alter table public.web_order_items enable row level security;
revoke all on public.web_order_items from anon, authenticated;
grant all on public.web_order_items to service_role;
do $$ begin
  create policy staff_web_order_items_select on public.web_order_items
    for select to authenticated using (public.is_store_staff(store_id));
exception when duplicate_object then null; end $$;

alter table public.shipping_quotes
  add column if not exists items jsonb;

-- Stable cart fingerprint for quote matching (sorted sku:qty pairs).
create or replace function public.web_cart_fingerprint(p_items jsonb)
returns text language plpgsql immutable as $$
declare
  v_parts text[] := '{}';
  v_el jsonb;
  v_sku text;
  v_qty int;
  v_seen text[] := '{}';
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) < 1 then
    raise exception 'items_required' using errcode = '22023';
  end if;
  for v_el in
    select value from jsonb_array_elements(p_items) order by lower(coalesce(value->>'sku',''))
  loop
    v_sku := btrim(coalesce(v_el->>'sku',''));
    if v_sku = '' then raise exception 'invalid_sku' using errcode = '22023'; end if;
    if lower(v_sku) = any (select lower(x) from unnest(v_seen) x) then
      raise exception 'duplicate_sku' using errcode = 'P0001';
    end if;
    v_seen := v_seen || v_sku;
    v_qty := greatest(1, least(999, coalesce(nullif(v_el->>'qty','')::int, 1)));
    v_parts := v_parts || (v_sku || ':' || v_qty::text);
  end loop;
  return array_to_string(v_parts, '|');
end $$;
revoke all on function public.web_cart_fingerprint(jsonb) from public, anon, authenticated;
grant execute on function public.web_cart_fingerprint(jsonb) to service_role;

create or replace function public.save_shipping_quote(
  p_store uuid, p_sku text, p_postal text, p_region text, p_rates jsonb, p_source text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_service();
  if jsonb_typeof(p_rates) <> 'array' or jsonb_array_length(p_rates) = 0
     or exists(select 1 from jsonb_array_elements(p_rates) r where coalesce((r->>'amount_cents')::int,0) <= 0) then
    raise exception 'invalid_rates' using errcode = 'P0001';
  end if;
  delete from public.shipping_quotes where expires_at < now() - interval '1 day';
  insert into public.shipping_quotes(store_id, sku, postal, region, rates, source, items)
  values (
    p_store, p_sku, left(regexp_replace(p_postal,'\D','','g'),5), upper(btrim(p_region)),
    p_rates, p_source,
    case when position(':' in p_sku) > 0 then null else jsonb_build_array(jsonb_build_object('sku', p_sku, 'qty', 1)) end
  )
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.save_shipping_quote(
  p_store uuid, p_items jsonb, p_postal text, p_region text, p_rates jsonb, p_source text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_fp text;
begin
  perform public.assert_service();
  v_fp := public.web_cart_fingerprint(p_items);
  if jsonb_typeof(p_rates) <> 'array' or jsonb_array_length(p_rates) = 0
     or exists(select 1 from jsonb_array_elements(p_rates) r where coalesce((r->>'amount_cents')::int,0) <= 0) then
    raise exception 'invalid_rates' using errcode = 'P0001';
  end if;
  delete from public.shipping_quotes where expires_at < now() - interval '1 day';
  insert into public.shipping_quotes(store_id, sku, postal, region, rates, source, items)
  values (p_store, v_fp, left(regexp_replace(p_postal,'\D','','g'),5), upper(btrim(p_region)), p_rates, p_source, p_items)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.save_shipping_quote(uuid, jsonb, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.save_shipping_quote(uuid, jsonb, text, text, jsonb, text) to service_role;

-- Multi-SKU begin. Header web_orders.sku / reservation_id are the anchor (first sorted SKU).
create or replace function public.begin_online_checkout(
  p_store uuid, p_items jsonb, p_buyer jsonb, p_fulfillment text,
  p_quote uuid default null, p_rate text default null, p_redeem_points int default 0
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_fp text;
  v_el jsonb;
  v_sku text;
  v_qty int;
  v_unit public.units;
  v_res public.reservations;
  v_order public.web_orders;
  v_rate jsonb := null;
  v_ship int := 0;
  v_ship_tax int := 0;
  v_tax jsonb;
  v_customer jsonb;
  v_cust_id uuid;
  v_redeem int;
  v_quote jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_item_rows jsonb := '[]'::jsonb;
  v_anchor_res uuid;
  v_anchor_sku text;
  v_title text;
  v_item_cents int := 0;
  v_total_qty int := 0;
  v_postal text := left(regexp_replace(coalesce(p_buyer->>'postal',''),'\D','','g'),5);
  v_skus text[] := '{}';
  v_held jsonb := '[]'::jsonb;
begin
  perform public.assert_service();
  perform set_config('floor.store_id', p_store::text, true);
  v_fp := public.web_cart_fingerprint(p_items);
  if p_fulfillment not in ('ship','pickup') then raise exception 'fulfillment_required'; end if;
  if coalesce(p_buyer->>'email','') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or coalesce(btrim(p_buyer->>'name'),'') = '' or length(regexp_replace(coalesce(p_buyer->>'phone',''),'\D','','g')) < 10 then
    raise exception 'buyer_contact_required';
  end if;
  if p_fulfillment = 'ship' and (coalesce(btrim(p_buyer->>'line1'),'') = '' or coalesce(btrim(p_buyer->>'city'),'') = ''
     or coalesce(btrim(p_buyer->>'region'),'') = '' or v_postal = '') then
    raise exception 'buyer_address_required';
  end if;
  perform public.release_expired_reservations();

  -- Lock units in SKU order (same as finalize_ticket) to avoid deadlocks.
  for v_el in select value from jsonb_array_elements(p_items) order by lower(coalesce(value->>'sku','')) loop
    v_skus := v_skus || btrim(v_el->>'sku');
  end loop;
  perform 1 from public.units u where u.store_id = p_store and u.sku = any (v_skus) order by u.sku for update;

  for v_el in select value from jsonb_array_elements(p_items) order by lower(coalesce(value->>'sku','')) loop
    v_sku := btrim(v_el->>'sku');
    v_qty := greatest(1, least(999, coalesce(nullif(v_el->>'qty','')::int, 1)));
    select * into v_unit from public.units where store_id = p_store and sku = v_sku;
    if not found or coalesce(v_unit.ask_cents,0) <= 0
       or not exists(select 1 from public.storefront_items s where s.store_id = p_store and s.sku = v_sku) then
      raise exception 'held_or_unavailable' using errcode = 'P0001';
    end if;
    if coalesce(v_unit.is_stocked, false) then
      if v_unit.state not in ('available','reserved') or public.channel_available_qty(p_store, v_sku) < v_qty then
        raise exception 'held_or_unavailable' using errcode = 'P0001';
      end if;
    elsif v_unit.state <> 'available' or v_qty <> 1 then
      raise exception 'held_or_unavailable' using errcode = 'P0001';
    end if;
    if p_fulfillment = 'ship' and not coalesce((public.unit_ship_check(v_unit)->>'ship')::boolean, false) then
      raise exception 'not_shippable' using errcode = 'P0001';
    end if;
    v_title := coalesce(nullif(btrim(v_unit.title),''), concat_ws(' ', v_unit.brand, v_unit.model));
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('sku', v_sku, 'price_cents', v_unit.ask_cents, 'qty', v_qty));
    v_item_rows := v_item_rows || jsonb_build_array(jsonb_build_object(
      'sku', v_sku, 'qty', v_qty, 'unit_cents', v_unit.ask_cents, 'title', v_title,
      'is_stocked', coalesce(v_unit.is_stocked, false)
    ));
    v_item_cents := v_item_cents + v_unit.ask_cents * v_qty;
    v_total_qty := v_total_qty + v_qty;
    if v_anchor_sku is null then v_anchor_sku := v_sku; end if;
  end loop;

  if p_fulfillment = 'ship' then
    select r.value into v_rate
      from public.shipping_quotes q, jsonb_array_elements(q.rates) as r(value)
     where q.id = p_quote and q.store_id = p_store and q.expires_at > now()
       and q.postal = v_postal and q.region = upper(btrim(p_buyer->>'region'))
       and r.value->>'id' = p_rate
       and (
         q.sku = v_fp
         or (
           jsonb_array_length(p_items) = 1
           and q.sku = btrim(p_items->0->>'sku')
         )
       )
     limit 1;
    v_ship := coalesce((v_rate->>'amount_cents')::int, 0);
    if v_rate is null or v_ship <= 0 then
      raise exception 'shipping_rate_invalid' using errcode = 'P0001';
    end if;
  end if;

  -- Create one reservation per distinct SKU (sorted); rebuild rows with reservation ids.
  v_held := '[]'::jsonb;
  for v_el in select value from jsonb_array_elements(v_item_rows) order by lower(value->>'sku') loop
    v_sku := v_el->>'sku';
    v_qty := (v_el->>'qty')::int;
    if coalesce((v_el->>'is_stocked')::boolean, false) then
      insert into public.reservations (store_id, sku, channel, actor_id, expires_at, hold_qty, exclusive_hold)
      values (p_store, v_sku, 'website', null, now() + public.web_hold_ttl(), v_qty, false)
      returning * into v_res;
    else
      update public.units set state = 'reserved', updated_at = now()
       where store_id = p_store and sku = v_sku and state = 'available';
      if not found then raise exception 'held_or_unavailable' using errcode = 'P0001'; end if;
      insert into public.reservations (store_id, sku, channel, actor_id, expires_at, hold_qty, exclusive_hold)
      values (p_store, v_sku, 'website', null, now() + public.web_hold_ttl(), 1, true)
      returning * into v_res;
    end if;
    if v_anchor_res is null then v_anchor_res := v_res.id; end if;
    v_held := v_held || jsonb_build_array(v_el || jsonb_build_object('reservation_id', v_res.id));
    insert into public.events (store_id, sku, kind, actor, note)
    values (p_store, v_sku, 'reserved', 'website', 'web checkout hold (' || p_fulfillment || ', qty ' || v_qty || ')');
  end loop;
  v_item_rows := v_held;

  v_tax := public.web_tax_decision(p_store, p_fulfillment, p_buyer->>'region');
  perform set_config('floor.tax_bps_override', v_tax->>'bps', true);
  v_customer := public.web_lookup_customer(p_store, p_buyer->>'phone');
  v_cust_id := (v_customer->>'id')::uuid;
  v_redeem := least(greatest(coalesce(p_redeem_points,0),0), coalesce((v_customer->>'points_balance')::int,0));
  v_quote := public.web_quote(p_store, v_lines, v_cust_id, v_redeem);
  if (v_tax->>'tax_shipping')::boolean then
    v_ship_tax := round(v_ship * (v_tax->>'bps')::int / 10000.0);
  end if;

  insert into public.web_orders (
    store_id, sku, reservation_id, status, fulfillment,
    buyer_name, buyer_email, buyer_phone,
    ship_line1, ship_line2, ship_city, ship_region, ship_postal, ship_country,
    item_cents, shipping_cents, tax_cents, total_cents,
    checkout_quote, customer_id, redeem_points, shipping_rate, carrier, service,
    tax_bps, tax_rule, shipping_tax_cents, line_qty
  ) values (
    p_store, v_anchor_sku, v_anchor_res, 'claimed', p_fulfillment,
    btrim(p_buyer->>'name'), lower(btrim(p_buyer->>'email')), btrim(p_buyer->>'phone'),
    case when p_fulfillment = 'ship' then nullif(btrim(p_buyer->>'line1'),'') end,
    case when p_fulfillment = 'ship' then nullif(btrim(p_buyer->>'line2'),'') end,
    case when p_fulfillment = 'ship' then nullif(btrim(p_buyer->>'city'),'') end,
    case when p_fulfillment = 'ship' then upper(nullif(btrim(p_buyer->>'region'),'')) end,
    case when p_fulfillment = 'ship' then nullif(v_postal,'') end,
    'US',
    -- Header item_cents stays unit price for the anchor SKU (portal/single-path compat).
    (select (x->>'unit_cents')::int from jsonb_array_elements(v_item_rows) x where x->>'sku' = v_anchor_sku limit 1),
    v_ship, (v_quote->>'tax_cents')::int + v_ship_tax,
    (v_quote->>'total_cents')::int + v_ship + v_ship_tax,
    v_quote, v_cust_id, v_redeem, v_rate, v_rate->>'carrier', v_rate->>'service',
    (v_tax->>'bps')::int, v_tax->>'rule', v_ship_tax, v_total_qty
  ) returning * into v_order;

  insert into public.web_order_items (order_id, store_id, sku, reservation_id, qty, unit_cents, title)
  select v_order.id, p_store, x->>'sku', (x->>'reservation_id')::uuid, (x->>'qty')::int, (x->>'unit_cents')::int, x->>'title'
  from jsonb_array_elements(v_item_rows) x;

  return jsonb_build_object(
    'order_id', v_order.id, 'reservation_id', v_anchor_res, 'expires_at',
      (select expires_at from public.reservations where id = v_anchor_res),
    'sku', v_anchor_sku, 'fulfillment', p_fulfillment, 'qty', v_total_qty,
    'items', (
      select jsonb_agg(jsonb_build_object(
        'sku', i.sku, 'qty', i.qty, 'title', i.title, 'unit_cents', i.unit_cents,
        'item_cents', i.unit_cents * i.qty, 'reservation_id', i.reservation_id
      ) order by i.sku)
      from public.web_order_items i where i.order_id = v_order.id
    ),
    'item_cents', v_item_cents, 'unit_cents', v_order.item_cents, 'shipping_cents', v_ship, 'shipping_rate', v_rate,
    'tax_rule', v_tax->>'rule', 'tax_bps', (v_tax->>'bps')::int,
    'customer', v_customer,
    'quote', v_quote || jsonb_build_object('shipping_cents', v_ship,
      'tax_cents', (v_quote->>'tax_cents')::int + v_ship_tax,
      'total_cents', (v_quote->>'total_cents')::int + v_ship + v_ship_tax),
    'store_name', coalesce(public.store_setting(p_store,'display_name','"Store"'::jsonb) #>> '{}','Store'));
end $$;
revoke all on function public.begin_online_checkout(uuid, jsonb, jsonb, text, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.begin_online_checkout(uuid, jsonb, jsonb, text, uuid, text, integer) to service_role;

-- Single-SKU overload (qty via floor.checkout_qty) delegates to items form.
create or replace function public.begin_online_checkout(
  p_store uuid, p_sku text, p_buyer jsonb, p_fulfillment text,
  p_quote uuid default null, p_rate text default null, p_redeem_points int default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_qty int := greatest(1, least(999, coalesce(nullif(current_setting('floor.checkout_qty', true), '')::int, 1)));
begin
  return public.begin_online_checkout(
    p_store,
    jsonb_build_array(jsonb_build_object('sku', p_sku, 'qty', v_qty)),
    p_buyer, p_fulfillment, p_quote, p_rate, p_redeem_points
  );
end $$;

create or replace function public.begin_online_checkout(
  p_store uuid, p_sku text, p_buyer jsonb, p_fulfillment text,
  p_quote uuid, p_rate text, p_redeem_points int, p_qty int)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform set_config('floor.checkout_qty', greatest(coalesce(p_qty, 1), 1)::text, true);
  return public.begin_online_checkout(p_store, p_sku, p_buyer, p_fulfillment, p_quote, p_rate, p_redeem_points);
end $$;
revoke all on function public.begin_online_checkout(uuid, text, jsonb, text, uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.begin_online_checkout(uuid, text, jsonb, text, uuid, text, integer, integer) to service_role;

create or replace function public.prepare_shipping_payment(
  p_store uuid, p_order uuid, p_reservation uuid, p_sku text, p_source text
) returns public.web_orders language plpgsql security definer set search_path=public as $$
declare o public.web_orders; r public.reservations; v_sku text;
begin
  perform public.assert_service();
  select * into o from public.web_orders where id=p_order and store_id=p_store and reservation_id=p_reservation for update;
  if not found then raise exception 'order_not_found'; end if;
  if p_sku is not null and btrim(p_sku) <> '' and o.sku is distinct from btrim(p_sku) then
    raise exception 'order_not_found';
  end if;
  -- Lock every line SKU in order.
  for v_sku in
    select sku from public.web_order_items where order_id = o.id
    union
    select o.sku
    order by 1
  loop
    perform 1 from public.units where store_id=p_store and sku=v_sku for update;
  end loop;
  if o.status='paid' then return o; end if;
  if o.status <> 'claimed' or o.checkout_quote is null then raise exception 'order_not_payable'; end if;
  select * into r from public.reservations where id=p_reservation for update;
  if o.payment_started_at is null and (r.released_at is not null or r.finalized_at is not null or r.expires_at <= now()) then
    raise exception 'reservation_expired';
  end if;
  -- Expire any sibling line hold before payment starts.
  if o.payment_started_at is null and exists (
    select 1 from public.web_order_items i
    join public.reservations rr on rr.id = i.reservation_id
    where i.order_id = o.id and (rr.released_at is not null or rr.finalized_at is not null or rr.expires_at <= now())
  ) then
    raise exception 'reservation_expired';
  end if;
  if nullif(btrim(p_source),'') is null then raise exception 'source_required'; end if;
  update public.web_orders set payment_source_id=coalesce(payment_source_id,p_source),
    payment_started_at=coalesce(payment_started_at,now()) where id=o.id returning * into o;
  return o;
end $$;

create or replace function public.complete_shipping_checkout(p_store uuid, p_order uuid, p_payment text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  o public.web_orders;
  r public.reservations;
  v_quote jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_summary jsonb;
  v_sale bigint;
  v_no text;
  v_qty int;
  v_line record;
  v_res uuid;
begin
  perform public.assert_service();
  perform set_config('floor.store_id', p_store::text, true);
  select * into o from public.web_orders where id=p_order and store_id=p_store for update;
  if not found then raise exception 'order_not_found'; end if;

  -- Lock line units in SKU order.
  perform 1 from public.units u
   where u.store_id = p_store
     and u.sku in (select sku from public.web_order_items where order_id = o.id union select o.sku)
   order by u.sku
     for update;

  if o.status='paid' and o.payment_id=p_payment then
    return public.ticket_summary(p_store,o.reservation_id) || jsonb_build_object(
      'total_cents',o.total_cents,'shipping_cents',o.shipping_cents,'order_no',o.order_no,
      'pickup_deadline',o.pickup_deadline,'fulfillment',o.fulfillment,'qty',greatest(coalesce(o.line_qty,1),1));
  end if;
  if o.status <> 'claimed' or o.checkout_quote is null or nullif(p_payment,'') is null then raise exception 'order_not_payable'; end if;
  select * into r from public.reservations where id=o.reservation_id for update;
  if r.released_at is not null or r.finalized_at is not null or r.expires_at <= now() then raise exception 'reservation_expired'; end if;
  if exists (
    select 1 from public.web_order_items i
    join public.reservations rr on rr.id = i.reservation_id
    where i.order_id = o.id and i.reservation_id is distinct from o.reservation_id
      and (rr.released_at is not null or rr.finalized_at is not null or rr.expires_at <= now())
  ) then raise exception 'reservation_expired'; end if;
  if o.customer_id is not null then perform 1 from public.customers where id=o.customer_id for update; end if;
  perform set_config('floor.tax_bps_override', coalesce(o.tax_bps, public.store_tax_rate_bps())::text, true);

  if exists (select 1 from public.web_order_items where order_id = o.id) then
    select coalesce(jsonb_agg(jsonb_build_object('sku', i.sku, 'price_cents', i.unit_cents, 'qty', i.qty) order by i.sku), '[]'::jsonb)
      into v_lines
      from public.web_order_items i where i.order_id = o.id;
    v_qty := greatest(coalesce(o.line_qty, 1), 1);
  else
    v_qty := greatest(coalesce(o.line_qty, 1), 1);
    v_lines := jsonb_build_array(jsonb_build_object('sku', o.sku, 'price_cents', o.item_cents, 'qty', v_qty));
  end if;

  v_quote := public.web_quote(p_store, v_lines, o.customer_id, o.redeem_points);
  if v_quote is distinct from o.checkout_quote then raise exception 'quote_changed'; end if;
  v_no := 'OB-' || nextval('public.web_order_no_seq');
  v_summary := public.web_finalize_ticket(p_store, o.reservation_id, v_lines, p_payment, o.customer_id, o.redeem_points,
    'Online ' || case when o.fulfillment='pickup' then 'pickup' else 'shipping' end || ' order ' || v_no);
  v_sale := (v_summary->'lines'->0->>'sale_id')::bigint;
  if v_sale is null then raise exception 'sale_missing'; end if;

  -- Stamp sale_id on each web_order_items row + finalize every hold.
  for v_line in
    select (l->>'sku') as sku, (l->>'sale_id')::bigint as sale_id
      from jsonb_array_elements(v_summary->'lines') l
  loop
    update public.web_order_items set sale_id = v_line.sale_id
     where order_id = o.id and sku = v_line.sku;
    select reservation_id into v_res from public.web_order_items where order_id = o.id and sku = v_line.sku;
    if v_res is not null then
      update public.reservations set finalized_at = now(), sale_id = v_line.sale_id, payment_id = p_payment
       where id = v_res;
    end if;
    update public.sales set shipping_cents = case when sku = o.sku then o.shipping_cents else 0 end,
      tax_cents = case when id = v_sale then o.tax_cents else tax_cents end,
      customer_name = o.buyer_name, customer_email = o.buyer_email, customer_phone = o.buyer_phone
     where id = v_line.sale_id;
  end loop;

  update public.ticket_extras set card_cents=o.total_cents where store_id=p_store and ticket_id=o.reservation_id;
  update public.reservations set finalized_at=now(), sale_id=v_sale, payment_id=p_payment where id=o.reservation_id;
  update public.web_orders set status='paid', sale_id=v_sale, payment_id=p_payment, payment_source_id=null,
    order_no=v_no, paid_at=now(),
    pickup_deadline=case when fulfillment='pickup' then public.pickup_deadline_from(p_store, now()) end,
    updated_at=now() where id=o.id returning * into o;
  return public.ticket_summary(p_store, o.reservation_id) || jsonb_build_object('total_cents', o.total_cents,
    'shipping_cents', o.shipping_cents, 'order_no', o.order_no, 'fulfillment', o.fulfillment,
    'pickup_deadline', o.pickup_deadline, 'qty', v_qty);
end $$;

create or replace function public.release_shipping_checkout(p_store uuid, p_reservation uuid)
returns void language plpgsql security definer set search_path=public as $$
declare o public.web_orders; v_res uuid;
begin
  perform public.assert_service();
  select * into o from public.web_orders where store_id=p_store and reservation_id=p_reservation for update;
  if not found then
    -- Allow release by any line reservation id.
    select wo.* into o from public.web_orders wo
      join public.web_order_items i on i.order_id = wo.id
     where wo.store_id = p_store and i.reservation_id = p_reservation
     limit 1
     for update of wo;
    if not found then return; end if;
  end if;
  perform 1 from public.units u
   where u.store_id = p_store
     and u.sku in (select sku from public.web_order_items where order_id = o.id union select o.sku)
   order by u.sku for update;
  if o.payment_started_at is not null or o.status='paid' then raise exception 'payment_in_progress'; end if;
  for v_res in
    select reservation_id from public.web_order_items where order_id = o.id and reservation_id is not null
    union
    select o.reservation_id
  loop
    if v_res is not null then
      perform public.web_release_reservation(p_store, v_res);
    end if;
  end loop;
  update public.web_orders set status='canceled' where id=o.id and status='claimed';
end $$;
revoke all on function public.release_shipping_checkout(uuid,uuid) from public,anon,authenticated;
grant execute on function public.release_shipping_checkout(uuid,uuid) to service_role;

-- Email payload: prefer multi-line title list when present.
create or replace function public.queue_web_order_emails()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_title text;
begin
  select string_agg(t, ' · ' order by t) into v_title from (
    select coalesce(nullif(btrim(i.title),''), i.sku) as t
      from public.web_order_items i where i.order_id = new.id
  ) x;
  if v_title is null then
    select coalesce(nullif(title,''),concat_ws(' ',brand,model),new.sku) into v_title
      from public.units where store_id=new.store_id and sku=new.sku;
  end if;
  if new.status='paid' and (tg_op='INSERT' or old.status is distinct from 'paid') then
    insert into public.web_order_emails(order_id,kind,payload)
      select new.id,k,to_jsonb(new)-'payment_source_id' || jsonb_build_object('title',v_title)
      from unnest(array['owner','confirmation']) k on conflict do nothing;
  end if;
  if new.shipped_at is not null and (tg_op='INSERT' or old.shipped_at is null) then
    insert into public.web_order_emails(order_id,kind,payload)
      values(new.id,'tracking',to_jsonb(new)-'payment_source_id' || jsonb_build_object('title',v_title)) on conflict do nothing;
  end if;
  return new;
end $$;

commit;
