import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INVENTORY_GUIDE,
  LOCATIONS_GUIDE,
  ORDER_PACK_GUIDE,
  ORDERS_GUIDE,
  REGISTER_GUIDE,
  TICKETS_GUIDE,
} from './clerkGuides.ts';

const root = path.dirname(fileURLToPath(import.meta.url));

const TICKETS_TIP = /Navigate to the Tickets tab and submit a ticket/;

test('clerk guides cover Orders pack pipeline in professional language', () => {
  assert.match(ORDERS_GUIDE.headline, /Read before fulfilling orders/i);
  assert.ok(ORDERS_GUIDE.steps.length >= 8);
  assert.ok(ORDER_PACK_GUIDE.steps.some((s) => /required first/i.test(s.title)));
});

test('every remaining clerk guide ends with the Tickets tip', () => {
  for (const g of [ORDERS_GUIDE, INVENTORY_GUIDE, LOCATIONS_GUIDE, REGISTER_GUIDE, ORDER_PACK_GUIDE]) {
    assert.ok(g.steps.length >= 4, g.id);
    assert.ok(g.continueLabel.length > 3, g.id);
    const last = g.steps[g.steps.length - 1];
    assert.match(last.body, TICKETS_TIP, g.id);
  }
});

test('Tickets guide covers My tickets and follow-ups', () => {
  assert.ok(TICKETS_GUIDE.steps.length >= 4);
  const text = TICKETS_GUIDE.steps.map((s) => `${s.title} ${s.body}`).join(' ');
  assert.match(text, /My tickets/i);
  assert.match(text, /follow-up/i);
  assert.match(text, /resolved/i);
});

test('Tickets guide is the welcome copy with four types', () => {
  assert.match(TICKETS_GUIDE.headline, /Welcome to Tickets/i);
  const text = TICKETS_GUIDE.steps.map((s) => `${s.title} ${s.body}`).join(' ');
  assert.match(text, /Can.t scan/i);
  assert.match(text, /Technical/i);
  assert.match(text, /Order issue/i);
  assert.match(text, /Other/i);
});

test('Audit guide is gone; phone shell no longer wraps Audit in a guide', async () => {
  const guides = await readFile(path.join(root, 'clerkGuides.ts'), 'utf8');
  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  const gate = await readFile(path.join(root, 'ClerkGuideGate.tsx'), 'utf8');
  assert.doesNotMatch(guides, /AUDIT_GUIDE/);
  assert.doesNotMatch(shell, /AUDIT_GUIDE/);
  assert.match(shell, /morePage === 'audit'/);
  assert.match(shell, /fullAccess \|\| ownerAccess\) && morePage === 'audit'/);
  assert.match(shell, /app-stack/);
  assert.match(gate, /Scroll to bottom to continue/);
  assert.match(gate, /checklistReachedEnd/);
});

test('Orders and tickets are wired into the phone shell', async () => {
  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  const orders = await readFile(path.join(root, 'appMode', 'AppOrders.tsx'), 'utf8');
  const tickets = await readFile(path.join(root, 'TicketsPage.tsx'), 'utf8');
  assert.match(shell, /INVENTORY_GUIDE/);
  assert.doesNotMatch(shell, /LOCATIONS_GUIDE/);
  assert.match(shell, /REGISTER_GUIDE/);
  assert.match(shell, /requireGuide/);
  assert.match(orders, /ORDERS_GUIDE/);
  assert.match(orders, /OrderPackPrepGate/);
  assert.match(tickets, /order_issue/);
  assert.match(tickets, /cant_scan/);
  assert.doesNotMatch(tickets, /receive_issue.*hint/);
});

test('Orders guide no longer says clerks do not buy labels', () => {
  const text = ORDERS_GUIDE.steps.map((s) => s.body).join(' ');
  assert.doesNotMatch(text, /Clerks do not buy labels/i);
});

test('clerk guide gates support skip-for-today like Receive', async () => {
  const guides = await readFile(path.join(root, 'clerkGuides.ts'), 'utf8');
  const gate = await readFile(path.join(root, 'ClerkGuideGate.tsx'), 'utf8');
  const pack = await readFile(path.join(root, 'OrderPackPrepGate.tsx'), 'utf8');
  const guided = await readFile(path.join(root, 'GuidedClerkPage.tsx'), 'utf8');
  assert.match(guides, /setClerkGuideSkippedToday/);
  assert.match(guides, /isClerkGuideSkippedToday/);
  assert.match(gate, /Don’t ask again for today/);
  assert.match(gate, /setClerkGuideSkippedToday/);
  assert.match(pack, /Don’t ask again for today/);
  assert.match(guided, /isClerkGuideSkippedToday/);
});

test('Locations tab has no clerk guide popup', async () => {
  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  assert.doesNotMatch(shell, /LOCATIONS_GUIDE/);
  assert.match(shell, /tab === 'locations'/);
});


test('clerk guides are hidden for admins and remain visible to clerks', async () => {
  const read = (file: string) => readFile(path.join(root, file), 'utf8');
  const app = await read('App.tsx');
  assert.equal((app.match(/<HideClerkGuidesContext\.Provider value=\{deskAccess !== 'staff' \|\| ordersOnly\}>/g) || []).length, 2);
  assert.match(await read('GuidedClerkPage.tsx'), /if \(!ready && !hideGuides\)/);
  assert.match(await read('TicketsPage.tsx'), /if \(showGuide && !hideGuides\)/);
  const orders = await read('appMode/AppOrders.tsx');
  assert.match(orders, /if \(showGuide && !hideGuides && !ordersOnly\)/);
  assert.equal((orders.match(/!packPrepReady && !hideGuides/g) || []).length, 2);
  assert.match(await read('ReceiveRulesGate.tsx'), /const step = hideGuides \? 'choose' : selectedStep/);
});
