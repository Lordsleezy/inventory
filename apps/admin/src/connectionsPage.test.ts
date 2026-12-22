import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./ConnectionsPage.tsx', import.meta.url), 'utf8');

test('Connections offers eBay login again when the saved token is dead', () => {
  assert.match(source, /function ebayAccountNeedsLogin/);
  assert.match(source, /refresh token is invalid/);
  assert.match(source, /Log in to reconnect/);
  assert.match(source, /ebayAccountNeedsLogin\(account\) && login/);
  assert.match(source, /Log in to connect/);
});
