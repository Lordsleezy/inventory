import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deskAllowedPages, phoneTabIds } from './deskNav.ts';
import { TRACI_TICKET_KINDS, traciDateLine, traciHello, traciOrderCounts } from './traciHome.ts';

const root = path.dirname(fileURLToPath(import.meta.url));

test('Traci greeting follows Los Angeles morning, afternoon, and evening', () => {
  assert.equal(traciHello('Traci', '2222@employees.floor.local', new Date('2026-12-30T18:00:00Z')), 'Good morning, Traci');
  assert.equal(traciHello('Traci', '2222@employees.floor.local', new Date('2026-12-30T22:00:00Z')), 'Good afternoon, Traci');
  assert.equal(traciHello('Traci', '2222@employees.floor.local', new Date('2026-12-31T03:00:00Z')), 'Good evening, Traci');
  assert.equal(traciDateLine(new Date('2026-12-30T20:00:00Z')), 'Wednesday, December 30');
});

test('Traci home counts the same order queues she can open', () => {
  const counts = traciOrderCounts([
    { id: 'w1', status: 'paid', fulfillment: 'ship', channel: 'ebay', order_no: '1' },
    { id: 's1', status: 'paid', fulfillment: 'ship', channel: 'website', order_no: '2', weight_verified_at: '2026-12-30T18:00:00Z' },
    { id: 'p1', status: 'paid', fulfillment: 'ship', channel: 'website', order_no: '3', weight_verified_at: '2026-12-30T18:00:00Z', packaged_at: '2026-12-30T19:00:00Z' },
    { id: 'sand', status: 'paid', fulfillment: 'ship', channel: 'ebay', order_no: 'sandbox-1' },
  ]);
  assert.deepEqual(counts, { verifyWeight: 1, needsLabel: 0, toShip: 1, packaged: 1 });
});

test('general ticket files as the existing other kind', () => {
  assert.equal(TRACI_TICKET_KINDS[0]?.id, 'other');
  assert.equal(TRACI_TICKET_KINDS[0]?.label, 'General');
  assert.deepEqual(TRACI_TICKET_KINDS.map((row) => row.label), ['General', "Can't scan", 'Technical', 'Order issue']);
});

test('clock login 2222 lands on Home and files tickets from the Tickets tab', async () => {
  assert.deepEqual(phoneTabIds('staff', { ordersOnly: true }), ['home', 'orders', 'tickets', 'settings']);
  assert.deepEqual(deskAllowedPages('staff', { ordersOnly: true }), ['home', 'orders', 'tickets', 'settings']);
  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  const home = await readFile(path.join(root, 'TraciHome.tsx'), 'utf8');
  const tickets = await readFile(path.join(root, 'TicketsPage.tsx'), 'utf8');
  assert.match(shell, /TraciHome/);
  assert.match(shell, /if \(ordersOnly\) return 'home'/);
  assert.match(shell, /data-tab="tickets"/);
  assert.match(shell, /data-tab="settings"/);
  assert.doesNotMatch(home, /Submit ticket/);
  assert.match(tickets, /Submit ticket/);
  assert.match(tickets, /My tickets/);
  assert.doesNotMatch(home, /A general note, not only an order problem/);
  assert.doesNotMatch(home, /Receive/);
  assert.doesNotMatch(home, /Register/);
});
