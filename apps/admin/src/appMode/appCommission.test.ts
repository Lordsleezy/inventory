import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('Brooke phone Commission tab is phone-only and amount-only', async () => {
  const shell = await readFile(path.join(root, 'AppModeShell.tsx'), 'utf8');
  const app = await readFile(path.join(root, '..', 'App.tsx'), 'utf8');
  const commission = await readFile(path.join(root, 'AppCommission.tsx'), 'utf8');
  const deskNav = await readFile(path.join(root, '..', 'deskNav.ts'), 'utf8');

  assert.match(app, /viewerIsBrooke/);
  assert.match(app, /brookeCommissionOnly/);
  assert.match(app, /commissionTab=\{brookeCommissionOnly\}/);
  assert.doesNotMatch(app, /commissionTab=\{safeCashOnly\}/);

  assert.match(shell, /commissionTab/);
  assert.match(shell, /showCommission/);
  assert.match(shell, /AppCommission/);
  assert.match(shell, /label: 'Commission'/);
  assert.match(shell, /phoneTabIds\(deskKind, \{ safeCash: cashTab, commission: showCommission \}\)/);

  assert.match(deskNav, /opts\?\.commission/);
  assert.match(deskNav, /'commission'/);

  assert.match(commission, /loadMyPayoutDue/);
  assert.match(commission, /formatPayoutDue/);
  assert.match(commission, /app-commission-amount/);
  assert.doesNotMatch(commission, /Current payout due/);
  assert.doesNotMatch(commission, /Safe/);
  assert.doesNotMatch(commission, /Receipts/);
});
