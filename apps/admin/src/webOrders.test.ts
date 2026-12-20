import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPortalWebOrders } from './webOrders.ts';

test('overlapping order loads share one portal_web_orders request', async () => {
  let calls = 0;
  let release: (value: { data: unknown[]; error: null }) => void = () => undefined;
  const pending = new Promise<{ data: unknown[]; error: null }>((resolve) => { release = resolve; });
  const client = {
    rpc(name: string, args: { p_days: number }) {
      calls += 1;
      assert.equal(name, 'portal_web_orders');
      assert.equal(args.p_days, 400);
      return pending;
    },
  };
  const first = loadPortalWebOrders(client as never);
  const second = loadPortalWebOrders(client as never);
  release({ data: [{ id: '1' }], error: null });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.deepEqual(a.data, [{ id: '1' }]);
  assert.equal(b, a);
  const third = await loadPortalWebOrders(client as never);
  assert.equal(calls, 2);
  assert.deepEqual(third.data, [{ id: '1' }]);
});
