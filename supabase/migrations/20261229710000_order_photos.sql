-- Optional photos taken while an order is being packed. Not required to mark packaged.

begin;

create table if not exists public.order_photos (
  id bigint generated always as identity primary key,
  store_id uuid not null references public.stores (id),
  order_id uuid not null references public.web_orders (id) on delete cascade,
  path text not null,
  created_at timestamptz not null default now(),
  created_by uuid
);

create index if not exists order_photos_order_idx on public.order_photos (order_id, id);

alter table public.order_photos enable row level security;
revoke all on public.order_photos from public, anon, authenticated;

create or replace function public.portal_add_order_photo(p_order uuid, p_path text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_sku text;
  v_path text := nullif(btrim(coalesce(p_path, '')), '');
  v_id bigint;
begin
  if v_store is null or auth.uid() is null or not exists (
    select 1 from public.staff s
    where s.user_id = auth.uid() and s.store_id = v_store and s.deactivated_at is null
  ) then
    raise exception 'staff_access_denied' using errcode = '42501';
  end if;
  select o.sku into v_sku
  from public.web_orders o
  where o.id = p_order and o.store_id = v_store;
  if v_sku is null then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  if v_path is null or v_path !~ ('^' || v_store::text || '/' || v_sku || '/order-photos/') then
    raise exception 'bad_photo_path' using errcode = '22023';
  end if;
  insert into public.order_photos (store_id, order_id, path, created_by)
  values (v_store, p_order, v_path, auth.uid())
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'path', v_path);
end;
$$;

create or replace function public.portal_list_order_photos(p_order uuid)
returns table (id bigint, path text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
begin
  if v_store is null or auth.uid() is null or not exists (
    select 1 from public.staff s
    where s.user_id = auth.uid() and s.store_id = v_store and s.deactivated_at is null
  ) then
    raise exception 'staff_access_denied' using errcode = '42501';
  end if;
  if not exists (select 1 from public.web_orders o where o.id = p_order and o.store_id = v_store) then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;
  return query
  select p.id, p.path, p.created_at
  from public.order_photos p
  where p.order_id = p_order and p.store_id = v_store
  order by p.id;
end;
$$;

revoke all on function public.portal_add_order_photo(uuid, text) from public, anon;
revoke all on function public.portal_list_order_photos(uuid) from public, anon;
grant execute on function public.portal_add_order_photo(uuid, text) to authenticated;
grant execute on function public.portal_list_order_photos(uuid) to authenticated;

commit;
