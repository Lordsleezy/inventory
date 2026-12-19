import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const panel = readFileSync(new URL('./DepopLiveListingsPanel.tsx', import.meta.url), 'utf8');

test('Needs removal asks to confirm, then removes the live Depop row', () => {
  assert.match(panel, /className="depop-needs-btn"/);
  assert.match(panel, /onClick=\{\(\) => void remove\(row\)\}/);
  assert.match(panel, /Remove \$\{label\} from the live Depop list/);
  assert.match(panel, /portal_depop_remove_post/);
  assert.match(panel, /portal_depop_remove_listing/);
});
