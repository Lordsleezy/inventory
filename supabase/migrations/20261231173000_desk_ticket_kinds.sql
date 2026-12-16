-- Expand desk ticket kinds: order / receive / inventory / location / audit / register.
begin;

alter table public.desk_tickets drop constraint if exists desk_tickets_kind_check;
alter table public.desk_tickets add constraint desk_tickets_kind_check
  check (kind in (
    'cant_scan',
    'technical',
    'order_issue',
    'receive_issue',
    'inventory_issue',
    'location_issue',
    'audit_issue',
    'register_issue',
    'other'
  ));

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
  if v_kind not in (
    'cant_scan', 'technical', 'order_issue', 'receive_issue',
    'inventory_issue', 'location_issue', 'audit_issue', 'register_issue', 'other'
  ) then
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

commit;
