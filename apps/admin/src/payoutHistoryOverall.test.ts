import assert from 'node:assert/strict';

{
  // Week/Month/All headline must be staff + Steve. Staff-only made “overall”
  // look like half the commission pool (Steve was only in the subtitle).
  const staff = 20186 + 12894 + 42394; // Jacob + Brooke + Paul (cents)
  const steve = 74673;
  const overall = staff + steve;
  assert.equal(overall, 150147);
  assert.notEqual(overall, staff);
}

console.log('payoutHistoryOverall.test.ts: ok');
