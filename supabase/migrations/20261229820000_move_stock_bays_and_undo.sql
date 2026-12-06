-- Display names for the current bays, new Bay 1–15 at 5×2, and all-or-nothing moves with undo.
-- bay_no stays the id inside location codes. "Bay 1" is a name, not bay_no 1.

begin;

create table if not exists public.location_stock_moves (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  created_at timestamptz not null default now(),
  actor uuid,
  undone_at timestamptz,
  lines jsonb not null
);

create index if not exists location_stock_moves_recent
  on public.location_stock_moves (store_id, created_at desc);

alter table public.location_stock_moves enable row level security;
drop policy if exists location_stock_moves_read on public.location_stock_moves;
create policy location_stock_moves_read on public.location_stock_moves
  for select to authenticated
  using (store_id = coalesce(public.current_store_id(), public.portal_store_id()));
revoke all on public.location_stock_moves from public, anon, authenticated;
grant select on public.location_stock_moves to authenticated;
grant all on public.location_stock_moves to service_role;

-- Rename unnamed bays to Old N and add Bay 1–15 when those names are missing.
create or replace function public.floor_apply_move_stock_bays(p_store uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  i int;
  n int;
  display text;
begin
  if p_store is null then
    raise exception 'store_required' using errcode = '22023';
  end if;

  update public.store_bays b
  set name = 'Old ' || b.bay_no::text,
      updated_at = now()
  where b.store_id = p_store
    and b.name is null
    and not exists (
      select 1 from public.store_bays other
      where other.store_id = b.store_id
        and other.bay_no <> b.bay_no
        and lower(btrim(other.name)) = lower('Old ' || b.bay_no::text)
    );

  for i in 1..15 loop
    display := 'Bay ' || i::text;
    if exists (
      select 1 from public.store_bays b
      where b.store_id = p_store and lower(btrim(b.name)) = lower(display)
    ) then
      continue;
    end if;
    select coalesce(max(b.bay_no), 0) + 1 into n
    from public.store_bays b
    where b.store_id = p_store;
    insert into public.store_bays (store_id, bay_no, row_bins, name)
    values (p_store, n, array[2, 2, 2, 2, 2], display);
    insert into public.store_locations (store_id, code, bay_no, row_no, bin_no)
    select p_store,
      n::text || '-' || r::text || '-' || bin::text,
      n, r, bin
    from generate_series(1, 5) as r
    cross join generate_series(1, 2) as bin;
  end loop;
end;
$$;

revoke all on function public.floor_apply_move_stock_bays(uuid) from public, anon, authenticated;
grant execute on function public.floor_apply_move_stock_bays(uuid) to service_role;

select public.floor_apply_move_stock_bays(id) from public.stores;

create or replace function public.location_move_undoable(p_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_move public.location_stock_moves;
  v_line jsonb;
  v_qty int;
begin
  if v_store is null then return false; end if;
  select * into v_move
  from public.location_stock_moves
  where id = p_id and store_id = v_store;
  if not found or v_move.undone_at is not null then return false; end if;
  for v_line in select value from jsonb_array_elements(v_move.lines) loop
    select s.quantity into v_qty
    from public.unit_location_stock s
    where s.store_id = v_store
      and s.sku = v_line->>'sku'
      and s.location_code = v_line->>'to';
    if coalesce(v_qty, 0) <> coalesce((v_line->>'dest_qty_after')::int, -1) then
      return false;
    end if;
    if exists (
      select 1
      from public.location_stock_moves later
      cross join lateral jsonb_array_elements(later.lines) later_line
      where later.store_id = v_store
        and later.id <> v_move.id
        and later.undone_at is null
        and later.created_at >= v_move.created_at
        and later_line->>'sku' = v_line->>'sku'
        and (
          later_line->>'from' in (v_line->>'from', v_line->>'to')
          or later_line->>'to' in (v_line->>'from', v_line->>'to')
        )
    ) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

revoke all on function public.location_move_undoable(uuid) from public, anon, authenticated;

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
  v_dest int;
  v_moved_skus int := 0;
  v_moved_units int := 0;
  v_empty int := 0;
  v_lines jsonb := '[]'::jsonb;
  v_id uuid;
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
      perform public.portal_move_location_stock(v_sku, v_to, v_qty, v_from);
      select s.quantity into v_dest
      from public.unit_location_stock s
      where s.store_id = v_store and s.sku = v_sku and s.location_code = v_to;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'sku', v_sku,
        'from', v_from,
        'to', v_to,
        'qty', v_qty,
        'dest_qty_after', v_dest
      ));
      v_moved_skus := v_moved_skus + 1;
      v_moved_units := v_moved_units + v_qty;
    end loop;
  end loop;

  if v_moved_skus > 0 then
    insert into public.location_stock_moves (store_id, actor, lines)
    values (v_store, auth.uid(), v_lines)
    returning id into v_id;
  end if;

  return jsonb_build_object(
    'moved_skus', v_moved_skus,
    'moved_units', v_moved_units,
    'pairs', v_len,
    'empty', v_empty,
    'failed', '[]'::jsonb,
    'move_id', v_id
  );
end;
$$;

create or replace function public.portal_recent_location_moves()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(q) order by q.created_at desc)
    from (
      select
        m.id,
        m.created_at,
        (
          select coalesce(sum((line->>'qty')::int), 0)
          from jsonb_array_elements(m.lines) line
        ) as units,
        (
          select count(distinct line->>'from')
          from jsonb_array_elements(m.lines) line
        ) as bins,
        (
          select coalesce(jsonb_agg(jsonb_build_object(
            'from', g.from_code,
            'to', g.to_code,
            'units', g.units
          )), '[]'::jsonb)
          from (
            select line->>'from' as from_code,
              line->>'to' as to_code,
              sum((line->>'qty')::int) as units
            from jsonb_array_elements(m.lines) line
            group by 1, 2
          ) g
        ) as pairs,
        public.location_move_undoable(m.id) as undoable
      from public.location_stock_moves m
      where m.store_id = v_store and m.undone_at is null
      order by m.created_at desc
      limit 5
    ) q
  ), '[]'::jsonb);
end;
$$;

create or replace function public.portal_undo_location_move(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_move public.location_stock_moves;
  v_line jsonb;
  v_units int := 0;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if p_id is null then raise exception 'move_required' using errcode = '22023'; end if;
  select * into v_move
  from public.location_stock_moves
  where id = p_id and store_id = v_store
  for update;
  if not found then raise exception 'move_not_found' using errcode = 'P0002'; end if;
  if v_move.undone_at is not null then
    raise exception 'already_undone' using errcode = '22023';
  end if;
  if not public.location_move_undoable(p_id) then
    raise exception 'stock_changed' using errcode = 'P0001';
  end if;
  for v_line in select value from jsonb_array_elements(v_move.lines) loop
    perform public.portal_move_location_stock(
      v_line->>'sku',
      v_line->>'from',
      (v_line->>'qty')::int,
      v_line->>'to'
    );
    v_units := v_units + (v_line->>'qty')::int;
  end loop;
  update public.location_stock_moves
  set undone_at = now()
  where id = p_id;
  return jsonb_build_object('undone_units', v_units);
end;
$$;

revoke all on function public.portal_reassign_location_stock(jsonb) from public, anon;
revoke all on function public.portal_recent_location_moves() from public, anon;
revoke all on function public.portal_undo_location_move(uuid) from public, anon;
grant execute on function public.portal_reassign_location_stock(jsonb) to authenticated, service_role;
grant execute on function public.portal_recent_location_moves() to authenticated, service_role;
grant execute on function public.portal_undo_location_move(uuid) to authenticated, service_role;

commit;
