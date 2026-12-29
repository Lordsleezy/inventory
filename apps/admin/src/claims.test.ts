import assert from 'node:assert/strict';
import test from 'node:test';
import {
  claimAmountCents,
  claimWindow,
  missingClaimFields,
  packetStatus,
  trackingFromOrder,
  type ClaimOrder,
} from './claims.ts';

const order = (patch: Partial<ClaimOrder> = {}): ClaimOrder => ({
  id: 'o1',
  order_no: '19-15588-33714',
  sku: '12639',
  channel: 'ebay',
  buyer_name: 'Diego Zubiate',
  marketplace_title: 'Marshall speaker',
  item_cents: 8999,
  label_cost_cents: 683,
  tracking_number: null,
  marketplace_tracking_number: null,
  label_file_name: '2026-12-28---Diego-Zubiate---9334611044000001881102.pdf',
  label_storage_path: 'store/label.pdf',
  label_uploaded_at: '2026-12-28T23:15:13.703Z',
  shipped_at: null,
  packaged_at: null,
  paid_at: null,
  ship_line1: '1225 Ximeno Ave',
  ship_city: 'Long Beach',
  ship_region: 'CA',
  ship_postal: '90804',
  carrier: null,
  ...patch,
});

test('tracking can come from the uploaded label filename', () => {
  assert.equal(trackingFromOrder(order()), '9334611044000001881102');
});

test('lost Ground Advantage claims open on day 15 and close on day 60', () => {
  const window = claimWindow('lost', 'USPS Ground Advantage', '2026-12-28', '2027-01-12');
  assert.equal(window.opensOn, '2027-01-12');
  assert.equal(window.closesOn, '2027-02-26');
  assert.equal(window.state, 'open');
  assert.equal(claimWindow('lost', 'USPS Ground Advantage', '2026-12-28', '2027-01-11').state, 'waiting');
  assert.equal(claimWindow('lost', 'USPS Ground Advantage', '2026-12-28', '2027-02-27').state, 'closed');
});

test('a lost claim includes postage and caps the item at the included USPS coverage', () => {
  assert.equal(claimAmountCents(8999, 683, 'lost'), 9682);
  assert.equal(claimAmountCents(15000, 683, 'lost'), 10683);
  assert.equal(claimAmountCents(8999, 683, 'damaged'), 8999);
});

test('a complete open claim is ready to file', () => {
  const missing = missingClaimFields({
    tracking: '9334611044000001881102',
    mailedOn: '2026-12-28',
    saleCents: 8999,
    labelPath: 'store/label.pdf',
    receiptPath: null,
  });
  assert.deepEqual(missing, []);
  assert.equal(packetStatus({ missing, windowState: 'open', current: 'needs_info' }), 'ready');
  assert.equal(packetStatus({ missing: ['Tracking number'], windowState: 'open', current: 'needs_info' }), 'needs_info');
});
