-- Receive multi-quantity intake up to 9999. The phone save check and the
-- stocked receive functions previously stopped at 100 or 999.
begin;

do $$
declare
  src text;
  patched text;
begin
  select pg_get_functiondef('public.portal_receive_stocked_commit(uuid,jsonb,text[],jsonb)'::regprocedure) into src;
  patched := replace(src, 'if qty<1 or qty>999 then raise exception ''quantity_must_be_1_to_999''', 'if qty<1 or qty>9999 then raise exception ''quantity_must_be_1_to_9999''');
  patched := replace(patched, 'if qty<1 or qty>100 then raise exception ''quantity_must_be_1_to_100''', 'if qty<1 or qty>9999 then raise exception ''quantity_must_be_1_to_9999''');
  if position('quantity_must_be_1_to_9999' in patched) = 0 then
    raise exception 'portal_receive_stocked_commit quantity cap was not found';
  end if;
  execute patched;

  select pg_get_functiondef('public.receive_commit(uuid,jsonb,text[],jsonb)'::regprocedure) into src;
  patched := replace(src, 'if qty<1 or qty>100 then raise exception ''quantity_must_be_1_to_100''', 'if qty<1 or qty>9999 then raise exception ''quantity_must_be_1_to_9999''');
  if position('quantity_must_be_1_to_9999' in patched) = 0 then
    raise exception 'receive_commit quantity cap was not found';
  end if;
  execute patched;

  select pg_get_functiondef('public.staff_receive_unit(integer,text,text,text,text,text,text,integer,integer,text,text,text,numeric,numeric,numeric,numeric,text)'::regprocedure) into src;
  patched := replace(src, 'p_quantity > 100 then', 'p_quantity > 9999 then');
  patched := replace(patched, 'quantity_must_be_1_to_100', 'quantity_must_be_1_to_9999');
  if position('p_quantity > 9999' in patched) = 0 or position('quantity_must_be_1_to_9999' in patched) = 0 then
    raise exception 'staff_receive_unit quantity cap was not found';
  end if;
  execute patched;

  select pg_get_functiondef('public.portal_receive_unit(integer,text,text,text,text,text,text,integer,integer,text,text,text,numeric,numeric,numeric,numeric,text)'::regprocedure) into src;
  patched := replace(src, 'p_quantity > 100 then', 'p_quantity > 9999 then');
  patched := replace(patched, 'quantity_must_be_1_to_100', 'quantity_must_be_1_to_9999');
  if position('p_quantity > 9999' in patched) = 0 or position('quantity_must_be_1_to_9999' in patched) = 0 then
    raise exception 'portal_receive_unit quantity cap was not found';
  end if;
  execute patched;

  select pg_get_functiondef('public.portal_stock_receive_add(uuid,text,integer,text)'::regprocedure) into src;
  patched := replace(src, 'p_quantity>100 then raise exception ''invalid_stock_quantity''', 'p_quantity>9999 then raise exception ''invalid_stock_quantity''');
  patched := replace(patched, 'p_quantity>999 then raise exception ''invalid_stock_quantity''', 'p_quantity>9999 then raise exception ''invalid_stock_quantity''');
  if position('p_quantity>9999' in patched) = 0 then
    raise exception 'portal_stock_receive_add quantity cap was not found';
  end if;
  execute patched;

  select pg_get_functiondef('public.portal_stock_convert_and_add(uuid,text,integer,text)'::regprocedure) into src;
  patched := replace(src, 'p_quantity>999 then raise exception ''invalid_stock_quantity''', 'p_quantity>9999 then raise exception ''invalid_stock_quantity''');
  patched := replace(patched, 'p_quantity>100 then raise exception ''invalid_stock_quantity''', 'p_quantity>9999 then raise exception ''invalid_stock_quantity''');
  if position('p_quantity>9999' in patched) = 0 then
    raise exception 'portal_stock_convert_and_add quantity cap was not found';
  end if;
  execute patched;
end $$;

commit;
