import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ticketChannel, ticketOrderNumber, ticketView, ticketWhen } from './ticketView.ts';
import { weightTicketBody } from './weightOrderTicket.ts';

const root = path.dirname(fileURLToPath(import.meta.url));

test('Tickets page files only the four live kinds', async () => {
  const src = await readFile(path.join(root, 'TicketsPage.tsx'), 'utf8');
  assert.match(src, /cant_scan/);
  assert.match(src, /technical/);
  assert.match(src, /other/);
  assert.match(src, /portal_desk_ticket_list/);
  assert.match(src, /portal_desk_ticket_create/);
  assert.match(src, /portal_desk_ticket_set_status/);
  assert.match(src, /portal_desk_ticket_list_mine/);
  assert.match(src, /portal_desk_ticket_followup/);
  assert.match(src, /canManageQueue/);
  assert.match(src, /My tickets/);
  assert.match(src, /Send follow-up/);
  assert.match(src, /Can't scan/);
  assert.match(src, /Technical/);
  assert.match(src, /Order issue/);
  assert.match(src, /Other/);
  assert.match(src, /order_issue/);
  // Create UI no longer offers the expanded kinds from #664.
  assert.doesNotMatch(src, /id: 'receive_issue'/);
  assert.doesNotMatch(src, /id: 'inventory_issue'/);
  assert.doesNotMatch(src, /id: 'location_issue'/);
  assert.doesNotMatch(src, /id: 'audit_issue'/);
  assert.doesNotMatch(src, /id: 'register_issue'/);
  // History labels remain for older rows.
  assert.match(src, /KIND_LABELS/);
  assert.match(src, /Receive issue/);
});

test('desk tickets migrations expose list/create/status and v2 create kinds', async () => {
  const mig = await readFile(
    path.join(root, '..', '..', '..', 'supabase', 'migrations', '20261231172000_desk_tickets.sql'),
    'utf8',
  );
  const v2 = await readFile(
    path.join(root, '..', '..', '..', 'supabase', 'migrations', '20261231174000_desk_ticket_kinds_v2.sql'),
    'utf8',
  );
  assert.match(mig, /create table if not exists public\.desk_tickets/);
  assert.match(mig, /portal_desk_ticket_list/);
  assert.match(mig, /portal_desk_ticket_create/);
  assert.match(mig, /portal_desk_ticket_set_status/);
  const mine = await readFile(
    path.join(root, '..', '..', '..', 'supabase', 'migrations', '20261231175000_desk_ticket_clerk_mine.sql'),
    'utf8',
  );
  assert.match(mine, /portal_desk_ticket_list_mine/);
  assert.match(mine, /portal_desk_ticket_followup/);
  assert.match(mine, /portal_is_admin\(\)/);
  assert.match(mine, /desk_ticket_followups/);
  assert.match(v2, /'cant_scan', 'technical', 'order_issue', 'other'/);
  assert.doesNotMatch(v2, /receive_issue/);
});

test('Tickets is a desk page, stays under phone More for clerks, and is a tab for clock login 2222', async () => {
  const nav = await readFile(path.join(root, 'navigation.ts'), 'utf8');
  const desk = await readFile(path.join(root, 'deskNav.ts'), 'utf8');
  const app = await readFile(path.join(root, 'App.tsx'), 'utf8');
  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  const more = await readFile(path.join(root, 'appMode', 'AppMore.tsx'), 'utf8');
  assert.match(nav, /'tickets'/);
  assert.match(desk, /page: 'tickets', label: 'Tickets'/);
  assert.doesNotMatch(desk, /admin: \[[^\]]*tickets/);
  assert.doesNotMatch(desk, /staff: \[[^\]]*tickets/);
  assert.match(app, /TicketsPage/);
  assert.match(app, /page === 'tickets'/);
  assert.match(shell, /morePage === 'tickets'/);
  assert.match(shell, /canManageQueue=\{fullAccess\}/);
  assert.match(app, /canManageQueue=\{fullAccess\}/);
  assert.match(shell, /morePage === 'audit'/);
  assert.match(shell, /fullAccess \|\| ownerAccess\) && morePage === 'audit'/);
  assert.match(shell, /id: 'tickets'/);
  assert.match(shell, /data-tab="tickets"/);
  assert.doesNotMatch(shell, /id: 'audit'/);
  assert.match(more, /setPage\('tickets'\)/);
  assert.match(more, /setPage\('audit'\)/);
  assert.doesNotMatch(more, /setPage\('shipping-labels'\)/);
  // Phone tickets scroll inside the stack (body scroll is locked in app mode).
  assert.match(shell, /morePage === 'tickets'[\s\S]*?app-stack[\s\S]*?TicketsPage/m);
});

test('weight tickets read as a headline, item, and note', () => {
  const orderId = '99abb6d8-eb2d-41d4-ad51-ace3903909de';
  const body = weightTicketBody({ reason: 'condition', orderId, sku: '90991', title: 'Desk lamp', note: 'Cracked base\nBox is fine' });
  for (const known of [undefined, 'Desk lamp']) {
    assert.deepEqual(ticketView(body, '90991', known), {
      headline: 'Condition doesn’t match the listing',
      source: 'Verify weight',
      note: 'Cracked base\nBox is fine',
      itemTitle: 'Desk lamp',
      sku: '90991',
      orderId,
      fromWeight: !!1,
    });
  }
  const missing = ticketView(weightTicketBody({ reason: 'missing', orderId, sku: 'UNMATCHED', title: 'Lamp' }), 'UNMATCHED');
  assert.equal(missing.headline, 'Can’t find the item');
  assert.equal(missing.sku, '');
  assert.equal(missing.note, '');
});

test('typed tickets keep their text as written', () => {
  const view = ticketView('Printer is jammed\nOrder 12', ' 11123 ');
  assert.equal(view.fromWeight, !!0);
  assert.equal(view.note, 'Printer is jammed\nOrder 12');
  assert.equal(view.sku, '11123');
  assert.equal(view.orderId, '');
});

test('tickets show readable order numbers, channels, and times', () => {
  const id = '99abb6d8-eb2d-41d4-ad51-ace3903909de';
  assert.equal(ticketOrderNumber('', id), '');
  assert.equal(ticketOrderNumber('12-345', id), '12-345');
  assert.equal(ticketChannel('ebay'), 'eBay');
  assert.equal(ticketChannel(null), 'Website');
  const now = new Date('2026-12-30T07:50:00Z');
  assert.match(ticketWhen('2026-12-30T07:44:00Z', now), /^Today, 11:44\sPM$/);
  assert.match(ticketWhen('2026-12-28T17:05:00Z', now), /^Yesterday, 9:05\sAM$/);
  assert.match(ticketWhen('2026-12-20T17:05:00Z', now), /^Dec 20, 9:05\sAM$/);
});

test('tickets can open their order on phone and desktop', async () => {
  for (const file of ['App.tsx', path.join('appMode', 'AppModeShell.tsx')]) {
    const src = await readFile(path.join(root, file), 'utf8');
    assert.match(src, /onOpenOrder=/);
    assert.match(src, /focusOrderId=\{focusOrderId\}/);
  }
});

test('View order follows held orders into Needs review', async () => {
  assert.match(await readFile(path.join(root, 'TicketsPage.tsx'), 'utf8'), /orderQueue\(order\)/);
  const desk = await readFile(path.join(root, 'OrdersPage.tsx'), 'utf8');
  assert.match(desk, /const stage = orderQueue\(hit\)/);
  assert.match(desk, /stage === 'needsReview'/);
});
