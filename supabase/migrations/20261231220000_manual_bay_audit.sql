-- Manual bay audit: type SKUs found in one bay, then flag wrong-place and missing stock.

begin;

alter table public.location_audits
  drop constraint if exists location_audits_kind_check;

alter table public.location_audits
  add constraint location_audits_kind_check
  check (kind in ('location_walk', 'no_location', 'manual'));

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
  if v_kind not in ('location_walk', 'no_location', 'manual') then
    raise exception 'audit_kind_invalid' using errcode = '22023';
  end if;
  if v_kind = 'no_location' then
    v_group := null;
    p_scope_bay_no := null;
  elsif v_kind = 'manual' then
    v_group := null;
    if p_scope_bay_no is null then
      raise exception 'bay_required' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.store_bays b where b.store_id = v_store and b.bay_no = p_scope_bay_no
    ) then
      raise exception 'bay_not_found' using errcode = 'P0002';
    end if;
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

create or replace function public.floor_audit_sku_homes(p_store uuid, p_sku text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'code', l.code,
    'bay_no', l.bay_no,
    'bay_name', b.name,
    'row_no', l.row_no,
    'bin_no', l.bin_no,
    'quantity', s.quantity
  ) order by l.bay_no, l.row_no, l.bin_no nulls first), '[]'::jsonb)
  from public.unit_location_stock s
  join public.store_locations l on l.store_id = s.store_id and l.code = s.location_code
  join public.store_bays b on b.store_id = l.store_id and b.bay_no = l.bay_no
  where s.store_id = p_store and s.sku = p_sku and s.quantity > 0;
$$;

create or replace function public.floor_audit_sku_in_bay(p_store uuid, p_sku text, p_bay int)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.unit_location_stock s
    join public.store_locations l on l.store_id = s.store_id and l.code = s.location_code
    where s.store_id = p_store and s.sku = p_sku and s.quantity > 0 and l.bay_no = p_bay
  );
$$;

create or replace function public.portal_audit_manual_set_bay(p_audit uuid, p_bay_no int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if p_bay_no is null then raise exception 'bay_required' using errcode = '22023'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.kind <> 'manual' then raise exception 'audit_kind_invalid' using errcode = '22023'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.store_bays b where b.store_id = v_store and b.bay_no = p_bay_no) then
    raise exception 'bay_not_found' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.location_audit_marks m
    where m.audit_id = a.id and coalesce(m.note, '') is distinct from '__bin_finished__'
  ) then
    raise exception 'bay_locked' using errcode = 'P0001';
  end if;
  update public.location_audits set scope_bay_no = p_bay_no where id = a.id;
  return jsonb_build_object('id', a.id, 'scope_bay_no', p_bay_no);
end $$;

create or replace function public.portal_audit_manual_scan(p_audit uuid, p_sku text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_sku text := btrim(coalesce(p_sku, ''));
  v_code text;
  v_actor text;
  u public.units;
  v_status text;
  v_action text;
  v_note text;
  v_homes jsonb;
  v_title text;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_sku = '' then raise exception 'sku_required' using errcode = '22023'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.kind <> 'manual' then raise exception 'audit_kind_invalid' using errcode = '22023'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  if a.scope_bay_no is null then raise exception 'bay_required' using errcode = '22023'; end if;

  v_code := '__bay__';
  if exists (
    select 1 from public.location_audit_marks m
    where m.audit_id = a.id and m.location_code = v_code and m.sku = v_sku
  ) then
    raise exception 'sku_already_entered' using errcode = 'P0001';
  end if;

  v_homes := public.floor_audit_sku_homes(v_store, v_sku);
  select * into u from public.units where store_id = v_store and sku = v_sku;
  if not found then
    v_status := 'extra';
    v_action := 'not_in_floor';
    v_note := 'not_in_floor';
    v_title := 'SKU ' || v_sku;
  else
    v_title := coalesce(nullif(btrim(u.title), ''), 'SKU ' || v_sku);
    if public.floor_audit_sku_in_bay(v_store, v_sku, a.scope_bay_no)
       and u.state in ('available', 'reserved', 'repair')
       and u.qty_on_hand > 0 then
      v_status := 'found';
      v_action := null;
      v_note := null;
    else
      v_status := 'extra';
      v_action := 'wrong';
      if u.qty_on_hand <= 0 or u.state not in ('available', 'reserved', 'repair') then
        v_note := 'not_on_floor';
      elsif jsonb_array_length(v_homes) = 0 then
        v_note := 'no_location';
      else
        v_note := 'wrong_place';
      end if;
    end if;
  end if;

  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');
  insert into public.location_audit_marks (
    store_id, audit_id, location_code, sku, status, extra_action, note, recorded_by, recorded_by_name
  ) values (
    v_store, a.id, v_code, v_sku, v_status, v_action, v_note, auth.uid(), v_actor
  );

  return jsonb_build_object(
    'sku', v_sku,
    'title', v_title,
    'status', v_status,
    'extra_action', v_action,
    'note', v_note,
    'homes', v_homes
  );
end $$;

create or replace function public.portal_audit_manual_undo(p_audit uuid, p_sku text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_sku text := btrim(coalesce(p_sku, ''));
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_sku = '' then raise exception 'sku_required' using errcode = '22023'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.kind <> 'manual' then raise exception 'audit_kind_invalid' using errcode = '22023'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  delete from public.location_audit_marks
    where audit_id = a.id and location_code = '__bay__' and sku = v_sku
      and status in ('found', 'extra');
  if not found then raise exception 'sku_not_found' using errcode = 'P0002'; end if;
  return jsonb_build_object('sku', v_sku, 'removed', true);
end $$;

create or replace function public.portal_audit_manual_finish(p_audit uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_actor text;
  r record;
  v_missing int := 0;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.kind <> 'manual' then raise exception 'audit_kind_invalid' using errcode = '22023'; end if;
  if a.status <> 'open' then raise exception 'audit_not_open' using errcode = 'P0001'; end if;
  if a.scope_bay_no is null then raise exception 'bay_required' using errcode = '22023'; end if;
  v_actor := coalesce(public.disposition_actor_name(auth.uid()), 'Staff');

  for r in
    select distinct s.sku
    from public.unit_location_stock s
    join public.store_locations l on l.store_id = s.store_id and l.code = s.location_code
    join public.units u on u.store_id = s.store_id and u.sku = s.sku
    where s.store_id = v_store
      and l.bay_no = a.scope_bay_no
      and s.quantity > 0
      and u.state in ('available', 'reserved', 'repair')
      and u.qty_on_hand > 0
      and not exists (
        select 1 from public.location_audit_marks m
        where m.audit_id = a.id and m.location_code = '__bay__' and m.sku = s.sku and m.status = 'found'
      )
  loop
    insert into public.location_audit_marks (
      store_id, audit_id, location_code, sku, status, recorded_by, recorded_by_name
    ) values (v_store, a.id, '__bay__', r.sku, 'missing', auth.uid(), v_actor)
    on conflict (audit_id, location_code, sku) do update
      set status = 'missing', extra_action = null, note = null, recorded_at = now(),
          recorded_by = excluded.recorded_by, recorded_by_name = excluded.recorded_by_name;
    v_missing := v_missing + 1;
  end loop;

  update public.location_audits
    set status = 'done', finished_at = now()
    where id = a.id;

  return jsonb_build_object('id', a.id, 'status', 'done', 'marked_missing', v_missing);
end $$;

create or replace function public.portal_audit_manual_state(p_audit uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_bay_name text;
  v_scanned jsonb;
  v_missing jsonb;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;
  if a.kind <> 'manual' then raise exception 'audit_kind_invalid' using errcode = '22023'; end if;

  select b.name into v_bay_name
  from public.store_bays b
  where b.store_id = v_store and b.bay_no = a.scope_bay_no;

  select coalesce(jsonb_agg(jsonb_build_object(
    'sku', m.sku,
    'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || m.sku),
    'status', m.status,
    'extra_action', m.extra_action,
    'note', m.note,
    'homes', public.floor_audit_sku_homes(v_store, m.sku)
  ) order by m.recorded_at, m.sku), '[]'::jsonb)
  into v_scanned
  from public.location_audit_marks m
  left join public.units u on u.store_id = m.store_id and u.sku = m.sku
  where m.audit_id = a.id and m.location_code = '__bay__' and m.status in ('found', 'extra');

  select coalesce(jsonb_agg(jsonb_build_object(
    'sku', m.sku,
    'title', coalesce(nullif(btrim(u.title), ''), 'SKU ' || m.sku),
    'homes', public.floor_audit_sku_homes(v_store, m.sku)
  ) order by u.title, m.sku), '[]'::jsonb)
  into v_missing
  from public.location_audit_marks m
  left join public.units u on u.store_id = m.store_id and u.sku = m.sku
  where m.audit_id = a.id and m.location_code = '__bay__' and m.status = 'missing';

  return jsonb_build_object(
    'id', a.id,
    'kind', a.kind,
    'status', a.status,
    'scope_bay_no', a.scope_bay_no,
    'bay_name', v_bay_name,
    'title', a.title,
    'started_by_name', a.started_by_name,
    'started_at', a.started_at,
    'finished_at', a.finished_at,
    'scanned', coalesce(v_scanned, '[]'::jsonb),
    'missing', coalesce(v_missing, '[]'::jsonb),
    'found_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'found'),
    'missing_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'missing'),
    'extra_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'extra')
  );
end $$;

do $$ begin
  revoke all on function public.portal_audit_start(int, text, text) from public, anon;
  grant execute on function public.portal_audit_start(int, text, text) to authenticated, service_role;
  revoke all on function public.floor_audit_sku_homes(uuid, text) from public, anon, authenticated;
  grant execute on function public.floor_audit_sku_homes(uuid, text) to service_role;
  revoke all on function public.floor_audit_sku_in_bay(uuid, text, int) from public, anon, authenticated;
  grant execute on function public.floor_audit_sku_in_bay(uuid, text, int) to service_role;
  revoke all on function public.portal_audit_manual_set_bay(uuid, int) from public, anon;
  grant execute on function public.portal_audit_manual_set_bay(uuid, int) to authenticated, service_role;
  revoke all on function public.portal_audit_manual_scan(uuid, text) from public, anon;
  grant execute on function public.portal_audit_manual_scan(uuid, text) to authenticated, service_role;
  revoke all on function public.portal_audit_manual_undo(uuid, text) from public, anon;
  grant execute on function public.portal_audit_manual_undo(uuid, text) to authenticated, service_role;
  revoke all on function public.portal_audit_manual_finish(uuid) from public, anon;
  grant execute on function public.portal_audit_manual_finish(uuid) to authenticated, service_role;
  revoke all on function public.portal_audit_manual_state(uuid) from public, anon;
  grant execute on function public.portal_audit_manual_state(uuid) to authenticated, service_role;
end $$;

commit;
