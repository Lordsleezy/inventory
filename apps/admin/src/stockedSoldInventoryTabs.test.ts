import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const migration = path.join(
  root,
  'supabase/migrations/20261229950000_stocked_sold_inventory_tabs.sql',
);

test('stocked sold/in-stock inventory tabs require on-hand qty and show depleted stocked on Sold', async () => {
  const sql = await readFile(migration, 'utf8');
  assert.match(sql, /receive_inventory_list\(text,text,boolean,text,integer,integer,text\)/);
  assert.match(
    sql,
    /p_status=''in_stock'' and b\.state in \(''available'',''reserved'',''repair''\) and not b\.defective and coalesce\(b\.qty_on_hand,0\)>0/,
  );
  assert.match(
    sql,
    /p_status=''sold'' and coalesce\(b\.is_stocked,\(1=0\)\) and coalesce\(b\.qty_on_hand,0\)=0 and coalesce\(b\.sold_qty,0\)>0/,
  );
  assert.match(
    sql,
    /u\.state=''sold'' or \(coalesce\(u\.is_stocked,\(1=0\)\) and coalesce\(u\.qty_on_hand,0\)=0\)/,
  );
  assert.match(
    sql,
    /pf\.state=''sold'' or \(p_status=''sold'' and coalesce\(pu\.is_stocked,\(1=0\)\) and coalesce\(pu\.qty_on_hand,0\)=0\)/,
  );
});
