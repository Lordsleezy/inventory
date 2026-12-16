-- When a paid ship order lands (or gets a ship-to), auto-link it with any other
-- open orders for the same buyer + address on the same channel that are still
-- unpacked and have no label bought/uploaded yet. Staff can still Unbundle or
-- Split. Does not clear labels (peers with labels are skipped).

begin;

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
    and w.label_url is null
    and w.label_storage_path is null
    and nullif(btrim(coalesce(w.tracking_number, '')), '') is null
    and public.bundle_addr(w.buyer_name) <> ''
    and public.bundle_addr(w.ship_line1) <> ''
    and public.bundle_addr(w.ship_postal) <> '';
$$;

revoke all on function public.web_order_auto_bundle_eligible(public.web_orders) from public, anon;
grant execute on function public.web_order_auto_bundle_eligible(public.web_orders) to authenticated, service_role;

create or replace function public.auto_bundle_open_order(p_store uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lead public.web_orders;
  v_ids uuid[] := '{}';
  i int;
  j int;
  v_rowcount int := 0;
  v_new_links int := 0;
begin
  if p_store is null or p_order_id is null then
    return jsonb_build_object('ok', false, 'reason', 'missing_args');
  end if;

  select * into lead
  from public.web_orders
  where store_id = p_store and id = p_order_id;
  if lead.id is null then
    return jsonb_build_object('ok', false, 'reason', 'order_not_found');
  end if;
  if not public.web_order_auto_bundle_eligible(lead) then
    return jsonb_build_object('ok', false, 'reason', 'not_eligible');
  end if;
  if exists (
    select 1 from public.bundle_splits s
    where s.store_id = p_store and s.order_id = lead.id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'split');
  end if;
  if exists (
    select 1
    from public.bundle_links l
    join public.web_orders other
      on other.store_id = p_store
     and other.id = case when l.order_id = lead.id then l.peer_id else l.order_id end
    where l.store_id = p_store
      and (l.order_id = lead.id or l.peer_id = lead.id)
      and not public.web_order_auto_bundle_eligible(other)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'linked_to_labeled');
  end if;

  -- Eligible peers: same channel/buyer/address, unpacked, no label, not split.
  -- Skip anyone already linked to an ineligible order so a labeled line does
  -- not pull the new order into that box through transitive links.
  select coalesce(array_agg(w.id order by w.paid_at nulls last, w.sku, w.id), '{}')
  into v_ids
  from public.web_orders w
  where w.store_id = p_store
    and w.id <> lead.id
    and public.web_order_auto_bundle_eligible(w)
    and lower(coalesce(w.channel, '')) = lower(coalesce(lead.channel, ''))
    and public.bundle_addr(w.buyer_name) = public.bundle_addr(lead.buyer_name)
    and public.bundle_addr(w.ship_line1) = public.bundle_addr(lead.ship_line1)
    and public.bundle_addr(coalesce(w.ship_line2, '')) = public.bundle_addr(coalesce(lead.ship_line2, ''))
    and public.bundle_addr(w.ship_city) = public.bundle_addr(lead.ship_city)
    and public.bundle_addr(w.ship_region) = public.bundle_addr(lead.ship_region)
    and public.bundle_addr(w.ship_postal) = public.bundle_addr(lead.ship_postal)
    and not exists (
      select 1 from public.bundle_splits s
      where s.store_id = p_store and s.order_id = w.id
    )
    and not exists (
      select 1
      from public.bundle_links l
      join public.web_orders other
        on other.store_id = p_store
       and other.id = case when l.order_id = w.id then l.peer_id else l.order_id end
      where l.store_id = p_store
        and (l.order_id = w.id or l.peer_id = w.id)
        and not public.web_order_auto_bundle_eligible(other)
    );

  if cardinality(v_ids) < 1 then
    return jsonb_build_object('ok', false, 'reason', 'no_peers', 'id', lead.id);
  end if;

  v_ids := array_prepend(lead.id, v_ids);

  for i in 1 .. cardinality(v_ids) loop
    for j in i + 1 .. cardinality(v_ids) loop
      insert into public.bundle_links (store_id, order_id, peer_id)
      values (p_store, v_ids[i], v_ids[j])
      on conflict do nothing;
      get diagnostics v_rowcount = row_count;
      v_new_links := v_new_links + v_rowcount;
      insert into public.bundle_links (store_id, order_id, peer_id)
      values (p_store, v_ids[j], v_ids[i])
      on conflict do nothing;
      get diagnostics v_rowcount = row_count;
      v_new_links := v_new_links + v_rowcount;
    end loop;
  end loop;

  if v_new_links > 0 then
    insert into public.events(store_id, sku, kind, field, new_value, actor, note)
    values (
      p_store,
      lead.sku,
      'edit',
      'order_auto_bundled',
      array_to_string(v_ids, ','),
      'order sync',
      format(
        'Auto-bundled %s open items (same buyer, unpacked, no label).',
        cardinality(v_ids)
      )
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'count', cardinality(v_ids),
    'ids', to_jsonb(v_ids),
    'new_links', v_new_links
  );
end $$;

revoke all on function public.auto_bundle_open_order(uuid, uuid) from public, anon;
grant execute on function public.auto_bundle_open_order(uuid, uuid) to authenticated, service_role;

create or replace function public.web_orders_auto_bundle_trg()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.auto_bundle_open_order(NEW.store_id, NEW.id);
  return NEW;
end $$;

drop trigger if exists web_orders_auto_bundle on public.web_orders;
create trigger web_orders_auto_bundle
  after insert or update of
    buyer_name, ship_line1, ship_line2, ship_city, ship_region, ship_postal,
    status, fulfillment, canceled_at, packaged_at, shipped_at,
    label_purchased_at, label_uploaded_at, label_url, label_storage_path, tracking_number
  on public.web_orders
  for each row
  execute function public.web_orders_auto_bundle_trg();

commit;
