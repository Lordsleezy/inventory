begin;

-- Deduct warehouse stock before In Store. Remember the bin when a sale takes
-- the last warehouse unit, so the order still tells staff where to pick it up.
create or replace function public.trim_location_stock_on_sale()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_remove int := old.qty_on_hand-new.qty_on_hand;
  x record;
  v_take int;
  v_taken text;
  v_pick text;
begin
  if v_remove <= 0 then return new; end if;
  select p.location_code into v_pick from public.unit_pick_locations p
    where p.store_id=new.store_id and p.sku=new.sku;

  for x in select a.location_code,a.quantity,
      lower(btrim(coalesce(b.name,''))) = 'in store' as in_store
    from public.unit_location_stock a
    join public.store_locations l on l.store_id=a.store_id and l.code=a.location_code
    left join public.store_bays b on b.store_id=l.store_id and b.bay_no=l.bay_no
    where a.store_id=new.store_id and a.sku=new.sku
    order by (lower(btrim(coalesce(b.name,''))) = 'in store'),
      (a.location_code = v_pick) desc nulls last,
      l.bay_no,l.row_no,l.bin_no nulls first
    for update of a
  loop
    exit when v_remove <= 0;
    v_take := least(v_remove,x.quantity);
    if v_take = x.quantity then
      delete from public.unit_location_stock where store_id=new.store_id
        and sku=new.sku and location_code=x.location_code;
    else
      update public.unit_location_stock set quantity=quantity-v_take,updated_at=now()
      where store_id=new.store_id and sku=new.sku and location_code=x.location_code;
    end if;
    if not x.in_store and v_taken is null then v_taken := x.location_code; end if;
    v_remove := v_remove-v_take;
  end loop;

  if v_taken is not null and not exists (
    select 1 from public.unit_location_stock a
    join public.store_locations l on l.store_id=a.store_id and l.code=a.location_code
    left join public.store_bays b on b.store_id=l.store_id and b.bay_no=l.bay_no
    where a.store_id=new.store_id and a.sku=new.sku and a.quantity > 0
      and lower(btrim(coalesce(b.name,''))) <> 'in store'
  ) then
    insert into public.unit_pick_locations(store_id,sku,location_code,updated_at)
      select new.store_id,new.sku,v_taken,now()
      where exists (select 1 from public.sku_ledger k where k.sku=new.sku)
    on conflict(store_id,sku) do update
      set location_code=excluded.location_code,updated_at=now(),updated_by=null;
  end if;
  return new;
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
      and o.canceled_at is null and o.refund_requested_at is null), '[]'::jsonb);
end $$;

commit;
