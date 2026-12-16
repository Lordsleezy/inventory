-- Floor desk tickets: can't scan / technical / other.
-- Store-wide open queue for clerks and owners (no Slack/SLA in v1).
begin;

create table if not exists public.desk_tickets (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  kind text not null check (kind in ('cant_scan', 'technical', 'other')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'done')),
  body text not null check (char_length(body) between 1 and 2000),
  sku text,
  upc text,
  created_by uuid not null,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolved_by_name text,
  admin_note text check (admin_note is null or char_length(admin_note) <= 2000)
);

create index if not exists desk_tickets_store_status_idx
  on public.desk_tickets (store_id, status, created_at desc);

create index if not exists desk_tickets_store_created_idx
  on public.desk_tickets (store_id, created_at desc);

alter table public.desk_tickets enable row level security;

drop policy if exists desk_tickets_select on public.desk_tickets;
create policy desk_tickets_select on public.desk_tickets
  for select to authenticated
  using (
    store_id = public.portal_store_id()
    and public.is_staff()
  );

grant select on public.desk_tickets to authenticated;
grant all on public.desk_tickets to service_role;

create or replace function public.portal_desk_ticket_list(
  p_status text default null,
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_status text := nullif(lower(btrim(coalesce(p_status, ''))), '');
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 200));
begin
  if v_store is null or auth.uid() is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if v_status is not null and v_status not in ('open', 'in_progress', 'done', 'all', 'active') then
    raise exception 'desk_ticket_bad_status' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'kind', t.kind,
        'status', t.status,
        'body', t.body,
        'sku', t.sku,
        'upc', t.upc,
        'created_by', t.created_by,
        'created_by_name', t.created_by_name,
        'created_at', t.created_at,
        'updated_at', t.updated_at,
        'resolved_at', t.resolved_at,
        'resolved_by', t.resolved_by,
        'resolved_by_name', t.resolved_by_name,
        'admin_note', t.admin_note
      )
      order by t.sort_at desc
    )
    from (
      select
        d.id,
        d.kind,
        d.status,
        d.body,
        d.sku,
        d.upc,
        d.created_by,
        d.created_by_name,
        d.created_at,
        d.updated_at,
        d.resolved_at,
        d.resolved_by,
        d.resolved_by_name,
        d.admin_note,
        coalesce(d.updated_at, d.created_at) as sort_at
      from public.desk_tickets d
      where d.store_id = v_store
        and (
          v_status is null
          or v_status = 'active'
          or v_status = 'all'
          or d.status = v_status
        )
        and (
          v_status = 'all'
          or v_status in ('open', 'in_progress', 'done')
          or d.status in ('open', 'in_progress')
        )
      order by coalesce(d.updated_at, d.created_at) desc
      limit v_limit
    ) t
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.portal_desk_ticket_list(text, integer) from public, anon;
grant execute on function public.portal_desk_ticket_list(text, integer) to authenticated;

create or replace function public.portal_desk_ticket_create(
  p_kind text,
  p_body text,
  p_sku text default null,
  p_upc text default null
)
returns public.desk_tickets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_kind text := lower(btrim(coalesce(p_kind, '')));
  v_body text := btrim(coalesce(p_body, ''));
  v_sku text := nullif(upper(btrim(coalesce(p_sku, ''))), '');
  v_upc text := nullif(btrim(coalesce(p_upc, '')), '');
  v_name text;
  v_row public.desk_tickets;
begin
  if v_store is null or v_me is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if v_kind not in ('cant_scan', 'technical', 'other') then
    raise exception 'desk_ticket_bad_kind' using errcode = '22023';
  end if;
  if v_body = '' then
    raise exception 'desk_ticket_body_required' using errcode = '22023';
  end if;
  if char_length(v_body) > 2000 then
    raise exception 'desk_ticket_body_too_long' using errcode = '22023';
  end if;
  if v_sku is not null and char_length(v_sku) > 64 then
    raise exception 'desk_ticket_sku_too_long' using errcode = '22023';
  end if;
  if v_upc is not null and char_length(v_upc) > 64 then
    raise exception 'desk_ticket_upc_too_long' using errcode = '22023';
  end if;

  v_name := coalesce(public.disposition_actor_name(v_me), 'Staff');

  insert into public.desk_tickets (
    store_id, kind, status, body, sku, upc, created_by, created_by_name
  ) values (
    v_store, v_kind, 'open', v_body, v_sku, v_upc, v_me, v_name
  ) returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.portal_desk_ticket_create(text, text, text, text) from public, anon;
grant execute on function public.portal_desk_ticket_create(text, text, text, text) to authenticated;

create or replace function public.portal_desk_ticket_set_status(
  p_id uuid,
  p_status text,
  p_admin_note text default null
)
returns public.desk_tickets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
  v_name text;
  v_row public.desk_tickets;
begin
  if v_store is null or v_me is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if v_status not in ('open', 'in_progress', 'done') then
    raise exception 'desk_ticket_bad_status' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 2000 then
    raise exception 'desk_ticket_note_too_long' using errcode = '22023';
  end if;

  select * into v_row
  from public.desk_tickets
  where id = p_id and store_id = v_store
  for update;
  if not found then
    raise exception 'desk_ticket_not_found' using errcode = 'P0002';
  end if;

  v_name := coalesce(public.disposition_actor_name(v_me), 'Staff');

  update public.desk_tickets
  set
    status = v_status,
    updated_at = now(),
    admin_note = coalesce(v_note, admin_note),
    resolved_at = case when v_status = 'done' then coalesce(resolved_at, now()) else null end,
    resolved_by = case when v_status = 'done' then coalesce(resolved_by, v_me) else null end,
    resolved_by_name = case when v_status = 'done' then coalesce(resolved_by_name, v_name) else null end
  where id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.portal_desk_ticket_set_status(uuid, text, text) from public, anon;
grant execute on function public.portal_desk_ticket_set_status(uuid, text, text) to authenticated;

commit;
