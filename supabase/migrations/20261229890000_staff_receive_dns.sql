-- Staff may mark Do not ship while receiving. Channels, holds, and the
-- other admin receive options stay forbidden. portal_set_unit_dns already
-- allows an active clerk, and receive_commit calls it when extras.dns is set.

do $$
declare
  src text;
  old_gate text := $old$or coalesce((p_extras->>'dns')::boolean,false)$old$;
begin
  select pg_get_functiondef('public.receive_commit(uuid,jsonb,text[],jsonb)'::regprocedure) into src;
  if position(old_gate in src) = 0 then
    raise exception 'receive_commit staff DNS gate was not found';
  end if;
  src := replace(src, old_gate, '');
  execute src;
end $$;
