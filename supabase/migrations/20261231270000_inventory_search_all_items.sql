-- Typed inventory searches show each matching SKU, with sellable stock first.
begin;

do $$
declare
  src text;
  next text;
  group_needle text := 'partition by case when p_status=''inventory_not_listed'' then f.sku else coalesce(m.group_id::text,f.sku) end';
  group_patched text := 'partition by case when p_status=''inventory_not_listed'' or nullif(btrim(p_query),'''') is not null then f.sku else coalesce(m.group_id::text,f.sku) end';
  sort_needle text := 'case when p_sort=''sku'' then sku::numeric end desc nulls last';
  sort_patched text := 'case when p_sort=''sku'' and p_status=''all'' and nullif(btrim(p_query),'''') is not null then case when state in (''available'',''reserved'',''repair'') and coalesce(qty_on_hand,0)>0 then case when defective then 1 else 0 end else 2 end end, case when p_sort=''sku'' then sku::numeric end desc nulls last';
begin
  select pg_get_functiondef('public.receive_inventory_list(text,text,boolean,text,integer,integer,text,text,text)'::regprocedure)
    into src;
  if src is null then raise exception 'receive_inventory_list was not found'; end if;
  if (length(src)-length(replace(src,group_needle,''))) / length(group_needle) <> 3 then
    raise exception 'inventory search grouping changed';
  end if;
  if (length(src)-length(replace(src,sort_needle,''))) / length(sort_needle) <> 2 then
    raise exception 'inventory search sorting changed';
  end if;
  next := replace(src,group_needle,group_patched);
  next := replace(next,sort_needle,sort_patched);
  execute next;
end $$;

commit;
