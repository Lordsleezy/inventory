-- Inventory Filter can narrow by time since received and by price, and sort
-- oldest/newest received or price high to low. Existing 7-argument calls keep working.

do $$
declare
  src text;
  next text;
  sort_needle text := 'p_sort not in (''sku'',''price'',''date'')';
  sort_patched text := 'p_sort not in (''sku'',''price'',''date'',''price_desc'',''received'',''received_asc'') or coalesce(p_received,''any'') not in (''any'',''7d'',''30d'',''90d'',''older90'') or coalesce(p_price,''any'') not in (''any'',''under25'',''25to50'',''50to100'',''over100'')';
  location_needle text := 'where x.store_id=v_store and x.sku=b.sku and x.location_code=p_location))';
  location_patched text := $p$where x.store_id=v_store and x.sku=b.sku and x.location_code=p_location))
      and (coalesce(p_received,'any')='any'
        or (p_received='7d' and b.received_at >= now() - interval '7 days')
        or (p_received='30d' and b.received_at >= now() - interval '30 days')
        or (p_received='90d' and b.received_at >= now() - interval '90 days')
        or (p_received='older90' and (b.received_at is null or b.received_at < now() - interval '90 days')))
      and (coalesce(p_price,'any')='any'
        or (p_price='under25' and coalesce(b.sold_price_cents, b.ask_cents) < 2500)
        or (p_price='25to50' and coalesce(b.sold_price_cents, b.ask_cents) >= 2500 and coalesce(b.sold_price_cents, b.ask_cents) < 5000)
        or (p_price='50to100' and coalesce(b.sold_price_cents, b.ask_cents) >= 5000 and coalesce(b.sold_price_cents, b.ask_cents) < 10000)
        or (p_price='over100' and coalesce(b.sold_price_cents, b.ask_cents) >= 10000))$p$;
  order_needle text := 'case when p_sort=''price'' then coalesce(sold_price_cents,ask_cents) end asc nulls last,
      case when p_sort=''date'' then coalesce(sold_at,received_at) end desc nulls last,sku desc';
  order_patched text := 'case when p_sort=''price'' then coalesce(sold_price_cents,ask_cents) end asc nulls last,
      case when p_sort=''price_desc'' then coalesce(sold_price_cents,ask_cents) end desc nulls last,
      case when p_sort=''received'' then received_at end desc nulls last,
      case when p_sort=''received_asc'' then received_at end asc nulls last,
      case when p_sort=''date'' then coalesce(sold_at,received_at) end desc nulls last,sku desc';
begin
  if to_regprocedure('public.receive_inventory_list(text,text,boolean,text,integer,integer,text,text,text)') is not null then
    return;
  end if;

  select pg_get_functiondef('public.receive_inventory_list(text,text,boolean,text,integer,integer,text)'::regprocedure)
    into src;
  if src is null then
    raise exception 'receive_inventory_list was not found';
  end if;

  next := replace(
    src,
    'p_location text DEFAULT ''all''::text)',
    'p_location text DEFAULT ''all''::text, p_received text DEFAULT ''any''::text, p_price text DEFAULT ''any''::text)'
  );
  if next = src then
    raise exception 'receive_inventory_list signature was not updated';
  end if;

  if position(sort_needle in next) = 0 then
    raise exception 'receive_inventory_list sort check was not found';
  end if;
  next := replace(next, sort_needle, sort_patched);

  if position(location_needle in next) = 0 then
    raise exception 'receive_inventory_list location filter was not found';
  end if;
  next := replace(next, location_needle, location_patched);

  if position(order_needle in next) = 0 then
    raise exception 'receive_inventory_list sort order was not found';
  end if;
  next := replace(next, order_needle, order_patched);

  drop function public.receive_inventory_list(text, text, boolean, text, integer, integer, text);
  execute next;
end $$;

revoke all on function public.receive_inventory_list(text, text, boolean, text, integer, integer, text, text, text) from public, anon;
grant execute on function public.receive_inventory_list(text, text, boolean, text, integer, integer, text, text, text) to authenticated;
