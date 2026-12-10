-- Stocked SKUs stay state=available at qty 0 so receive can refill them.
-- In stock must require on-hand quantity. Sold must include depleted
-- stocked rows that already have sales, with sold_at / piece counts.

begin;

do $$
declare
  src text;
  next text;
  in_stock_needle text :=
    'or (p_status=''in_stock'' and b.state in (''available'',''reserved'',''repair'') and not b.defective)';
  in_stock_patched text :=
    'or (p_status=''in_stock'' and b.state in (''available'',''reserved'',''repair'') and not b.defective and coalesce(b.qty_on_hand,0)>0)';
  sold_needle text := 'or b.state=p_status)';
  sold_patched text :=
    'or b.state=p_status or (p_status=''sold'' and coalesce(b.is_stocked,(1=0)) and coalesce(b.qty_on_hand,0)=0 and coalesce(b.sold_qty,0)>0))';
  sold_at_needle text :=
    'from public.sales s where u.state=''sold'' and s.store_id=u.store_id and s.sku=u.sku';
  sold_at_patched text :=
    'from public.sales s where (u.state=''sold'' or (coalesce(u.is_stocked,(1=0)) and coalesce(u.qty_on_hand,0)=0)) and s.store_id=u.store_id and s.sku=u.sku';
  piece_needle text := 'case when pf.state=''sold'' then coalesce(';
  piece_patched text :=
    'case when pf.state=''sold'' or (p_status=''sold'' and coalesce(pu.is_stocked,(1=0)) and coalesce(pu.qty_on_hand,0)=0) then coalesce(';
  total_needle text :=
    'or (p_status=''inventory_total'' and b.state in (''available'',''reserved'',''repair''))';
  total_patched text :=
    'or (p_status=''inventory_total'' and b.state in (''available'',''reserved'',''repair'') and coalesce(b.qty_on_hand,0)>0)';
  listed_needle text :=
    'or (p_status=''listed'' and b.state in (''available'',''reserved'',''repair'') and not b.defective';
  listed_patched text :=
    'or (p_status=''listed'' and b.state in (''available'',''reserved'',''repair'') and not b.defective and coalesce(b.qty_on_hand,0)>0';
begin
  select pg_get_functiondef(
    'public.receive_inventory_list(text,text,boolean,text,integer,integer,text)'::regprocedure
  ) into src;

  if position('coalesce(b.qty_on_hand,0)>0)' in src) > 0
     and position('p_status=''sold'' and coalesce(b.is_stocked' in src) > 0 then
    return;
  end if;

  next := src;

  if position(in_stock_patched in next) = 0 then
    if position(in_stock_needle in next) = 0 then
      raise exception 'receive_inventory_list in_stock filter was not found';
    end if;
    next := replace(next, in_stock_needle, in_stock_patched);
  end if;

  if position(sold_patched in next) = 0 then
    if position(sold_needle in next) = 0 then
      raise exception 'receive_inventory_list sold filter was not found';
    end if;
    next := replace(next, sold_needle, sold_patched);
  end if;

  if position(sold_at_patched in next) = 0 then
    if position(sold_at_needle in next) = 0 then
      raise exception 'receive_inventory_list sold_at join was not found';
    end if;
    next := replace(next, sold_at_needle, sold_at_patched);
  end if;

  if position(piece_patched in next) = 0 then
    if position(piece_needle in next) = 0 then
      raise exception 'receive_inventory_list piece_count sold branch was not found';
    end if;
    next := replace(next, piece_needle, piece_patched);
  end if;

  if position(total_patched in next) = 0 and position(total_needle in next) > 0 then
    next := replace(next, total_needle, total_patched);
  end if;

  if position(listed_patched in next) = 0 and position(listed_needle in next) > 0 then
    next := replace(next, listed_needle, listed_patched);
  end if;

  if next = src then
    raise exception 'receive_inventory_list stocked sold/in-stock tabs were not patched';
  end if;

  execute next;
end $$;

commit;
