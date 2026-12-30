import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('store phone Receive home keeps the same entry paths and hides clerk received-today', async () => {
  const home = await readFile(path.join(root, 'AppReceive.tsx'), 'utf8');
  const shell = await readFile(path.join(root, 'AppModeShell.tsx'), 'utf8');
  const css = await readFile(path.join(root, '..', 'floor-retail.css'), 'utf8');
  const wizard = await readFile(path.join(root, '..', 'ReceiveWizard.tsx'), 'utf8');

  assert.match(shell, /const storePhone = true/);
  assert.match(shell, /storePhone=\{storePhone\}/);
  assert.match(shell, /seeReceivedToday=\{fullAccess \|\| ownerAccess\}/);
  assert.match(home, /storePhoneMode = storePhone/);
  assert.match(home, /receive-retail/);
  assert.match(home, /Scan barcode/);
  assert.match(home, /Video scan/);
  assert.match(home, /Manual entry/);
  assert.match(home, /showReceivedToday \?/);
  assert.match(home, /storePhone \? seeReceivedToday : true/);
  const retailHome = home.slice(home.indexOf('if (storePhone)'), home.indexOf('return (\n    <div className="receive-home">'));
  assert.doesNotMatch(retailHome, /ManifestSearchBox/);
  assert.match(home, /ManifestSearchBox/);
  assert.match(home, /No barcode/);
  assert.match(wizard, /Is this it\?/);
  assert.match(wizard, /Is this the item\?/);
  assert.match(wizard, /Take a real photo/);
  assert.match(wizard, /Yes, that's it/);
  assert.match(css, /receive-retail-hero/);
  assert.match(css, /html\.paul-ui\.floor-retail \.receive-steps/);
  const desk = await readFile(path.join(root, '..', 'InventoryPage.tsx'), 'utf8');
  const app = await readFile(path.join(root, '..', 'App.tsx'), 'utf8');
  assert.match(desk, /AppReceive/);
  assert.match(desk, /seeReceivedToday=\{!staffTabs\}/);
  assert.match(desk, /In stock on the floor/);
  assert.doesNotMatch(desk, /FLOOR INVENTORY/);
  assert.match(app, /floor-retail/);
});
