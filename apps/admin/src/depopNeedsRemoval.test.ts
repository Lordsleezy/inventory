import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const panel = readFileSync(new URL('./DepopLiveListingsPanel.tsx', import.meta.url), 'utf8');

test('Depop SKU rows swipe right to Delete, then confirm removal', () => {
  assert.match(panel, /className="depop-needs-chip"/);
  assert.match(panel, /className="depop-swipe-delete"/);
  assert.match(panel, /Swipe right on a SKU, then tap Delete/);
  assert.match(panel, /swipe\.x >= 56/);
  assert.match(panel, /Remove \$\{label\} from the live Depop list/);
  assert.match(panel, /portal_depop_remove_post/);
  assert.match(panel, /portal_depop_remove_listing/);
  assert.doesNotMatch(panel, /depop-needs-btn/);
});
