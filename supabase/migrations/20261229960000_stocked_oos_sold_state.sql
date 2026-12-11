-- Stocked SKUs at qty 0 must read as out of stock (state=sold), not available.
-- Receive into an existing stocked SKU may revive sold → available when qty returns.
begin;

-- Online / multi-qty sale path.
create or replace function public.finalize_sale_qty(
  p_sku text, p_channel text, p_price_cents int, p_qty int default 1,
  p_payment_method text default null, p_payment_id text default null,
  p_customer_name text default null, p_customer_phone text default null,
  p_customer_email text default null, p_note text default null,
  p_reservation_id uuid default null, p_tax_cents int default 0, p_approval_id uuid default null
) returns public.sales language plpgsql security definer set search_path=public as $$
declare
  v_sale public.sales; v_unit public.units; v_store uuid := public.current_store_id();
  v_receipt text; v_seq int; v_floor int; v_available int; v_left int;
begin
  perform public.assert_staff_or_service();
  if p_qty is null or p_qty < 1 then raise exception 'invalid_qty' using errcode = '22023'; end if;
  if v_store is null then select store_id into v_store from public.units where sku = p_sku limit 1; end if;
  if v_store is null then raise exception 'no_store' using errcode = 'P0001'; end if;
  select * into v_unit from public.units where store_id = v_store and sku = p_sku for update;
  if not found then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
  if not coalesce(v_unit.is_stocked, (1=0)) then
    if p_qty <> 1 then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
    return public.finalize_sale(p_sku, p_channel, p_price_cents, p_payment_method, p_payment_id,
      p_customer_name, p_customer_phone, p_customer_email, p_note, p_reservation_id, p_tax_cents, p_approval_id);
  end if;
  if p_price_cents is null or p_price_cents < 0 then raise exception 'invalid_price' using errcode = '22023'; end if;
  if p_channel is null or btrim(p_channel) = '' then raise exception 'invalid_channel' using errcode = '22023'; end if;
  v_floor := v_unit.floor_cents;
  if v_floor is not null and (p_price_cents / p_qty) < v_floor then
    if p_approval_id is null or not exists (
      select 1 from public.approvals a where a.id = p_approval_id and a.store_id = v_store
        and a.action = 'below_floor' and a.sku = p_sku and a.consumed_at is null
        and a.created_at > now() - interval '10 minutes'
    ) then raise exception 'below_floor' using errcode = 'P0001'; end if;
    update public.approvals set consumed_at = now() where id = p_approval_id;
  end if;
  v_available := public.channel_available_qty(v_store, p_sku);
  if p_reservation_id is not null then
    v_available := v_available + coalesce((select hold_qty from public.reservations
      where id = p_reservation_id and store_id = v_store and sku = p_sku
        and released_at is null and finalized_at is null and expires_at > now()), 0);
  end if;
  if v_unit.state not in ('available','reserved') or v_unit.qty_on_hand < p_qty or v_available < p_qty then
    insert into public.incidents (store_id, kind, sku, detail)
    values (v_store, 'double_sell', p_sku, jsonb_build_object('channel', p_channel, 'payment_id', p_payment_id, 'qty', p_qty));
    perform public.enqueue_double_sell_alert(v_store, p_sku, jsonb_build_object('channel', p_channel, 'payment_id', p_payment_id, 'qty', p_qty));
    raise exception 'unit_not_sellable' using errcode = 'P0001';
  end if;
  v_left := v_unit.qty_on_hand - p_qty;
  perform set_config('floor.stock_movement_type', 'sold', (1=0));
  perform set_config('floor.stock_movement_reason', 'Sale '||coalesce(p_payment_id, p_channel), (1=0));
  update public.units set qty_on_hand = v_left,
    state = case when v_left <= 0 then 'sold' else 'available' end,
    show_on_website = case when v_left <= 0 then (1=0) else show_on_website end,
    updated_at = now()
   where store_id = v_store and sku = p_sku and qty_on_hand >= p_qty;
  if not found then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
  perform set_config('floor.stock_movement_type', '', (1=0));
  perform set_config('floor.stock_movement_reason', '', (1=0));
  insert into public.store_settings (store_id, key, value) values (v_store, 'receipt_seq', '0'::jsonb)
  on conflict (store_id, key) do nothing;
  update public.store_settings set value = to_jsonb(coalesce((value #>> '{}')::int, 0) + 1)
   where store_id = v_store and key = 'receipt_seq' returning (value #>> '{}')::int into v_seq;
  v_receipt := 'R-' || lpad(v_seq::text, greatest(5, public.sku_digits()), '0');
  insert into public.sales (store_id, sku, price_cents, tax_cents, channel, payment_method, payment_id,
    customer_name, customer_phone, customer_email, note, sold_at, receipt_no, actor_id, qty)
  values (v_store, p_sku, p_price_cents, coalesce(p_tax_cents, 0), btrim(p_channel), p_payment_method, p_payment_id,
    p_customer_name, p_customer_phone, p_customer_email, p_note, now(), v_receipt, auth.uid(), p_qty)
  returning * into v_sale;
  update public.stock_movements m set movement_type = 'sold', reference_id = v_sale.id::text,
    reference_label = v_receipt, reason = 'Sale '||v_receipt
   where m.id = (select x.id from public.stock_movements x
     where x.store_id = v_store and x.sku = p_sku and x.quantity_delta = -p_qty
       and x.created_at > now() - interval '5 minutes'
     order by x.created_at desc, x.id desc limit 1);
  if v_left = 0 then
    update public.sku_ledger set fate = 'sold' where sku = p_sku and store_id is not distinct from v_store;
    perform public.open_delist_tasks(v_sale);
    perform public.enqueue_sale_alerts(v_sale);
  end if;
  if p_reservation_id is not null then
    update public.reservations set finalized_at = now(), sale_id = v_sale.id, payment_id = coalesce(p_payment_id, payment_id)
     where id = p_reservation_id;
  end if;
  insert into public.events (store_id, sku, kind, new_value, actor, actor_id, note)
  values (v_store, p_sku, 'sold', p_price_cents::text,
    coalesce((select display_name from public.staff where user_id = auth.uid()), 'service'),
    auth.uid(), btrim(p_channel)||' '||v_receipt||' qty '||p_qty);
  return v_sale;
end $$;
revoke all on function public.finalize_sale_qty(text, text, integer, integer, text, text, text, text, text, text, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.finalize_sale_qty(text, text, integer, integer, text, text, text, text, text, text, uuid, integer, uuid) to service_role;

-- Register ticket path: stocked qty 0 → sold (undo the prior "stay available" patch).
do $$
declare src text;
begin
  select pg_get_functiondef(p.oid) into src
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'finalize_ticket'
     and pg_get_functiondef(p.oid) like '%coalesce(is_stocked%'
   order by p.oid desc limit 1;
  if src is null then
    return;
  end if;
  if position('coalesce(is_stocked' in src) = 0 then return; end if;
  src := replace(src,
    'state = case when coalesce(is_stocked,false) then ''available'' when qty_on_hand - v_qty <= 0 then ''sold'' else ''available'' end, show_on_website = case when coalesce(is_stocked,false) and qty_on_hand - v_qty <= 0 then false else show_on_website end,', -- pragma: allowlist secret
    'state = case when qty_on_hand - v_qty <= 0 then ''sold'' else ''available'' end, show_on_website = case when qty_on_hand - v_qty <= 0 then false else show_on_website end,'); -- pragma: allowlist secret
  if position('coalesce(is_stocked' in src) > 0 then
    raise exception 'finalize_ticket stocked-available patch not undone';
  end if;
  execute src;
end $$;

-- Restock into a sold-out stocked SKU (receive / add stock).
create or replace function public.portal_stock_add(p_sku text,p_quantity integer,p_cost_cents integer default null)
returns integer language plpgsql security definer set search_path=public as $$
declare st uuid:=coalesce(public.portal_store_id(),public.current_store_id()); u public.units; target integer;
begin
 if st is null or auth.uid() is null or (not public.portal_is_admin() and not exists(
   select 1 from public.staff s where s.user_id=auth.uid() and s.store_id=st and s.deactivated_at is null)) then
   raise exception 'stock_access_denied' using errcode='42501'; end if;
 if p_quantity is null or p_quantity<1 or p_quantity>1000 then raise exception 'invalid_stock_quantity' using errcode='22023'; end if;
 if not public.portal_is_admin() and p_cost_cents is not null then raise exception 'not_manager' using errcode='42501'; end if;
 if p_cost_cents is not null and p_cost_cents<0 then raise exception 'negative_cost' using errcode='22023'; end if;
 select * into u from public.units where store_id=st and sku=p_sku for update;
 if not found or not coalesce(u.is_stocked,(1=0)) then raise exception 'stocked_item_unavailable'; end if;
 if u.state not in ('available','reserved','repair','sold') then raise exception 'stocked_item_unavailable'; end if;
 target:=greatest(coalesce(u.qty_on_hand,0),0)+p_quantity;
 perform set_config('floor.stock_movement_type','added',(1=0));
 perform set_config('floor.stock_movement_reason','Add stock',(1=0));
 update public.units set qty_on_hand=target, state='available', is_stocked=(is_stocked or target>1),
   acquisition_cost_cents=case when public.portal_is_admin() and p_cost_cents is not null then p_cost_cents else acquisition_cost_cents end,
   updated_at=now() where store_id=st and sku=p_sku;
 perform set_config('floor.stock_movement_type','',(1=0));
 perform set_config('floor.stock_movement_reason','',(1=0));
 insert into public.events(store_id,sku,kind,actor,actor_id,note)
 values(st,p_sku,'stock_added',public.disposition_actor_name(auth.uid()),auth.uid(),p_quantity||' units added');
 return target;
end $$;
revoke all on function public.portal_stock_add(text,integer,integer) from public,anon;
grant execute on function public.portal_stock_add(text,integer,integer) to authenticated;

create or replace function public.portal_stock_receive_add(p_request uuid,p_sku text,p_quantity integer,p_location text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare st uuid:=coalesce(public.portal_store_id(),public.current_store_id()); u public.units; prior public.stock_receive_requests; target integer;
begin
 if st is null or auth.uid() is null or (not public.portal_is_admin() and not exists(
   select 1 from public.staff s where s.user_id=auth.uid() and s.store_id=st and s.deactivated_at is null)) then
   raise exception 'stock_access_denied' using errcode='42501'; end if;
 if p_request is null or p_quantity is null or p_quantity<1 or p_quantity>100 then raise exception 'invalid_stock_quantity' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request::text,0));
 select * into prior from public.stock_receive_requests where id=p_request;
 if found then
   if prior.store_id<>st or prior.sku<>p_sku or prior.actor_id is distinct from auth.uid() then raise exception 'stock_receive_request_conflict' using errcode='42501'; end if;
   return jsonb_build_object('sku',prior.sku,'quantity',prior.result_quantity,'replayed',(1=1));
 end if;
 select * into u from public.units where store_id=st and sku=p_sku for update;
 if not found or not u.is_stocked then raise exception 'stocked_item_unavailable'; end if;
 if u.state not in ('available','reserved','repair','sold') then raise exception 'stocked_item_unavailable'; end if;
 target:=greatest(coalesce(u.qty_on_hand,0),0)+p_quantity;
 perform set_config('floor.stock_movement_type','added',(1=0));
 perform set_config('floor.stock_movement_reason','received into existing stocked SKU',(1=0));
 update public.units set qty_on_hand=target, state='available', is_stocked=(1=1), updated_at=now()
  where store_id=st and sku=p_sku;
 perform set_config('floor.stock_movement_type','',(1=0));
 perform set_config('floor.stock_movement_reason','',(1=0));
 if nullif(btrim(p_location),'') is not null then perform public.portal_move_location_stock(p_sku,p_location,p_quantity,null); end if;
 insert into public.stock_receive_requests(id,store_id,sku,quantity,result_quantity,actor_id)
 values(p_request,st,p_sku,p_quantity,target,auth.uid());
 insert into public.events(store_id,sku,kind,actor,actor_id,note)
 values(st,p_sku,'stock_added',public.disposition_actor_name(auth.uid()),auth.uid(),p_quantity||' units received into stocked SKU');
 return jsonb_build_object('sku',p_sku,'quantity',target,'replayed',(1=0));
end $$;
revoke all on function public.portal_stock_receive_add(uuid,text,integer,text) from public,anon;
grant execute on function public.portal_stock_receive_add(uuid,text,integer,text) to authenticated;

-- Existing ghosts: available + qty 0 → sold (out of stock).
update public.units
   set state = 'sold',
       show_on_website = (1=0),
       updated_at = now()
 where state = 'available'
   and coalesce(qty_on_hand, 0) <= 0
   and coalesce(is_stocked, (1=0));

commit;
