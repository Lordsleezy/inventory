-- Pack SKUs become parent-pack size, such as 89032-3. The parent stays the
-- numeric bin SKU. Old pack numbers remain aliases so a marketplace order that
-- still says 90023 sells 89032-3. Receive still mints digits only.

begin;

alter table public.sku_ledger drop constraint if exists sku_ledger_sku_check;
alter table public.sku_ledger
  add constraint sku_ledger_sku_check
  check (sku ~ '^[0-9]+$' or sku ~ '^[0-9]+-[0-9]+$');

create table if not exists public.stock_sku_aliases (
  store_id uuid not null references public.stores(id),
  alias_sku text not null,
  canonical_sku text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  primary key (store_id, alias_sku),
  check (alias_sku <> canonical_sku)
);

create or replace function public.sku_sort_key(p_sku text)
returns numeric
language sql
immutable
as $$
  select case
    when p_sku ~ '^[0-9]+$' then p_sku::numeric
    when p_sku ~ '^[0-9]+-[0-9]+$' then
      split_part(p_sku, '-', 1)::numeric
      + (split_part(p_sku, '-', 2)::numeric / 1000.0)
    else null
  end;
$$;

create or replace function public.resolve_floor_sku(p_sku text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select a.canonical_sku
        from public.stock_sku_aliases a
       where a.alias_sku = btrim(p_sku)
       order by a.created_at desc
       limit 1
    ),
    p_sku
  );
$$;

revoke all on function public.sku_sort_key(text) from public, anon;
grant execute on function public.sku_sort_key(text) to authenticated, service_role;
revoke all on function public.resolve_floor_sku(text) from public, anon;
grant execute on function public.resolve_floor_sku(text) to authenticated, service_role;

create or replace function public.rename_floor_sku(p_store uuid, p_old text, p_new text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  fk record;
  v_old public.sku_ledger%rowtype;
begin
  if p_store is null or nullif(btrim(p_old), '') is null or nullif(btrim(p_new), '') is null then
    raise exception 'invalid_sku_rename' using errcode = '22023';
  end if;
  if p_old = p_new then
    return;
  end if;
  if p_new !~ '^[0-9]+-[0-9]+$' then
    raise exception 'invalid_pack_sku' using errcode = '22023';
  end if;
  if exists (select 1 from public.units where sku = p_new) then
    raise exception 'pack_sku_taken' using errcode = '23505';
  end if;
  if exists (select 1 from public.sku_ledger where sku = p_new) then
    raise exception 'pack_sku_taken' using errcode = '23505';
  end if;

  select * into v_old from public.sku_ledger where sku = p_old;
  if not found then
    raise exception 'sku_ledger_missing' using errcode = 'P0001';
  end if;

  perform set_config('floor.pack_sku_rename', '1', true);

  insert into public.sku_ledger (sku, issued_at, label, fate, store_id, is_test)
  values (p_new, v_old.issued_at, v_old.label, v_old.fate, coalesce(v_old.store_id, p_store), v_old.is_test);

  -- units.sku and sku_ledger.sku are referenced without ON UPDATE CASCADE.
  set constraints all deferred;

  for r in
    select c.table_name, c.column_name
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema = c.table_schema
       and t.table_name = c.table_name
     where c.table_schema = 'public'
       and t.table_type = 'BASE TABLE'
       and c.data_type in ('text', 'character varying')
       and (
         c.column_name = 'sku'
         or (c.column_name like '%\_sku' escape '\' and c.column_name not in ('parent_sku', 'alias_sku'))
       )
       and c.table_name not in ('sku_ledger', 'stock_sku_aliases')
     order by c.table_name, c.column_name
  loop
    execute format(
      'update public.%I set %I = $1 where %I = $2',
      r.table_name, r.column_name, r.column_name
    ) using p_new, p_old;
  end loop;

  update public.stock_sku_aliases
     set canonical_sku = p_new
   where canonical_sku = p_old;

  insert into public.stock_sku_aliases (store_id, alias_sku, canonical_sku)
  values (p_store, p_old, p_new)
  on conflict (store_id, alias_sku) do update
    set canonical_sku = excluded.canonical_sku;

  update public.sku_ledger
     set fate = 'retired'
   where sku = p_old;

  perform set_config('floor.pack_sku_rename', '', true);
end;
$$;

revoke all on function public.rename_floor_sku(uuid, text, text) from public, anon, authenticated;
grant execute on function public.rename_floor_sku(uuid, text, text) to service_role;

create or replace function public.stock_movement_protect_balance()
returns trigger language plpgsql security definer set search_path=public as $$
begin
 if tg_op='DELETE' then raise exception 'stock_movement_ledger_is_append_only'; end if;
 if coalesce(current_setting('floor.pack_sku_rename', true), '') = '1'
    and old.store_id is not distinct from new.store_id
    and old.quantity_delta is not distinct from new.quantity_delta then
   return new;
 end if;
 if old.store_id is distinct from new.store_id or old.sku is distinct from new.sku
   or old.quantity_delta is distinct from new.quantity_delta then
   raise exception 'stock_movement_quantity_is_immutable';
 end if;
 return new;
end $$;

create or replace function public.units_assign_pack_sku()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent text;
  v_pack_of integer;
  v_new text;
begin
  if coalesce(current_setting('floor.pack_sku_rename', true), '') = '1' then
    return new;
  end if;
  v_parent := nullif(btrim(new.listing_specs->>'parent_sku'), '');
  if v_parent is null or v_parent !~ '^[0-9]+$' then
    return new;
  end if;
  if coalesce(new.listing_specs->>'pack_of', '') !~ '^[0-9]+$' then
    return new;
  end if;
  v_pack_of := (new.listing_specs->>'pack_of')::int;
  if v_pack_of < 2 then
    return new;
  end if;
  if not exists (
    select 1 from public.units p
     where p.store_id = new.store_id and p.sku = v_parent
  ) then
    return new;
  end if;
  v_new := v_parent || '-' || v_pack_of::text;
  if new.sku = v_new then
    return new;
  end if;
  perform set_config('floor.pack_sku_rename', '1', true);
  perform public.rename_floor_sku(new.store_id, new.sku, v_new);
  perform set_config('floor.pack_sku_rename', '', true);
  return new;
end;
$$;

-- Pack SKU keys have to wait until the rename finishes, including child rows.
do $$
declare
  fk record;
begin
  for fk in
    select c.conrelid::regclass as tbl, c.conname
      from pg_constraint c
     where c.contype = 'f'
       and c.confrelid in ('public.units'::regclass, 'public.sku_ledger'::regclass)
  loop
    execute format('alter table %s alter constraint %I deferrable initially immediate', fk.tbl, fk.conname);
  end loop;
end $$;

-- Backfill current packs before the trigger, so each rename runs once.
do $$
declare
  r record;
  v_new text;
begin
  create temporary table pack_sku_backfill on commit drop as
    select u.store_id, u.sku,
           nullif(btrim(u.listing_specs->>'parent_sku'), '') as parent_sku,
           case
             when coalesce(u.listing_specs->>'pack_of', '') ~ '^[0-9]+$'
               then (u.listing_specs->>'pack_of')::int
             else null
           end as pack_of
      from public.units u
     where nullif(btrim(u.listing_specs->>'parent_sku'), '') ~ '^[0-9]+$';

  for r in select * from pack_sku_backfill
  loop
    if r.pack_of is null or r.pack_of < 2 then
      continue;
    end if;
    if not exists (
      select 1 from public.units p
       where p.store_id = r.store_id and p.sku = r.parent_sku
    ) then
      continue;
    end if;
    v_new := r.parent_sku || '-' || r.pack_of::text;
    if r.sku is distinct from v_new then
      perform public.rename_floor_sku(r.store_id, r.sku, v_new);
    end if;
  end loop;
end $$;

drop trigger if exists units_assign_pack_sku on public.units;
create trigger units_assign_pack_sku
  after insert or update of listing_specs, sku
  on public.units
  for each row
  execute function public.units_assign_pack_sku();

create or replace function public.web_orders_resolve_sku()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.sku is not null and new.sku <> 'UNMATCHED' then
    new.sku := public.resolve_floor_sku(new.sku);
  end if;
  return new;
end;
$$;

drop trigger if exists web_orders_resolve_sku on public.web_orders;
create trigger web_orders_resolve_sku
  before insert or update of sku
  on public.web_orders
  for each row
  execute function public.web_orders_resolve_sku();

-- Inventory sorts and receive counters must keep working once pack SKUs contain a hyphen.
do $$
declare
  r record;
  def text;
  newdef text;
begin
  for r in
    select p.oid
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind = 'f'
       and p.proname <> 'sku_sort_key'
  loop
    def := pg_get_functiondef(r.oid);
    newdef := def;
    newdef := regexp_replace(newdef, '([[:alnum:]_]+)\.sku::numeric', 'public.sku_sort_key(\1.sku)', 'g');
    newdef := regexp_replace(newdef, '(^|[^[:alnum:]_\.])sku::numeric', '\1public.sku_sort_key(sku)', 'g');
    newdef := replace(newdef, 'max(sku::bigint)', 'max(case when sku ~ ''^[0-9]+$'' then sku::bigint end)');
    newdef := replace(newdef, 'max(l.sku::bigint)', 'max(case when l.sku ~ ''^[0-9]+$'' then l.sku::bigint end)');
    if newdef is distinct from def then
      execute newdef;
    end if;
  end loop;
end $$;

-- Pack lookups accept the old numeric pack SKU as well as the renamed SKU.
create or replace function public.unit_pack_parent_sku(p_store uuid, p_sku text)
returns text
language sql
stable
set search_path = public
as $$
  select nullif(btrim(u.listing_specs->>'parent_sku'), '')
    from public.units u
   where u.store_id = p_store
     and u.sku = public.resolve_floor_sku(p_sku)
     and nullif(btrim(u.listing_specs->>'parent_sku'), '') is not null
     and exists (
       select 1 from public.units p
        where p.store_id = p_store
          and p.sku = nullif(btrim(u.listing_specs->>'parent_sku'), '')
     );
$$;

create or replace function public.unit_pack_of(p_store uuid, p_sku text)
returns integer
language sql
stable
set search_path = public
as $$
  select case
    when public.unit_pack_parent_sku(p_store, p_sku) is null then null
    when coalesce(u.listing_specs->>'pack_of', '') ~ '^[0-9]+$'
      and (u.listing_specs->>'pack_of')::int >= 2
      then (u.listing_specs->>'pack_of')::int
    else null
  end
  from public.units u
  where u.store_id = p_store and u.sku = public.resolve_floor_sku(p_sku);
$$;

-- Old marketplace SKUs still sell the renamed pack.
do $$
declare
  sig text;
  def text;
  newdef text;
  ingest text;
begin
  foreach sig in array array[
    'public.finalize_sale(text,text,integer,text,text,text,text,text,text,uuid,integer,uuid)',
    'public.finalize_sale_qty(text,text,integer,integer,text,text,text,text,text,text,uuid,integer,uuid)',
    'public.restock_sold_qty(uuid,text,integer)',
    'public.channel_available_qty(uuid,text)'
  ]
  loop
    def := pg_get_functiondef(sig::regprocedure);
    if position('resolve_floor_sku' in def) = 0 then
      newdef := regexp_replace(def, '\mbegin\M', E'begin\n  p_sku := public.resolve_floor_sku(p_sku);', '');
      if newdef is not distinct from def then
        raise exception 'could not resolve sku in %', sig;
      end if;
      execute newdef;
    end if;
  end loop;

  for sig in
    select p.oid::regprocedure::text
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'marketplace_ingest_sale'
  loop
    def := pg_get_functiondef(sig::regprocedure);
    if position('resolve_floor_sku' in def) = 0 then
      newdef := regexp_replace(def, '\mbegin\M', E'begin\n  p_sku := public.resolve_floor_sku(p_sku);', '');
      if newdef is not distinct from def then
        raise exception 'could not resolve sku in %', sig;
      end if;
      execute newdef;
    end if;
  end loop;
end $$;

commit;
