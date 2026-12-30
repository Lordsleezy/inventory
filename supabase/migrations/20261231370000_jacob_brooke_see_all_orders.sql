-- Jacob and Brooke see every open order again. Traci still sees bay and bin orders.
begin;

create or replace function public.clerk_order_scope()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when s.display_name ~* '\mtraci\M' then 'bay'
    else null
  end
  from public.staff s
  where s.user_id = auth.uid()
    and s.deactivated_at is null
  limit 1;
$$;

revoke all on function public.clerk_order_scope() from public, anon;

commit;
