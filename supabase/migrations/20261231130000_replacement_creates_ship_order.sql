-- Every recorded replacement opens a paid ship web_order (Needs weight),
-- copying the original buyer's address when we have one. Undo cancels it.
-- payment_id = replacement:<disposition_id> so the order is tied to the
-- disposition and customer confirmation emails are skipped.

begin;

create or replace function public.queue_web_order_emails()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_title text;
begin
  -- Replacement ship orders are warehouse work, not a new customer purchase.
  if coalesce(new.payment_id, '') like 'replacement:%' then
    return new;
  end if;
  select string_agg(t, ' · ' order by t) into v_title from (
    select coalesce(nullif(btrim(i.title),''), i.sku) as t
      from public.web_order_items i where i.order_id = new.id
  ) x;
  if v_title is null then
    select coalesce(nullif(title,''),concat_ws(' ',brand,model),new.sku) into v_title
      from public.units where store_id=new.store_id and sku=new.sku;
  end if;
  if new.status='paid' and (tg_op='INSERT' or old.status is distinct from 'paid') then
    insert into public.web_order_emails(order_id,kind,payload)
      select new.id,k,to_jsonb(new)-'payment_source_id' || jsonb_build_object('title',v_title)
      from unnest(array['owner','confirmation']) k on conflict do nothing;
  end if;
  if new.shipped_at is not null and (tg_op='INSERT' or old.shipped_at is null) then
    insert into public.web_order_emails(order_id,kind,payload)
      values(new.id,'tracking',to_jsonb(new)-'payment_source_id' || jsonb_build_object('title',v_title)) on conflict do nothing;
  end if;
  return new;
end $$;

create or replace function public.portal_record_replacement(
  p_sku text, p_sale_id bigint, p_bad_unit_returned boolean, p_extra_cost_cents int default 0, p_note text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := public.portal_store_id();
  u public.units; s public.sales; v_id uuid := gen_random_uuid(); v_actor text; v_extra int := coalesce(p_extra_cost_cents, 0);
  v_bad text; v_sync jsonb; v_cost int;
  v_orig public.web_orders;
  v_order public.web_orders;
  v_ref text;
  v_order_no text;
  v_channel text;
  v_title text;
  v_buyer text;
  v_prior_depop text;
  v_prior_mercari text;
  v_weight numeric;
begin
  if v_store is null or not public.portal_is_admin() then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if v_extra < 0 then raise exception 'extra_cost_invalid'; end if;
  select * into u from public.units where store_id = v_store and sku = p_sku for update;
  if not found then raise exception 'unit_not_found'; end if;
  if u.state <> 'available' then raise exception 'unit_not_available'; end if;
  select * into s from public.sales where id = p_sale_id and store_id = v_store;
  if not found or s.voided_at is not null then raise exception 'sale_not_found'; end if;
  if s.sku = p_sku then raise exception 'replacement_is_original_unit'; end if;
  v_actor := public.disposition_actor_name(auth.uid());
  insert into public.unit_dispositions (id, store_id, kind, sku, prior_state, original_sale_id, original_sku, extra_cost_cents,
    bad_unit_status, note, recorded_by, recorded_by_name)
  values (v_id, v_store, 'replacement', p_sku, u.state, s.id, s.sku, v_extra,
    case when p_bad_unit_returned then 'returned' else 'pending' end, nullif(btrim(coalesce(p_note, '')), ''), auth.uid(), v_actor);
  perform public.disposition_leave_stock(v_store, p_sku, 'replaced');
  if p_bad_unit_returned then v_bad := public.disposition_make_bad_unit(v_id); end if;
  v_cost := public.disposition_unit_cost(v_store, p_sku);

  -- Prefer the original sale's web_order for ship-to + channel.
  select w.* into v_orig
  from public.web_orders w
  where w.store_id = v_store and w.sale_id = s.id
  order by w.created_at
  limit 1;
  if not found then
    v_ref := coalesce(
      (select c.order_id from public.channel_orders c where c.sale_id = s.id order by c.created_at desc limit 1),
      nullif(split_part(coalesce(s.payment_id, ''), ':', 3), '')
    );
    if v_ref is not null then
      select w.* into v_orig
      from public.web_orders w
      where w.store_id = v_store and w.order_no = v_ref
      order by w.created_at
      limit 1;
    end if;
  end if;

  v_ref := coalesce(nullif(btrim(v_orig.order_no), ''), nullif(btrim(s.receipt_no), ''), s.id::text);
  v_order_no := 'REPL-' || v_ref;
  if exists (select 1 from public.web_orders w where w.order_no = v_order_no) then
    v_order_no := 'REPL-' || v_ref || '-' || substr(replace(v_id::text, '-', ''), 1, 6);
  end if;

  v_channel := lower(coalesce(nullif(btrim(v_orig.channel), ''), nullif(btrim(s.channel), ''), 'website'));
  if v_channel in ('web', 'floor', '') then v_channel := 'website'; end if;
  v_title := coalesce(
    nullif(btrim(u.title), ''),
    nullif(btrim(concat_ws(' ', u.brand, u.model)), ''),
    'SKU ' || p_sku
  ) || ' — replacement for ' || v_ref;
  v_buyer := coalesce(
    nullif(btrim(v_orig.buyer_name), ''),
    nullif(btrim(s.customer_name), ''),
    'Customer'
  );
  v_weight := coalesce(
    nullif(u.package_weight_lb, 0),
    nullif(u.product_weight_lb, 0)
  );

  v_prior_depop := current_setting('floor.depop_manual', (1=1));  -- pragma: allowlist secret
  v_prior_mercari := current_setting('floor.mercari_manual', (1=1));  -- pragma: allowlist secret
  perform set_config('floor.depop_manual', 'on', (1=1));  -- pragma: allowlist secret
  perform set_config('floor.mercari_manual', 'on', (1=1));  -- pragma: allowlist secret

  begin
    insert into public.web_orders (
      store_id, sku, status, fulfillment, channel, order_no, paid_at, payment_id, payment_env,
      buyer_name, buyer_email, buyer_phone,
      ship_line1, ship_line2, ship_city, ship_region, ship_postal, ship_country,
      item_cents, shipping_cents, tax_cents, shipping_tax_cents, total_cents, marketplace_fee_cents,
      match_status, marketplace_title, line_qty, ebay_seller_username, weight_on_file_lb,
      sale_id
    ) values (
      v_store, p_sku, 'paid', 'ship', v_channel, v_order_no, now(), 'replacement:' || v_id::text, 'live',
      v_buyer, v_orig.buyer_email, v_orig.buyer_phone,
      v_orig.ship_line1, v_orig.ship_line2, v_orig.ship_city, v_orig.ship_region, v_orig.ship_postal,
      coalesce(nullif(btrim(v_orig.ship_country), ''), 'US'),
      0, 0, 0, 0, 0, 0,
      'matched', v_title, 1, v_orig.ebay_seller_username, v_weight,
      null
    )
    returning * into v_order;
  exception when others then
    perform set_config('floor.depop_manual', coalesce(v_prior_depop, ''), (1=1));  -- pragma: allowlist secret
    perform set_config('floor.mercari_manual', coalesce(v_prior_mercari, ''), (1=1));  -- pragma: allowlist secret
    raise;
  end;
  perform set_config('floor.depop_manual', coalesce(v_prior_depop, ''), (1=1));  -- pragma: allowlist secret
  perform set_config('floor.mercari_manual', coalesce(v_prior_mercari, ''), (1=1));  -- pragma: allowlist secret

  insert into public.events (store_id, sku, kind, actor, actor_id, note) values
    (v_store, p_sku, 'replacement_sent', v_actor, auth.uid(),
      format('Sent as a replacement for sale %s (SKU %s). Cost %s. Ship order %s', s.receipt_no, s.sku,
        coalesce('$' || to_char((v_cost + v_extra) / 100.0, 'FM999990.00'), 'missing'), v_order_no)),
    (v_store, s.sku, 'replacement_sent', v_actor, auth.uid(),
      format('Replacement SKU %s sent for this sale. Ship order %s', p_sku, v_order_no));
  v_sync := public.payout_sync_replacements(s.id, v_id);
  return jsonb_build_object(
    'id', v_id,
    'bad_unit_sku', v_bad,
    'cost_cents', v_cost,
    'extra_cost_cents', v_extra,
    'cost_missing', v_cost is null,
    'commissions', v_sync,
    'order_id', v_order.id,
    'order_no', v_order.order_no
  );
end $$;

create or replace function public.portal_undo_disposition(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := public.portal_store_id();
  d public.unit_dispositions; v_actor text; v_sync jsonb := '[]'::jsonb; v_bad_left boolean := (1=0);  -- pragma: allowlist secret
  v_order_no text;
begin
  if v_store is null or not public.portal_is_admin() then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  select * into d from public.unit_dispositions where id = p_id and store_id = v_store for update;
  if not found then raise exception 'record_not_found'; end if;
  if d.undone_at is not null then raise exception 'already_undone'; end if;
  v_actor := public.disposition_actor_name(auth.uid());
  update public.unit_dispositions set undone_at = now(), undone_by = auth.uid(), undone_by_name = v_actor where id = d.id;
  update public.units set state = d.prior_state, updated_at = now() where store_id = v_store and sku = d.sku and state in ('replaced', 'given_away');
  if d.kind = 'replacement' then
    v_sync := public.payout_sync_replacements(d.original_sale_id, d.id);
    if d.bad_unit_sku is not null then
      update public.units set state = 'voided', updated_at = now()
        where store_id = v_store and sku = d.bad_unit_sku and state = 'available';
      if found then
        update public.sku_ledger set fate = 'voided' where store_id = v_store and sku = d.bad_unit_sku;
      else
        v_bad_left := (1=1);  -- pragma: allowlist secret
      end if;
    end if;
    -- Cancel the linked replacement ship order if it has not already left the building.
    update public.web_orders
      set status = 'canceled',
          cancel_source = 'admin',
          cancel_reason = 'Replacement undone',
          canceled_at = coalesce(canceled_at, now()),
          updated_at = now()
      where store_id = v_store
        and payment_id = 'replacement:' || d.id::text
        and status = 'paid'
        and shipped_at is null
        and delivered_at is null
    returning order_no into v_order_no;
    insert into public.events (store_id, sku, kind, actor, actor_id, note) values
      (v_store, d.sku, 'replacement_undone', v_actor, auth.uid(),
        'Replacement undone; back in stock' || case when v_order_no is not null then '. Canceled ' || v_order_no else '' end),
      (v_store, d.original_sku, 'replacement_undone', v_actor, auth.uid(), format('Replacement SKU %s undone', d.sku));
  else
    perform public.giveaway_sync_expense(d.id);
    insert into public.events (store_id, sku, kind, actor, actor_id, note)
    values (v_store, d.sku, 'giveaway_undone', v_actor, auth.uid(), 'Giveaway undone; back in stock');
  end if;
  return jsonb_build_object('id', d.id, 'commissions', v_sync, 'bad_unit_left_in_defective', v_bad_left,
    'canceled_order_no', v_order_no);
end $$;

revoke all on function public.portal_record_replacement(text, bigint, boolean, int, text) from public, anon;
grant execute on function public.portal_record_replacement(text, bigint, boolean, int, text) to authenticated, service_role;
revoke all on function public.portal_undo_disposition(uuid) from public, anon;
grant execute on function public.portal_undo_disposition(uuid) to authenticated, service_role;

commit;
