-- One post-delivery eBay message per order, asking for feedback/review.
begin;

alter table public.web_orders
  add column if not exists review_message_sent_at timestamptz,
  add column if not exists review_message_error text;

comment on column public.web_orders.review_message_sent_at is
  'When Floor sent the delivered-order eBay message asking for feedback/review.';

commit;
