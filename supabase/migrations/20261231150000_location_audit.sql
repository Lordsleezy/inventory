-- Location walk audits: Found / Missing / Extra (no barcode scan).
-- Extras can move stock into the bin ("belongs here") via portal_move_location_stock.

begin;

create table if not exists public.location_audits (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  kind text not null default 'location_walk'
    check (kind in ('location_walk')),
  status text not null default 'open'
    check (status in ('open', 'done', 'canceled')),
  scope_bay_no int,
  started_by uuid,
  started_by_name text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  note text
);

create index if not exists location_audits_store_started_idx
  on public.location_audits (store_id, started_at desc);

create table if not exists public.location_audit_marks (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  audit_id uuid not null references public.location_audits(id) on delete cascade,
  location_code text not null,
  sku text not null,
  status text not null check (status in ('found', 'missing', 'extra')),
  extra_action text check (extra_action is null or extra_action in ('belongs', 'wrong', 'not_in_floor')),
  note text,
  recorded_by uuid,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  unique (audit_id, location_code, sku)
);

create index if not exists location_audit_marks_audit_loc_idx
  on public.location_audit_marks (audit_id, location_code);

alter table public.location_audits enable row level security;
alter table public.location_audit_marks enable row level security;
revoke all on public.location_audits from public, anon, authenticated;
revoke all on public.location_audit_marks from public, anon, authenticated;
grant all on public.location_audits to service_role;
grant all on public.location_audit_marks to service_role;

create or replace function public.portal_audit_list(p_limit int default 20)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_lim int := greatest(1, least(coalesce(p_limit, 20), 100));
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(row_to_json(x)::jsonb order by x.started_at desc)
    from (
      select
        a.id, a.kind, a.status, a.scope_bay_no, a.started_by_name, a.started_at, a.finished_at,
        (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__') as found_count,
        (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'missing') as missing_count,
        (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'extra') as extra_count
      from public.location_audits a
      where a.store_id = v_store
      order by a.started_at desc
      limit v_lim
    ) x
  ), '[]'::jsonb);
end $$;

create or replace function public.portal_audit_start(p_scope_bay_no int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_id uuid := gen_random_uuid();
  v_actor text;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if p_scope_bay_no is not null and not exists (
    select 1 from public.store_bays b where b.store_id = v_store and b.bay_no = p_scope_bay_no
  ) then
    raise exception 'bay_not_found' using errcode = 'P0002';
  end if;
  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');
  insert into public.location_audits (id, store_id, kind, status, scope_bay_no, started_by, started_by_name)
  values (v_id, v_store, 'location_walk', 'open', p_scope_bay_no, auth.uid(), v_actor);
  return jsonb_build_object('id', v_id, 'status', 'open', 'scope_bay_no', p_scope_bay_no);
end $$;

create or replace function public.portal_audit_get(p_audit uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_locs jsonb;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'code', l.code,
    'bay_no', l.bay_no,
    'row_no', l.row_no,
    'bin_no', l.bin_no,
    'expected', coalesce((
      select sum(s.quantity)::int from public.unit_location_stock s
      join public.units u on u.store_id = s.store_id and u.sku = s.sku
      where s.store_id = v_store and s.location_code = l.code and s.quantity > 0
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
    ), 0),
    'found', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = l.code and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__'),
    'missing', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = l.code and m.status = 'missing'),
    'extra', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = l.code and m.status = 'extra'),
    'done', exists (
      select 1 from public.location_audit_marks m
      where m.audit_id = a.id and m.location_code = l.code and m.note = '__bin_finished__'
    )
  ) order by l.bay_no, l.row_no, l.bin_no nulls first), '[]'::jsonb)
  into v_locs
  from public.store_locations l
  where l.store_id = v_store
    and (a.scope_bay_no is null or l.bay_no = a.scope_bay_no);

  return jsonb_build_object(
    'id', a.id,
    'kind', a.kind,
    'status', a.status,
    'scope_bay_no', a.scope_bay_no,
    'started_by_name', a.started_by_name,
    'started_at', a.started_at,
    'finished_at', a.finished_at,
    'locations', v_locs,
    'found_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__'),
    'missing_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'missing'),
    'extra_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'extra')
  );
end $$;

create or replace function public.portal_audit_bin(p_audit uuid, p_code text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_code text := btrim(p_code);
  v_expected jsonb;
  v_extras jsonb;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.store_locations where store_id = v_store and code = v_code) then
    raise exception 'location_not_found' using errcode = 'P0002';
  end if;
  if a.scope_bay_no is not null and not exists (
    select 1 from public.store_locations where store_id = v_store and code = v_code and bay_no = a.scope_bay_no
  ) then
    raise exception 'location_out_of_scope' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'sku', u.sku,
    'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || u.sku),
    'quantity', s.quantity,
    'mark', m.status
  ) order by u.title, u.sku), '[]'::jsonb)
  into v_expected
  from public.unit_location_stock s
  join public.units u on u.store_id = s.store_id and u.sku = s.sku
  left join public.location_audit_marks m
    on m.audit_id = a.id and m.location_code = v_code and m.sku = s.sku and m.status in ('found', 'missing')
  where s.store_id = v_store and s.location_code = v_code and s.quantity > 0
    and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0;

  select coalesce(jsonb_agg(jsonb_build_object(
    'sku', m.sku,
    'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || m.sku),
    'extra_action', m.extra_action,
    'note', m.note
  ) order by m.recorded_at), '[]'::jsonb)
  into v_extras
  from public.location_audit_marks m
  left join public.units u on u.store_id = m.store_id and u.sku = m.sku
  where m.audit_id = a.id and m.location_code = v_code and m.status = 'extra'
    and coalesce(m.note, '') is distinct from '__bin_finished__';

  return jsonb_build_object(
    'code', v_code,
    'expected', v_expected,
    'extras', v_extras,
    'finished', exists (
      select 1 from public.location_audit_marks m
      where m.audit_id = a.id and m.location_code = v_code and m.note = '__bin_finished__'
    )
  );
end $$;

create or replace function public.portal_audit_mark(
  p_audit uuid, p_code text, p_sku text, p_status text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_code text := btrim(p_code);
  v_sku text := btrim(p_sku);
  v_status text := lower(btrim(p_status));
  v_actor text;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_status not in ('found', 'missing') then raise exception 'mark_invalid' using errcode = '22023'; end if;
  if v_sku is null or v_sku = '' then raise exception 'sku_required' using errcode = '22023'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  if not exists (
    select 1 from public.unit_location_stock s
    join public.units u on u.store_id = s.store_id and u.sku = s.sku
    where s.store_id = v_store and s.location_code = v_code and s.sku = v_sku and s.quantity > 0
      and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
  ) then
    raise exception 'sku_not_expected' using errcode = 'P0002';
  end if;
  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');
  insert into public.location_audit_marks (
    store_id, audit_id, location_code, sku, status, recorded_by, recorded_by_name
  ) values (v_store, a.id, v_code, v_sku, v_status, auth.uid(), v_actor)
  on conflict (audit_id, location_code, sku) do update
    set status = excluded.status,
        extra_action = null,
        note = null,
        recorded_by = excluded.recorded_by,
        recorded_by_name = excluded.recorded_by_name,
        recorded_at = now();
  return jsonb_build_object('sku', v_sku, 'status', v_status);
end $$;

create or replace function public.portal_audit_add_extra(
  p_audit uuid, p_code text, p_sku text, p_action text, p_note text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_code text := btrim(p_code);
  v_sku text := btrim(p_sku);
  v_action text := lower(btrim(p_action));
  v_actor text;
  v_from text;
  v_qty int;
  u public.units;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_sku is null or v_sku = '' then raise exception 'sku_required' using errcode = '22023'; end if;
  if v_action not in ('belongs', 'wrong', 'not_in_floor') then raise exception 'extra_action_invalid' using errcode = '22023'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.store_locations where store_id = v_store and code = v_code) then
    raise exception 'location_not_found' using errcode = 'P0002';
  end if;

  if v_action = 'not_in_floor' then
    -- SKU may not exist; still record the extra for the punch list.
    null;
  else
    select * into u from public.units where store_id = v_store and sku = v_sku;
    if not found then raise exception 'sku_not_found' using errcode = 'P0002'; end if;
  end if;

  if v_action = 'belongs' then
    -- Already here: just record extra as belongs.
    if not exists (
      select 1 from public.unit_location_stock s
      where s.store_id = v_store and s.location_code = v_code and s.sku = v_sku and s.quantity > 0
    ) then
      select s.location_code, s.quantity into v_from, v_qty
      from public.unit_location_stock s
      where s.store_id = v_store and s.sku = v_sku and s.quantity > 0
        and s.location_code is distinct from v_code
      order by s.quantity desc
      limit 1;
      if v_from is not null then
        perform public.portal_move_location_stock(v_sku, v_code, 1, v_from);
      else
        -- Unassigned stock (or pick with no allocation): move 1 into this bin.
        perform public.portal_move_location_stock(v_sku, v_code, 1, null);
      end if;
    end if;
  end if;

  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');
  insert into public.location_audit_marks (
    store_id, audit_id, location_code, sku, status, extra_action, note, recorded_by, recorded_by_name
  ) values (
    v_store, a.id, v_code, v_sku, 'extra', v_action, nullif(btrim(coalesce(p_note, '')), ''), auth.uid(), v_actor
  )
  on conflict (audit_id, location_code, sku) do update
    set status = 'extra',
        extra_action = excluded.extra_action,
        note = excluded.note,
        recorded_by = excluded.recorded_by,
        recorded_by_name = excluded.recorded_by_name,
        recorded_at = now();

  return jsonb_build_object('sku', v_sku, 'status', 'extra', 'extra_action', v_action);
end $$;

create or replace function public.portal_audit_finish_bin(p_audit uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_code text := btrim(p_code);
  v_actor text;
  r record;
  v_missing int := 0;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');

  for r in
    select s.sku
    from public.unit_location_stock s
    join public.units u on u.store_id = s.store_id and u.sku = s.sku
    where s.store_id = v_store and s.location_code = v_code and s.quantity > 0
      and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
      and not exists (
        select 1 from public.location_audit_marks m
        where m.audit_id = a.id and m.location_code = v_code and m.sku = s.sku
          and m.status in ('found', 'missing')
      )
  loop
    insert into public.location_audit_marks (
      store_id, audit_id, location_code, sku, status, recorded_by, recorded_by_name
    ) values (v_store, a.id, v_code, r.sku, 'missing', auth.uid(), v_actor)
    on conflict (audit_id, location_code, sku) do update
      set status = 'missing', extra_action = null, recorded_at = now(),
          recorded_by = excluded.recorded_by, recorded_by_name = excluded.recorded_by_name;
    v_missing := v_missing + 1;
  end loop;

  -- Sentinel row so the bin shows as finished in progress.
  insert into public.location_audit_marks (
    store_id, audit_id, location_code, sku, status, note, recorded_by, recorded_by_name
  ) values (v_store, a.id, v_code, '__bin__', 'found', '__bin_finished__', auth.uid(), v_actor)
  on conflict (audit_id, location_code, sku) do update
    set note = '__bin_finished__', status = 'found', recorded_at = now();

  return jsonb_build_object('code', v_code, 'marked_missing', v_missing);
end $$;

create or replace function public.portal_audit_finish(p_audit uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  update public.location_audits
    set status = 'done', finished_at = now()
    where id = a.id;
  return jsonb_build_object('id', a.id, 'status', 'done');
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'portal_audit_list(int)',
    'portal_audit_start(int)',
    'portal_audit_get(uuid)',
    'portal_audit_bin(uuid, text)',
    'portal_audit_mark(uuid, text, text, text)',
    'portal_audit_add_extra(uuid, text, text, text, text)',
    'portal_audit_finish_bin(uuid, text)',
    'portal_audit_finish(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

commit;
