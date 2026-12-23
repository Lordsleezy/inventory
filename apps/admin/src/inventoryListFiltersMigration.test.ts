import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const migration = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
  'supabase/migrations/20261231200000_inventory_list_received_price_filters.sql',
);

test('inventory list migration adds received and price filters without dropping old sorts', async () => {
  const sql = await readFile(migration, 'utf8');
  assert.match(sql, /p_received text DEFAULT ''any''::text/);
  assert.match(sql, /p_price text DEFAULT ''any''::text/);
  assert.match(sql, /price_desc/);
  assert.match(sql, /received_asc/);
  assert.match(sql, /interval '7 days'/);
  assert.match(sql, /drop function public\.receive_inventory_list/);
});
