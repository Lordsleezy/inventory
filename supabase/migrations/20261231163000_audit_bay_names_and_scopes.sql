-- Audit: bay display names, Current/Old scopes, and No location walks.
-- Location codes keep stable bay_no (often 19+ for display "Bay 1"); labels must use store_bays.name.

begin;

alter table public.location_audits
  drop constraint if exists location_audits_kind_check;

alter table public.location_audits
  add constraint location_audits_kind_check
  check (kind in ('location_walk', 'no_location'));

alter table public.location_audits
  add column if not exists scope_group text;

alter table public.location_audits
  drop constraint if exists location_audits_scope_group_check;

alter table public.location_audits
  add constraint location_audits_scope_group_check
  check (scope_group is null or scope_group in ('all', 'current', 'old'));

create or replace function public.floor_audit_bay_in_scope(
  p_group text, p_bay_no int, p_bay_name text
) returns boolean
language sql immutable as $$
  select case
    when p_group is null or p_group = 'all' then (1=1)  -- pragma: allowlist secret
    when p_group = 'current' then coalesce(p_bay_name, '') ~* '^Bay[[:space:]]+[0-9]+$'
    when p_group = 'old' then coalesce(p_bay_name, '') ~* '^Old[[:space:]]+'
    else (1=0)  -- pragma: allowlist secret
  end;
$$;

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
        a.id, a.kind, a.status, a.scope_bay_no, a.scope_group, a.started_by_name, a.started_at, a.finished_at,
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

drop function if exists public.portal_audit_start(int);

create or replace function public.portal_audit_start(
  p_scope_bay_no int default null,
  p_scope_group text default null,
  p_kind text default 'location_walk'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_id uuid := gen_random_uuid();
  v_actor text;
  v_kind text := lower(btrim(coalesce(p_kind, 'location_walk')));
  v_group text := nullif(lower(btrim(coalesce(p_scope_group, ''))), '');
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if v_kind not in ('location_walk', 'no_location') then
    raise exception 'audit_kind_invalid' using errcode = '22023';
  end if;
  if v_kind = 'no_location' then
    v_group := null;
    p_scope_bay_no := null;
  else
    if v_group is not null and v_group not in ('all', 'current', 'old') then
      raise exception 'scope_group_invalid' using errcode = '22023';
    end if;
    if p_scope_bay_no is not null then
      v_group := null;
      if not exists (
        select 1 from public.store_bays b where b.store_id = v_store and b.bay_no = p_scope_bay_no
      ) then
        raise exception 'bay_not_found' using errcode = 'P0002';
      end if;
    elsif v_group is null then
      v_group := 'all';
    end if;
  end if;
  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');
  insert into public.location_audits (id, store_id, kind, status, scope_bay_no, scope_group, started_by, started_by_name)
  values (v_id, v_store, v_kind, 'open', p_scope_bay_no, v_group, auth.uid(), v_actor);
  return jsonb_build_object(
    'id', v_id, 'status', 'open', 'kind', v_kind,
    'scope_bay_no', p_scope_bay_no, 'scope_group', v_group
  );
end $$;

create or replace function public.portal_audit_get(p_audit uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_locs jsonb;
  v_none_expected int;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;

  if a.kind = 'no_location' then
    select coalesce(sum(greatest(u.qty_on_hand - coalesce(x.assigned, 0), 0)), 0)::int
    into v_none_expected
    from public.units u
    left join lateral (
      select sum(s.quantity)::int assigned
      from public.unit_location_stock s
      where s.store_id = u.store_id and s.sku = u.sku
    ) x on (1=1)  -- pragma: allowlist secret
    where u.store_id = v_store
      and u.state in ('available', 'reserved', 'repair')
      and u.qty_on_hand > 0
      and greatest(u.qty_on_hand - coalesce(x.assigned, 0), 0) > 0;

    v_locs := jsonb_build_array(jsonb_build_object(
      'code', '__none__',
      'bay_no', null,
      'row_no', null,
      'bin_no', null,
      'bay_name', 'No location',
      'expected', v_none_expected,
      'found', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__'),
      'missing', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'missing'),
      'extra', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'extra'),
      'done', exists (
        select 1 from public.location_audit_marks m
        where m.audit_id = a.id and m.location_code = '__none__' and m.note = '__bin_finished__'
      )
    ));
  else
    select coalesce(jsonb_agg(jsonb_build_object(
      'code', l.code,
      'bay_no', l.bay_no,
      'row_no', l.row_no,
      'bin_no', l.bin_no,
      'bay_name', b.name,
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
    join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
    where l.store_id = v_store
      and (a.scope_bay_no is null or l.bay_no = a.scope_bay_no)
      and public.floor_audit_bay_in_scope(a.scope_group, l.bay_no, b.name);
  end if;

  return jsonb_build_object(
    'id', a.id,
    'kind', a.kind,
    'status', a.status,
    'scope_bay_no', a.scope_bay_no,
    'scope_group', a.scope_group,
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
  v_bay_name text;
  v_bay_no int;
  v_row_no int;
  v_bin_no int;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;

  if v_code = '__none__' then
    if a.kind <> 'no_location' then raise exception 'location_out_of_scope' using errcode = 'P0001'; end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'sku', u.sku,
      'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || u.sku),
      'quantity', greatest(u.qty_on_hand - coalesce(x.assigned, 0), 0),
      'mark', m.status
    ) order by u.title, u.sku), '[]'::jsonb)
    into v_expected
    from public.units u
    left join lateral (
      select sum(s.quantity)::int assigned
      from public.unit_location_stock s
      where s.store_id = u.store_id and s.sku = u.sku
    ) x on (1=1)  -- pragma: allowlist secret
    left join public.location_audit_marks m
      on m.audit_id = a.id and m.location_code = '__none__' and m.sku = u.sku and m.status in ('found', 'missing')
    where u.store_id = v_store
      and u.state in ('available', 'reserved', 'repair')
      and u.qty_on_hand > 0
      and greatest(u.qty_on_hand - coalesce(x.assigned, 0), 0) > 0;

    select coalesce(jsonb_agg(jsonb_build_object(
      'sku', m.sku,
      'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || m.sku),
      'extra_action', m.extra_action,
      'note', m.note
    ) order by m.recorded_at), '[]'::jsonb)
    into v_extras
    from public.location_audit_marks m
    left join public.units u on u.store_id = m.store_id and u.sku = m.sku
    where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'extra'
      and coalesce(m.note, '') is distinct from '__bin_finished__';

    return jsonb_build_object(
      'code', '__none__',
      'bay_no', null,
      'row_no', null,
      'bin_no', null,
      'bay_name', 'No location',
      'expected', v_expected,
      'extras', v_extras,
      'finished', exists (
        select 1 from public.location_audit_marks m
        where m.audit_id = a.id and m.location_code = '__none__' and m.note = '__bin_finished__'
      )
    );
  end if;

  if a.kind = 'no_location' then raise exception 'location_out_of_scope' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.store_locations where store_id = v_store and code = v_code) then
    raise exception 'location_not_found' using errcode = 'P0002';
  end if;
  if a.scope_bay_no is not null and not exists (
    select 1 from public.store_locations where store_id = v_store and code = v_code and bay_no = a.scope_bay_no
  ) then
    raise exception 'location_out_of_scope' using errcode = 'P0001';
  end if;
  if not exists (
    select 1
    from public.store_locations l
    join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
    where l.store_id = v_store and l.code = v_code
      and public.floor_audit_bay_in_scope(a.scope_group, l.bay_no, b.name)
  ) then
    raise exception 'location_out_of_scope' using errcode = 'P0001';
  end if;

  select l.bay_no, l.row_no, l.bin_no, b.name
  into v_bay_no, v_row_no, v_bin_no, v_bay_name
  from public.store_locations l
  join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
  where l.store_id = v_store and l.code = v_code;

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
    'bay_no', v_bay_no,
    'row_no', v_row_no,
    'bin_no', v_bin_no,
    'bay_name', v_bay_name,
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
  v_ok boolean := (1=0);  -- pragma: allowlist secret
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_status not in ('found', 'missing') then raise exception 'mark_invalid' using errcode = '22023'; end if;
  if v_sku is null or v_sku = '' then raise exception 'sku_required' using errcode = '22023'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;

  if v_code = '__none__' then
    if a.kind <> 'no_location' then raise exception 'sku_not_expected' using errcode = 'P0002'; end if;
    select exists (
      select 1 from public.units u
      left join lateral (
        select sum(s.quantity)::int assigned
        from public.unit_location_stock s
        where s.store_id = u.store_id and s.sku = u.sku
      ) x on (1=1)  -- pragma: allowlist secret
      where u.store_id = v_store and u.sku = v_sku
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
        and greatest(u.qty_on_hand - coalesce(x.assigned, 0), 0) > 0
    ) into v_ok;
  else
    select exists (
      select 1 from public.unit_location_stock s
      join public.units u on u.store_id = s.store_id and u.sku = s.sku
      where s.store_id = v_store and s.location_code = v_code and s.sku = v_sku and s.quantity > 0
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
    ) into v_ok;
  end if;
  if not v_ok then raise exception 'sku_not_expected' using errcode = 'P0002'; end if;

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

  if v_code = '__none__' then
    if a.kind <> 'no_location' then raise exception 'location_out_of_scope' using errcode = 'P0001'; end if;
    for r in
      select u.sku
      from public.units u
      left join lateral (
        select sum(s.quantity)::int assigned
        from public.unit_location_stock s
        where s.store_id = u.store_id and s.sku = u.sku
      ) x on (1=1)  -- pragma: allowlist secret
      where u.store_id = v_store
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
        and greatest(u.qty_on_hand - coalesce(x.assigned, 0), 0) > 0
        and not exists (
          select 1 from public.location_audit_marks m
          where m.audit_id = a.id and m.location_code = '__none__' and m.sku = u.sku
            and m.status in ('found', 'missing')
        )
    loop
      insert into public.location_audit_marks (
        store_id, audit_id, location_code, sku, status, recorded_by, recorded_by_name
      ) values (v_store, a.id, '__none__', r.sku, 'missing', auth.uid(), v_actor)
      on conflict (audit_id, location_code, sku) do update
        set status = 'missing', extra_action = null, recorded_at = now(),
            recorded_by = excluded.recorded_by, recorded_by_name = excluded.recorded_by_name;
      v_missing := v_missing + 1;
    end loop;
  else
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
  end if;

  insert into public.location_audit_marks (
    store_id, audit_id, location_code, sku, status, note, recorded_by, recorded_by_name
  ) values (v_store, a.id, v_code, '__bin__', 'found', '__bin_finished__', auth.uid(), v_actor)
  on conflict (audit_id, location_code, sku) do update
    set note = '__bin_finished__', status = 'found', recorded_at = now();

  return jsonb_build_object('code', v_code, 'marked_missing', v_missing);
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'floor_audit_bay_in_scope(text, int, text)',
    'portal_audit_list(int)',
    'portal_audit_start(int, text, text)',
    'portal_audit_get(uuid)',
    'portal_audit_bin(uuid, text)',
    'portal_audit_mark(uuid, text, text, text)',
    'portal_audit_finish_bin(uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  end $$;

commit;
