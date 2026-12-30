-- Open need-weight tickets hold orders for review. Only admins see why.
begin;
select no_plan();

do $$
declare
  s uuid; other uuid; o uuid;
  admin_id uuid := gen_random_uuid();
  clerk_id uuid := gen_random_uuid();
  peer_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (admin_id), (clerk_id), (peer_id), (other_id);
  insert into public.stores default values returning id into s;
  insert into public.stores default values returning id into other;
  insert into public.staff (user_id, store_id, display_name, role) values
    (admin_id, s, 'Ada Admin', 'manager'),
    (clerk_id, s, 'Cal Clerk', 'staff'),
    (peer_id, s, 'Pat Peer', 'staff'),
    (other_id, other, 'Oz Other', 'manager');
  perform public.seed_store_settings(s, 'Review test');
  insert into public.web_orders (store_id, sku, channel, order_no, payment_id, status, match_status, fulfillment,
    item_cents, shipping_cents, tax_cents, total_cents, paid_at, buyer_name)
  values (s, '94201', 'ebay', 'REV-1', 'ebay:REV-1', 'paid', 'unmatched', 'ship', 3000, 0, 0, 3000, now(), 'Pat Buyer')
  returning id into o;
  perform set_config('rev_test.order', o::text, (1=1));
  perform set_config('rev_test.admin', admin_id::text, (1=1));
  perform set_config('rev_test.clerk', clerk_id::text, (1=1));
  perform set_config('rev_test.peer', peer_id::text, (1=1));
  perform set_config('rev_test.other', other_id::text, (1=1));
end $$;

select set_config('request.jwt.claim.role', 'authenticated', (1=1));
select set_config('request.jwt.claim.sub', '', (1=1));
select throws_ok($q$select public.portal_order_weight_reviews()$q$, '42501', 'portal_access_denied', 'signed-out callers are refused');

select set_config('request.jwt.claim.sub', current_setting('rev_test.clerk'), (1=1));
select is(public.portal_order_weight_reviews(), '[]'::jsonb, 'nothing is held before a ticket');

select public.portal_desk_ticket_create('order_issue', E'Buyer asked a question\nOrder ' || current_setting('rev_test.order'));
select public.portal_desk_ticket_create('other', E'Need weight · Can''t find it\nOrder ' || current_setting('rev_test.order'));
select public.portal_desk_ticket_create('order_issue', E'Need weight · Can''t find it\nOrder not-an-id');
select is(public.portal_order_weight_reviews(), '[]'::jsonb, 'unrelated tickets hold nothing');

select set_config('rev_test.ticket', (public.portal_desk_ticket_create('order_issue',
  E'Need weight · Can''t find it\nOrder ' || current_setting('rev_test.order') || E'\nSKU 94201\nLamp\nBay 4 is empty', '94201')).id::text, (1=1));

select set_config('request.jwt.claim.sub', current_setting('rev_test.peer'), (1=1));
select is(public.portal_order_weight_reviews(),
  jsonb_build_array(jsonb_build_object('order_id', current_setting('rev_test.order'))),
  'another clerk sees the held order without ticket details');

select set_config('request.jwt.claim.sub', current_setting('rev_test.other'), (1=1));
select is(public.portal_order_weight_reviews(), '[]'::jsonb, 'other stores see nothing');

select set_config('request.jwt.claim.sub', current_setting('rev_test.admin'), (1=1));
select is(public.portal_order_weight_reviews()->0->>'ticket_id', current_setting('rev_test.ticket'), 'admins get the ticket');
select matches(public.portal_order_weight_reviews()->0->>'body', 'Bay 4 is empty', 'admins get the reason and note');
select is(public.portal_order_weight_reviews()->0->>'created_by_name', 'Cal Clerk', 'admins see who reported it');

select public.portal_desk_ticket_set_status(current_setting('rev_test.ticket')::uuid, 'in_progress');
select is(jsonb_array_length(public.portal_order_weight_reviews()), 1, 'in-progress tickets keep holding');

select public.portal_desk_ticket_set_status(current_setting('rev_test.ticket')::uuid, 'done');
select is(public.portal_order_weight_reviews(), '[]'::jsonb, 'closing the ticket releases the order');

select set_config('request.jwt.claim.sub', current_setting('rev_test.clerk'), (1=1));
select public.portal_desk_ticket_followup(current_setting('rev_test.ticket')::uuid, 'Still missing');
select set_config('request.jwt.claim.sub', current_setting('rev_test.admin'), (1=1));
select is(public.portal_order_weight_reviews()->0->'followups'->0->>'body', 'Still missing', 'a follow-up holds it again');

update public.web_orders set packaged_at = now() where id = current_setting('rev_test.order')::uuid;
select is(public.portal_order_weight_reviews(), '[]'::jsonb, 'packed orders are not held');

select * from finish();
rollback;
