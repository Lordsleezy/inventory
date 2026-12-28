import assert from 'node:assert/strict';
import { orderLocationCompare, orderLocationLine, orderPickCodes } from './locationOrder.ts';

const choices = [
  { code: '16-1-4', bay_no: 16, row_no: 1, bin_no: 4, bay_name: 'Old 16' },
  { code: '19-1-1', bay_no: 19, row_no: 1, bin_no: 1, bay_name: 'Bay 1' },
  { code: '22-1-1', bay_no: 22, row_no: 1, bin_no: 1, bay_name: 'Bay 4' },
  { code: '18-1-1', bay_no: 18, row_no: 1, bin_no: 1, bay_name: 'Old 18' },
  { code: '9-1-1', bay_no: 9, row_no: 1, bin_no: 1, bay_name: 'Large Items' },
];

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

{
  assert.ok(orderLocationCompare('19-1-1', '16-1-4', choices) < 0);
  assert.ok(orderLocationCompare('22-1-1', '18-1-1', choices) < 0);
  assert.ok(orderLocationCompare('16-1-4', '9-1-1', choices) < 0);
}

{
  assert.deepEqual(orderPickCodes(['18-1-1', '22-1-1'], choices, '22-1-1'), ['22-1-1', '18-1-1']);
  assert.deepEqual(orderPickCodes(['18-1-1', '22-1-1'], choices), ['22-1-1', '18-1-1']);
}

{
  const withStore = [
    { code: '1-1', bay_no: 1, row_no: 1, bin_no: null, bay_name: 'In Store' },
    ...choices,
  ];
  assert.deepEqual(orderPickCodes(['1-1', '22-1-1', '19-1-1'], withStore), ['19-1-1', '22-1-1', '1-1']);
  assert.deepEqual(orderPickCodes(['1-1', '22-1-1', '19-1-1'], withStore, '1-1'), ['19-1-1', '22-1-1', '1-1']);
  assert.deepEqual(orderPickCodes(['1-1', '22-1-1', '19-1-1'], withStore, '22-1-1'), ['22-1-1', '19-1-1', '1-1']);
  assert.deepEqual(orderPickCodes(['1-1', '9-1-1'], withStore), ['9-1-1', '1-1']);
  assert.deepEqual(orderPickCodes(['1-1'], withStore, '1-1'), ['1-1']);
}

console.log('locationOrder.test.ts: ok');
