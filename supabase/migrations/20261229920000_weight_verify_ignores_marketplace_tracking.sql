-- Verify weight stays open until staff verify, even when Seller Hub already has tracking.
-- Marketplace / Floor tracking alone must not skip Jacob's weigh step.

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
    -- Floor-side label means past weigh. Marketplace tracking alone does not.
    and nullif(btrim(coalesce(p_label_path, '')), '') is null
    and p_label_at is null;
$$;

comment on function public.order_needs_weight_verify(text, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text, text, timestamptz) is
  'Paid ship order still needs Verify weight. Ignores marketplace/Floor tracking; Floor label path/time still skips.';

revoke all on function public.order_needs_weight_verify(text, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text, text, timestamptz) from public, anon;
grant execute on function public.order_needs_weight_verify(text, text, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text, text, timestamptz) to authenticated, service_role;

commit;
