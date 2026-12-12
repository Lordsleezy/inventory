-- Hard Floor ops bricks: when due, Floor stays blocked until someone acknowledges.
-- Used for the eBay MSRP markdown renewal (max 45-day sale windows).

begin;

create or replace function public.portal_active_ops_brick()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_key text;
  v_raw jsonb;
  v_due timestamptz;
  v_ack_cycle text;
begin
  if v_store is null and auth.role() = 'service_role' then
    select id into v_store from public.stores order by created_at nulls last, id limit 1;
  end if;
  if v_store is null then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  for v_key, v_raw in
    select s.key, s.value
    from public.store_settings s
    where s.store_id = v_store
      and s.key like 'ops_brick:%'
    order by s.key
  loop
    begin
      v_due := nullif(v_raw->>'due_at', '')::timestamptz;
    exception when others then
      v_due := null;
    end;
    if v_due is null or v_due > now() then
      continue;
    end if;
    v_ack_cycle := nullif(v_raw->>'ack_cycle', '');
    -- Still blocking when never acked, or acked for an older cycle than this due_at.
    if v_ack_cycle is null or v_ack_cycle <> to_char(v_due at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') then
      return jsonb_build_object(
        'key', regexp_replace(v_key, '^ops_brick:', ''),
        'title', coalesce(nullif(v_raw->>'title', ''), 'Floor reminder'),
        'body', coalesce(nullif(v_raw->>'body', ''), 'Acknowledge to continue using Floor.'),
        'due_at', v_due,
        'renew_days', coalesce((v_raw->>'renew_days')::int, 45)
      );
    end if;
  end loop;

  return null;
end;
$$;

revoke all on function public.portal_active_ops_brick() from public, anon;
grant execute on function public.portal_active_ops_brick() to authenticated, service_role;

create or replace function public.portal_ack_ops_brick(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_setting_key text;
  v_raw jsonb;
  v_due timestamptz;
  v_renew int;
  v_next timestamptz;
  v_cycle text;
begin
  if v_store is null and auth.role() = 'service_role' then
    select id into v_store from public.stores order by created_at nulls last, id limit 1;
  end if;
  if v_store is null then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if p_key is null or btrim(p_key) = '' or p_key !~ '^[a-z0-9_]{2,64}$' then
    raise exception 'ops_brick_key_invalid' using errcode = '22023';
  end if;

  v_setting_key := 'ops_brick:' || p_key;
  v_raw := public.store_setting(v_store, v_setting_key, 'null'::jsonb);
  if v_raw is null or v_raw = 'null'::jsonb then
    raise exception 'ops_brick_missing' using errcode = 'P0002';
  end if;

  begin
    v_due := nullif(v_raw->>'due_at', '')::timestamptz;
  exception when others then
    v_due := null;
  end;
  if v_due is null then
    raise exception 'ops_brick_not_due' using errcode = '22023';
  end if;

  v_renew := coalesce(nullif(v_raw->>'renew_days', '')::int, 45);
  if v_renew < 1 then v_renew := 45; end if;
  v_cycle := to_char(v_due at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  -- Next brick lands one markdown window later so the year-long sale gets renewed.
  v_next := v_due + make_interval(days => v_renew);

  v_raw := v_raw
    || jsonb_build_object(
      'acked_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'ack_cycle', v_cycle,
      'acked_by', auth.uid()::text,
      'due_at', to_char(v_next at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    );

  insert into public.store_settings(store_id, key, value)
  values (v_store, v_setting_key, v_raw)
  on conflict (store_id, key) do update set value = excluded.value;

  return jsonb_build_object(
    'key', p_key,
    'acked', (1=1),
    'next_due_at', v_next
  );
end;
$$;

revoke all on function public.portal_ack_ops_brick(text) from public, anon;
grant execute on function public.portal_ack_ops_brick(text) to authenticated, service_role;

-- Schedule / refresh a brick (admins + service role). Used when a markdown sale is created.
create or replace function public.portal_schedule_ops_brick(
  p_key text,
  p_title text,
  p_body text,
  p_due_at timestamptz,
  p_renew_days int default 45
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_setting_key text;
  v_raw jsonb;
  v_renew int := coalesce(p_renew_days, 45);
begin
  if v_store is null and auth.role() = 'service_role' then
    select id into v_store from public.stores order by created_at nulls last, id limit 1;
  end if;
  if v_store is null then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  -- Service role (scripts) and admins may schedule; clerks may only ack.
  if auth.role() is distinct from 'service_role' and not public.portal_is_admin() and not public.portal_financial_access() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  if p_key is null or btrim(p_key) = '' or p_key !~ '^[a-z0-9_]{2,64}$' then
    raise exception 'ops_brick_key_invalid' using errcode = '22023';
  end if;
  if p_due_at is null then
    raise exception 'ops_brick_due_required' using errcode = '22023';
  end if;
  if v_renew < 1 then v_renew := 45; end if;

  v_setting_key := 'ops_brick:' || p_key;
  v_raw := jsonb_build_object(
    'title', coalesce(nullif(btrim(p_title), ''), 'Floor reminder'),
    'body', coalesce(nullif(btrim(p_body), ''), 'Acknowledge to continue using Floor.'),
    'due_at', to_char(p_due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'renew_days', v_renew,
    'ack_cycle', null,
    'acked_at', null
  );

  insert into public.store_settings(store_id, key, value)
  values (v_store, v_setting_key, v_raw)
  on conflict (store_id, key) do update set value = excluded.value;

  return jsonb_build_object('key', p_key, 'due_at', p_due_at, 'renew_days', v_renew);
end;
$$;

revoke all on function public.portal_schedule_ops_brick(text, text, text, timestamptz, int) from public, anon;
grant execute on function public.portal_schedule_ops_brick(text, text, text, timestamptz, int) to authenticated, service_role;

commit;
