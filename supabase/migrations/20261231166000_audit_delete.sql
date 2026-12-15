-- Delete unfinished (or any) location audits from the Audit hub.

begin;

create or replace function public.portal_audit_delete(p_audit uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := coalesce(public.portal_store_id(), public.current_store_id());
  a public.location_audits;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  select * into a from public.location_audits where id = p_audit and store_id = v_store for update;
  if not found then raise exception 'audit_not_found' using errcode = 'P0002'; end if;

  delete from public.location_audit_marks where audit_id = a.id;
  delete from public.location_audits where id = a.id;

  return jsonb_build_object('id', a.id, 'deleted', (1=1));  -- pragma: allowlist secret
end $$;

do $$ begin
  revoke all on function public.portal_audit_delete(uuid) from public, anon;
  grant execute on function public.portal_audit_delete(uuid) to authenticated, service_role;
end $$;

commit;
