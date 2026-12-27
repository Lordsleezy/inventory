-- Pack SKUs (listing_specs.parent_sku) are the same physical stock as the parent.
-- Their qty is parent qty divided by pack size, so counting both inflates inventory.
-- A pack or its parent is already on eBay when any SKU in that family has a live
-- selling-account listing. Ready to list then counts the stock items and receive
-- groups that still need a listing.

begin;

create or replace function public.unit_pack_parent_sku(p_store uuid, p_sku text)
returns text
language sql
stable
set search_path = public
as $$
  select nullif(btrim(u.listing_specs->>'parent_sku'), '')
    from public.units u
   where u.store_id = p_store
     and u.sku = p_sku
     and nullif(btrim(u.listing_specs->>'parent_sku'), '') is not null
     and exists (
       select 1 from public.units p
        where p.store_id = p_store
          and p.sku = nullif(btrim(u.listing_specs->>'parent_sku'), '')
     );
$$;

create or replace function public.unit_is_pack_sku(p_store uuid, p_sku text)
returns boolean
language sql
stable
set search_path = public
as $$
  select public.unit_pack_parent_sku(p_store, p_sku) is not null;
$$;

create or replace function public.unit_ebay_listing_live(p_store uuid, p_sku text)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1
      from public.listings l
     where l.store_id = p_store
       and l.sku = p_sku
       and l.channel = 'ebay'
       and l.status = 'listed'
       and nullif(btrim(l.listing_id), '') is not null
       and (
         l.ebay_account_id is null
         or exists (
           select 1 from public.ebay_accounts a
            where a.id = l.ebay_account_id
              and a.store_id = p_store
              and a.role = 'selling'
         )
       )
  );
$$;

create or replace function public.unit_family_ebay_listed(p_store uuid, p_sku text)
returns boolean
language sql
stable
set search_path = public
as $$
  select public.unit_ebay_listing_live(p_store, coalesce(public.unit_pack_parent_sku(p_store, p_sku), p_sku))
      or exists (
        select 1
          from public.units c
         where c.store_id = p_store
           and nullif(btrim(c.listing_specs->>'parent_sku'), '') = coalesce(public.unit_pack_parent_sku(p_store, p_sku), p_sku)
           and public.unit_ebay_listing_live(p_store, c.sku)
      );
$$;

revoke all on function public.unit_pack_parent_sku(uuid, text) from public, anon, authenticated;
revoke all on function public.unit_is_pack_sku(uuid, text) from public, anon, authenticated;
revoke all on function public.unit_ebay_listing_live(uuid, text) from public, anon, authenticated;
revoke all on function public.unit_family_ebay_listed(uuid, text) from public, anon, authenticated;
grant execute on function public.unit_pack_parent_sku(uuid, text) to service_role;
grant execute on function public.unit_is_pack_sku(uuid, text) to service_role;
grant execute on function public.unit_ebay_listing_live(uuid, text) to service_role;
grant execute on function public.unit_family_ebay_listed(uuid, text) to service_role;

create or replace function public.unit_inventory_bucket(u public.units)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when u.state not in ('available', 'reserved', 'repair') then null
    when public.unit_dns(u.listing_specs) then 'dns'
    when public.unit_is_defective(u.listing_specs, u.condition) then 'defective'
    when public.unit_family_ebay_listed(u.store_id, u.sku) then 'listed'
    when u.ebay_never_list
      or public.floor_unit_never_list_reason(u.store_id, u.sku, 'ebay') is not null then 'never_list'
    when public.unit_is_unfinished(public.unit_listing_gaps(u)) then 'not_ready'
    else 'not_listed'
  end;
$$;

create or replace function public.inventory_totals()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  result jsonb;
begin
  if v_store is null or not (
    public.portal_is_admin()
    or exists (
      select 1 from public.staff s
      where s.user_id = auth.uid() and s.store_id = v_store and s.deactivated_at is null
    )
  ) then
    raise exception 'inventory_access_denied' using errcode = '42501';
  end if;

  with counts as materialized (
    select u.sku,
           greatest(coalesce(u.qty_on_hand, 1), 0) qty,
           public.unit_inventory_bucket(u) bucket,
           public.unit_is_pack_sku(u.store_id, u.sku) pack_sku
      from public.units u
     where u.store_id = v_store
       and u.state in ('available', 'reserved', 'repair')
  ), stock as (
    select * from counts where not pack_sku
  )
  select jsonb_build_object(
    'total', coalesce(sum(qty), 0)::int,
    'total_skus', coalesce(count(*), 0)::int,
    -- One count per in-stock stock SKU whose family is live on eBay.
    'listed', coalesce(count(*) filter (where bucket = 'listed'), 0)::int,
    'listed_pieces', coalesce(sum(qty) filter (where bucket = 'listed'), 0)::int,
    'not_listed', coalesce(sum(qty) filter (where bucket = 'not_listed'), 0)::int,
    'not_listed_skus', coalesce(count(*) filter (where bucket = 'not_listed'), 0)::int,
    'not_listed_pieces', coalesce(sum(qty) filter (where bucket = 'not_listed'), 0)::int,
    'not_listed_groups', coalesce((
      select count(*)::int from (
        select distinct coalesce(m.group_id::text, s.sku)
          from stock s
          left join public.receive_group_members m
            on m.store_id = v_store and m.sku = s.sku and m.detached_at is null
         where s.bucket = 'not_listed'
      ) ready_groups
    ), 0),
    'not_ready', coalesce(sum(qty) filter (where bucket = 'not_ready'), 0)::int,
    'dns', coalesce(sum(qty) filter (where bucket = 'dns'), 0)::int,
    'never_list', coalesce(sum(qty) filter (where bucket = 'never_list'), 0)::int,
    'defective', coalesce(sum(qty) filter (where bucket = 'defective'), 0)::int
  ) into result
  from stock;

  return result;
end;
$$;

-- Card lists show the parent stock row. Pack SKUs stay searchable by SKU.
do $$
declare
  f record;
  src text;
  next text;
  hits int := 0;
  total_qty text := 'p_status=''inventory_total'' and b.state in (''available'',''reserved'',''repair'') and coalesce(b.qty_on_hand,0)>0';
  total_plain text := 'p_status=''inventory_total'' and b.state in (''available'',''reserved'',''repair'')';
  stock_qty text := 'p_status=''in_stock'' and b.state in (''available'',''reserved'',''repair'') and not b.defective and coalesce(b.qty_on_hand,0)>0';
  stock_plain text := 'p_status=''in_stock'' and b.state in (''available'',''reserved'',''repair'') and not b.defective';
  bucket_check text := 'public.unit_inventory_bucket(card_u)=substring(p_status from 11)';
  not_ready_check text := 'public.unit_inventory_bucket(card_u)=''not_ready''';
  dns_check text := 'p_status=''dns'' and b.state in (''available'',''reserved'',''repair'') and public.unit_dns(b.listing_specs)';
  defective_check text := 'p_status=''defective'' and b.state in (''available'',''reserved'',''repair'') and b.defective';
begin
  for f in
    select p.oid
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'receive_inventory_list',
         'portal_inventory_list',
         'portal_inventory_list_with_locations',
         'staff_inventory_list'
       )
  loop
    src := pg_get_functiondef(f.oid);
    if position('inventory_total' in src) = 0 then
      continue;
    end if;
    if position('unit_is_pack_sku' in src) > 0 then
      hits := hits + 1;
      continue;
    end if;
    next := src;
    if position(total_qty in next) > 0 then
      next := replace(next, total_qty, total_qty || ' and not public.unit_is_pack_sku(v_store, b.sku)');
    elsif position(total_plain in next) > 0 then
      next := replace(next, total_plain, total_plain || ' and not public.unit_is_pack_sku(v_store, b.sku)');
    else
      raise exception 'inventory_total filter was not found in %', f.oid::regprocedure;
    end if;
    if position(stock_qty in next) > 0 then
      next := replace(next, stock_qty, stock_qty || ' and not public.unit_is_pack_sku(v_store, b.sku)');
    elsif position(stock_plain in next) > 0 then
      next := replace(next, stock_plain, stock_plain || ' and not public.unit_is_pack_sku(v_store, b.sku)');
    end if;
    if position(bucket_check in next) = 0 then
      raise exception 'inventory bucket filter was not found in %', f.oid::regprocedure;
    end if;
    next := replace(next, bucket_check, bucket_check || ' and not public.unit_is_pack_sku(v_store, card_u.sku)');
    if position(not_ready_check in next) > 0 then
      next := replace(next, not_ready_check, not_ready_check || ' and not public.unit_is_pack_sku(v_store, card_u.sku)');
    end if;
    if position(dns_check in next) > 0 then
      next := replace(next, dns_check, dns_check || ' and not public.unit_is_pack_sku(v_store, b.sku)');
    end if;
    if position(defective_check in next) > 0 then
      next := replace(next, defective_check, defective_check || ' and not public.unit_is_pack_sku(v_store, b.sku)');
    end if;
    execute next;
    hits := hits + 1;
  end loop;
  if hits < 1 then
    raise exception 'no inventory list functions were patched for pack SKUs';
  end if;
end $$;

commit;
