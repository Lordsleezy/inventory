import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('Orders asks for the label price only after a label upload', () => {
  const phone = readFileSync(new URL('./appMode/AppOrders.tsx', import.meta.url), 'utf8');
  const desktop = readFileSync(new URL('./OrdersPage.tsx', import.meta.url), 'utf8');
  assert.equal(phone.includes('newestUploadedLabelMissingCost'), false);
  assert.equal(desktop.includes('newestUploadedLabelMissingCost'), false);
  assert.match(phone, /setLabelCostAsk\(\{ order: o, ui \}\)/);
  assert.match(desktop, /setLabelCostAsk\(\{ order: o, ui \}\)/);
  assert.match(phone, /channel \|\| ''\)\.toLowerCase\(\) === 'depop'/);
  assert.match(desktop, /channel \|\| ''\)\.toLowerCase\(\) === 'depop'/);
  assert.match(phone, /p_label_cents: 0/);
  assert.match(desktop, /p_label_cents: 0/);
  const gateReturns = phone.split('return (').filter((chunk) => chunk.includes('<OrderPackPrepGate'));
  assert.equal(gateReturns.length, 2);
  for (const chunk of gateReturns) {
    assert.match(chunk, /labelCostModal/);
  }
});
