-- Bulk remapping: move every SKU in source bin(s) to destination bin(s).
-- Used when relocating store bays onto a trailer (or any bay→bay / bin→bin reorg).

create or replace function public.portal_reassign_location_stock(p_pairs jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_len int;
  v_i int;
  v_from text;
  v_to text;
  v_froms text[] := '{}';
  v_tos text[] := '{}';
  v_sku text;
  v_qty int;
  v_moved_skus int := 0;
  v_moved_units int := 0;
  v_empty int := 0;
  v_fail jsonb := '[]'::jsonb;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' then
    raise exception 'pairs_required' using errcode = '22023';
  end if;
  v_len := jsonb_array_length(p_pairs);
  if v_len is null or v_len < 1 then raise exception 'pairs_required' using errcode = '22023'; end if;
  if v_len > 200 then raise exception 'pairs_too_many' using errcode = '22023'; end if;

  for v_i in 0 .. v_len - 1 loop
    v_from := nullif(btrim(coalesce(p_pairs->v_i->>'from', '')), '');
    v_to := nullif(btrim(coalesce(p_pairs->v_i->>'to', '')), '');
    if v_from is null or v_to is null then
      raise exception 'pair_codes_required' using errcode = '22023';
    end if;
    if v_from = v_to then
      raise exception 'pair_same_location' using errcode = '22023';
    end if;
    if v_from = any (v_froms) then
      raise exception 'pair_duplicate_from' using errcode = '22023';
    end if;
    if v_from = any (v_tos) or v_to = any (v_froms) then
      raise exception 'pair_overlap' using errcode = '22023';
    end if;
    if not exists (select 1 from public.store_locations where store_id = v_store and code = v_from) then
      raise exception 'location_not_found' using errcode = 'P0002';
    end if;
    if not exists (select 1 from public.store_locations where store_id = v_store and code = v_to) then
      raise exception 'location_not_found' using errcode = 'P0002';
    end if;
    v_froms := array_append(v_froms, v_from);
    v_tos := array_append(v_tos, v_to);
  end loop;

  for v_i in 1 .. array_length(v_froms, 1) loop
    v_from := v_froms[v_i];
    v_to := v_tos[v_i];
    if not exists (
      select 1 from public.unit_location_stock
      where store_id = v_store and location_code = v_from and quantity > 0
    ) then
      v_empty := v_empty + 1;
      continue;
    end if;
    for v_sku, v_qty in
      select s.sku, s.quantity
      from public.unit_location_stock s
      where s.store_id = v_store and s.location_code = v_from and s.quantity > 0
      order by s.sku
    loop
      begin
        perform public.portal_move_location_stock(v_sku, v_to, v_qty, v_from);
        v_moved_skus := v_moved_skus + 1;
        v_moved_units := v_moved_units + v_qty;
      exception when others then
        v_fail := v_fail || jsonb_build_array(jsonb_build_object(
          'sku', v_sku, 'from', v_from, 'to', v_to, 'error', sqlerrm
        ));
      end;
    end loop;
  end loop;

  return jsonb_build_object(
    'moved_skus', v_moved_skus,
    'moved_units', v_moved_units,
    'pairs', v_len,
    'empty', v_empty,
    'failed', v_fail
  );
end;
$$;

revoke all on function public.portal_reassign_location_stock(jsonb) from public, anon;
grant execute on function public.portal_reassign_location_stock(jsonb) to authenticated, service_role;
