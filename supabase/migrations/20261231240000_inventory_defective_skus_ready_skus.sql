-- Total inventory shows a live defective SKU count next to the SKU total.
-- Ready to list counts each ready SKU. A receive group can hold SKUs that sell
-- separately, so collapsing that group made the ready card disagree with itself.

begin;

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
           public.unit_is_pack_sku(u.store_id, u.sku) pack_sku,
           public.unit_pack_parent_sku(u.store_id, u.sku) parent_sku
      from public.units u
     where u.store_id = v_store
       and u.state in ('available', 'reserved', 'repair')
  ), stock as (
    select * from counts where not pack_sku
  )
  select jsonb_build_object(
    'total', coalesce(sum(qty), 0)::int,
    'total_skus', (select count(*)::int from counts),
    'listed', coalesce(count(*) filter (where bucket = 'listed'), 0)::int,
    'listed_pieces', coalesce(sum(qty) filter (where bucket = 'listed'), 0)::int,
    'not_listed', coalesce(sum(qty) filter (where bucket = 'not_listed'), 0)::int,
    'not_listed_skus', coalesce(count(*) filter (where bucket = 'not_listed'), 0)::int,
    'not_listed_pieces', coalesce(sum(qty) filter (where bucket = 'not_listed'), 0)::int,
    'not_listed_groups', coalesce(count(*) filter (where bucket = 'not_listed'), 0)::int,
    'not_listed_packs', coalesce((
      select count(*)::int
        from counts p
        join stock s on s.sku = p.parent_sku
       where p.pack_sku
         and s.bucket = 'not_listed'
    ), 0),
    'not_ready', coalesce(sum(qty) filter (where bucket = 'not_ready'), 0)::int,
    'dns', coalesce(sum(qty) filter (where bucket = 'dns'), 0)::int,
    'never_list', coalesce(sum(qty) filter (where bucket = 'never_list'), 0)::int,
    'defective', coalesce(sum(qty) filter (where bucket = 'defective'), 0)::int,
    'defective_skus', (select count(*)::int from counts where bucket = 'defective')
  ) into result
  from stock;

  return result;
end;
$$;

-- Ready-to-list rows stay one per SKU. Other inventory tabs still group a receive batch.
do $$
declare
  src text;
  next text;
  needle text := 'partition by coalesce(m.group_id::text,f.sku)';
  patched text := 'partition by case when p_status=''inventory_not_listed'' then f.sku else coalesce(m.group_id::text,f.sku) end';
  hits int := 0;
begin
  select pg_get_functiondef('public.receive_inventory_list(text,text,boolean,text,integer,integer,text,text,text)'::regprocedure)
    into src;
  if src is null then
    raise exception 'receive_inventory_list was not found';
  end if;
  if position(patched in src) > 0 then
    return;
  end if;
  hits := (length(src) - length(replace(src, needle, ''))) / length(needle);
  if hits <> 3 then
    raise exception 'receive_inventory_list group partition was not found 3 times, found %', hits;
  end if;
  next := replace(src, needle, patched);
  execute next;
end $$;

commit;
