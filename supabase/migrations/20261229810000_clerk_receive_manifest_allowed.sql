-- Clerks may attach a store manifest on receive. The phone UI already sets
-- receive.manifest_id from Costco/MIR cards; forbidding it produced
-- admin_options_forbidden on Save ("Tap Save again…") for every matched item.
-- Store ownership is still enforced when group_manifest is applied below.

do $$
declare
  src text;
  old_gate text := $old$or nullif(p_extras->>'manifest','') is not null
   or coalesce(p_extras#>'{enrichment,specs}','{}') ?| array['do_not_ship','ebay_never_list','hold_reason','hold_note']$old$;
  new_gate text := $new$or coalesce(p_extras#>'{enrichment,specs}','{}') ?| array['do_not_ship','ebay_never_list','hold_reason','hold_note']$new$;
begin
  select pg_get_functiondef('public.receive_commit(uuid,jsonb,text[],jsonb)'::regprocedure) into src;
  if position(old_gate in src) = 0 then
    raise exception 'receive_commit admin_options_forbidden manifest gate was not found';
  end if;
  src := replace(src, old_gate, new_gate);
  execute src;
end $$;
