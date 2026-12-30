-- An open need-weight ticket holds its order in the admin-only Needs review tab.
-- Every staff member gets the held order ids so the order leaves their Weigh
-- queue. Only admins get the ticket details.

begin;

create or replace function public.portal_order_weight_reviews()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  v_admin boolean := public.portal_is_admin();
begin
  if v_store is null then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(
      case when v_admin then jsonb_build_object(
        'order_id', r.order_id,
        'ticket_id', r.id,
        'body', r.body,
        'created_by_name', r.created_by_name,
        'created_at', r.created_at,
        'followups', public.portal_desk_ticket_followups_json(r.id)
      ) else jsonb_build_object('order_id', r.order_id) end
      order by r.created_at desc, r.id
    )
    from (
      select t.id, t.body, t.created_by_name, t.created_at, o.id as order_id
      from public.desk_tickets t
      join public.web_orders o
        on o.store_id = t.store_id
       and o.id::text = btrim(substring(split_part(t.body, E'\n', 2) from '^Order (.+)$'))
      where t.store_id = v_store
        and t.kind = 'order_issue'
        and t.status in ('open', 'in_progress')
        and t.body like 'Need weight · %'
        and o.status = 'paid'
        and o.packaged_at is null
        and o.shipped_at is null
        and o.delivered_at is null
    ) r
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.portal_order_weight_reviews() from public, anon;
grant execute on function public.portal_order_weight_reviews() to authenticated;

commit;
