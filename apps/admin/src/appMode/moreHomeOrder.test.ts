import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));

test('More home lists primary links in the phone order ending with Other', async () => {
  const src = await readFile(path.join(root, 'AppMore.tsx'), 'utf8');
  const home = src.slice(src.indexOf('export function AppMoreHome'), src.indexOf('export function AppMoreOther'));
  const admin = home.slice(home.indexOf('{fullAccess ? ('), home.indexOf(') : ownerAccess ? ('));
  const labels = [...admin.matchAll(/Icon tone="[^"]+" \/>([^<]+)</g)].map((m) => m[1].trim());
  assert.deepEqual(labels, ['Live sales', 'Receipts', 'Register', 'Safe', 'Numbers', 'Payouts', 'Reports', 'Locations', 'Audit', 'Tickets', 'Returns', 'Claims', 'Other']);
});

test('Paul More is a grouped dashboard, not a flat Settings list', async () => {
  const dash = await readFile(path.join(root, 'PaulMoreDash.tsx'), 'utf8');
  assert.match(dash, /Money/);
  assert.match(dash, /Floor/);
  assert.match(dash, /Support/);
  assert.match(dash, /Live sales/);
  assert.match(dash, /paul-more-hero/);
  assert.match(dash, /paul-more-hero-row-3/);
  assert.match(dash, /no payouts requested/);
  assert.match(dash, /payouts requested/);
  assert.match(dash, /Tickets/);
  assert.doesNotMatch(dash, /Shipping labels/);
  assert.doesNotMatch(dash, /tickets today/);
  assert.doesNotMatch(dash, /app-more-link/);
});

test('Owner More lists money and system extras', async () => {
  const src = await readFile(path.join(root, 'AppMore.tsx'), 'utf8');
  const owner = src.slice(src.indexOf('function OwnerMoreHome'), src.indexOf('export function AppMoreHome'));
  const labels = [...owner.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(labels, ['Manifests', 'Locations', 'Audit', 'Tickets', 'Numbers', 'Payouts', 'Reports', 'Safe', 'Cameras', 'Settings']);
});

test('Staff More lists Tickets under More, without Audit or Shipping labels', async () => {
  const src = await readFile(path.join(root, 'AppMore.tsx'), 'utf8');
  const home = src.slice(src.indexOf('export function AppMoreHome'), src.indexOf('export function AppMoreOther'));
  const staff = home.slice(home.indexOf(') : staffSession ? ('));
  assert.doesNotMatch(staff, /setPage\('shipping-labels'\)/);
  assert.doesNotMatch(staff, /setPage\('audit'\)/);
  assert.match(staff, /setPage\('tickets'\)/);
  assert.match(staff, /setPage\('settings'\)/);
  assert.doesNotMatch(staff, /Shipping labels/);
  assert.doesNotMatch(staff, /Audit/);
  assert.match(staff, /Tickets/);
});

test('Other page keeps marketplace and leftover admin links', async () => {
  const src = await readFile(path.join(root, 'AppMore.tsx'), 'utf8');
  const other = src.slice(src.indexOf('export function AppMoreOther'), src.indexOf('export function AppLiveSales'));
  for (const label of ['eBay', 'Amazon', 'TikTok', 'Depop', 'Connections & sync', 'Dropship', 'Insights', 'Manifests', 'Settings']) {
    assert.match(other, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
