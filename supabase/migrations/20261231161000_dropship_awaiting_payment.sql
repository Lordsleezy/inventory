-- Dropship: unpaid CJ place (pay with debit in My CJ) needs awaiting_payment status.
begin;

alter table public.dropship_orders drop constraint if exists dropship_orders_status_check;
alter table public.dropship_orders
  add constraint dropship_orders_status_check
  check (status in (
    'awaiting_place', 'placing', 'awaiting_payment', 'placed', 'tracking', 'shipped',
    'delivered', 'paused', 'failed', 'canceled_manual'
  ));

commit;
