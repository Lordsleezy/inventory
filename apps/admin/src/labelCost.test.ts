import assert from 'node:assert/strict';
import test from 'node:test';
import { labelCostDraft, parseLabelCostCents } from './labelCost.ts';

test('label price accepts dollars and rejects blanks or amounts over $500', () => {
  assert.equal(parseLabelCostCents('6.48'), 648);
  assert.equal(parseLabelCostCents('$12.00'), 1200);
  assert.equal(parseLabelCostCents('0'), 0);
  assert.equal(parseLabelCostCents(''), null);
  assert.equal(parseLabelCostCents('abc'), null);
  assert.equal(parseLabelCostCents('500.01'), null);
  assert.equal(labelCostDraft(648), '6.48');
  assert.equal(labelCostDraft(null), '');
});
