import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { FLOOR_APPS, PAGE_APPS, safeReturnPath, suiteDestination, type FloorApp } from './appRegistry.ts';

const all = Object.fromEntries(Object.keys(FLOOR_APPS).map(key => [key, 'all'])) as Record<FloorApp, 'all'>;

test('every current page has an owning app', () => {
  const source = readFileSync(new URL('../navigation.ts', import.meta.url), 'utf8');
  const union = source.split('export type MainPage =')[1].split(';')[0];
  const pages = [...union.matchAll(/'([^']+)'/g)].map(match => match[1]).sort();
  assert.deepEqual(Object.keys(PAGE_APPS).sort(), pages);
});

test('disabled apps and admin pilots preserve existing screens', () => {
  assert.equal(suiteDestination('/?page=orders', {}, 'admin'), null);
  assert.equal(suiteDestination('/?page=orders', { orders: 'admin' }, 'staff'), null);
  assert.equal(suiteDestination('/?page=orders', { orders: 'admin' }, 'owner'), null);
  assert.equal(suiteDestination('/?page=orders', { orders: 'admin' }, 'admin'), '/orders/?page=orders');
});

test('legacy links retain their destination and parameters', () => {
  assert.equal(suiteDestination('/?page=audit', all, 'staff'), '/locations/?page=audit');
  assert.equal(suiteDestination('/?page=inventory&inv=receive&kiosk=1', all, 'admin'), '/inventory/?page=inventory&kiosk=1&inventoryTab=receive');
  assert.equal(suiteDestination('/?page=payouts', all, 'admin'), '/numbers/?page=reports&tab=payouts');
  assert.equal(suiteDestination('/#locations', all, 'staff'), '/locations/?page=locations');
  assert.equal(suiteDestination('/#page=inventory&inventoryTab=receive', all, 'staff'), '/inventory/?page=inventory&inventoryTab=receive');
  assert.equal(suiteDestination('/?page=orders&sku=12554', all, 'staff'), '/orders/?page=orders&sku=12554');
});

test('authentication and integration callbacks remain in the original entry', () => {
  for (const href of [
    '/?page=orders&code=abc',
    '/?page=orders#access_token=abc',
    '/?ebay=1',
    '/?page=settings&error=denied',
    '/',
  ]) assert.equal(suiteDestination(href, all, 'admin'), null);
});

test('return links stay within Floor', () => {
  assert.equal(safeReturnPath('/orders/?page=orders'), '/orders/?page=orders');
  for (const value of ['https://example.com', '//example.com', '/\\example.com', '/api/floor/test', 'javascript:alert(1)', '/orders/../../api/test']) {
    assert.equal(safeReturnPath(value), '/');
  }
});
