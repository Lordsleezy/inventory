import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('hand-entered Depop and Mercari sales end the eBay listing immediately', () => {
  const depop = readFileSync(new URL('./DepopSalePanel.tsx', import.meta.url), 'utf8');
  const mercari = readFileSync(new URL('./MercariSalePanel.tsx', import.meta.url), 'utf8');
  const sale = readFileSync(new URL('./register/sale.ts', import.meta.url), 'utf8');
  assert.match(depop, /withdrawListingsAfterSale\(\[unit\.sku\]\)/);
  assert.match(mercari, /withdrawListingsAfterSale\(\[unit\.sku\]\)/);
  assert.match(sale, /ebay-withdraw/);
  assert.match(sale, /if \(!res\.ok\) failed\.push\(sku\)/);
});

test('eBay sync ends open delist tasks before the order poll and runs at 10 AM and 10 PM Pacific', () => {
  const sync = readFileSync(new URL('../../../netlify/functions/ebay-sync.mjs', import.meta.url), 'utf8');
  const toml = readFileSync(new URL('../../../netlify.toml', import.meta.url), 'utf8');
  const withdrawAt = sync.indexOf('await withdrawOpenEbayTasks()');
  const pollAt = sync.indexOf('await pollAllStores()');
  assert.ok(withdrawAt > 0 && pollAt > withdrawAt);
  assert.match(sync, /isEbaySyncWindow/);
  assert.match(sync, /outside 10 AM and 10 PM Pacific/);
  assert.match(toml, /\[functions\."ebay-sync"\]\n {2}schedule = "0 5,6,17,18 \* \* \*"\n {2}timeout = 60/);
});
