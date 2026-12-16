import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUDIT_GUIDE,
  INVENTORY_GUIDE,
  LOCATIONS_GUIDE,
  ORDER_PACK_GUIDE,
  ORDERS_GUIDE,
  REGISTER_GUIDE,
  TICKETS_GUIDE,
} from './clerkGuides.ts';

const root = path.dirname(fileURLToPath(import.meta.url));

test('clerk guides cover Orders pack pipeline in professional language', () => {
  assert.match(ORDERS_GUIDE.headline, /Read before fulfilling orders/i);
  assert.ok(ORDERS_GUIDE.steps.length >= 8);
  assert.ok(ORDER_PACK_GUIDE.steps.some((s) => /required first/i.test(s.title)));
  assert.match(ORDERS_GUIDE.steps.map((s) => s.body).join(' '), /Order issue ticket/);
});

test('every clerk tab has a guide with concrete steps', () => {
  for (const g of [ORDERS_GUIDE, INVENTORY_GUIDE, LOCATIONS_GUIDE, AUDIT_GUIDE, REGISTER_GUIDE, TICKETS_GUIDE, ORDER_PACK_GUIDE]) {
    assert.ok(g.steps.length >= 4, g.id);
    assert.ok(g.continueLabel.length > 3, g.id);
  }
});

test('Orders and ticket kinds are wired into the phone shell', async () => {
  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  const orders = await readFile(path.join(root, 'appMode', 'AppOrders.tsx'), 'utf8');
  const tickets = await readFile(path.join(root, 'TicketsPage.tsx'), 'utf8');
  const mig = await readFile(
    path.join(root, '..', '..', '..', 'supabase', 'migrations', '20261231173000_desk_ticket_kinds.sql'),
    'utf8',
  );
  assert.match(shell, /INVENTORY_GUIDE/);
  assert.match(shell, /LOCATIONS_GUIDE/);
  assert.match(shell, /REGISTER_GUIDE/);
  assert.match(shell, /AUDIT_GUIDE/);
  assert.match(shell, /requireGuide/);
  assert.match(orders, /ORDERS_GUIDE/);
  assert.match(orders, /OrderPackPrepGate/);
  assert.match(tickets, /order_issue/);
  assert.match(tickets, /receive_issue/);
  assert.match(mig, /order_issue/);
  assert.match(mig, /register_issue/);
});
