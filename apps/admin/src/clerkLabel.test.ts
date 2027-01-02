import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clerkLabelBuyer, clerkLabelError, clerkLabelIds, clerkLabelItem, clerkLabelShipments, clerkLabelSku, type ClerkLabelOrder } from './clerkLabel.ts';
import { clerkMadeLabel, hasLabel, orderCanMarkPackaged, orderCanStepBack, orderChip, orderStage, orderTimeline } from './orderStage.ts';
import { traciOrderCounts } from './traciHome.ts';

const at = '2026-12-30T18:00:00Z';
const ebay = (id: string, extra: ClerkLabelOrder = {}): ClerkLabelOrder => ({
  id, sku: id, status: 'paid', fulfillment: 'ship', channel: 'ebay', buyer_name: 'Pat Buyer', buyer_username: 'pat_99',
  title: 'Blue lamp | SKU 123', weight_verified_at: at, ...extra,
});

test('2222 Label tab holds weighed eBay orders only', () => {
  const rows = [
    ebay('1'),
    ebay('2', { channel: 'depop' }),
    ebay('3', { channel: 'website' }),
    ebay('4', { weight_verified_at: null }),
    ebay('5', { label_tracking_mismatch: !!1 }),
    ebay('6', { refund_requested_at: at }),
    ebay('7', { clerk_label_done_at: at }),
    ebay('8', { label_storage_path: 'a.pdf', label_origin: 'upload' }),
  ];
  assert.deepEqual(clerkLabelShipments(rows).map((s) => s.id), ['1']);
  assert.equal(traciOrderCounts(rows).needsLabel, 1);
});

test('a bundle waits for every weight and moves together', () => {
  const links = [{ order_id: '1', peer_id: '2' }];
  assert.equal(clerkLabelShipments([ebay('1'), ebay('2', { weight_verified_at: null })], { links }).length, 0);
  const ships = clerkLabelShipments([ebay('1'), ebay('2')], { links });
  assert.equal(ships.length, 1);
  assert.deepEqual(clerkLabelIds(ships[0].items).sort(), ['1', '2']);
});

test('card text is the buyer name, item name, and SKU', () => {
  assert.equal(clerkLabelSku(ebay('12515')), 'SKU 12515');
  assert.equal(clerkLabelSku(ebay('89032-3', { pack_parent_sku: '89032', pack_of: 3, line_qty: 1 })), 'Grab 3 of SKU 89032');
  assert.equal(clerkLabelSku(ebay('UNMATCHED')), '');
  assert.equal(clerkLabelBuyer([ebay('1')]), 'Pat Buyer');
  assert.equal(clerkLabelBuyer([ebay('1', { buyer_name: ' ' })]), 'pat_99');
  assert.equal(clerkLabelBuyer([{}]), 'No buyer name');
  assert.equal(clerkLabelItem(ebay('1')), 'Blue lamp');
  assert.match(clerkLabelError('order_not_ready_for_label'), /no longer waiting/);
});

test('Next puts the order in Pack with nothing to print', () => {
  const moved = ebay('1', { clerk_label_done_at: at, clerk_label_done_by_name: 'Traci' });
  assert.equal(orderStage(moved), 'toShip');
  assert.ok(orderCanMarkPackaged(moved));
  assert.ok(orderCanStepBack(moved));
  assert.equal(orderChip(moved).text, 'Label done');
  assert.ok(orderTimeline(moved).some((row) => row.detail === 'Made outside Floor · by Traci'));
  assert.ok(!hasLabel({ ...moved, label_purchased_at: at }));
  const uploaded = { ...moved, label_storage_path: 'a.pdf', label_origin: 'upload' };
  assert.ok(hasLabel(uploaded) && !clerkMadeLabel(uploaded));
  assert.equal(orderStage({ ...moved, label_tracking_mismatch: !!1 }), 'needsLabel');
});

test('only 2222 gets the Label tab on phone and desktop', () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('./appMode/AppOrders.tsx'), /clerkLabels = ordersOnly && !isAdmin/);
  assert.match(read('./OrdersPage.tsx'), /clerkLabels = packOnly && ordersOnly/);
});
