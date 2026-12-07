import assert from 'node:assert/strict';
import { orderLocationLine } from './locationOrder.ts';

{
  const label = orderLocationLine('20-2-1', [
    { code: '20-2-1', bay_no: 20, row_no: 2, bin_no: 1, bay_name: 'Bay 2' },
  ]);
  assert.equal(label, 'BAY 2 · R2-B1');
}

{
  const label = orderLocationLine('22-3-2', [
    { code: '22-3-2', bay_no: 22, row_no: 3, bin_no: 2, bay_name: 'Bay 4' },
  ]);
  assert.equal(label, 'BAY 4 · R3-B2');
}

{
  // Without bay names, keep legacy raw bay_no labeling.
  assert.equal(orderLocationLine('20-2-1', []), 'BAY 20 · R2-B1');
}

{
  // Resolve Bay 2 from another slot in the same bay_no when the exact code is missing from choices.
  const label = orderLocationLine('20-2-1', [
    { code: '20-1-1', bay_no: 20, row_no: 1, bin_no: 1, bay_name: 'Bay 2' },
  ]);
  assert.equal(label, 'BAY 2 · R2-B1');
}

console.log('locationOrder.test.ts: ok');
