import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  planBayReassign,
  planBinReassign,
  remapBayCode,
  reassignRpcPairs,
  reassignTotals,
} from './locationReassign.ts';

describe('remapBayCode', () => {
  it('keeps row and bin when the bay number changes', () => {
    assert.equal(remapBayCode('3-2-1', 3, 12), '12-2-1');
    assert.equal(remapBayCode('3-2', 3, 12), '12-2');
  });

  it('rejects codes that are not from the source bay', () => {
    assert.equal(remapBayCode('4-1-1', 3, 12), null);
    assert.equal(remapBayCode('bad', 3, 12), null);
  });
});

describe('planBayReassign', () => {
  const locations = [
    { code: '3-1-1', bay_no: 3, stock: 4 },
    { code: '3-1-2', bay_no: 3, stock: 0 },
    { code: '3-2', bay_no: 3, stock: 2 },
    { code: '12-1-1', bay_no: 12, stock: 0 },
    { code: '12-2', bay_no: 12, stock: 0 },
  ];

  it('maps stocked slots onto matching destination slots', () => {
    const plan = planBayReassign(3, 12, locations);
    assert.deepEqual(plan.pairs, [
      { from: '3-1-1', to: '12-1-1', stock: 4 },
      { from: '3-2', to: '12-2', stock: 2 },
    ]);
    assert.equal(plan.blocked.length, 0);
    assert.deepEqual(reassignTotals(plan.pairs), { bins: 2, units: 6 });
    assert.deepEqual(reassignRpcPairs(plan.pairs), [
      { from: '3-1-1', to: '12-1-1' },
      { from: '3-2', to: '12-2' },
    ]);
  });

  it('blocks slots when the destination bay is missing that bin', () => {
    const plan = planBayReassign(3, 12, [
      { code: '3-1-3', bay_no: 3, stock: 1 },
      { code: '12-1-1', bay_no: 12, stock: 0 },
    ]);
    assert.equal(plan.pairs.length, 0);
    assert.deepEqual(plan.blocked, [{ code: '3-1-3', stock: 1, reason: 'destination_missing' }]);
  });

  it('refuses the same bay', () => {
    const plan = planBayReassign(3, 3, locations);
    assert.equal(plan.pairs.length, 0);
    assert.equal(plan.blocked[0]?.reason, 'same_bay');
  });
});

describe('planBinReassign', () => {
  it('moves one stocked bin onto another', () => {
    assert.deepEqual(planBinReassign('3-1-1', '12-1-1', 5), {
      pair: { from: '3-1-1', to: '12-1-1', stock: 5 },
      blocked: null,
    });
  });

  it('refuses the same bin', () => {
    assert.deepEqual(planBinReassign('3-1-1', '3-1-1', 2), {
      pair: null,
      blocked: { code: '3-1-1', stock: 2, reason: 'same_bin' },
    });
  });
});
