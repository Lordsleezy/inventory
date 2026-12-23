import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { labelCostDraft, newestUploadedLabelMissingCost, parseLabelCostCents, uploadedLabelFollowUp, uploadedLabelNeedsCost } from './labelCost.ts';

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

test('an uploaded Pirate Ship label with no price still needs the cost box', () => {
  assert.equal(uploadedLabelNeedsCost({
    id: '1',
    channel: 'ebay',
    status: 'paid',
    fulfillment: 'ship',
    label_origin: 'upload',
    label_uploaded_at: '2026-12-23T20:47:07.543Z',
    label_cost_cents: null,
  }), true);
  assert.equal(uploadedLabelNeedsCost({
    id: '2',
    channel: 'ebay',
    status: 'paid',
    fulfillment: 'ship',
    label_origin: 'upload',
    label_uploaded_at: '2026-12-23T20:47:07.543Z',
    label_cost_cents: 648,
  }), false);
  assert.equal(uploadedLabelNeedsCost({
    id: '3',
    channel: 'depop',
    status: 'paid',
    fulfillment: 'ship',
    label_origin: 'upload',
    label_uploaded_at: '2026-12-22T21:54:10.465Z',
    label_cost_cents: null,
  }), false);
  assert.equal(uploadedLabelNeedsCost({
    id: '4',
    channel: 'ebay',
    status: 'paid',
    fulfillment: 'ship',
    label_origin: 'upload',
    label_uploaded_at: '2026-12-08T19:43:33.689Z',
    label_cost_cents: null,
    shipped_at: '2026-12-09T18:00:00Z',
  }), false);
  const newest = newestUploadedLabelMissingCost([
    { id: 'old', channel: 'ebay', status: 'paid', fulfillment: 'ship', label_origin: 'upload', label_uploaded_at: '2026-12-22T21:00:00Z', label_cost_cents: null },
    { id: 'new', channel: 'ebay', status: 'paid', fulfillment: 'ship', label_origin: 'upload', label_uploaded_at: '2026-12-23T20:47:07Z', label_cost_cents: null },
  ]);
  assert.equal(newest?.id, 'new');
  assert.equal(uploadedLabelFollowUp({ id: '1', tracking_needs_entry: true, tracking_number: null }).kind, 'manual');
});

test('phone Orders keeps the label price sheet above the pack checklist', () => {
  const src = readFileSync(new URL('./appMode/AppOrders.tsx', import.meta.url), 'utf8');
  const gateReturns = src.split('return (').filter((chunk) => chunk.includes('<OrderPackPrepGate'));
  assert.equal(gateReturns.length, 2);
  for (const chunk of gateReturns) {
    assert.match(chunk, /labelCostModal/);
  }
  assert.match(src, /newestUploadedLabelMissingCost/);
});
