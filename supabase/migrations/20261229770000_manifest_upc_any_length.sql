-- Manifest upload: accept digit UPCs of any length (Costco/B-Stock short & long codes).
-- Keep EAN/GTIN wrapper-zero stripping for 13/14-digit forms only.

begin;

create or replace function public.normalize_manifest_upc(p_upc text)
returns text language sql immutable strict set search_path = public as $$
  with code as (select regexp_replace(p_upc, '[[:space:],-]', '', 'g') as v)
  select case when v !~ '^[0-9]+$' then null
    when length(v) = 14 and left(v,2) = '00' then substr(v,3)
    when length(v) = 13 and left(v,1) = '0' then substr(v,2)
    else v end from code;
$$;

commit;
