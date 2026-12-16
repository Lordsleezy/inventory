-- Admin-only store Queue; clerks see their own tickets + follow-ups after resolve.
begin;

create table if not exists public.desk_ticket_followups (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  ticket_id uuid not null references public.desk_tickets(id) on delete cascade,
  body text not null,
  created_by uuid not null,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  constraint desk_ticket_followups_body_len check (char_length(body) between 1 and 2000)
);

create index if not exists desk_ticket_followups_ticket_idx
  on public.desk_ticket_followups (ticket_id, created_at asc);

alter table public.desk_ticket_followups enable row level security;

drop policy if exists desk_ticket_followups_select on public.desk_ticket_followups;
create policy desk_ticket_followups_select on public.desk_ticket_followups
  for select to authenticated
  using (
    public.is_staff()
    and (
      public.portal_is_admin()
      or exists (
        select 1 from public.desk_tickets t
        where t.id = ticket_id
          and t.created_by = auth.uid()
      )
    )
  );

grant select on public.desk_ticket_followups to authenticated;
grant all on public.desk_ticket_followups to service_role;

-- Clerks may only read their own tickets; admins read the store queue.
drop policy if exists desk_tickets_select on public.desk_tickets;
create policy desk_tickets_select on public.desk_tickets
  for select to authenticated
  using (
    public.is_staff()
    and (
      public.portal_is_admin()
      or created_by = auth.uid()
    )
  );

create or replace function public.portal_desk_ticket_followups_json(p_ticket uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'body', f.body,
        'created_by', f.created_by,
        'created_by_name', f.created_by_name,
        'created_at', f.created_at
      )
      order by f.created_at asc
    )
    from public.desk_ticket_followups f
    where f.ticket_id = p_ticket
  ), '[]'::jsonb);
$$;

revoke all on function public.portal_desk_ticket_followups_json(uuid) from public, anon;
grant execute on function public.portal_desk_ticket_followups_json(uuid) to authenticated;

-- Store-wide queue: portal admin / manager only.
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
  if v_store is null or auth.uid() is null or not public.portal_is_admin() then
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
        'admin_note', t.admin_note,
        'followups', public.portal_desk_ticket_followups_json(t.id)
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

-- Clerk (and anyone staff): only tickets they submitted.
create or replace function public.portal_desk_ticket_list_mine(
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
  v_me uuid := auth.uid();
  v_status text := nullif(lower(btrim(coalesce(p_status, ''))), '');
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 200));
begin
  if v_store is null or v_me is null or not public.is_staff() then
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
        'admin_note', t.admin_note,
        'followups', public.portal_desk_ticket_followups_json(t.id)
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
        and d.created_by = v_me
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

revoke all on function public.portal_desk_ticket_list_mine(text, integer) from public, anon;
grant execute on function public.portal_desk_ticket_list_mine(text, integer) to authenticated;

-- Triage (Start / Done / Reopen): admin only.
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
  if v_store is null or v_me is null or not public.portal_is_admin() then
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

-- Follow-up on own ticket (after resolve or while open). Reopens done tickets.
create or replace function public.portal_desk_ticket_followup(
  p_id uuid,
  p_body text
)
returns public.desk_tickets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_me uuid := auth.uid();
  v_body text := btrim(coalesce(p_body, ''));
  v_name text;
  v_row public.desk_tickets;
begin
  if v_store is null or v_me is null or not public.is_staff() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if v_body = '' then
    raise exception 'desk_ticket_body_required' using errcode = '22023';
  end if;
  if char_length(v_body) > 2000 then
    raise exception 'desk_ticket_body_too_long' using errcode = '22023';
  end if;

  select * into v_row
  from public.desk_tickets
  where id = p_id and store_id = v_store
  for update;
  if not found then
    raise exception 'desk_ticket_not_found' using errcode = 'P0002';
  end if;
  if v_row.created_by <> v_me and not public.portal_is_admin() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  v_name := coalesce(public.disposition_actor_name(v_me), 'Staff');

  insert into public.desk_ticket_followups (
    store_id, ticket_id, body, created_by, created_by_name
  ) values (
    v_store, v_row.id, v_body, v_me, v_name
  );

  update public.desk_tickets
  set
    status = case when v_row.status = 'done' then 'open' else v_row.status end,
    updated_at = now(),
    resolved_at = case when v_row.status = 'done' then null else resolved_at end,
    resolved_by = case when v_row.status = 'done' then null else resolved_by end,
    resolved_by_name = case when v_row.status = 'done' then null else resolved_by_name end
  where id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.portal_desk_ticket_followup(uuid, text) from public, anon;
grant execute on function public.portal_desk_ticket_followup(uuid, text) to authenticated;

commit;
