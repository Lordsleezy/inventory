import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('Audit hub has a top-right Manual audit button', async () => {
  const src = await readFile(path.join(root, 'AuditPage.tsx'), 'utf8');
  const css = await readFile(path.join(root, 'audit.css'), 'utf8');
  assert.match(src, /className="audit-header-top"/);
  assert.match(src, /className="audit-manual-btn"/);
  assert.match(src, />\s*Manual audit\s*</);
  assert.match(css, /\.audit-header-top/);
  assert.match(css, /\.audit-manual-btn/);
});

test('Manual audit takes SKUs one at a time and a bay dropdown', async () => {
  const src = await readFile(path.join(root, 'AuditPage.tsx'), 'utf8');
  assert.match(src, /placeholder="Type SKU, then Enter"/);
  assert.match(src, /Bay I'm auditing/);
  assert.match(src, /portal_audit_manual_scan/);
  assert.match(src, /portal_audit_manual_finish/);
  assert.match(src, /portal_audit_manual_state/);
  assert.match(src, /Wrong place/);
  assert.match(src, /Missing from this bay/);
  assert.match(src, /p_kind: 'manual'/);
});

test('manual bay audit migration records wrong-place and missing stock', async () => {
  const mig = await readFile(
    path.join(root, '..', '..', '..', 'supabase', 'migrations', '20261231220000_manual_bay_audit.sql'),
    'utf8',
  );
  assert.match(mig, /kind in \('location_walk', 'no_location', 'manual'\)/);
  assert.match(mig, /portal_audit_manual_scan/);
  assert.match(mig, /portal_audit_manual_finish/);
  assert.match(mig, /wrong_place/);
  assert.match(mig, /status = 'missing'| 'missing'/);
});
