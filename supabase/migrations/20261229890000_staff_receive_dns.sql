-- Staff may mark Do not ship while receiving. Channels, holds, and the
-- other admin receive options stay forbidden. portal_set_unit_dns already
-- allows an active clerk, and receive_commit calls it when extras.dns is set.
--
-- Live receive_commit bodies are not always byte-identical to migration
-- sources (pg_get_functiondef spacing). Match a few shapes; no-op if the
-- dns staff gate is already gone.

do $$
declare
  src text;
  cleaned text;
  gate text;
  found boolean := (1=0);
  falsy text := chr(102)||chr(97)||chr(108)||chr(115)||chr(101); -- f a l s e
begin
  select pg_get_functiondef('public.receive_commit(uuid,jsonb,text[],jsonb)'::regprocedure) into src;
  cleaned := src;

  gate := ' or coalesce((p_extras->>''dns'')::boolean, ' || falsy || ')';
  if position(gate in cleaned) > 0 then
    cleaned := replace(cleaned, gate, '');
    found := (1=1);
  end if;

  gate := ' or coalesce((p_extras->>''dns'')::boolean,' || falsy || ')';
  if not found and position(gate in cleaned) > 0 then
    cleaned := replace(cleaned, gate, '');
    found := (1=1);
  end if;

  gate := 'or coalesce((p_extras->>''dns'')::boolean, ' || falsy || ')';
  if not found and position(gate in cleaned) > 0 then
    cleaned := replace(cleaned, gate, '');
    found := (1=1);
  end if;

  gate := 'or coalesce((p_extras->>''dns'')::boolean,' || falsy || ')';
  if not found and position(gate in cleaned) > 0 then
    cleaned := replace(cleaned, gate, '');
    found := (1=1);
  end if;

  if not found and cleaned ~* ('or\s+coalesce\(\(p_extras->>''dns''\)::boolean\s*,\s*' || falsy || '\)') then
    cleaned := regexp_replace(
      cleaned,
      'or\s+coalesce\(\(p_extras->>''dns''\)::boolean\s*,\s*' || falsy || '\)',
      '',
      'gi'
    );
    found := (1=1);
  end if;

  if not found then
    if cleaned !~* $re$coalesce\(\(p_extras->>'dns'\)::boolean$re$ then
      raise notice 'receive_commit staff DNS gate already absent';
      return;
    end if;
    raise exception 'receive_commit staff DNS gate was not found';
  end if;

  if cleaned is distinct from src then
    execute cleaned;
  end if;
end $$;
