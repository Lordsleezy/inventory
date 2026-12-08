-- Marketplace tracking / a bought label must not skip Verify weight.
-- attach_label and buy_label still require weight_verified_at; skipping the
-- stage left Orders with "Verify the item weight…" and nowhere to enter it.
-- p_tracking / p_label_path / p_label_at stay on the signature for call-site
-- compat but are ignored on purpose.

begin;

create or replace function public.order_needs_weight_verify(
  p_status text,
  p_fulfillment text,
  p_packaged_at timestamptz,
  p_shipped_at timestamptz,
  p_delivered_at timestamptz,
  p_canceled_at timestamptz,
  p_weight_verified_at timestamptz,
  p_tracking text default null,
  p_label_path text default null,
  p_label_at timestamptz default null
) returns boolean
language sql immutable as $$
  select p_status = 'paid'
    and p_fulfillment = 'ship'
    and p_canceled_at is null
    and p_packaged_at is null
    and p_shipped_at is null
    and p_delivered_at is null
    and p_weight_verified_at is null
$$;

revoke all on function public.order_needs_weight_verify(text, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text, text, timestamptz) from public, anon;
grant execute on function public.order_needs_weight_verify(text, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text, text, timestamptz) to authenticated, service_role;

commit;
