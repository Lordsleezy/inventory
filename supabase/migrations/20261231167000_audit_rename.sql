-- Custom titles for location audits (rename from Audit hub).

begin;

alter table public.location_audits
  add column if not exists title text;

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
        a.id, a.kind, a.status, a.scope_bay_no, a.scope_group, a.title,
        a.started_by_name, a.started_at, a.finished_at,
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

create or replace function public.portal_audit_rename(p_audit uuid, p_title text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if v_title is not null and char_length(v_title) > 80 then
    raise exception 'title_too_long' using errcode = '22023';
  end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;

  update public.location_audits
    set title = v_title
    where id = a.id;

  return jsonb_build_object('id', a.id, 'title', v_title);
end $$;

-- Keep get payloads in sync with list so open walks show the custom title.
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
    'title', a.title,
    'started_by_name', a.started_by_name,
    'started_at', a.started_at,
    'finished_at', a.finished_at,
    'locations', coalesce(v_locs, '[]'::jsonb),
    'found_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'found' and coalesce(m.note,'') is distinct from '__bin_finished__'),
    'missing_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'missing'),
    'extra_count', (select count(*)::int from public.location_audit_marks m where m.audit_id = a.id and m.status = 'extra')
  );
end $$;

do $$ begin
  revoke all on function public.portal_audit_list(int) from public, anon;
  grant execute on function public.portal_audit_list(int) to authenticated, service_role;
  revoke all on function public.portal_audit_rename(uuid, text) from public, anon;
  grant execute on function public.portal_audit_rename(uuid, text) to authenticated, service_role;
  revoke all on function public.portal_audit_get(uuid) from public, anon;
  grant execute on function public.portal_audit_get(uuid) to authenticated, service_role;
end $$;

commit;
