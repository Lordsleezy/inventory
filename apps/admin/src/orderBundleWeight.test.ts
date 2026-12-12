import test from 'node:test';
import assert from 'node:assert/strict';
import { listShipments } from './orderShipments.ts';

test('linked Remus-style lines stay one shipment when both are present', () => {
  const headphones = {
    id: 'f3c7dd5d-5d72-431e-8c3c-d548e9e4c8bb',
    sku: '12531',
    status: 'paid',
    fulfillment: 'ship',
    channel: 'ebay',
    buyer_name: 'Remus Castillo',
    ship_line1: '1 Main',
    ship_city: 'Town',
    ship_region: 'CA',
    ship_postal: '90001',
    paid_at: '2026-12-07T03:20:25.774Z',
  };
  const comics = {
    id: 'a254c7d3-8574-4110-a683-a416f6143bd1',
    sku: '11231',
    status: 'paid',
    fulfillment: 'ship',
    channel: 'ebay',
    buyer_name: 'Remus Castillo',
    ship_line1: '1 Main',
    ship_city: 'Town',
    ship_region: 'CA',
    ship_postal: '90001',
    paid_at: '2026-12-07T05:05:19.067Z',
  };
  const links = [
    { order_id: headphones.id, peer_id: comics.id },
    { order_id: comics.id, peer_id: headphones.id },
  ];
  const both = listShipments([headphones, comics] as never[], { links });
  assert.equal(both.length, 1);
  assert.equal(both[0].bundled, Boolean(1));
  assert.equal(both[0].itemCount, 2);

  // Staff phone bug: verified headphones missing from the feed → comics alone.
  const staffBroken = listShipments([comics] as never[], { links });
  assert.equal(staffBroken.length, 1);
  assert.equal(staffBroken[0].bundled, Boolean());
  assert.equal(staffBroken[0].itemCount, 1);
  assert.equal(staffBroken[0].lead.sku, '11231');
});
