-- Forward-only payout policy:
-- 1) Marketplace/card fees reduce commission profit for everyone on NEW freezes
--    (past tickets keep absorb_fees on).
-- 2) eBay commissions wait for a real shipping label only on sales sold after
--    the gate timestamp (past unlabeled eBay stays payable).
-- 3) Recording/buying a label always refreezes that sale's payout (Nest + current).

begin;

-- Per-ticket absorb flag so flipping the store setting cannot rewrite past commissions.
alter table public.sale_payout_tickets
  add column if not exists absorb_fees boolean not null default (1=1);

-- Existing tickets keep store-absorbs-fees. New freezes read the store setting below.
update public.sale_payout_tickets set absorb_fees = (1=1) where absorb_fees is distinct from (1=1);

-- fees_cents lives on live via recovered 20261031010000; historical replay skips that
-- version, so ensure the column exists before calc/snapshot write it.
alter table public.sale_payout_lines
  add column if not exists fees_cents integer not null default 0;

-- New sales: fees come off commission profit for Paul / Jacob / Brooke / everyone.
insert into public.store_settings (store_id, key, value)
select s.id, 'commission_store_absorbs_fees', to_jsonb((1=0)) from public.stores s
on conflict (store_id, key) do update set value = excluded.value;

-- eBay label hold applies only to sales at/after this instant (not Nest / other past).
insert into public.store_settings (store_id, key, value)
select s.id, 'ebay_payout_label_gate_at', to_jsonb(now()::text) from public.stores s
on conflict (store_id, key) do nothing;

create or replace function public.ebay_payout_label_gate_at(p_store uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text;
  v_at timestamptz;
begin
  v_raw := nullif(public.store_setting(p_store, 'ebay_payout_label_gate_at', 'null'::jsonb) #>> '{}', '');
  if v_raw is null then
    return null;
  end if;
  begin
    v_at := v_raw::timestamptz;
  exception when others then
    return null;
  end;
  return v_at;
end;
$$;

revoke all on function public.ebay_payout_label_gate_at(uuid) from public, anon;
grant execute on function public.ebay_payout_label_gate_at(uuid) to authenticated, service_role;

-- Ready when this sale may pay commission re: shipping label.
-- Non-eBay: always ready. Pre-gate eBay: grandfathered. eBay ship: needs a real label.
create or replace function public.ebay_shipping_label_ready(p_sale_id bigint)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_store uuid;
  v_channel text;
  v_sold_at timestamptz;
  v_gate timestamptz;
  v_source text;
  v_ship int;
  v_fulfillment text;
  v_has_order boolean := (1=0);
begin
  select s.store_id, lower(coalesce(s.channel, '')), s.sold_at,
         lower(split_part(coalesce(l.ship_cost_source, 'none'), '|', 1)),
         coalesce(l.ship_cost_cents, 0)
    into v_store, v_channel, v_sold_at, v_source, v_ship
    from public.sales s
    left join public.sale_ledger l on l.id = s.id
   where s.id = p_sale_id;
  if not found then
    return (1=1);
  end if;
  if v_channel is distinct from 'ebay' then
    return (1=1);
  end if;
  -- Gate unset (new/test stores): do not hold. Existing Floor store is stamped at migrate.
  v_gate := public.ebay_payout_label_gate_at(v_store);
  if v_gate is null then
    return (1=1);
  end if;
  if v_sold_at is not null and v_sold_at < v_gate then
    return (1=1);
  end if;
  select lower(coalesce(w.fulfillment, 'ship')) into v_fulfillment
    from public.web_orders w
   where w.sale_id = p_sale_id
   order by w.id desc
   limit 1;
  v_has_order := found;
  -- Pickup / local fulfillment never waits on a shipping label.
  if v_has_order and v_fulfillment is distinct from 'ship' then
    return (1=1);
  end if;
  if v_ship > 0 and v_source in ('ebay', 'marketplace', 'shippo', 'manual') then
    return (1=1);
  end if;
  -- Post-gate eBay with no purchased label stays held (channel-only or ship web_order).
  return (1=0);
end;
$$;

revoke all on function public.ebay_shipping_label_ready(bigint) from public, anon;
grant execute on function public.ebay_shipping_label_ready(bigint) to authenticated, service_role;

-- Snapshot must persist marketplace/card fees so absorb math can add them back.
create or replace function public.payout_snapshot_sale(p_sale_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare l record; v_ticket text; v_old text;
begin
  select s.id, s.store_id, s.sku, s.channel, s.price_cents, s.ticket_id, s.voided_at,
    led.cost_cents, led.cost_source,
    s.price_cents + coalesce(led.tax_collected_cents, 0) + coalesce(led.shipping_cents, 0) - coalesce(led.channel_fee_cents, 0)
      - coalesce(led.ship_cost_cents, 0) - coalesce(led.processing_fee_cents, 0)
      - coalesce(led.tax_collected_cents, 0) - led.cost_cents as commission_base_cents,
    coalesce(led.channel_fee_cents, 0) + coalesce(led.processing_fee_cents, 0) as fees_cents
    into l
  from public.sales s join public.sale_ledger led on led.id = s.id where s.id = p_sale_id;
  if not found then return; end if;
  v_ticket := coalesce(l.ticket_id::text, 'sale:' || l.id::text);
  select ticket_key into v_old from public.sale_payout_lines where sale_id = l.id;
  if v_old is not null and v_old = v_ticket then return; end if; -- already frozen
  perform public.payout_freeze_ticket_config(l.store_id, v_ticket, l.channel, 'sale');
  if v_old is not null then
    update public.sale_payout_lines set ticket_key = v_ticket where sale_id = l.id;
    update public.sale_commissions set ticket_key = v_ticket where sale_id = l.id;
    perform public.payout_calc_ticket(l.store_id, v_old);
    delete from public.sale_payout_tickets t where t.store_id = l.store_id and t.ticket_key = v_old
      and not exists(select 1 from public.sale_payout_lines x where x.store_id = t.store_id and x.ticket_key = t.ticket_key);
  else
    if l.voided_at is not null then return; end if;
    insert into public.sale_payout_cost_flags
      (sale_id, store_id, ticket_key, sku, qty, unit_cost_cents, cost_source)
    select led.id, led.store_id, coalesce(led.ticket_id::text, 'sale:' || led.id::text), led.sku,
      greatest(coalesce(led.qty, 1), 1), led.cost_unit_cents, led.cost_source
    from public.sale_ledger led where led.id = l.id and led.cost_unit_cents in (900, 25000, 30000)
    on conflict (sale_id) do nothing;
    insert into public.sale_payout_lines
      (sale_id, store_id, ticket_key, sku, price_cents, commission_base_cents, cost_cents, cost_source, fees_cents)
    values (l.id, l.store_id, v_ticket, l.sku, coalesce(l.price_cents, 0), l.commission_base_cents, l.cost_cents, l.cost_source, l.fees_cents);
  end if;
  update public.sale_payout_tickets t
     set sku_rates = t.sku_rates || coalesce((select jsonb_object_agg(r.sku, r.rates) from (
       select x.sku, jsonb_object_agg(x.employee_id, x.rate) rates from public.store_payout_sku_rates x
       where x.store_id = l.store_id and x.sku = l.sku group by x.sku) r), '{}'::jsonb)
   where t.store_id = l.store_id and t.ticket_key = v_ticket and not (t.sku_rates ? l.sku);
  perform public.payout_calc_ticket(l.store_id, v_ticket);
end $$;

create or replace function public.payout_fill_pending_cost_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare r record;
begin
  for r in
    update public.sale_payout_lines pl set cost_cents = led.cost_cents, cost_source = led.cost_source,
      commission_base_cents = s.price_cents + coalesce(led.tax_collected_cents, 0) + coalesce(led.shipping_cents, 0) - coalesce(led.channel_fee_cents, 0)
        - coalesce(led.ship_cost_cents, 0) - coalesce(led.processing_fee_cents, 0)
        - coalesce(led.tax_collected_cents, 0) - led.cost_cents,
      fees_cents = coalesce(led.channel_fee_cents, 0) + coalesce(led.processing_fee_cents, 0),
      frozen_at = now()
    from public.sale_ledger led
    join public.sales s on s.id = led.id
    where pl.store_id = new.store_id and pl.sku = new.sku
      and (pl.cost_cents is null or pl.cost_source = 'default')
      and led.id = pl.sale_id and led.cost_cents is not null
      and (pl.cost_cents is null or led.cost_source in ('unit', 'collectible'))
    returning pl.store_id, pl.ticket_key
  loop
    perform public.payout_calc_ticket(r.store_id, r.ticket_key);
  end loop;
  insert into public.sale_payout_cost_flags
    (sale_id, store_id, ticket_key, sku, qty, unit_cost_cents, cost_source)
  select led.id, led.store_id, coalesce(led.ticket_id::text, 'sale:' || led.id::text), led.sku,
    greatest(coalesce(led.qty, 1), 1), led.cost_unit_cents, led.cost_source
  from public.sale_ledger led
  where led.store_id = new.store_id and led.sku = new.sku and led.voided_at is null
    and led.cost_unit_cents in (900, 25000, 30000)
  on conflict (sale_id) do nothing;
  return null;
exception when others then
  insert into public.payout_snapshot_errors (store_id, error) values (new.store_id, 'fill cost ' || new.sku || ': ' || sqlerrm);
  return null;
end $$;

-- Stamp absorb_fees (and online rates) at first freeze.
create or replace function public.payout_freeze_ticket_config(p_store uuid, p_ticket text, p_channel text, p_source text)
returns void language plpgsql security definer set search_path = public as $$
declare v_emp_text text;
begin
  v_emp_text := nullif(public.store_setting(p_store, 'online_payout_employee_id', 'null'::jsonb) #>> '{}', '');
  insert into public.sale_payout_tickets (
    store_id, ticket_key, channel, online, online_pct, online_jacob_pct, online_brooke_pct,
    online_employee_id, rules, slots, sku_rates, source, absorb_fees
  )
  values (
    p_store, p_ticket, lower(coalesce(p_channel, '')),
    exists(
      select 1 from jsonb_array_elements_text(public.store_setting(p_store, 'online_channels', '["website"]'::jsonb)) c
      where lower(c) = lower(coalesce(p_channel, ''))
    ),
    coalesce((public.store_setting(p_store, 'online_payout_pct', '30'::jsonb) #>> '{}')::numeric, 0),
    coalesce((public.store_setting(p_store, 'online_jacob_pct', '10'::jsonb) #>> '{}')::numeric, 0),
    coalesce((public.store_setting(p_store, 'online_brooke_pct', '10'::jsonb) #>> '{}')::numeric, 0),
    case when v_emp_text ~* '^[0-9a-f-]{36}$' then v_emp_text::uuid end,
    coalesce((
      select jsonb_agg(jsonb_build_object('employee_id', r.employee_id, 'method', r.method, 'rate', r.rate)
        order by r.employee_id)
        from public.portal_payout_rules r where r.store_id = p_store
    ), '[]'::jsonb),
    coalesce((
      select jsonb_object_agg(p.slot, p.employee_id)
        from public.store_payout_people p where p.store_id = p_store
    ), '{}'::jsonb),
    '{}'::jsonb, p_source,
    coalesce((public.store_setting(p_store, 'commission_store_absorbs_fees', to_jsonb((1=0))) #>> '{}')::boolean, (1=0))
  )
  on conflict (store_id, ticket_key) do nothing;
end $$;

-- Hold commission amounts null for post-gate eBay tickets that still need a purchased label.
-- Absorb fees from the ticket (frozen), not the live store setting.
create or replace function public.payout_calc_ticket(p_store uuid, p_ticket text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.sale_payout_tickets;
  v_ov public.portal_commission_overrides;
  v_has_ov boolean;
  v_sub bigint; v_cost_null boolean; v_label_hold boolean; v_base bigint;
  v_emp uuid; v_method text; v_rate numeric; v_amt int; v_touched boolean;
  v_emps uuid[];
  v_absorb boolean;
begin
  select * into t from public.sale_payout_tickets where store_id = p_store and ticket_key = p_ticket;
  if not found then return; end if;
  v_absorb := coalesce(t.absorb_fees,
    coalesce((public.store_setting(p_store, 'commission_store_absorbs_fees', to_jsonb((1=0))) #>> '{}')::boolean, (1=0)));
  delete from public.sale_commissions where store_id = p_store and ticket_key = p_ticket;
  select sum(l.price_cents),
    sum(public.payout_line_net_base(
      l.sale_id,
      l.commission_base_cents,
      case when v_absorb then coalesce(l.fees_cents, 0) else 0 end)),
    bool_or(l.cost_cents is null),
    bool_or(not public.ebay_shipping_label_ready(l.sale_id))
    into v_sub, v_base, v_cost_null, v_label_hold
  from public.sale_payout_lines l where l.store_id = p_store and l.ticket_key = p_ticket;
  if v_sub is null then return; end if;
  if v_cost_null or coalesce(v_label_hold, (1=0)) then v_base := null; end if;
  select * into v_ov from public.portal_commission_overrides where store_id = p_store and ticket_key = p_ticket;
  v_has_ov := found;

  select array_agg(distinct e) into v_emps from (
    select (r->>'employee_id')::uuid e from jsonb_array_elements(t.rules) r
    union select t.online_employee_id
    union select nullif(t.slots->>'jacob', '')::uuid
    union select nullif(t.slots->>'brooke', '')::uuid
  ) x where e is not null;

  foreach v_emp in array coalesce(v_emps, '{}') loop
    select r->>'method', (r->>'rate')::numeric into v_method, v_rate
      from jsonb_array_elements(t.rules) r where (r->>'employee_id')::uuid = v_emp limit 1;
    if v_method is null then v_method := 'percent_sale'; v_rate := 0; end if;
    v_touched := (1=0);
    if v_cost_null or coalesce(v_label_hold, (1=0)) then
      v_amt := null;
    elsif v_has_ov then
      v_rate := case when v_emp = (t.slots->>'paul')::uuid then v_ov.paul_pct
                     when v_emp = (t.slots->>'jacob')::uuid then v_ov.jacob_pct else 0 end;
      v_amt := case when v_base is null then null
                    else public.payout_js_round(greatest(0, v_base)::float8 * v_rate::float8 / 100) end;
    elsif t.online then
      v_amt := case
        when v_base is null then null
        when v_emp is not distinct from t.online_employee_id
          then public.payout_js_round(greatest(0, v_base)::float8 * t.online_pct::float8 / 100)
        when v_emp is not distinct from nullif(t.slots->>'jacob', '')::uuid
          then public.payout_js_round(greatest(0, v_base)::float8 * coalesce(t.online_jacob_pct, 0)::float8 / 100)
        when v_emp is not distinct from nullif(t.slots->>'brooke', '')::uuid
          then public.payout_js_round(greatest(0, v_base)::float8 * coalesce(t.online_brooke_pct, 0)::float8 / 100)
        else 0 end;
    elsif v_method = 'flat_ticket' then
      v_amt := public.payout_js_round(v_rate::float8 * 100);
    elsif v_method = 'percent_profit' then
      select exists(select 1 from public.sale_payout_lines l where l.store_id = p_store and l.ticket_key = p_ticket
        and t.sku_rates->l.sku ? v_emp::text) into v_touched;
      if v_touched then
        if v_base is null then v_amt := null;
        else
          insert into public.sale_commissions (sale_id, store_id, ticket_key, employee_id, amount_cents)
          select l.sale_id, p_store, p_ticket, v_emp,
            public.payout_js_round(public.payout_line_net_base(
              l.sale_id,
              l.commission_base_cents,
              case when v_absorb then coalesce(l.fees_cents, 0) else 0 end)::float8
              * coalesce((t.sku_rates->l.sku->>v_emp::text)::numeric, v_rate)::float8 / 100)
          from public.sale_payout_lines l where l.store_id = p_store and l.ticket_key = p_ticket;
          continue;
        end if;
      else
        v_amt := case when v_base is null then null
                      else public.payout_js_round(greatest(0, v_base)::float8 * v_rate::float8 / 100) end;
      end if;
    else
      v_amt := public.payout_js_round(v_sub::float8 * v_rate::float8 / 100);
    end if;

    insert into public.sale_commissions (sale_id, store_id, ticket_key, employee_id, amount_cents)
    select w.sale_id, p_store, p_ticket, v_emp,
      case when v_amt is null then null
           when w.total = 0 then case when w.rn = 1 then v_amt else 0 end
           else (round(v_amt::numeric * w.cum / w.total) - round(v_amt::numeric * (w.cum - w.weight) / w.total))::int end
    from (
      select l.sale_id, x.weight,
        sum(x.weight) over (order by l.sale_id) cum,
        sum(x.weight) over () total,
        row_number() over (order by l.sale_id) rn
      from public.sale_payout_lines l
      cross join lateral (select case
        when v_has_ov or t.online or v_method = 'percent_profit' then coalesce(public.payout_line_net_base(
          l.sale_id,
          l.commission_base_cents,
          case when v_absorb then coalesce(l.fees_cents, 0) else 0 end), 0)
        when v_method = 'flat_ticket' then 1
        else greatest(0, l.price_cents) end::numeric weight) x
      where l.store_id = p_store and l.ticket_key = p_ticket
    ) w;
  end loop;
  update public.sale_payout_tickets set computed_at = now() where store_id = p_store and ticket_key = p_ticket;
end $$;

-- Preserve frozen online rates + absorb_fees across label/fee refreezes.
create or replace function public.payout_refreeze_ticket(p_store uuid, p_ticket text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  v_online boolean;
  v_pct numeric;
  v_jacob numeric;
  v_brooke numeric;
  v_emp uuid;
  v_absorb boolean;
  v_had boolean := (1=0);
begin
  if p_store is null or nullif(btrim(coalesce(p_ticket, '')), '') is null then
    return;
  end if;
  select t.online, t.online_pct, t.online_jacob_pct, t.online_brooke_pct, t.online_employee_id, t.absorb_fees
    into v_online, v_pct, v_jacob, v_brooke, v_emp, v_absorb
  from public.sale_payout_tickets t
  where t.store_id = p_store and t.ticket_key = p_ticket;
  v_had := found;

  delete from public.sale_payout_tickets where store_id = p_store and ticket_key = p_ticket;
  delete from public.sale_payout_lines where store_id = p_store and ticket_key = p_ticket;
  delete from public.sale_commissions where store_id = p_store and ticket_key = p_ticket;
  for v_id in
    select s.id
      from public.sales s
     where s.store_id = p_store
       and s.voided_at is null
       and coalesce(s.ticket_id::text, 'sale:' || s.id::text) = p_ticket
     order by s.id
  loop
    perform public.payout_snapshot_sale(v_id);
  end loop;
  if v_had then
    update public.sale_payout_tickets t
       set online = v_online,
           online_pct = v_pct,
           online_jacob_pct = coalesce(v_jacob, 0),
           online_brooke_pct = coalesce(v_brooke, 0),
           online_employee_id = v_emp,
           absorb_fees = coalesce(v_absorb, t.absorb_fees)
     where t.store_id = p_store and t.ticket_key = p_ticket;
    perform public.payout_calc_ticket(p_store, p_ticket);
  end if;
  update public.sale_payout_tickets
     set source = 'refreeze'
   where store_id = p_store and ticket_key = p_ticket;
end $$;

-- Admin absorb toggle: stamp every ticket, then recalc (explicit rewrite only).
create or replace function public.payout_apply_absorb_setting(p_store uuid, p_on boolean, p_by uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_before jsonb; v_after jsonb; v_key text; v_t record; v_e record;
  v_applied bigint; v_cum bigint; v_b bigint; v_a bigint; v_delta bigint; v_n int := 0; v_paid_n int := 0;
  v_receipts text;
begin
  perform pg_advisory_xact_lock(hashtext('absorb_fees:' || p_store::text));
  select coalesce(jsonb_object_agg(k, amt), '{}'::jsonb) into v_before from (
    select c.ticket_key || '|' || c.employee_id::text k, coalesce(sum(c.amount_cents), 0) amt
    from public.sale_commissions c join public.sales s on s.id = c.sale_id and s.voided_at is null
    where c.store_id = p_store group by 1) x;

  insert into public.store_settings(store_id, key, value) values (p_store, 'commission_store_absorbs_fees', to_jsonb(p_on))
  on conflict (store_id, key) do update set value = excluded.value;

  update public.sale_payout_tickets set absorb_fees = p_on where store_id = p_store;

  for v_t in select ticket_key from public.sale_payout_tickets where store_id = p_store loop
    perform public.payout_calc_ticket(p_store, v_t.ticket_key);
  end loop;

  select coalesce(jsonb_object_agg(k, amt), '{}'::jsonb) into v_after from (
    select c.ticket_key || '|' || c.employee_id::text k, coalesce(sum(c.amount_cents), 0) amt
    from public.sale_commissions c join public.sales s on s.id = c.sale_id and s.voided_at is null
    where c.store_id = p_store group by 1) x;

  for v_e in select distinct split_part(k, '|', 2)::uuid as emp from jsonb_object_keys(v_before || v_after) k loop
    v_applied := greatest(0,
      coalesce((select sum(amount_cents) from public.portal_payout_payments where store_id = p_store and employee_id = v_e.emp and voided_at is null), 0)
      - coalesce((select sum(amount_cents) from public.portal_expenses where store_id = p_store and employee_id = v_e.emp and needs_reimbursement and voided_at is null), 0));
    v_cum := 0;
    for v_t in
      select t.ticket_key, t.first_sale, t.sold_at from (
        select coalesce(s.ticket_id::text, 'sale:' || s.id::text) ticket_key, min(s.id) first_sale, min(s.sold_at) sold_at
        from public.sales s where s.store_id = p_store and s.voided_at is null group by 1) t
      order by t.sold_at, t.first_sale
    loop
      v_key := v_t.ticket_key || '|' || v_e.emp::text;
      v_b := coalesce((v_before ->> v_key)::bigint, 0); v_a := coalesce((v_after ->> v_key)::bigint, 0);
      v_cum := v_cum + v_b;
      v_delta := v_a - v_b; v_n := v_n + (case when v_delta <> 0 then 1 else 0 end);
      if v_delta <> 0 and v_cum <= v_applied then
        select string_agg(s.receipt_no, ', ' order by s.id) into v_receipts from public.sales s
          where s.store_id = p_store and coalesce(s.ticket_id::text, 'sale:' || s.id::text) = v_t.ticket_key and s.voided_at is null;
        insert into public.portal_payout_adjustments(store_id, employee_id, amount_cents, reason, sale_id, ticket_key, created_by, fee_rule_change)
        values (p_store, v_e.emp, v_delta::int,
          'Fee rule change · store ' || case when p_on then 'now absorbs' else 'no longer absorbs' end || ' fees · ' || coalesce(v_receipts, v_t.ticket_key) || ' (already paid)',
          v_t.first_sale, v_t.ticket_key, p_by, (1=1));
        v_paid_n := v_paid_n + 1;
      end if;
    end loop;
  end loop;
  return jsonb_build_object('absorb_fees', p_on, 'changed_ticket_employee_pairs', v_n, 'adjustment_rows', v_paid_n);
end $$;

revoke all on function public.payout_apply_absorb_setting(uuid, boolean, uuid) from public, anon, authenticated;

-- Manual / recorded label cost: write channel row and refreeze payouts.
create or replace function public.portal_set_order_label_cost(p_order uuid, p_label_cents int)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_store uuid := public.portal_store_id();
  v_order public.web_orders%rowtype;
  v_prev uuid;
  v_owner text;
  v_ticket text;
begin
  if v_store is null then raise exception 'portal_access_denied' using errcode = '42501'; end if;
  if p_label_cents is null or p_label_cents < 0 or p_label_cents > 50000 then
    raise exception 'invalid_label_cost';
  end if;
  select * into v_order from public.web_orders where id = p_order and store_id = v_store;
  if not found then raise exception 'order_not_found'; end if;
  if lower(coalesce(v_order.channel, '')) = 'mercari' then
    if p_label_cents > 0 then
      perform public.mercari_label_reimbursement(v_store, v_order.sale_id, v_order.sku, p_label_cents);
    end if;
    return;
  end if;
  if v_order.status <> 'paid' or v_order.fulfillment <> 'ship' then
    raise exception 'order_not_shippable';
  end if;
  if v_order.label_purchased_at is null and coalesce(v_order.pack_condition, '') <> 'ok' then
    raise exception 'Confirm the item matches the listing before recording a label cost.';
  end if;
  update public.web_orders set
    label_cost_cents = p_label_cents,
    label_purchased_at = coalesce(label_purchased_at, now()),
    shipping_rate = case
      when shipping_rate is null or shipping_rate = '{}'::jsonb
        then jsonb_build_object('source', 'manual', 'service', 'Purchased externally')
      else shipping_rate || jsonb_build_object('source', coalesce(shipping_rate->>'source', 'manual'))
    end,
    updated_at = now()
  where id = p_order and store_id = v_store;
  if v_order.payment_id like '%:%' then
    update public.channel_orders set
      ship_label_cents = p_label_cents,
      ship_label_source = case
        when ship_label_source in ('ebay', 'marketplace', 'shippo') then ship_label_source
        else 'manual' end
    where store_id = v_store
      and (order_id = v_order.order_no or order_id = split_part(v_order.payment_id, ':', 2));
  end if;
  select nullif(value #>> '{}', '') into v_owner from public.store_settings
   where store_id = v_store and key = 'online_payout_employee_id';
  if v_owner is not null and v_owner !~* '^[0-9a-f-]{36}$' then v_owner := null; end if;
  select id into v_prev from public.portal_expenses
   where store_id = v_store and order_id = p_order and source = 'manual_label' and voided_at is null
   limit 1;
  if v_prev is not null then
    update public.portal_expenses set
      amount_cents = p_label_cents,
      description = 'Shipping label ' || coalesce(v_order.order_no, p_order::text),
      employee_id = v_owner::uuid,
      needs_reimbursement = (v_owner is not null)
    where id = v_prev;
  elsif p_label_cents > 0 then
    insert into public.portal_expenses(
      store_id, description, category, amount_cents, needs_reimbursement, employee_id, source, order_id)
    values (v_store, 'Shipping label ' || coalesce(v_order.order_no, p_order::text), 'Shipping', p_label_cents, v_owner is not null, v_owner::uuid, 'manual_label', p_order);
  end if;

  if v_order.sale_id is not null and p_label_cents > 0 then
    perform public.payout_refreeze_sale(v_order.sale_id);
  elsif v_order.payment_id like '%:%' and p_label_cents > 0 then
    select coalesce(s.ticket_id::text, 'sale:' || s.id::text) into v_ticket
      from public.sales s
     where s.store_id = v_store
       and s.payment_id = v_order.payment_id
       and s.voided_at is null
     order by s.id desc
     limit 1;
    if v_ticket is not null then
      perform public.payout_refreeze_ticket(v_store, v_ticket);
    end if;
  end if;
end $$;

revoke all on function public.portal_set_order_label_cost(uuid, int) from public, anon;
grant execute on function public.portal_set_order_label_cost(uuid, int) to authenticated;

-- Floor / Shippo label buys update web_orders without always going through portal_set_order_label_cost.
create or replace function public.web_order_label_payout_refreeze()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ticket text;
begin
  if tg_op = 'UPDATE'
     and coalesce(new.label_cost_cents, 0) > 0
     and new.label_cost_cents is distinct from old.label_cost_cents
     and lower(coalesce(new.channel, '')) = 'ebay'
  then
    if new.payment_id like '%:%' then
      update public.channel_orders set
        ship_label_cents = new.label_cost_cents,
        ship_label_source = case
          when ship_label_source in ('ebay', 'marketplace', 'manual') then ship_label_source
          else 'shippo' end
      where store_id = new.store_id
        and (order_id = new.order_no or order_id = split_part(new.payment_id, ':', 2));
    end if;
    if new.sale_id is not null then
      perform public.payout_refreeze_sale(new.sale_id);
    else
      select coalesce(s.ticket_id::text, 'sale:' || s.id::text) into v_ticket
        from public.sales s
       where s.store_id = new.store_id
         and s.payment_id = new.payment_id
         and s.voided_at is null
       order by s.id desc
       limit 1;
      if v_ticket is not null then
        perform public.payout_refreeze_ticket(new.store_id, v_ticket);
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists web_order_label_payout_refreeze on public.web_orders;
create trigger web_order_label_payout_refreeze
  after update of label_cost_cents on public.web_orders
  for each row execute function public.web_order_label_payout_refreeze();

-- Expose frozen absorb_fees to the Payouts UI.
drop function if exists public.portal_payout_commissions();
create function public.portal_payout_commissions()
returns table (
  ticket_key text,
  employee_id uuid,
  amount_cents int,
  frozen_at timestamptz,
  online boolean,
  online_pct numeric,
  online_jacob_pct numeric,
  online_brooke_pct numeric,
  absorb_fees boolean
)
language plpgsql stable security definer set search_path = public as $$
declare v_store uuid := public.portal_store_id();
begin
  if v_store is null or not public.portal_financial_access() then
    raise exception 'portal_access_denied' using errcode = '42501';
  end if;
  return query
    select c.ticket_key, c.employee_id,
      case when bool_or(c.amount_cents is null) then null else sum(c.amount_cents)::int end,
      max(t.frozen_at),
      bool_or(t.online),
      max(t.online_pct),
      max(coalesce(t.online_jacob_pct, 0)),
      max(coalesce(t.online_brooke_pct, 0)),
      bool_or(coalesce(t.absorb_fees, (1=1)))
    from public.sale_commissions c
    join public.sales s on s.id = c.sale_id and s.voided_at is null
    join public.sale_payout_tickets t on t.store_id = c.store_id and t.ticket_key = c.ticket_key
    where c.store_id = v_store
    group by c.ticket_key, c.employee_id;
end $$;

revoke all on function public.portal_payout_commissions() from public, anon;
grant execute on function public.portal_payout_commissions() to authenticated, service_role;


commit;
