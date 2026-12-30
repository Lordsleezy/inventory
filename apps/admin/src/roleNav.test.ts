import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DESK_GROUPS, deskAllowedPages, deskNavGroups, phoneTabIds, resolveDeskAccess } from './deskNav.ts';

const root = path.dirname(fileURLToPath(import.meta.url));

function labelsIn(src: string): string[] {
  return [...src.matchAll(/<Icon[^/]*\/>\s*([^<]+)/g)].map((m) => m[1].trim());
}

test('phone tab bar: admin, owner, and staff floor tabs', () => {
  assert.deepEqual(phoneTabIds('admin'), ['home', 'receive', 'register', 'orders', 'locations', 'more']);
  assert.deepEqual(phoneTabIds('owner'), ['home', 'receive', 'register', 'orders', 'locations', 'more']);
  assert.deepEqual(phoneTabIds('staff'), ['home', 'receive', 'register', 'orders', 'more']);
  assert.deepEqual(
    phoneTabIds('staff', { safeCash: !!1 }),
    ['home', 'receive', 'register', 'orders', 'more'],
  );
  assert.deepEqual(
    phoneTabIds('staff', { commission: !!1 }),
    ['home', 'receive', 'register', 'orders', 'commission', 'more'],
  );
  assert.deepEqual(
    phoneTabIds('staff', { safeCash: !!1, commission: !!1 }),
    ['home', 'receive', 'register', 'orders', 'commission', 'more'],
  );
  assert.deepEqual(
    phoneTabIds('admin', { paulUi: !!1 }),
    ['home', 'receive', 'register', 'orders', 'locations', 'more'],
  );
  assert.deepEqual(
    phoneTabIds('owner', { paulUi: !!1 }),
    ['home', 'receive', 'register', 'orders', 'locations', 'more'],
  );
  assert.deepEqual(
    phoneTabIds('staff', { paulUi: !!1 }),
    ['home', 'receive', 'register', 'orders', 'more'],
  );
  assert.ok(!phoneTabIds('admin').includes('shipping-labels'));
  assert.ok(!phoneTabIds('staff').includes('shipping-labels'));
  assert.ok(!phoneTabIds('staff').includes('locations'));
  assert.ok(phoneTabIds('admin').includes('locations'));
  assert.ok(phoneTabIds('owner').includes('locations'));
  assert.ok(!phoneTabIds('admin').includes('audit'));
  assert.ok(!phoneTabIds('admin').includes('tickets'));
  assert.ok(!phoneTabIds('staff').includes('audit'));
  assert.ok(!phoneTabIds('staff').includes('tickets'));
  assert.ok(!phoneTabIds('admin', { commission: !!1 }).includes('commission'));
  assert.ok(!phoneTabIds('staff', { safeCash: !!1 }).includes('commission'));
  assert.deepEqual(phoneTabIds('staff', { ordersOnly: !!1 }), ['home', 'orders', 'tickets', 'settings']);
  assert.ok(!phoneTabIds('staff', { ordersOnly: !!1 }).includes('more'));
  assert.ok(!phoneTabIds('staff', { ordersOnly: !!1 }).includes('register'));
  assert.ok(!phoneTabIds('staff', { ordersOnly: !!1 }).includes('receive'));
  assert.deepEqual(phoneTabIds('staff'), ['home', 'receive', 'register', 'orders', 'more']);
});

test('desktop nav: admin keeps channels and money, owner and staff do not', () => {
  const admin = deskNavGroups('admin').flatMap((g) => g.links.map((l) => l.label));
  const owner = deskNavGroups('owner').flatMap((g) => g.links.map((l) => l.label));
  const staff = deskNavGroups('staff').flatMap((g) => g.links.map((l) => l.label));
  for (const label of ['Live Sales', 'Returns', 'Claims', 'Receipts', 'eBay', 'Depop', 'Amazon', 'TikTok', 'Dropship', 'Connections', 'Insights', 'Logs']) {
    assert.ok(admin.includes(label), label);
    assert.equal(owner.includes(label), false, `owner leaked ${label}`);
    assert.equal(staff.includes(label), false, `staff leaked ${label}`);
  }
  assert.ok(admin.includes('Cameras'));
  assert.ok(owner.includes('Cameras'));
  assert.equal(staff.includes('Cameras'), false);
  assert.deepEqual(owner, ['Register', 'Orders', 'Shipping labels', 'Inventory', 'Receive', 'Manifests', 'Locations', 'Audit', 'Tickets', 'Numbers', 'Reports', 'Safe', 'Cameras', 'Settings']);
  assert.deepEqual(staff, ['Register', 'Inventory', 'Receive', 'Orders', 'Shipping labels', 'Tickets', 'Settings']);
  assert.equal(deskAllowedPages('staff')?.includes('locations'), false);
  assert.equal(deskAllowedPages('staff')?.includes('audit'), false);
  assert.equal(deskAllowedPages('staff')?.includes('shipping-labels'), true);
  assert.equal(deskAllowedPages('owner')?.includes('locations'), true);
  assert.equal(deskAllowedPages('owner')?.includes('audit'), true);
  assert.equal(deskNavGroups('admin'), DESK_GROUPS);
  assert.equal(deskAllowedPages('admin'), null);
  assert.equal(deskAllowedPages('owner')?.includes('ebay'), false);
  assert.equal(deskAllowedPages('owner')?.includes('cameras'), true);
  assert.equal(deskAllowedPages('staff')?.includes('reports'), false);
});

test('an account with no role never gets the admin desk', () => {
  for (const role of [null, undefined, '', 'clerk', 'associate', 'unknown']) {
    assert.equal(resolveDeskAccess(role, false), 'staff', String(role));
  }
  assert.equal(resolveDeskAccess('owner', true), 'admin');
  assert.equal(resolveDeskAccess('owner', false), 'owner');
  assert.equal(resolveDeskAccess('staff', false), 'staff');
});

test('phone More, inventory, orders, and item pages follow the same three desks', async () => {
  const more = await readFile(path.join(root, 'appMode', 'AppMore.tsx'), 'utf8');
  const home = more.slice(more.indexOf('export function AppMoreHome'), more.indexOf('export function AppMoreOther'));
  const adminMore = labelsIn(home.slice(home.indexOf('fullAccess ? ('), home.indexOf('ownerAccess ? (')));
  const ownerBlock = more.slice(more.indexOf('function OwnerMoreHome'), more.indexOf('export function AppMoreHome'));
  const ownerMore = [...ownerBlock.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
  const other = labelsIn(more.slice(more.indexOf('export function AppMoreOther'), more.indexOf('Rows from')));
  assert.deepEqual(adminMore, ['Live sales', 'Receipts', 'Register', 'Safe', 'Numbers', 'Payouts', 'Reports', 'Locations', 'Audit', 'Tickets', 'Returns', 'Claims', 'Other']);
  assert.match(more, /PaulMoreDash/);
  assert.deepEqual(ownerMore, ['Manifests', 'Locations', 'Audit', 'Tickets', 'Numbers', 'Payouts', 'Reports', 'Safe', 'Cameras', 'Settings']);
  const staffMore = home.slice(home.indexOf(') : staffSession ? ('));
  assert.doesNotMatch(staffMore, /setPage\('audit'\)/);
  assert.doesNotMatch(staffMore, /setPage\('shipping-labels'\)/);
  assert.doesNotMatch(staffMore, /Locations/);
  assert.match(staffMore, /setPage\('tickets'\)/);
  for (const label of ['eBay', 'Amazon', 'TikTok', 'Depop', 'Connections & sync', 'Dropship', 'Insights']) {
    assert.ok(other.includes(label), label);
    assert.equal(ownerMore.includes(label), false, `owner More leaked ${label}`);
  }

  const inventory = await readFile(path.join(root, 'appMode', 'AppInventory.tsx'), 'utf8');
  assert.match(inventory, /\['in-stock', 'In stock'\]/);
  assert.match(inventory, /\['sold', 'Sold'\]/);
  assert.match(inventory, /\['defective', 'Defective'\]/);
  assert.match(inventory, /staffMode\s*\n\s*\? <span className="price">Sold/);
  assert.match(inventory, /fullAccess && \(/);

  const orders = await readFile(path.join(root, 'appMode', 'AppOrders.tsx'), 'utf8');
  // Paul uses the same stage tabs as admin (guide + Packaged/Shipped/Delivered restored).
  assert.doesNotMatch(orders, /paulUi \? \[/);
  const adminOrders = orders.slice(orders.indexOf('isAdmin ? ['), orders.indexOf('] : [\n          [\'verifyWeight\''));
  const staffOrders = orders.slice(orders.indexOf("] : [\n          ['verifyWeight', 'Verify weight', shipmentBuckets.verifyWeight.length],\n          ['toShip'"), orders.indexOf(']) as [Seg'));
  for (const label of ['Needs review', 'Needs label', 'Shipped', 'Delivered', 'Canceled', 'Packaged', 'Verify weight', 'To ship']) {
    assert.match(adminOrders, new RegExp(label));
  }
  for (const label of ['Needs review', 'Needs label', 'Shipped', 'Delivered', 'Canceled']) {
    assert.doesNotMatch(staffOrders, new RegExp(label));
  }
  assert.match(staffOrders, /To ship/);
  assert.match(staffOrders, /Packaged/);
  assert.match(orders, /hideMoney=\{!isAdmin\}/);
  assert.match(orders, /Orders · \{SEG_SHORT\[seg\]\}/);

  const item = await readFile(path.join(root, 'appMode', 'AppItemDetail.tsx'), 'utf8');
  assert.match(item, /staffMode \? 'staff_inventory_detail' : 'portal_inventory_detail'/);
  const deskInventory = await readFile(path.join(root, 'InventoryPage.tsx'), 'utf8');
  assert.match(deskInventory, /associateBrowseOnly \? 'staff_inventory_detail' : 'portal_inventory_detail'/);
  assert.match(item, /const cost = !staffMode && unit\?\.acquisition_cost_cents/);
  assert.match(item, /const profit = !moneyHidden && !staffMode \? profitAfterFeesCents/);

  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  assert.match(shell, /staffMode=\{!fullAccess\}/);
  assert.match(shell, /isAdmin=\{fullAccess\}/);
  assert.match(shell, /phoneTabIds\(deskKind/);
  assert.match(shell, /ordersOnly && \(/);
  assert.match(shell, /data-tab="settings"/);
});

test('admin membership is an explicit portal_admins row, and Steve is not one', async () => {
  const dir = path.join(root, '..', '..', '..', 'supabase', 'migrations');
  const names = (await readFile(path.join(dir, '20261228150000_restore_admin_desk.sql'), 'utf8'));
  assert.match(names, /f17e6163-b10a-4fe1-a373-75c0094e5363/);
  assert.match(names, /steve@steve\.com/);
  assert.match(names, /delete from public\.portal_admins/);
  assert.doesNotMatch(names, /portal_is_admin/);
});
