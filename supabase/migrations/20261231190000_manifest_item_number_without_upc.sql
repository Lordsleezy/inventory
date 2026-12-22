-- Petco manifests leave UPC blank and identify each row by Item #.
-- Keep a blank UPC blank. Do not copy the item number into UPC: 6-7 digit
-- item numbers expand as UPC-E and would look up the wrong product.

begin;

create or replace function public.normalize_manifest_upc(p_upc text)
returns text language sql immutable strict set search_path = public as $$
  with code as (select regexp_replace(p_upc, '[[:space:],-]', '', 'g') as v)
  select case
    when v = '' then ''
    when v !~ '^[0-9]+$' then null
    when length(v) = 14 and left(v,2) = '00' then substr(v,3)
    when length(v) = 13 and left(v,1) = '0' then substr(v,2)
    else v end from code;
$$;

create or replace function public.portal_import_manifest_lines(p_id uuid, p_lines jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_store uuid := public.portal_store_id(); v_count int;
begin
  if v_store is null or not public.portal_is_admin() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  perform 1 from public.store_manifests where id = p_id and store_id = v_store for update;
  if not found then raise exception 'manifest_not_found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.manifest_lines where manifest_id = p_id) then
    return (select count(*)::int from public.manifest_lines where manifest_id = p_id);
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Manifest lines must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100000 then
    raise exception 'Manifest must contain 1 to 100000 lines' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lines) l where
    jsonb_typeof(l) <> 'object' or jsonb_typeof(l->'upc_raw') is distinct from 'string'
    or not (
      coalesce(public.normalize_manifest_upc(l->>'upc_raw'), '') <> ''
      or (
        btrim(l->>'upc_raw') = ''
        and coalesce(
          nullif(btrim(l->>'item_number'), ''),
          nullif(btrim(l->>'tcin'), ''),
          ''
        ) ~ '[0-9]'
      )
    )
    or coalesce(l->>'qty','') !~ '^[1-9][0-9]*$'
    or coalesce(l->>'unit_retail_cents','') !~ '^[0-9]+$'
    or nullif(btrim(l->>'condition'),'') is null) then
    raise exception 'Each manifest line requires a text UPC or Item #, positive Qty, nonnegative Unit Retail, and Condition' using errcode = '22023';
  end if;
  insert into public.manifest_lines(
    manifest_id,line_number,upc_raw,tcin,item_number,description,brand,
    category,seller_category,upc_type,qty,unit_retail_cents,condition,pallet_id,lot_id
  )
  select p_id, ordinality::int, l->>'upc_raw',
    coalesce(nullif(btrim(l->>'tcin'),''), nullif(btrim(l->>'item_number'),''), ''),
    coalesce(nullif(btrim(l->>'item_number'),''), nullif(btrim(l->>'tcin'),''), ''),
    coalesce(l->>'description',''), coalesce(l->>'brand',''),
    coalesce(l->>'category',''), coalesce(l->>'seller_category',''), coalesce(l->>'upc_type',''),
    (l->>'qty')::int, (l->>'unit_retail_cents')::int,
    btrim(l->>'condition'), coalesce(l->>'pallet_id',''), coalesce(l->>'lot_id','')
  from jsonb_array_elements(p_lines) with ordinality as lines(l, ordinality);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function public.portal_import_manifest_lines(uuid,jsonb) from public, anon;
grant execute on function public.portal_import_manifest_lines(uuid,jsonb) to authenticated;

commit;
