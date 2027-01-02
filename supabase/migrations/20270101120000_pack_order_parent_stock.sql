-- Pack listings sell from the parent SKU. Jacob bins the parent. A pack order
-- must say how many singles to pull, and the sale must take those singles off
-- the parent. Pack counts then follow parent stock divided by pack size.

begin;

create or replace function public.unit_pack_of(p_store uuid, p_sku text)
returns integer
language sql
stable
set search_path = public
as $$
  select case
    when public.unit_pack_parent_sku(p_store, p_sku) is null then null
    when coalesce(u.listing_specs->>'pack_of', '') ~ '^[0-9]+$'
      and (u.listing_specs->>'pack_of')::int >= 2
      then (u.listing_specs->>'pack_of')::int
    else null
  end
  from public.units u
  where u.store_id = p_store and u.sku = p_sku;
$$;

revoke all on function public.unit_pack_of(uuid, text) from public, anon, authenticated;
grant execute on function public.unit_pack_of(uuid, text) to service_role;

create or replace function public.sync_pack_family_qty(p_store uuid, p_parent text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent_qty integer;
  v_parent_state text;
begin
  if p_store is null or nullif(btrim(p_parent), '') is null then
    return;
  end if;
  if coalesce(current_setting('floor.pack_qty_sync', true), '') = '1' then
    return;
  end if;

  select greatest(coalesce(qty_on_hand, 0), 0), state
    into v_parent_qty, v_parent_state
    from public.units
   where store_id = p_store and sku = p_parent;
  if not found then
    return;
  end if;

  perform set_config('floor.pack_qty_sync', '1', true);
  update public.units c
     set qty_on_hand = case
           when public.unit_pack_of(c.store_id, c.sku) is null then c.qty_on_hand
           else greatest(v_parent_qty / public.unit_pack_of(c.store_id, c.sku), 0)
         end,
         state = case
           when public.unit_pack_of(c.store_id, c.sku) is null then c.state
           when greatest(v_parent_qty / public.unit_pack_of(c.store_id, c.sku), 0) > 0 then 'available'
           else 'sold'
         end,
         is_stocked = case
           when public.unit_pack_of(c.store_id, c.sku) is null then c.is_stocked
           when greatest(v_parent_qty / public.unit_pack_of(c.store_id, c.sku), 0) > 1 then true
           else c.is_stocked
         end,
         updated_at = now()
   where c.store_id = p_store
     and public.unit_pack_parent_sku(c.store_id, c.sku) = p_parent
     and public.unit_pack_of(c.store_id, c.sku) is not null
     and (
       c.qty_on_hand is distinct from greatest(v_parent_qty / public.unit_pack_of(c.store_id, c.sku), 0)
       or c.state is distinct from case
            when greatest(v_parent_qty / public.unit_pack_of(c.store_id, c.sku), 0) > 0 then 'available'
            else 'sold'
          end
     );
  perform set_config('floor.pack_qty_sync', '', true);
end;
$$;

revoke all on function public.sync_pack_family_qty(uuid, text) from public, anon, authenticated;
grant execute on function public.sync_pack_family_qty(uuid, text) to service_role;

create or replace function public.units_pack_qty_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent text;
begin
  if coalesce(current_setting('floor.pack_qty_sync', true), '') = '1' then
    return new;
  end if;
  v_parent := public.unit_pack_parent_sku(new.store_id, new.sku);
  if v_parent is not null then
    -- A pack row does not keep its own pile. Snap it back to the parent.
    perform public.sync_pack_family_qty(new.store_id, v_parent);
    return new;
  end if;
  if tg_op = 'INSERT' or new.qty_on_hand is distinct from old.qty_on_hand then
    perform public.sync_pack_family_qty(new.store_id, new.sku);
  end if;
  return new;
end;
$$;

drop trigger if exists units_pack_qty_sync on public.units;
create trigger units_pack_qty_sync
  after insert or update of qty_on_hand, listing_specs, state
  on public.units
  for each row
  execute function public.units_pack_qty_sync();

create or replace function public.channel_available_qty(p_store uuid, p_sku text)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parent text;
  v_pack_of integer;
  on_hand integer;
  held integer;
  held_units integer;
begin
  v_parent := public.unit_pack_parent_sku(p_store, p_sku);
  v_pack_of := public.unit_pack_of(p_store, p_sku);
  if v_parent is not null and v_pack_of is not null then
    select greatest(coalesce(u.qty_on_hand, 0), 0) into on_hand
      from public.units u
     where u.store_id = p_store and u.sku = v_parent;
    if on_hand is null then
      return 0;
    end if;
    select coalesce(sum(r.hold_qty), 0)::int into held
      from public.reservations r
     where r.store_id = p_store and r.sku = v_parent
       and r.released_at is null and r.finalized_at is null and r.expires_at > now();
    held_units := held;
    select held_units + coalesce(sum(r.hold_qty * public.unit_pack_of(r.store_id, r.sku)), 0)::int
      into held_units
      from public.reservations r
     where r.store_id = p_store
       and public.unit_pack_parent_sku(r.store_id, r.sku) = v_parent
       and r.released_at is null and r.finalized_at is null and r.expires_at > now();
    return greatest((on_hand - held_units) / v_pack_of, 0);
  end if;

  select greatest(coalesce(u.qty_on_hand, 0), 0) into on_hand
    from public.units u where u.store_id = p_store and u.sku = p_sku;
  if on_hand is null then return 0; end if;
  select coalesce(sum(r.hold_qty), 0)::int into held
    from public.reservations r
   where r.store_id = p_store and r.sku = p_sku
     and r.released_at is null and r.finalized_at is null and r.expires_at > now();
  -- Holds on this parent's pack listings also reserve the singles.
  select held + coalesce(sum(r.hold_qty * public.unit_pack_of(r.store_id, r.sku)), 0)::int
    into held
    from public.reservations r
   where r.store_id = p_store
     and public.unit_pack_parent_sku(r.store_id, r.sku) = p_sku
     and r.released_at is null and r.finalized_at is null and r.expires_at > now();
  return greatest(on_hand - held, 0);
end;
$$;

revoke all on function public.channel_available_qty(uuid, text) from public, anon;
grant execute on function public.channel_available_qty(uuid, text) to authenticated, service_role;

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
  v_parent text; v_pack_of int; v_take int; v_parent_unit public.units; v_move_sku text;
begin
  perform public.assert_staff_or_service();
  if p_qty is null or p_qty < 1 then raise exception 'invalid_qty' using errcode = '22023'; end if;
  if v_store is null then select store_id into v_store from public.units where sku = p_sku limit 1; end if;
  if v_store is null then raise exception 'no_store' using errcode = 'P0001'; end if;

  v_parent := public.unit_pack_parent_sku(v_store, p_sku);
  v_pack_of := public.unit_pack_of(v_store, p_sku);
  if v_parent is not null and v_pack_of is not null then
    select * into v_parent_unit from public.units where store_id = v_store and sku = v_parent for update;
    if not found then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
  end if;

  select * into v_unit from public.units where store_id = v_store and sku = p_sku for update;
  if not found then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
  if v_parent is null or v_pack_of is null then
    if not coalesce(v_unit.is_stocked, false) then
      if p_qty <> 1 then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
      return public.finalize_sale(p_sku, p_channel, p_price_cents, p_payment_method, p_payment_id,
        p_customer_name, p_customer_phone, p_customer_email, p_note, p_reservation_id, p_tax_cents, p_approval_id);
    end if;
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

  if v_parent is not null and v_pack_of is not null then
    v_take := v_pack_of * p_qty;
    if v_parent_unit.state not in ('available','reserved') or v_parent_unit.qty_on_hand < v_take or v_available < p_qty then
      insert into public.incidents (store_id, kind, sku, detail)
      values (v_store, 'double_sell', p_sku, jsonb_build_object('channel', p_channel, 'payment_id', p_payment_id, 'qty', p_qty, 'parent_sku', v_parent));
      perform public.enqueue_double_sell_alert(v_store, p_sku, jsonb_build_object('channel', p_channel, 'payment_id', p_payment_id, 'qty', p_qty));
      raise exception 'unit_not_sellable' using errcode = 'P0001';
    end if;
    v_left := v_parent_unit.qty_on_hand - v_take;
    v_move_sku := v_parent;
    perform set_config('floor.stock_movement_type', 'sold', false);
    perform set_config('floor.stock_movement_reason', 'Sale '||coalesce(p_payment_id, p_channel)||' pack '||p_sku, false);
    update public.units set qty_on_hand = v_left,
      state = case when v_left <= 0 then 'sold' else 'available' end,
      show_on_website = case when v_left <= 0 then false else show_on_website end,
      updated_at = now()
     where store_id = v_store and sku = v_parent and qty_on_hand >= v_take;
    if not found then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
    perform set_config('floor.stock_movement_type', '', false);
    perform set_config('floor.stock_movement_reason', '', false);
  else
    if v_unit.state not in ('available','reserved') or v_unit.qty_on_hand < p_qty or v_available < p_qty then
      insert into public.incidents (store_id, kind, sku, detail)
      values (v_store, 'double_sell', p_sku, jsonb_build_object('channel', p_channel, 'payment_id', p_payment_id, 'qty', p_qty));
      perform public.enqueue_double_sell_alert(v_store, p_sku, jsonb_build_object('channel', p_channel, 'payment_id', p_payment_id, 'qty', p_qty));
      raise exception 'unit_not_sellable' using errcode = 'P0001';
    end if;
    v_left := v_unit.qty_on_hand - p_qty;
    v_move_sku := p_sku;
    v_take := p_qty;
    perform set_config('floor.stock_movement_type', 'sold', false);
    perform set_config('floor.stock_movement_reason', 'Sale '||coalesce(p_payment_id, p_channel), false);
    update public.units set qty_on_hand = v_left,
      state = case when v_left <= 0 then 'sold' else 'available' end,
      show_on_website = case when v_left <= 0 then false else show_on_website end,
      updated_at = now()
     where store_id = v_store and sku = p_sku and qty_on_hand >= p_qty;
    if not found then raise exception 'unit_not_sellable' using errcode = 'P0001'; end if;
    perform set_config('floor.stock_movement_type', '', false);
    perform set_config('floor.stock_movement_reason', '', false);
  end if;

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
     where x.store_id = v_store and x.sku = v_move_sku and x.quantity_delta = -v_take
       and x.created_at > now() - interval '5 minutes'
     order by x.created_at desc, x.id desc limit 1);
  if v_left = 0 then
    update public.sku_ledger set fate = 'sold' where sku = v_move_sku and store_id is not distinct from v_store;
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
    auth.uid(), btrim(p_channel)||' '||v_receipt||' qty '||p_qty
      || case when v_parent is null then '' else ' pull '||v_take||' of '||v_parent end);
  return v_sale;
end $$;
revoke all on function public.finalize_sale_qty(text, text, integer, integer, text, text, text, text, text, text, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.finalize_sale_qty(text, text, integer, integer, text, text, text, text, text, text, uuid, integer, uuid) to service_role;

do $$
declare src text;
begin
  select pg_get_functiondef('public.finalize_sale(text,text,integer,text,text,text,text,text,text,uuid,integer,uuid)'::regprocedure)
    into src;
  if src is null then
    raise exception 'finalize_sale missing';
  end if;
  if position('unit_pack_parent_sku(v_store, p_sku)' in src) = 0 then
    if position('if found and coalesce(v_unit.is_stocked, false) then' in src) > 0 then
      src := replace(src,
        'if found and coalesce(v_unit.is_stocked, false) then',
        'if found and (coalesce(v_unit.is_stocked, false) or public.unit_pack_parent_sku(v_store, p_sku) is not null) then');
    elsif position('if found and coalesce(v_unit.is_stocked, (1=0)) then' in src) > 0 then
      src := replace(src,
        'if found and coalesce(v_unit.is_stocked, (1=0)) then',
        'if found and (coalesce(v_unit.is_stocked, (1=0)) or public.unit_pack_parent_sku(v_store, p_sku) is not null) then');
    else
      raise exception 'finalize_sale stocked check missing';
    end if;
    execute src;
  end if;
end $$;

create or replace function public.restock_sold_qty(p_store uuid, p_sku text, p_qty integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_parent text;
  v_pack_of integer;
  v_add integer;
begin
  if p_qty is null or p_qty < 1 then
    raise exception 'invalid_qty' using errcode = '22023';
  end if;
  v_parent := public.unit_pack_parent_sku(p_store, p_sku);
  v_pack_of := public.unit_pack_of(p_store, p_sku);
  if v_parent is not null and v_pack_of is not null then
    v_add := v_pack_of * p_qty;
    update public.units
       set qty_on_hand = qty_on_hand + v_add,
           is_stocked = case when qty_on_hand + v_add > 1 then true else is_stocked end,
           state = 'available',
           updated_at = now()
     where store_id = p_store and sku = v_parent;
  else
    update public.units
       set qty_on_hand = qty_on_hand + p_qty,
           is_stocked = case when qty_on_hand + p_qty > 1 then true else is_stocked end,
           state = 'available',
           updated_at = now()
     where store_id = p_store and sku = p_sku;
  end if;
end;
$$;

revoke all on function public.restock_sold_qty(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.restock_sold_qty(uuid, text, integer) to service_role;

create or replace function public.portal_return_partial(p_return_id uuid, p_qty integer, p_defective boolean default false)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  st uuid := public.portal_store_id();
  r public.returns; s public.sales; u public.units; already int; new_sku text; result jsonb;
begin
  if st is null or not public.portal_is_admin() then raise exception 'portal_access_denied' using errcode='42501'; end if;
  if p_qty is null or p_qty < 1 then raise exception 'invalid_qty' using errcode='22023'; end if;
  select * into r from public.returns where id = p_return_id and store_id = st for update;
  if not found or r.sale_id is null then raise exception 'return_sale_required' using errcode='P0001'; end if;
  select * into s from public.sales where id = r.sale_id and store_id = st for update;
  if not found or s.voided_at is not null then raise exception 'sale_not_open' using errcode='P0001'; end if;
  if r.status in ('dispositioned', 'closed', 'canceled', 'refunded_no_return') then
    return jsonb_build_object('sku', s.sku, 'qty', coalesce(r.return_qty, 0), 'already', true,
      'on_hand', (select qty_on_hand from public.units where store_id = st and sku = s.sku));
  end if;
  select coalesce(sum(x.return_qty), 0)::int into already from public.returns x
   where x.store_id = st and x.sale_id = s.id and x.id <> r.id;
  already := already + coalesce(r.return_qty, 0);
  if already + p_qty > greatest(coalesce(s.qty, 1), 1) then raise exception 'return_qty_exceeds_sale' using errcode='22023'; end if;
  select * into u from public.units where store_id = st and sku = s.sku for update;
  if not found then raise exception 'sku_not_found' using errcode='P0002'; end if;
  if coalesce(p_defective, false)
     and coalesce(u.is_stocked, false)
     and coalesce(u.qty_on_hand, 0) > coalesce(r.requested_qty, p_qty) then
    perform set_config('floor.stock_movement_type','received', true);
    perform set_config('floor.receive_not_for_sale','true', true);
    result := public.portal_receive_unit(1, u.brand, u.model, u.title, u.listing_body, 'Defective', u.test_status, u.ask_cents,
      u.acquisition_cost_cents, 'Partial return defective from SKU '||s.sku, u.upc,
      case when u.shippable then 'ship' else 'pickup' end,
      u.package_length_in, u.package_width_in, u.package_height_in, u.package_weight_lb, u.category);
    new_sku := result#>>'{skus,0}';
    update public.units set state='available', show_on_website=false, is_stocked=false,
      listing_specs=coalesce(listing_specs,'{}'::jsonb)||jsonb_build_object('do_not_list', true), updated_at=now()
     where store_id=st and sku=new_sku;
    perform set_config('floor.stock_movement_type','', true);
    perform set_config('floor.receive_not_for_sale','', true);
  elsif not coalesce(p_defective, false) and not coalesce(u.is_stocked, false) and greatest(coalesce(s.qty, 1), 1) = 1 then
    update public.units set state='available', qty_on_hand=1, updated_at=now() where store_id=st and sku=s.sku;
    perform public.enqueue_channel_qty(st, s.sku, public.channel_available_qty(st, s.sku));
  elsif not coalesce(p_defective, false) then
    perform set_config('floor.stock_movement_type','returned', true);
    perform set_config('floor.stock_movement_reason','Partial return '||p_qty||' of sale '||s.id, true);
    perform public.restock_sold_qty(st, s.sku, p_qty);
    perform set_config('floor.stock_movement_type','', true);
    perform set_config('floor.stock_movement_reason','', true);
  end if;
  update public.returns set return_qty = coalesce(return_qty, 0) + p_qty,
    status = 'dispositioned', disposition = case when coalesce(p_defective, false) then 'write_off' else 'relist' end,
    updated_at = now()
   where id = r.id;
  if r.refund_cents > 0 and r.ledger_posted_at is null then
    perform public.return_post_ledger(r.id);
  end if;
  insert into public.events(store_id, sku, kind, actor, actor_id, note)
  values(st, s.sku, 'sale_void', public.disposition_actor_name(auth.uid()), auth.uid(),
    'Partial return '||p_qty||case when coalesce(p_defective, false) then ' defective' else ' restocked' end);
  return jsonb_build_object('sku', s.sku, 'qty', p_qty, 'defective_sku', new_sku,
    'on_hand', (select qty_on_hand from public.units where store_id=st and sku=s.sku));
end $$;

revoke all on function public.portal_return_partial(uuid, integer, boolean) from public, anon;
grant execute on function public.portal_return_partial(uuid, integer, boolean) to authenticated;

do $$
declare src text;
begin
  select pg_get_functiondef('public.portal_web_orders(integer)'::regprocedure) into src;
  if src is null then
    raise exception 'portal_web_orders missing';
  end if;
  if position('pack_parent_sku' in src) = 0 then
    if position('o.sku, greatest(coalesce(o.line_qty, 1), 1) as line_qty,' in src) = 0 then
      raise exception 'portal_web_orders sku select missing';
    end if;
    src := replace(
      src,
      'o.sku, greatest(coalesce(o.line_qty, 1), 1) as line_qty,',
      'o.sku, greatest(coalesce(o.line_qty, 1), 1) as line_qty, public.unit_pack_parent_sku(o.store_id, o.sku) as pack_parent_sku, public.unit_pack_of(o.store_id, o.sku) as pack_of,'
    );
    execute src;
  end if;
end $$;

-- The Dec 30 Depop pack sale took 1 off pack SKU 90068 and left parent 89054
-- holding those 3 singles. Apply that pull once, then let pack counts follow.
do $$
declare
  v_store uuid;
  v_parent_qty integer;
  v_pack_qty integer;
begin
  if not exists (
    select 1 from public.sales
     where id = 650 and sku = '90068' and qty = 1 and voided_at is null
  ) then
    return;
  end if;
  select store_id, qty_on_hand into v_store, v_pack_qty
    from public.units where sku = '90068';
  if v_store is null then
    return;
  end if;
  select qty_on_hand into v_parent_qty
    from public.units where store_id = v_store and sku = '89054';
  if v_parent_qty is null then
    return;
  end if;
  -- Pack count is still one below what the untouched parent would support.
  if v_pack_qty < (v_parent_qty / 3) and v_parent_qty >= 3 then
    perform set_config('floor.stock_movement_type', 'sold', false);
    perform set_config('floor.stock_movement_reason', 'Pack sale 650 pull 3 of 89054', false);
    update public.units
       set qty_on_hand = qty_on_hand - 3,
           state = case when qty_on_hand - 3 <= 0 then 'sold' else state end,
           updated_at = now()
     where store_id = v_store and sku = '89054' and qty_on_hand >= 3;
    perform set_config('floor.stock_movement_type', '', false);
    perform set_config('floor.stock_movement_reason', '', false);
  end if;
end $$;

-- Align every pack row to its parent after the sale correction.
do $$
declare r record;
begin
  for r in
    select distinct u.store_id, public.unit_pack_parent_sku(u.store_id, u.sku) as parent_sku
      from public.units u
     where public.unit_pack_parent_sku(u.store_id, u.sku) is not null
  loop
    perform public.sync_pack_family_qty(r.store_id, r.parent_sku);
  end loop;
end $$;

-- Visible pack pick for Paul. Does not take stock. Title says do not ship.
do $$
declare
  v_store uuid;
  v_sale bigint;
  v_order uuid;
begin
  select store_id into v_store from public.units where sku = '90023' limit 1;
  if v_store is null then
    raise notice 'test_pack_pick: pack SKU 90023 missing, skip';
    return;
  end if;
  if exists (
    select 1 from public.web_orders where store_id = v_store and order_no = 'TEST-PACK-PICK'
  ) then
    raise notice 'test_pack_pick: order already present';
    return;
  end if;

  insert into public.sales (
    store_id, sku, price_cents, tax_cents, channel, payment_method, sold_at,
    receipt_no, qty
  ) values (
    v_store, '90023', 1999, 0, 'website', 'card', now(), 'TEST-PACK-1', 1
  )
  returning id into v_sale;

  insert into public.web_orders (
    store_id, sku, sale_id, status, channel, fulfillment, order_no, paid_at,
    buyer_name, ship_line1, ship_city, ship_region, ship_postal,
    item_cents, shipping_cents, tax_cents, total_cents,
    match_status, marketplace_title, line_qty,
    weight_verified_at, weight_verified_lb, weight_verified_by_name
  ) values (
    v_store, '90023', v_sale, 'paid', 'website', 'ship', 'TEST-PACK-PICK', now(),
    'Test Buyer', '123 Test St', 'Los Angeles', 'CA', '90001',
    1999, 0, 0, 1999,
    'matched', 'TEST pack pick — do not ship. Pull 3 of SKU 89032.', 1,
    now(), 1, 'TEST'
  )
  returning id into v_order;

  insert into public.events (store_id, sku, kind, field, new_value, actor, note)
  values (
    v_store, '90023', 'edit', 'test_pack_pick_order',
    jsonb_build_object('order_id', v_order, 'order_no', 'TEST-PACK-PICK', 'parent_sku', '89032', 'pull', 3)::text,
    'migration',
    'Test pack order. Do not ship. Pull 3 of SKU 89032.'
  );
end $$;

commit;
