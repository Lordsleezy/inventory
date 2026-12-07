-- Pay commission on eBay sales even before a purchased label.
-- Missing unit cost still holds. Buying/recording a label still refreezes
-- so ship cost updates the commission base when it lands.
-- Also: Live Sales no longer depends on this hold; release refreezes stuck rows.

begin;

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
  v_sub bigint; v_cost_null boolean; v_base bigint;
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
    bool_or(l.cost_cents is null)
    into v_sub, v_base, v_cost_null
  from public.sale_payout_lines l where l.store_id = p_store and l.ticket_key = p_ticket;
  if v_sub is null then return; end if;
  if v_cost_null then v_base := null; end if;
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
    if v_cost_null then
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

revoke all on function public.payout_calc_ticket(uuid, text) from public, anon;
grant execute on function public.payout_calc_ticket(uuid, text) to authenticated, service_role;

-- Clear bogus $0 acquisition on non-collectible SKU 11231 (treat as missing cost).
update public.units u
set acquisition_cost_cents = null, updated_at = now()
where u.sku = '11231'
  and coalesce(u.is_collectible, (1=0)) = (1=0)
  and u.acquisition_cost_cents = 0;

-- Refresh payout lines/costs from ledger then recalc any null-amount tickets.
do $heal$
declare
  r record;
begin
  for r in
    select distinct c.sale_id
    from public.sale_commissions c
    join public.sales s on s.id = c.sale_id
    where c.amount_cents is null
      and s.voided_at is null
  loop
    perform public.payout_refreeze_sale(r.sale_id);
  end loop;
end;
$heal$;

commit;
