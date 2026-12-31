-- Clock login 2222 gets eBay labels on Pirate Ship herself.
-- Weighed eBay orders stay on her Orders list in a Label tab. Next stamps
-- clerk_label_done_at and the order moves to Pack with no label file in Floor.
-- Depop orders still wait in the admin-only Needs label tab.

begin;

alter table public.web_orders
  add column if not exists clerk_label_done_at timestamptz,
  add column if not exists clerk_label_done_by uuid,
  add column if not exists clerk_label_done_by_name text;

comment on column public.web_orders.clerk_label_done_at is
  'When clock login 2222 tapped Next on her Label tab after getting the label outside Floor.';

-- Same login the app checks in viewerIsOrdersOnly: the email local part is 2222.
create or replace function public.clerk_gets_own_labels()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    split_part(lower(btrim(coalesce(
      nullif(current_setting('request.jwt.claims', (1=1)), '')::jsonb ->> 'email', ''
    ))), '@', 1) = '2222',
    (1=0)
  ) and exists (
    select 1 from public.staff s
    where s.user_id = auth.uid() and s.deactivated_at is null
  );
$$;

revoke all on function public.clerk_gets_own_labels() from public, anon;
grant execute on function public.clerk_gets_own_labels() to authenticated, service_role;

-- A weighed eBay order 2222 can move to Pack. Mismatched labels and
-- refunds in progress stay with admins.
create or replace function public.order_clerk_label_eligible(w public.web_orders)
returns boolean
language sql
stable
as $$
  select coalesce(
    lower(coalesce(w.channel, '')) = 'ebay'
    and w.canceled_at is null
    and w.refund_requested_at is null
    and w.weight_verified_at is not null
    and not coalesce(w.label_tracking_mismatch, (1=0))
    and public.order_needs_label(
      w.status, w.channel, w.fulfillment, w.packaged_at, w.shipped_at, w.delivered_at,
      w.label_storage_path, w.label_origin, w.label_url, w.label_tracking_mismatch
    ),
    (1=0)
  );
$$;

revoke all on function public.order_clerk_label_eligible(public.web_orders) from public, anon;
grant execute on function public.order_clerk_label_eligible(public.web_orders) to authenticated, service_role;

create or replace function public.portal_clerk_label_done(p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_ids uuid[] := coalesce(p_ids, '{}');
  v_name text;
  v_at timestamptz := now();
  v_count int := 0;
  v_id uuid;
  o public.web_orders;
begin
  if v_store is null or not public.is_staff() or not public.clerk_gets_own_labels() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if cardinality(v_ids) < 1 then
    raise exception 'need_one' using errcode = 'P0001';
  end if;
  v_name := public.disposition_actor_name(auth.uid());

  for v_id in select distinct x from unnest(v_ids) x order by x loop
    select * into o from public.web_orders where id = v_id and store_id = v_store for update;
    if not found or not public.clerk_can_see_order(v_store, o.sku) then
      raise exception 'order_not_found' using errcode = 'P0001';
    end if;
    -- A second tap, or a bundle line that already has its label, is fine.
    if o.clerk_label_done_at is not null then continue; end if;
    if o.status = 'paid' and o.fulfillment = 'ship' and o.canceled_at is null
       and o.refund_requested_at is null and o.weight_verified_at is not null
       and not public.order_needs_label(
         o.status, o.channel, o.fulfillment, o.packaged_at, o.shipped_at, o.delivered_at,
         o.label_storage_path, o.label_origin, o.label_url, o.label_tracking_mismatch
       ) then
      continue;
    end if;
    if not public.order_clerk_label_eligible(o) then
      raise exception 'order_not_ready_for_label' using errcode = 'P0001';
    end if;
    update public.web_orders set
      clerk_label_done_at = v_at,
      clerk_label_done_by = auth.uid(),
      clerk_label_done_by_name = v_name,
      updated_at = now()
    where id = o.id;
    insert into public.events(store_id, sku, kind, field, new_value, actor, actor_id, note)
    values (v_store, o.sku, 'edit', 'order_clerk_label_done', v_at::text, v_name, auth.uid(),
      format('Order %s moved from Label to Pack. Label was made outside Floor.', coalesce(o.order_no, o.id::text)));
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('ok', (1=1), 'moved', v_count, 'clerk_label_done_at', v_at);
end $$;

revoke all on function public.portal_clerk_label_done(uuid[]) from public, anon;
grant execute on function public.portal_clerk_label_done(uuid[]) to authenticated, service_role;

create or replace function public.portal_web_orders(p_days integer default 90)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_income_pct numeric;
  v_admin boolean := public.portal_is_admin();
  v_see_track boolean := public.portal_is_admin() or public.is_owner();
  v_own_labels boolean := public.clerk_gets_own_labels();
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
      o.clerk_label_done_at, o.clerk_label_done_by_name,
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
            -- 2222 tapped Next: the order is in Pack for everyone.
            or (o.clerk_label_done_at is not null and not coalesce(o.label_tracking_mismatch, (1=0)))
            -- 2222's own Label tab.
            or (v_own_labels and public.order_clerk_label_eligible(o))
            -- Keep verified eBay/Depop peers on staff lists while a linked line
            -- still needs weight, so the bundle stays one Verify-weight card.
            or exists (
              select 1
              from public.bundle_links bl
              join public.web_orders peer
                on peer.id = bl.peer_id
               and peer.store_id = o.store_id
              where bl.store_id = o.store_id
                and bl.order_id = o.id
                and peer.status = 'paid'
                and peer.fulfillment = 'ship'
                and peer.shipped_at is null
                and peer.delivered_at is null
                and peer.canceled_at is null
                and public.order_needs_weight_verify(
                  peer.status, peer.fulfillment, peer.packaged_at, peer.shipped_at, peer.delivered_at,
                  peer.canceled_at, peer.weight_verified_at,
                  coalesce(peer.tracking_number, peer.marketplace_tracking_number), peer.label_storage_path,
                  coalesce(peer.label_uploaded_at, peer.label_purchased_at)
                )
            )
          )
        )
      )
      and public.clerk_can_see_order(v_store, o.sku)
  ) x), '[]'::jsonb);
end $$;

revoke all on function public.portal_web_orders(integer) from public, anon;
grant execute on function public.portal_web_orders(integer) to authenticated, service_role;

create or replace function public.portal_mark_order_packaged(p_order uuid, p_initials text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  o public.web_orders;
  v_at timestamptz;
  v_name text;
  v_initials text := upper(nullif(btrim(coalesce(p_initials, '')), ''));
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into o from public.web_orders where id = p_order and store_id = v_store for update;
  if not found then raise exception 'order_not_found' using errcode = 'P0001'; end if;
  if public.order_needs_weight_verify(
    o.status, o.fulfillment, o.packaged_at, o.shipped_at, o.delivered_at, o.canceled_at, o.weight_verified_at,
    coalesce(o.tracking_number, o.marketplace_tracking_number), o.label_storage_path,
    coalesce(o.label_uploaded_at, o.label_purchased_at)
  ) then
    raise exception 'weight_required' using errcode = 'P0001';
  end if;
  if (o.clerk_label_done_at is null or coalesce(o.label_tracking_mismatch, (1=0)))
     and public.order_needs_label(
    o.status, o.channel, o.fulfillment, o.packaged_at, o.shipped_at, o.delivered_at,
    o.label_storage_path, o.label_origin, o.label_url, o.label_tracking_mismatch
  ) then
    raise exception 'label_required' using errcode = 'P0001';
  end if;
  if o.status <> 'paid' or o.fulfillment <> 'ship' or o.refund_requested_at is not null then
    raise exception 'order_not_packable' using errcode = 'P0001';
  end if;
  if o.delivered_at is not null or o.shipped_at is not null then
    raise exception 'order_already_shipped' using errcode = 'P0001';
  end if;
  if lower(coalesce(o.channel, '')) in ('amazon', 'tiktok')
     and nullif(btrim(coalesce(o.pack_proof_photo_path, '')), '') is null then
    raise exception 'pack_proof_required' using errcode = 'P0001';
  end if;
  if o.packaged_at is not null then
    return jsonb_build_object(
      'id', o.id,
      'packaged_at', o.packaged_at,
      'packaged_by_name', o.packaged_by_name,
      'packaged_initials', o.packaged_initials,
      'already', (1=1)  -- pragma: allowlist secret
    );
  end if;
  if v_initials is null or v_initials !~ '^[A-Z]{1,8}$' then
    raise exception 'packaged_initials_required' using errcode = 'P0001';
  end if;
  v_name := public.disposition_actor_name(auth.uid());
  update public.web_orders set
    packaged_at = now(),
    packaged_by = auth.uid(),
    packaged_by_name = v_name,
    packaged_initials = v_initials,
    boxed_at = coalesce(boxed_at, now()),
    updated_at = now()
  where id = o.id
  returning packaged_at into v_at;
  return jsonb_build_object(
    'id', o.id,
    'packaged_at', v_at,
    'packaged_by_name', v_name,
    'packaged_initials', v_initials,
    'already', (1=0)  -- pragma: allowlist secret
  );
end $$;

create or replace function public.portal_order_step_back(p_order uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := public.portal_assert_admin_store();
  v_order public.web_orders;
  v_from text;
  v_to text;
  v_name text;
  v_has_label boolean;
begin
  if not public.portal_is_admin() then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into v_order from public.web_orders where id = p_order and store_id = v_store for update;
  if not found then raise exception 'order_not_found' using errcode = 'P0002'; end if;
  if v_order.status <> 'paid' then raise exception 'order_not_paid' using errcode = '22023'; end if;

  if v_order.delivered_at is not null then
    v_from := 'delivered'; v_to := 'shipped';
    update public.web_orders set delivered_at = null, delivered_by = null, delivered_by_name = null, updated_at = now() where id = p_order;
  elsif v_order.fulfillment = 'ship' and v_order.shipped_at is not null then
    v_from := 'shipped'; v_to := case when v_order.packaged_at is not null then 'packaged' else 'to_ship' end;
    update public.web_orders set shipped_at = null, shipped_by = null, shipped_by_name = null, updated_at = now() where id = p_order;
  elsif v_order.packaged_at is not null then
    v_from := 'packaged'; v_to := 'to_ship';
    update public.web_orders set packaged_at = null, packaged_by = null, packaged_by_name = null, updated_at = now() where id = p_order;
  elsif v_order.fulfillment = 'pickup' and v_order.picked_up_at is not null then
    v_from := 'picked_up'; v_to := 'awaiting_pickup';
    update public.web_orders set picked_up_at = null, picked_up_by = null, updated_at = now() where id = p_order;
  elsif v_order.fulfillment = 'ship'
     and v_order.clerk_label_done_at is not null
     and nullif(btrim(coalesce(v_order.label_storage_path, '')), '') is null
     and nullif(btrim(coalesce(v_order.label_url, '')), '') is null
     and nullif(btrim(coalesce(v_order.label_origin, '')), '') is null
     and v_order.label_uploaded_at is null
     and v_order.label_purchased_at is null then
    -- Undo 2222's Next. Tracking copied from eBay stays.
    v_from := 'to_ship'; v_to := 'needs_label';
    update public.web_orders set
      clerk_label_done_at = null, clerk_label_done_by = null, clerk_label_done_by_name = null,
      updated_at = now()
    where id = p_order;
  elsif v_order.fulfillment = 'ship' then
    v_has_label :=
      nullif(btrim(coalesce(v_order.label_storage_path, '')), '') is not null
      or nullif(btrim(coalesce(v_order.label_url, '')), '') is not null
      or nullif(btrim(coalesce(v_order.label_origin, '')), '') is not null
      or v_order.label_uploaded_at is not null
      or v_order.label_purchased_at is not null
      or nullif(btrim(coalesce(v_order.tracking_number, '')), '') is not null
      or coalesce(v_order.label_tracking_mismatch, false)
      or coalesce(v_order.tracking_needs_entry, false);
    if not v_has_label then
      raise exception 'no_completed_step_to_undo' using errcode = '22023';
    end if;
    -- Carrier-bought labels must be voided (refund) instead of silently cleared.
    if coalesce(v_order.label_origin, '') = 'bought'
       and (
         nullif(btrim(coalesce(v_order.label_transaction_id, '')), '') is not null
         or nullif(btrim(coalesce(v_order.label_url, '')), '') is not null
       ) then
      raise exception 'void_label_first' using errcode = '22023';
    end if;
    v_from := 'to_ship'; v_to := 'needs_label';
    update public.web_orders set
      tracking_number = null,
      tracking_url = null,
      carrier = null,
      service = null,
      shipping_rate = null,
      label_url = null,
      label_transaction_id = null,
      label_cost_cents = null,
      label_purchased_at = null,
      label_buying_at = null,
      label_storage_path = null,
      label_file_name = null,
      label_mime = null,
      label_origin = null,
      label_uploaded_at = null,
      clerk_label_done_at = null,
      clerk_label_done_by = null,
      clerk_label_done_by_name = null,
      shippo_track_id = null,
      tracking_status = null,
      tracking_exception = null,
      tracking_needs_entry = false,
      label_tracking_mismatch = false,
      updated_at = now()
    where id = p_order;
    update public.web_order_labels
      set voided_at = now(), void_status = coalesce(void_status, 'CLEARED')
      where order_id = p_order and voided_at is null;
    update public.portal_expenses
      set voided_at = now(), void_reason = 'label cleared; order returned to needs label'
      where order_id = p_order
        and source in ('label', 'manual_label')
        and voided_at is null;
  else
    raise exception 'no_completed_step_to_undo' using errcode = '22023';
  end if;

  v_name := public.disposition_actor_name(auth.uid());
  insert into public.events(store_id, sku, kind, field, old_value, new_value, actor, actor_id, note)
  values(v_store, v_order.sku, 'edit', 'order_fulfillment_step', v_from, v_to, v_name, auth.uid(),
    format('Order %s moved back one fulfillment step; sale and money unchanged.', coalesce(v_order.order_no, p_order::text)));
  return jsonb_build_object('order_id', p_order, 'from', v_from, 'to', v_to, 'actor', v_name);
end $$;

create or replace function public.portal_set_order_label_cost(p_order uuid, p_label_cents int)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := public.portal_store_id();
  v_order public.web_orders%rowtype;
  v_prev uuid;
  v_owner text;
  v_ticket text;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if p_label_cents is null or p_label_cents < 0 or p_label_cents > 50000 then
    raise exception 'invalid_label_cost';
  end if;
  select * into v_order from public.web_orders where id = p_order and store_id = v_store;
  if not found then raise exception 'order_not_found'; end if;
  if lower(coalesce(v_order.channel, '')) = 'mercari' then
    if p_label_cents > 0 then
      perform public.mercari_label_reimbursement(v_store, v_order.sale_id, v_order.sku, p_label_cents);
    end if;
    return;
  end if;
  -- Depop provides the label. Record zero and do not create a shipping expense.
  if lower(coalesce(v_order.channel, '')) = 'depop' then
    p_label_cents := 0;
  end if;
  if v_order.status <> 'paid' or v_order.fulfillment <> 'ship' then
    raise exception 'order_not_shippable';
  end if;
  if v_order.label_purchased_at is null
     and v_order.label_uploaded_at is null
     and v_order.clerk_label_done_at is null
     and nullif(v_order.label_storage_path, '') is null
     and coalesce(v_order.pack_condition, '') <> 'ok' then
    raise exception 'Confirm the item matches the listing before recording a label cost.';
  end if;
  update public.web_orders set
    label_cost_cents = p_label_cents,
    label_purchased_at = coalesce(label_purchased_at, now()),
    shipping_rate = case
      when shipping_rate is null or shipping_rate = '{}'::jsonb
        then jsonb_build_object('source', 'manual', 'service', 'Purchased externally')
      else shipping_rate || jsonb_build_object('source', coalesce(shipping_rate->>'source', 'manual'))
    end,
    updated_at = now()
  where id = p_order and store_id = v_store;
  if v_order.payment_id like '%:%' then
    update public.channel_orders set
      ship_label_cents = p_label_cents,
      ship_label_source = case
        when ship_label_source in ('ebay', 'marketplace', 'shippo') then ship_label_source
        else 'manual' end
    where store_id = v_store
      and (order_id = v_order.order_no or order_id = split_part(v_order.payment_id, ':', 2));
  end if;
  select nullif(value #>> '{}', '') into v_owner from public.store_settings
   where store_id = v_store and key = 'online_payout_employee_id';
  if v_owner is not null and v_owner !~* '^[0-9a-f-]{36}$' then v_owner := null; end if;
  select id into v_prev from public.portal_expenses
   where store_id = v_store and order_id = p_order and source = 'manual_label' and voided_at is null
   limit 1;
  if v_prev is not null then
    update public.portal_expenses set
      amount_cents = p_label_cents,
      description = 'Shipping label ' || coalesce(v_order.order_no, p_order::text),
      employee_id = v_owner::uuid,
      needs_reimbursement = (v_owner is not null)
    where id = v_prev;
  elsif p_label_cents > 0 then
    insert into public.portal_expenses(
      store_id, description, category, amount_cents, needs_reimbursement, employee_id, source, order_id)
    values (v_store, 'Shipping label ' || coalesce(v_order.order_no, p_order::text), 'Shipping', p_label_cents, v_owner is not null, v_owner::uuid, 'manual_label', p_order);
  end if;

  if v_order.sale_id is not null and p_label_cents > 0 then
    perform public.payout_refreeze_sale(v_order.sale_id);
  elsif v_order.payment_id like '%:%' and p_label_cents > 0 then
    select coalesce(s.ticket_id::text, 'sale:' || s.id::text) into v_ticket
      from public.sales s
     where s.store_id = v_store
       and s.payment_id = v_order.payment_id
       and s.voided_at is null
     order by s.id desc
     limit 1;
    if v_ticket is not null then
      perform public.payout_refreeze_ticket(v_store, v_ticket);
    end if;
  end if;
end $$;

-- A later order from the same buyer does not join a box that already has its label.
create or replace function public.web_order_auto_bundle_eligible(w public.web_orders)
returns boolean
language sql
stable
as $$
  select
    w.status = 'paid'
    and coalesce(w.fulfillment, 'ship') = 'ship'
    and w.canceled_at is null
    and w.shipped_at is null
    and w.delivered_at is null
    and w.packaged_at is null
    and w.label_purchased_at is null
    and w.label_uploaded_at is null
    and w.clerk_label_done_at is null
    and w.label_url is null
    and w.label_storage_path is null
    and nullif(btrim(coalesce(w.tracking_number, '')), '') is null
    and public.bundle_addr(w.buyer_name) <> ''
    and public.bundle_addr(w.ship_line1) <> ''
    and public.bundle_addr(w.ship_postal) <> '';
$$;

commit;
