-- One box weight for a bundled (or multi-id) shipment.
-- Marks every line verified without rewriting unit product weights —
-- the lb is the packed box on the scale, not each SKU's solo weight.

begin;

create or replace function public.portal_verify_shipment_weight(
  p_ids uuid[],
  p_weight_lb numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_ids uuid[] := coalesce(p_ids, '{}');
  o public.web_orders;
  v_name text;
  v_weight numeric := round(p_weight_lb::numeric, 2);
  v_at timestamptz := now();
  v_count int := 0;
  i int;
begin
  if v_store is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if cardinality(v_ids) < 1 then
    raise exception 'need_one' using errcode = 'P0001';
  end if;
  if v_weight is null or v_weight <= 0 or v_weight >= 200 then
    raise exception 'invalid_weight' using errcode = '22023';
  end if;

  v_name := public.disposition_actor_name(auth.uid());

  for i in 1 .. cardinality(v_ids) loop
    select * into o from public.web_orders where store_id = v_store and id = v_ids[i] for update;
    if o.id is null then
      raise exception 'order_not_found' using errcode = 'P0001';
    end if;
    if o.status <> 'paid' or o.fulfillment <> 'ship' or o.canceled_at is not null or o.refund_requested_at is not null then
      raise exception 'order_not_verifiable' using errcode = 'P0001';
    end if;
    if o.packaged_at is not null or o.shipped_at is not null or o.delivered_at is not null then
      raise exception 'order_already_past_verify' using errcode = 'P0001';
    end if;

    update public.web_orders set
      weight_on_file_lb = coalesce(weight_on_file_lb, weight_verified_lb),
      weight_verified_lb = v_weight,
      weight_verified_at = coalesce(weight_verified_at, v_at),
      weight_verified_by = coalesce(weight_verified_by, auth.uid()),
      weight_verified_by_name = coalesce(weight_verified_by_name, v_name),
      updated_at = now()
    where id = o.id;

    insert into public.events(store_id, sku, kind, field, old_value, new_value, actor, actor_id, note)
    values (
      v_store, o.sku, 'edit', 'shipment_weight_verified',
      coalesce(o.weight_verified_lb::text, ''),
      v_weight::text,
      v_name, auth.uid(),
      format('Shipment box weight %s lb for order %s (%s line(s)).',
        v_weight::text, coalesce(o.order_no, o.id::text), cardinality(v_ids))
    );
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object(
    'ok', (1=1),
    'count', v_count,
    'ids', to_jsonb(v_ids),
    'weight_verified_lb', v_weight,
    'weight_verified_at', v_at
  );
end;
$$;

revoke all on function public.portal_verify_shipment_weight(uuid[], numeric) from public, anon;
grant execute on function public.portal_verify_shipment_weight(uuid[], numeric) to authenticated, service_role;

commit;
