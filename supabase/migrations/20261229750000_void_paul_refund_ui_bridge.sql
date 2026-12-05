-- Temporary +$122.71 bridge kept Paul's Payouts card at December-only
-- commission while the admin UI still skipped fully refunded sale lines.
-- This release stops that skip, so drop the bridge or the card would double-count.

begin;

delete from public.portal_payout_adjustments
where id = 'ca49a8a6-7d2b-4f28-99dc-8d389cbdb604'
  and amount_cents = 12271
  and reason = 'TEMP bridge — Payouts UI double-counted full refund clawbacks; void after payout skip-fix ships';

commit;
