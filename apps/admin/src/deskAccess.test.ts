import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSOCIATE_LINKS,
  OWNER_DESK_GROUPS,
  OWNER_JUMP_LINKS,
  deskAllowedPages,
  deskNavGroups,
  deskRoleLabel,
  resolveDeskAccess,
  viewerIsOrdersOnly,
} from './deskNav.ts';

test('owner desk groups match Sell / Stock / Money / System', () => {
  const labels = OWNER_DESK_GROUPS.map((g) => g.label);
  assert.deepEqual(labels, ['Sell', 'Stock', 'Money', 'System']);
  const pages = OWNER_DESK_GROUPS.flatMap((g) => g.links.map((l) => l.page));
  assert.ok(pages.includes('cameras'));
  assert.ok(pages.includes('manifests'));
  assert.ok(!pages.includes('sales'));
});

test('resolveDeskAccess: portal_admins is the explicit admin grant', () => {
  assert.equal(resolveDeskAccess('owner', true), 'admin');
  assert.equal(resolveDeskAccess('staff', true), 'admin');
  assert.equal(resolveDeskAccess('manager', true), 'admin');
  assert.equal(resolveDeskAccess(null, true), 'admin');
  assert.equal(resolveDeskAccess('owner', false), 'owner');
  assert.equal(resolveDeskAccess('manager', false), 'admin');
  assert.equal(resolveDeskAccess('staff', false), 'staff');
  assert.equal(resolveDeskAccess(null, false), 'staff');
  assert.equal(resolveDeskAccess('', false), 'staff');
  assert.equal(resolveDeskAccess('clerk', false), 'staff');
});

test('owner nav uses grouped sidebar', () => {
  const groups = deskNavGroups('owner');
  assert.equal(groups, OWNER_DESK_GROUPS);
  assert.equal(deskRoleLabel('owner'), 'Owner');
});

test('owner allowed pages include cameras and exclude channels', () => {
  const pages = deskAllowedPages('owner');
  assert.ok(pages);
  for (const page of ['reports', 'withdrawals', 'manifests', 'books', 'cameras', 'register', 'inventory', 'orders', 'tickets'] as const) {
    assert.ok(pages.includes(page), page);
  }
  for (const page of ['sales', 'returns', 'claims', 'ebay', 'depop', 'amazon', 'dropship', 'insights'] as const) {
    assert.equal(pages.includes(page), false, page);
  }
  assert.equal(deskAllowedPages('admin'), null);
});

test('Jacob and Brooke staff can open Safe, other staff cannot', () => {
  assert.equal(deskAllowedPages('staff')?.includes('withdrawals'), false);
  assert.equal(deskAllowedPages('staff', { safeCash: true })?.includes('reports'), false);
  assert.equal(deskAllowedPages('staff', { safeCash: true })?.includes('withdrawals'), true);
  assert.equal(deskAllowedPages('staff')?.includes('receipts'), false);
  assert.equal(deskAllowedPages('staff', { safeCash: true })?.includes('receipts'), true);
  const labels = deskNavGroups('staff', { safeCash: true }).flatMap((g) => g.links.map((l) => l.label));
  assert.ok(labels.includes('Safe'));
  assert.ok(labels.includes('Receipts'));
  assert.equal(labels.includes('Numbers'), false);
  assert.deepEqual(deskNavGroups('staff').flatMap((g) => g.links.map((l) => l.label)), [
    'Register', 'Inventory', 'Receive', 'Orders', 'Shipping labels', 'Tickets', 'Settings',
  ]);
  assert.equal(deskAllowedPages('staff')?.includes('locations'), false);
  assert.equal(deskAllowedPages('staff')?.includes('audit'), false);
});

test('owner jump grid has six outline destinations', () => {
  assert.equal(OWNER_JUMP_LINKS.length, 6);
  assert.deepEqual(
    OWNER_JUMP_LINKS.map((l) => l.label),
    ['Numbers', 'Reports', 'Safe', 'Manifests', 'Cameras', 'Locations'],
  );
  assert.equal(ASSOCIATE_LINKS.length, 7);
});

test('clock login 2222 gets Home, Orders, Tickets, and Settings', () => {
  assert.equal(viewerIsOrdersOnly('2222@staff.floor.local'), true);
  assert.equal(viewerIsOrdersOnly('1111@staff.floor.local'), false);
  assert.deepEqual(deskAllowedPages('staff', { ordersOnly: true }), ['home', 'orders', 'tickets', 'settings']);
  assert.deepEqual(deskNavGroups('staff', { ordersOnly: true }).flatMap((g) => g.links.map((l) => l.label)), ['Orders', 'Tickets', 'Settings']);
  for (const page of ['register', 'inventory', 'withdrawals', 'receipts', 'reports'] as const) {
    assert.equal(deskAllowedPages('staff', { ordersOnly: true })?.includes(page), false, page);
  }
});
