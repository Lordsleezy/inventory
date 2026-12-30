import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('pack list surfaces Working video next to Take photos', async () => {
  const row = await readFile(new URL('./AppOrderRow.tsx', import.meta.url), 'utf8');
  const ship = await readFile(new URL('./AppShipmentCard.tsx', import.meta.url), 'utf8');
  const orders = await readFile(new URL('./AppOrders.tsx', import.meta.url), 'utf8');
  const detail = await readFile(new URL('./AppShipmentDetail.tsx', import.meta.url), 'utf8');
  assert.match(row, /Working video/);
  assert.match(row, /PackWorkingVideoButton/);
  assert.doesNotMatch(row, /accept="video\/\*"/);
  assert.match(ship, /Working video/);
  assert.match(ship, /PackWorkingVideoButton/);
  assert.match(orders, /onOrderVideoFiles/);
  assert.match(orders, /saveOrderVideos/);
  assert.match(detail, /PackOrderPhotos/);
  assert.match(detail, /storeId/);
});
