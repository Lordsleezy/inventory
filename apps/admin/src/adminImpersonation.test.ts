import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('admins can open any staff account without that person password', async () => {
  const employees = await readFile(path.join(root, '..', '..', '..', 'netlify', 'functions', 'employees.mjs'), 'utf8');
  const settings = await readFile(path.join(root, 'SettingsPage.tsx'), 'utf8');
  const app = await readFile(path.join(root, 'App.tsx'), 'utf8');
  assert.match(employees, /action === "openAccount"/);
  assert.match(employees, /generateLink/);
  assert.match(employees, /hashed_token/);
  assert.doesNotMatch(employees, /openAccount[\s\S]{0,400}password/);
  assert.match(settings, /Open account/);
  assert.match(settings, /openAccount/);
  assert.match(settings, /verifyOtp/);
  assert.match(app, /Return to admin/);
  assert.match(app, /readAdminReturn/);
});

test('clock login 2222 skips guideline boxes the same way admins do', async () => {
  const app = await readFile(path.join(root, 'App.tsx'), 'utf8');
  const orders = await readFile(path.join(root, 'appMode', 'AppOrders.tsx'), 'utf8');
  const shell = await readFile(path.join(root, 'appMode', 'AppModeShell.tsx'), 'utf8');
  assert.equal((app.match(/<HideClerkGuidesContext\.Provider value=\{deskAccess !== 'staff' \|\| ordersOnly\}>/g) || []).length, 2);
  assert.match(shell, /ordersOnly=\{ordersOnly\}/);
  assert.match(orders, /ordersOnly/);
  assert.match(orders, /showGuide && !hideGuides && !ordersOnly/);
  assert.equal((orders.match(/!packPrepReady && !hideGuides/g) || []).length, 2);
});
