-- New open order auto-links to another unpacked, unlabeled order for the same
-- buyer + address. Labeled peers, packaged peers, splits, and other addresses stay out.
begin;
select plan(10);
set constraints all immediate;

do $$
declare
  v_store uuid; v_paul uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (v_paul);
  insert into public.stores default values returning id into v_store;
  insert into public.staff (user_id, store_id, display_name, role) values
    (v_paul, v_store, 'Paul', 'owner');
  perform public.seed_store_settings(v_store, 'Auto Bundle Store');
  perform public.pgtap_sync_owner_portal_admins(v_store);
  insert into public.sku_ledger (sku, issued_at, store_id) values
    ('98201', now(), v_store), ('98202', now(), v_store), ('98203', now(), v_store),
    ('98204', now(), v_store), ('98205', now(), v_store), ('98206', now(), v_store),
    ('98207', now(), v_store), ('98208', now(), v_store), ('98209', now(), v_store);
  perform set_config('test.store', v_store::text, true);
  perform set_config('test.paul', v_paul::text, true);
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.paul'), true);
select set_config('request.jwt.claim.role', 'authenticated', true);

-- Seed first open order (trigger has nothing to link yet).
insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at
) values (
  current_setting('test.store')::uuid, '98201', 'ebay', 'AB-1', 'paid', 'ship', 'Ada Buyer',
  '1 Main St', 'Penryn', 'CA', '95663',
  1500, 800, 0, 2300, 'live', now() - interval '1 hour'
);

select is(
  (select count(*)::int from public.bundle_links where store_id = current_setting('test.store')::uuid),
  0,
  'a lone open order does not create links'
);

-- Second order for same buyer/address — trigger should auto-bundle.
insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at
) values (
  current_setting('test.store')::uuid, '98202', 'ebay', 'AB-2', 'paid', 'ship', 'Ada Buyer',
  '1 Main St', 'Penryn', 'CA', '95663',
  2200, 900, 0, 3100, 'live', now()
);

select ok(
  exists (
    select 1 from public.bundle_links l
    join public.web_orders a on a.id = l.order_id
    join public.web_orders b on b.id = l.peer_id
    where l.store_id = current_setting('test.store')::uuid
      and a.sku = '98201' and b.sku = '98202'
  ),
  'second same-buyer order is auto-linked to the first'
);

-- Different address stays separate.
insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at
) values (
  current_setting('test.store')::uuid, '98203', 'ebay', 'AB-3', 'paid', 'ship', 'Ada Buyer',
  '9 Other Rd', 'Penryn', 'CA', '95663',
  900, 700, 0, 1600, 'live', now()
);

select ok(
  not exists (
    select 1 from public.bundle_links l
    join public.web_orders a on a.id = l.order_id
    join public.web_orders b on b.id = l.peer_id
    where l.store_id = current_setting('test.store')::uuid
      and ((a.sku = '98203' and b.sku in ('98201','98202'))
        or (b.sku = '98203' and a.sku in ('98201','98202')))
  ),
  'a different ship-to is not auto-bundled'
);

-- Labeled peer is skipped.
insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at,
  label_purchased_at, label_url
) values (
  current_setting('test.store')::uuid, '98204', 'ebay', 'AB-4', 'paid', 'ship', 'Ada Buyer',
  '1 Main St', 'Penryn', 'CA', '95663',
  1100, 600, 0, 1700, 'live', now(),
  now(), 'https://example.test/label.pdf'
);

select ok(
  not exists (
    select 1 from public.bundle_links l
    join public.web_orders a on a.id = l.order_id
    where l.store_id = current_setting('test.store')::uuid
      and a.sku = '98204'
  ),
  'an order that already has a bought label is not auto-bundled'
);

-- Packaged peer is skipped.
insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at,
  packaged_at
) values (
  current_setting('test.store')::uuid, '98205', 'ebay', 'AB-5', 'paid', 'ship', 'Ada Buyer',
  '1 Main St', 'Penryn', 'CA', '95663',
  1000, 500, 0, 1500, 'live', now(),
  now()
);

select ok(
  not exists (
    select 1 from public.bundle_links l
    join public.web_orders a on a.id = l.order_id
    where l.store_id = current_setting('test.store')::uuid
      and a.sku = '98205'
  ),
  'a packaged order is not auto-bundled'
);

-- Split-out order stays out even when a new peer arrives.
insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at
) values (
  current_setting('test.store')::uuid, '98206', 'ebay', 'AB-6', 'paid', 'ship', 'Bea Buyer',
  '2 Side St', 'Penryn', 'CA', '95663',
  800, 400, 0, 1200, 'live', now() - interval '30 minutes'
);

select lives_ok(
  $$select public.portal_bundle_split((select id from public.web_orders where sku = '98206'), true)$$,
  'admin can mark an order as split before a peer arrives'
);

insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at
) values (
  current_setting('test.store')::uuid, '98207', 'ebay', 'AB-7', 'paid', 'ship', 'Bea Buyer',
  '2 Side St', 'Penryn', 'CA', '95663',
  850, 450, 0, 1300, 'live', now()
);

select ok(
  not exists (
    select 1 from public.bundle_links l
    join public.web_orders a on a.id = l.order_id
    join public.web_orders b on b.id = l.peer_id
    where l.store_id = current_setting('test.store')::uuid
      and a.sku in ('98206','98207') and b.sku in ('98206','98207')
  ),
  'a split order is not auto-bundled with a later peer'
);

-- Filling ship-to on a blank order triggers auto-bundle (Depop-style).
select set_config('floor.depop_manual', 'on', true);

insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  ship_line1, ship_city, ship_region, ship_postal,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at
) values (
  current_setting('test.store')::uuid, '98208', 'depop', 'DP-1', 'paid', 'ship', 'Cara Buyer',
  '3 Oak Ave', 'Penryn', 'CA', '95663',
  2000, 0, 0, 2000, 'live', now() - interval '20 minutes'
);

insert into public.web_orders (
  store_id, sku, channel, order_no, status, fulfillment, buyer_name,
  item_cents, shipping_cents, tax_cents, total_cents, payment_env, paid_at
) values (
  current_setting('test.store')::uuid, '98209', 'depop', 'DP-2', 'paid', 'ship', 'Cara Buyer',
  1800, 0, 0, 1800, 'live', now()
);

select is(
  (select count(*)::int from public.bundle_links l
   join public.web_orders a on a.id = l.order_id
   where l.store_id = current_setting('test.store')::uuid and a.sku in ('98208','98209')),
  0,
  'Depop orders without ship-to do not auto-bundle yet'
);

select lives_ok(
  $$select public.portal_set_order_ship_to(
    array[(select id from public.web_orders where sku = '98209')],
    'Cara Buyer', '3 Oak Ave', null, 'Penryn', 'CA', '95663', 'US'
  )$$,
  'setting ship-to on the blank Depop order succeeds'
);

select ok(
  exists (
    select 1 from public.bundle_links l
    join public.web_orders a on a.id = l.order_id
    join public.web_orders b on b.id = l.peer_id
    where l.store_id = current_setting('test.store')::uuid
      and a.sku = '98208' and b.sku = '98209'
  ),
  'filling ship-to auto-bundles matching Depop orders'
);

select * from finish();
rollback;
