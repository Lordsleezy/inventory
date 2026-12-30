-- Mark shipped is one tap. A packaged order can ship with no scan.
-- A scanned barcode still has to match the label when one is entered.

begin;

create or replace function public.portal_mark_order_shipped(
  p_order uuid,
  p_barcode text default null,
  p_override_reason text default null
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  o public.web_orders;
  v_name text;
  v_at timestamptz;
  v_norm text;
  v_order_norm text;
  v_mkt_norm text;
  v_override text := nullif(btrim(coalesce(p_override_reason, '')), '');
  v_sku_scan boolean;
  v_hit boolean;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into o from public.web_orders where id = p_order and store_id = v_store for update;
  if not found then raise exception 'order_not_found' using errcode = 'P0001'; end if;
  if o.status <> 'paid' or o.fulfillment <> 'ship' or o.refund_requested_at is not null then
    raise exception 'order_not_shippable' using errcode = 'P0001';
  end if;
  if o.packaged_at is null then raise exception 'order_not_packaged' using errcode = 'P0001'; end if;
  if o.delivered_at is not null then raise exception 'order_already_delivered' using errcode = 'P0001'; end if;
  if o.shipped_at is not null then return; end if;

  v_order_norm := public.floor_normalize_tracking(o.tracking_number);
  v_mkt_norm := public.floor_normalize_tracking(o.marketplace_tracking_number);
  v_norm := public.floor_normalize_tracking(p_barcode);
  v_sku_scan := btrim(coalesce(p_barcode, '')) = o.sku;
  v_hit := v_order_norm is not null and v_order_norm is not distinct from v_norm
    or v_mkt_norm is not null and v_mkt_norm is not distinct from v_norm
    or public.floor_scan_contains_tracking(p_barcode, o.tracking_number)
    or public.floor_scan_contains_tracking(p_barcode, o.marketplace_tracking_number);

  if v_norm is not null and not v_sku_scan and not v_hit then
    raise exception 'tracking_mismatch' using errcode = 'P0001';
  end if;

  v_name := public.disposition_actor_name(auth.uid());
  update public.web_orders set
    shipped_at = now(),
    shipped_by = auth.uid(),
    shipped_by_name = v_name,
    updated_at = now()
  where id = p_order
  returning shipped_at into v_at;
  insert into public.events(store_id, sku, kind, field, new_value, actor, actor_id, note)
  values (v_store, o.sku, 'edit', 'order_marked_shipped', v_at::text, v_name, auth.uid(),
    format('Order %s marked shipped.%s',
      coalesce(o.order_no, o.id::text),
      case when v_override is not null then ' Override: ' || v_override else '' end));
end $$;

revoke all on function public.portal_mark_order_shipped(uuid, text, text) from public, anon;
grant execute on function public.portal_mark_order_shipped(uuid, text, text) to authenticated, service_role;

create or replace function public.portal_bundle_ship_peers(p_order uuid, p_barcode text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_name text := public.disposition_actor_name(auth.uid());
  lead public.web_orders;
  peer public.web_orders;
  v_norm text := public.floor_normalize_tracking(p_barcode);
  v_prev_track text;
  v_prev_mkt text;
  shipped int := 0;
  skus jsonb := '[]'::jsonb;
  left_unpackaged jsonb := '[]'::jsonb;
begin
  if v_store is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  select * into lead from public.web_orders where id = p_order and store_id = v_store;
  if not found then raise exception 'order_not_found' using errcode = 'P0001'; end if;
  if lead.shipped_at is null then raise exception 'lead_not_shipped' using errcode = 'P0001'; end if;
  if btrim(coalesce(p_barcode, '')) = lead.sku then
    return jsonb_build_object('ok', true, 'shipped', 0, 'skus', skus, 'left_unpackaged', left_unpackaged);
  end if;
  if v_norm is not null and not (
    public.floor_normalize_tracking(lead.tracking_number) is not null
      and public.floor_normalize_tracking(lead.tracking_number) is not distinct from v_norm
    or public.floor_normalize_tracking(lead.marketplace_tracking_number) is not null
      and public.floor_normalize_tracking(lead.marketplace_tracking_number) is not distinct from v_norm
    or public.floor_scan_contains_tracking(p_barcode, lead.tracking_number)
    or public.floor_scan_contains_tracking(p_barcode, lead.marketplace_tracking_number)
  ) then
    raise exception 'tracking_mismatch' using errcode = 'P0001';
  end if;
  v_norm := coalesce(
    public.floor_normalize_tracking(lead.tracking_number),
    public.floor_normalize_tracking(lead.marketplace_tracking_number),
    v_norm
  );

  for peer in
    select w.* from public.web_orders w
    where w.store_id = v_store
      and w.id <> lead.id
      and w.shipped_at is null
      and w.canceled_at is null
      and w.refund_requested_at is null
      and coalesce(w.fulfillment, 'ship') = 'ship'
      and lower(coalesce(w.channel, '')) = lower(coalesce(lead.channel, ''))
      and public.bundle_addr(w.buyer_name) = public.bundle_addr(lead.buyer_name)
      and public.bundle_addr(lead.buyer_name) <> ''
      and not exists (select 1 from public.bundle_splits s where s.store_id = v_store and s.order_id = w.id)
      and (
        (
          public.bundle_addr(w.ship_line1) = public.bundle_addr(lead.ship_line1)
          and public.bundle_addr(w.ship_line2) = public.bundle_addr(lead.ship_line2)
          and public.bundle_addr(w.ship_city) = public.bundle_addr(lead.ship_city)
          and public.bundle_addr(w.ship_region) = public.bundle_addr(lead.ship_region)
          and public.bundle_addr(w.ship_postal) = public.bundle_addr(lead.ship_postal)
          and public.bundle_addr(lead.ship_line1) <> ''
          and public.bundle_addr(lead.ship_postal) <> ''
        )
        or exists (
          select 1 from public.bundle_links l
          where l.store_id = v_store
            and ((l.order_id = lead.id and l.peer_id = w.id) or (l.order_id = w.id and l.peer_id = lead.id))
        )
      )
  loop
    if peer.packaged_at is null then
      left_unpackaged := left_unpackaged || jsonb_build_array(peer.sku);
      continue;
    end if;
    v_prev_track := peer.tracking_number;
    v_prev_mkt := peer.marketplace_tracking_number;
    if v_norm is not null then
      update public.web_orders set
        tracking_number = v_norm,
        marketplace_tracking_number = v_norm,
        carrier = coalesce(peer.carrier, lead.carrier),
        updated_at = now()
      where id = peer.id;
    end if;
    begin
      perform public.portal_mark_order_shipped(peer.id, nullif(btrim(coalesce(p_barcode, '')), ''));
    exception when others then
      update public.web_orders set
        tracking_number = v_prev_track,
        marketplace_tracking_number = v_prev_mkt,
        updated_at = now()
      where id = peer.id;
      left_unpackaged := left_unpackaged || jsonb_build_array(peer.sku);
      continue;
    end;
    update public.web_orders set
      scanned_out_at = now(),
      scanned_out_by = auth.uid(),
      scanned_out_by_name = v_name,
      updated_at = now()
    where id = peer.id;
    insert into public.events(store_id, sku, kind, field, new_value, actor, actor_id, note)
    values (v_store, peer.sku, 'edit', 'order_marked_shipped', now()::text, v_name, auth.uid(),
      format('Shipped with order %s as one box.', coalesce(lead.order_no, left(lead.id::text, 8))));
    shipped := shipped + 1;
    skus := skus || jsonb_build_array(peer.sku);
  end loop;
  return jsonb_build_object('ok', true, 'shipped', shipped, 'skus', skus, 'left_unpackaged', left_unpackaged);
end $$;

revoke all on function public.portal_bundle_ship_peers(uuid, text) from public, anon;
grant execute on function public.portal_bundle_ship_peers(uuid, text) to authenticated, service_role;

commit;
