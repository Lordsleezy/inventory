-- No-location matches Inventory (excludes defective). Defective gets its own bucket.
-- Regular bay expected lists also skip defective so those pieces only sit under Defective.

begin;

create or replace function public.floor_audit_unassigned_qty(p_store uuid, p_sku text)
returns int
language sql
stable
as $$
  select greatest(
    coalesce((select u.qty_on_hand from public.units u where u.store_id = p_store and u.sku = p_sku), 0)
    - coalesce((
        select sum(s.quantity)::int from public.unit_location_stock s
        where s.store_id = p_store and s.sku = p_sku
      ), 0),
    0
  );
$$;

create or replace function public.portal_audit_get(p_audit uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_locs jsonb;
  v_none jsonb;
  v_def jsonb;
  v_none_expected int;
  v_def_expected int;
  v_full boolean;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;

  v_full := a.kind = 'no_location'
    or (a.scope_bay_no is null and coalesce(a.scope_group, 'all') = 'all');

  if a.kind = 'no_location' then
    select coalesce(sum(public.floor_audit_unassigned_qty(v_store, u.sku)), 0)::int
    into v_none_expected
    from public.units u
    where u.store_id = v_store
      and u.state in ('available', 'reserved', 'repair')
      and u.qty_on_hand > 0
      and not public.unit_is_defective(u.listing_specs, u.condition)
      and public.floor_audit_unassigned_qty(v_store, u.sku) > 0;

    v_locs := jsonb_build_array(jsonb_build_object(
      'code', '__none__',
      'bay_no', null, 'row_no', null, 'bin_no', null,
      'bay_name', 'No location',
      'section', 'none',
      'expected', v_none_expected,
      'found', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__'),
      'missing', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'missing'),
      'extra', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'extra'),
      'done', exists (select 1 from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.note = '__bin_finished__')
    ));
  else
    select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.bay_no, x.row_no, x.bin_no nulls first), '[]'::jsonb)
    into v_locs
    from (
      select
        l.code,
        l.bay_no,
        l.row_no,
        l.bin_no,
        b.name as bay_name,
        case
          when coalesce(b.name, '') ~* '^Bay[[:space:]]+[0-9]+$' then 'current'
          when coalesce(b.name, '') ~* '^Old[[:space:]]+' then 'old'
          else 'named'
        end as section,
        coalesce((
          select sum(s.quantity)::int from public.unit_location_stock s
          join public.units u on u.store_id = s.store_id and u.sku = s.sku
          where s.store_id = v_store and s.location_code = l.code and s.quantity > 0
            and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
            and not public.unit_is_defective(u.listing_specs, u.condition)
        ), 0) as expected,
        (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = l.code and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__') as found,
        (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = l.code and m.status = 'missing') as missing,
        (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = l.code and m.status = 'extra') as extra,
        exists (
          select 1 from public.location_audit_marks m
          where m.audit_id = a.id and m.location_code = l.code and m.note = '__bin_finished__'
        ) as done
      from public.store_locations l
      join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
      where l.store_id = v_store
        and (a.scope_bay_no is null or l.bay_no = a.scope_bay_no)
        and public.floor_audit_bay_in_scope(a.scope_group, l.bay_no, b.name)
    ) x
    where x.expected > 0 or x.done or x.extra > 0
       or a.scope_bay_no is not null;

    if v_full then
      select coalesce(sum(public.floor_audit_unassigned_qty(v_store, u.sku)), 0)::int
      into v_none_expected
      from public.units u
      where u.store_id = v_store
        and u.state in ('available', 'reserved', 'repair')
        and u.qty_on_hand > 0
        and not public.unit_is_defective(u.listing_specs, u.condition)
        and public.floor_audit_unassigned_qty(v_store, u.sku) > 0;

      select count(*)::int into v_def_expected
      from public.units u
      where u.store_id = v_store
        and u.state in ('available', 'reserved', 'repair')
        and u.qty_on_hand > 0
        and public.unit_is_defective(u.listing_specs, u.condition);

      v_none := jsonb_build_object(
        'code', '__none__',
        'bay_no', null, 'row_no', null, 'bin_no', null,
        'bay_name', 'No location',
        'section', 'none',
        'expected', v_none_expected,
        'found', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__'),
        'missing', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'missing'),
        'extra', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.status = 'extra'),
        'done', exists (select 1 from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.note = '__bin_finished__')
      );
      v_def := jsonb_build_object(
        'code', '__defective__',
        'bay_no', null, 'row_no', null, 'bin_no', null,
        'bay_name', 'Defective',
        'section', 'defective',
        'expected', v_def_expected,
        'found', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__defective__' and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__'),
        'missing', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__defective__' and m.status = 'missing'),
        'extra', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__defective__' and m.status = 'extra'),
        'done', exists (select 1 from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__defective__' and m.note = '__bin_finished__')
      );
      v_locs := jsonb_build_array(v_none, v_def) || coalesce(v_locs, '[]'::jsonb);
    end if;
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
    'locations', coalesce(v_locs, '[]'::jsonb),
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
  v_allow_special boolean;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;

  v_allow_special := a.kind = 'no_location'
    or (a.scope_bay_no is null and coalesce(a.scope_group, 'all') = 'all');

  if v_code = '__none__' then
    if not v_allow_special then raise exception 'location_out_of_scope' using errcode = 'P0001'; end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'sku', u.sku,
      'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || u.sku),
      'quantity', public.floor_audit_unassigned_qty(v_store, u.sku),
      'mark', m.status
    ) order by u.title, u.sku), '[]'::jsonb)
    into v_expected
    from public.units u
    left join public.location_audit_marks m
      on m.audit_id = a.id and m.location_code = '__none__' and m.sku = u.sku and m.status in ('found', 'missing')
    where u.store_id = v_store
      and u.state in ('available', 'reserved', 'repair')
      and u.qty_on_hand > 0
      and not public.unit_is_defective(u.listing_specs, u.condition)
      and public.floor_audit_unassigned_qty(v_store, u.sku) > 0;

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
      'code', '__none__', 'bay_no', null, 'row_no', null, 'bin_no', null,
      'bay_name', 'No location', 'section', 'none',
      'expected', v_expected, 'extras', v_extras,
      'finished', exists (select 1 from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__none__' and m.note = '__bin_finished__')
    );
  end if;

  if v_code = '__defective__' then
    if not v_allow_special or a.kind = 'no_location' then
      raise exception 'location_out_of_scope' using errcode = 'P0001';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'sku', u.sku,
      'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || u.sku),
      'quantity', u.qty_on_hand,
      'mark', m.status,
      'location_code', loc.code
    ) order by u.title, u.sku), '[]'::jsonb)
    into v_expected
    from public.units u
    left join lateral (
      select s.location_code as code
      from public.unit_location_stock s
      where s.store_id = u.store_id and s.sku = u.sku and s.quantity > 0
      order by s.quantity desc
      limit 1
    ) loc on (1=1)  -- pragma: allowlist secret
    left join public.location_audit_marks m
      on m.audit_id = a.id and m.location_code = '__defective__' and m.sku = u.sku and m.status in ('found', 'missing')
    where u.store_id = v_store
      and u.state in ('available', 'reserved', 'repair')
      and u.qty_on_hand > 0
      and public.unit_is_defective(u.listing_specs, u.condition);

    return jsonb_build_object(
      'code', '__defective__', 'bay_no', null, 'row_no', null, 'bin_no', null,
      'bay_name', 'Defective', 'section', 'defective',
      'expected', coalesce(v_expected, '[]'::jsonb), 'extras', '[]'::jsonb,
      'finished', exists (select 1 from public.location_audit_marks m where m.audit_id = a.id and m.location_code = '__defective__' and m.note = '__bin_finished__')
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
    and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
    and not public.unit_is_defective(u.listing_specs, u.condition);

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
    'section', case
      when coalesce(v_bay_name, '') ~* '^Bay[[:space:]]+[0-9]+$' then 'current'
      when coalesce(v_bay_name, '') ~* '^Old[[:space:]]+' then 'old'
      else 'named'
    end,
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
  v_allow_special boolean;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_status not in ('found', 'missing') then raise exception 'mark_invalid' using errcode = '22023'; end if;
  if v_sku is null or v_sku = '' then raise exception 'sku_required' using errcode = '22023'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;

  v_allow_special := a.kind = 'no_location'
    or (a.scope_bay_no is null and coalesce(a.scope_group, 'all') = 'all');

  if v_code = '__none__' then
    if not v_allow_special then raise exception 'sku_not_expected' using errcode = 'P0002'; end if;
    select exists (
      select 1 from public.units u
      where u.store_id = v_store and u.sku = v_sku
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
        and not public.unit_is_defective(u.listing_specs, u.condition)
        and public.floor_audit_unassigned_qty(v_store, u.sku) > 0
    ) into v_ok;
  elsif v_code = '__defective__' then
    if not v_allow_special or a.kind = 'no_location' then
      raise exception 'sku_not_expected' using errcode = 'P0002';
    end if;
    select exists (
      select 1 from public.units u
      where u.store_id = v_store and u.sku = v_sku
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
        and public.unit_is_defective(u.listing_specs, u.condition)
    ) into v_ok;
  else
    select exists (
      select 1 from public.unit_location_stock s
      join public.units u on u.store_id = s.store_id and u.sku = s.sku
      where s.store_id = v_store and s.location_code = v_code and s.sku = v_sku and s.quantity > 0
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
        and not public.unit_is_defective(u.listing_specs, u.condition)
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
  v_allow_special boolean;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');
  v_allow_special := a.kind = 'no_location'
    or (a.scope_bay_no is null and coalesce(a.scope_group, 'all') = 'all');

  if v_code = '__none__' then
    if not v_allow_special then raise exception 'location_out_of_scope' using errcode = 'P0001'; end if;
    for r in
      select u.sku
      from public.units u
      where u.store_id = v_store
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
        and not public.unit_is_defective(u.listing_specs, u.condition)
        and public.floor_audit_unassigned_qty(v_store, u.sku) > 0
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
  elsif v_code = '__defective__' then
    if not v_allow_special or a.kind = 'no_location' then
      raise exception 'location_out_of_scope' using errcode = 'P0001';
    end if;
    for r in
      select u.sku
      from public.units u
      where u.store_id = v_store
        and u.state in ('available', 'reserved', 'repair') and u.qty_on_hand > 0
        and public.unit_is_defective(u.listing_specs, u.condition)
        and not exists (
          select 1 from public.location_audit_marks m
          where m.audit_id = a.id and m.location_code = '__defective__' and m.sku = u.sku
            and m.status in ('found', 'missing')
        )
    loop
      insert into public.location_audit_marks (
        store_id, audit_id, location_code, sku, status, recorded_by, recorded_by_name
      ) values (v_store, a.id, '__defective__', r.sku, 'missing', auth.uid(), v_actor)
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
        and not public.unit_is_defective(u.listing_specs, u.condition)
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

do $$ begin
  revoke all on function public.floor_audit_unassigned_qty(uuid, text) from public, anon;
  grant execute on function public.floor_audit_unassigned_qty(uuid, text) to authenticated, service_role;
  revoke all on function public.portal_audit_get(uuid) from public, anon;
  revoke all on function public.portal_audit_bin(uuid, text) from public, anon;
  revoke all on function public.portal_audit_mark(uuid, text, text, text) from public, anon;
  revoke all on function public.portal_audit_finish_bin(uuid, text) from public, anon;
  grant execute on function public.portal_audit_get(uuid) to authenticated, service_role;
  grant execute on function public.portal_audit_bin(uuid, text) to authenticated, service_role;
  grant execute on function public.portal_audit_mark(uuid, text, text, text) to authenticated, service_role;
  grant execute on function public.portal_audit_finish_bin(uuid, text) to authenticated, service_role;
end $$;

commit;
