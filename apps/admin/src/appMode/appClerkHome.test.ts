import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('clerk phone Home shows current payout only for Jacob and Brooke', async () => {
  const home = await readFile(path.join(root, 'AppClerkHome.tsx'), 'utf8');
  const shell = await readFile(path.join(root, 'AppModeShell.tsx'), 'utf8');

  assert.match(home, /viewerIsJacob/);
  assert.match(home, /viewerIsBrooke/);
  assert.match(home, /showsOwnPayout/);
  assert.match(home, /loadMyPayoutDue/);
  assert.match(home, /Current payout due/);
  assert.match(home, /formatPayoutDue/);
  assert.match(shell, /AppClerkHome/);
  assert.match(shell, /const storePhone = true/);
  assert.match(shell, /classList.add\('app-mode', 'dark', 'floor-store-phone'\)/);
  assert.match(shell, /storePhone=\{storePhone\}/);
  assert.match(shell, /Find a unit, receive stock, or open an order/);
  assert.doesNotMatch(home, /onOpenLocations/);
  assert.doesNotMatch(home, /Bays and shelves/);
  assert.match(home, /HomeAccountMenu/);
  assert.match(shell, /onOpenSettings=\{\(\) => openMorePage\('settings'\)\}/);
});

test('home initials open a menu with Settings and Sign out', async () => {
  const menu = await readFile(path.join(root, 'HomeAccountMenu.tsx'), 'utf8');
  assert.match(menu, /Settings/);
  assert.match(menu, /Sign out/);
  assert.match(menu, /signOut\(\{ scope: 'local' \}\)/);
});

test('Receive barcode scanner uses a rectangle with four corners and a red line', async () => {
  const scanner = await readFile(path.join(root, '..', 'ReceiveBarcodeScanner.tsx'), 'utf8');
  const css = await readFile(path.join(root, '..', 'style.css'), 'utf8');

  assert.match(scanner, /receive-scanner-corner is-tl/);
  assert.match(scanner, /receive-scanner-corner is-tr/);
  assert.match(scanner, /receive-scanner-corner is-bl/);
  assert.match(scanner, /receive-scanner-corner is-br/);
  assert.match(scanner, /receive-scanner-line/);
  assert.match(css, /html\.paul-ui\.floor-retail \.receive-scanner-corner/);
  assert.match(css, /background:#e10600/);
  const retail = await readFile(path.join(root, '..', 'floor-retail.css'), 'utf8');
  assert.match(retail, /html\.paul-ui\.floor-retail/);
  assert.doesNotMatch(retail, /(^|[,\n])html\.paul-ui(?!\.floor-retail)/m);
});
