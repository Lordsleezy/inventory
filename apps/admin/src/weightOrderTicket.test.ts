import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWeightTicket, weightTicketBody } from './weightOrderTicket.ts';

const root = path.dirname(fileURLToPath(import.meta.url));

test('need-weight ticket body names the reason, order, and SKU', () => {
  const body = weightTicketBody({
    reason: 'missing',
    orderId: 'ord-1',
    sku: '11123',
    title: 'Blue lamp',
    note: 'Bay 4 is empty',
  });
  assert.match(body, /Can't find it/);
  assert.match(body, /Order ord-1/);
  assert.match(body, /SKU 11123/);
  assert.match(body, /Bay 4 is empty/);
});

test('clerks get the need-weight ticket button and admins do not', async () => {
  const ticket = await readFile(path.join(root, 'WeightOrderTicket.tsx'), 'utf8');
  const reasons = await readFile(path.join(root, 'weightOrderTicket.ts'), 'utf8');
  const shipment = await readFile(path.join(root, 'appMode', 'AppShipmentDetail.tsx'), 'utf8');
  const detail = await readFile(path.join(root, 'appMode', 'AppOrderDetail.tsx'), 'utf8');
  const orders = await readFile(path.join(root, 'OrdersPage.tsx'), 'utf8');
  assert.match(ticket, /Submit ticket/);
  assert.match(reasons, /Not in the condition it says/);
  assert.match(reasons, /Can't find it/);
  assert.match(ticket, /portal_desk_ticket_create/);
  assert.match(ticket, /order_issue/);
  assert.match(shipment, /!isAdmin && needsWeight/);
  assert.match(shipment, /WeightOrderTicket/);
  assert.match(detail, /!isAdmin && stage === 'verifyWeight'/);
  assert.match(detail, /WeightOrderTicket/);
  assert.match(orders, /packOnly && isVerify/);
  assert.match(orders, /WeightOrderTicket/);
});

test('need-weight ticket choices stay visibly selected on the phone', async () => {
  const css = await readFile(path.join(root, 'floor-retail.css'), 'utf8');
  assert.match(css, /weight-order-ticket-reasons button\{[^}]*background:#fff!important/);
  assert.match(css, /weight-order-ticket-reasons button\.active\{[^}]*background:#1f4e79!important/);
  assert.match(css, /weight-order-ticket-reasons button\.active\{[^}]*color:#fff!important/);
});

test('review details come back out of the ticket body', () => {
  const body = weightTicketBody({ reason: 'missing', orderId: 'o1', sku: '11123', title: 'Blue lamp', note: 'Bay 4 is empty\nChecked twice' });
  assert.deepEqual(parseWeightTicket(body, ['Blue lamp']), { reason: "Can't find it", note: 'Bay 4 is empty\nChecked twice' });
  assert.equal(parseWeightTicket(body, ['Renamed lamp']).note, 'Bay 4 is empty\nChecked twice');
  assert.equal(parseWeightTicket(weightTicketBody({ reason: 'condition', orderId: 'o1', sku: '1', title: 'Lamp' }), ['Lamp']).note, '');
  assert.equal(parseWeightTicket(weightTicketBody({ reason: 'condition', orderId: 'o1', sku: '', note: 'Cracked' }), [null]).note, 'Cracked');
});

test('only admins see why an order needs review', async () => {
  const read = (file: string) => readFile(path.join(root, file), 'utf8');
  assert.match(await read('appMode/AppOrders.tsx'), /if \(isAdmin\) out\.needsReview\.push/);
  assert.match(await read('appMode/AppOrderDetail.tsx'), /inReview = isAdmin &&/);
  assert.match(await read('appMode/AppShipmentDetail.tsx'), /isAdmin && <OrderReviewCard/);
  const desk = await read('OrdersPage.tsx');
  assert.match(desk, /needsReview: packOnly \? \[\]/);
  assert.match(desk, /inReview = !packOnly &&/);
  assert.match(await read('OrderReviewCard.tsx'), /portal_desk_ticket_set_status/);
});
