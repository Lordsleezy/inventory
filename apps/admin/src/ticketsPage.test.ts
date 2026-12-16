import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('Tickets page covers the three desk kinds and queue actions', async () => {
  const src = await readFile(path.join(root, 'TicketsPage.tsx'), 'utf8');
  assert.match(src, /cant_scan/);
  assert.match(src, /technical/);
  assert.match(src, /other/);
  assert.match(src, /portal_desk_ticket_list/);
  assert.match(src, /portal_desk_ticket_create/);
  assert.match(src, /portal_desk_ticket_set_status/);
  assert.match(src, /Can't scan/);
  assert.match(src, /Technical/);
  assert.match(src, /Order issue/);
  assert.match(src, /Receive issue/);
  assert.match(src, /Other/);
  assert.match(src, /order_issue/);
});

test('desk tickets migration exposes list/create/status RPCs', async () => {
  const mig = await readFile(
    path.join(root, '..', '..', '..', 'supabase', 'migrations', '20261231172000_desk_tickets.sql'),
    'utf8',
  );
  assert.match(mig, /create table if not exists public\.desk_tickets/);
  assert.match(mig, /portal_desk_ticket_list/);
  assert.match(mig, /portal_desk_ticket_create/);
  assert.match(mig, /portal_desk_ticket_set_status/);
  assert.match(mig, /cant_scan/);
  assert.match(mig, /technical/);
  assert.match(mig, /'other'/);
});

test('Tickets is a desk page and lives under phone More, not the tab bar', async () => {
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
  assert.match(shell, /morePage === 'audit'/);
  assert.doesNotMatch(shell, /id: 'tickets'/);
  assert.doesNotMatch(shell, /id: 'audit'/);
  assert.match(more, /setPage\('tickets'\)/);
  assert.match(more, /setPage\('audit'\)/);
});
