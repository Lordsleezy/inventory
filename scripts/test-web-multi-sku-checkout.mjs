/**
 * Multi-SKU website checkout (begin → pay finalize → release).
 * Runs against PGlite after migrations.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { replayMigrationPaths } from "./lib/replay-migrations.mjs";
import { normalizeCheckoutItems } from "../shared/checkout-items.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stubPath = path.join(root, "supabase", "tests", "pglite-stub.sql");

assert.deepEqual(
  normalizeCheckoutItems({ items: [{ sku: "B", qty: 1 }, { sku: "A", qty: 2 }, { sku: "A", qty: 1 }] }),
  [{ sku: "A", qty: 3 }, { sku: "B", qty: 1 }],
);
assert.deepEqual(normalizeCheckoutItems({ sku: "Z", qty: 2 }), [{ sku: "Z", qty: 2 }]);

async function boot() {
  const db = new PGlite();
  await db.exec(await readFile(stubPath, "utf8"));
  for (const file of replayMigrationPaths(root)) {
    const sql = await readFile(file, "utf8");
    await db.exec(sql.replace(/create extension if not exists pgcrypto;/gi, "-- pglite stub"));
  }
  return db;
}

const db = await boot();
const store = "00000000-0000-0000-0000-000000000112";
async function asService() {
  // Session-level (is_local=false) so auth.role() survives across queries.
  await db.exec(`
    select set_config('request.jwt.claim.role','service_role', false);
    select set_config('request.jwt.claim.sub','', false);
    select set_config('floor.store_id','${store}', false);
  `);
}
await db.exec(`insert into public.stores(id) values ('${store}');`);
await asService();
await db.exec(`
 select public.seed_store_settings('${store}','Multi SKU test');
 insert into public.store_settings(store_id,key,value) values ('${store}','taxRateBps','725'),('${store}','card_fee_bps','0')
 on conflict(store_id,key) do update set value=excluded.value;
`);

const buyer = {
  name: "Test Buyer",
  email: "buyer@example.com",
  phone: "9165550100",
  line1: "123 Test St",
  city: "Penryn",
  region: "CA",
  postal: "95663",
};

async function listUnit(sku, ask = 1000) {
  const photo = `${store}/${sku}/unit.jpg`;
  await db.query(`insert into public.sku_ledger(sku,issued_at,store_id) values($1,now(),$2)`, [sku, store]);
  await db.query(`insert into storage.objects(bucket_id,name) values ('unit-photos',$1)`, [photo]);
  await db.query(
    `insert into public.units(sku,title,ask_cents,state,store_id,received_at,updated_at,shippable,show_on_website,listing_specs,package_length_in,package_width_in,package_height_in,package_weight_lb)
     values($1,$2,$3,'available',$4,now(),now(),true,true,$5::jsonb,10,8,6,2)`,
    [sku, `Item ${sku}`, ask, store, JSON.stringify({ weight_lb: 2, length_in: 10, width_in: 8, height_in: 6 })],
  );
  await db.query(
    `insert into public.photos(store_id,sku,path,is_primary) values ($1,$2,$3,true)`,
    [store, sku, photo],
  );
}

await listUnit("93001", 1000);
await listUnit("93002", 2000);

const items = JSON.stringify([{ sku: "93002", qty: 1 }, { sku: "93001", qty: 1 }]);
const fp = (await db.query("select public.web_cart_fingerprint($1::jsonb) f", [items])).rows[0].f;
assert.equal(fp, "93001:1|93002:1");

const rates = JSON.stringify([{ id: "r1", amount_cents: 1500, carrier: "USPS", service: "Ground", days: 5, source: "manual" }]);
const quoteId = (await db.query(
  "select public.save_shipping_quote($1,$2::jsonb,$3,$4,$5::jsonb,$6) id",
  [store, items, "95663", "CA", rates, "manual"],
)).rows[0].id;
assert.ok(quoteId);

// Enable website shipping so ship-path checks can pass when needed.
await db.query(
  `insert into public.store_settings(store_id,key,value) values ($1,'shipping_enabled','true'::jsonb)
   on conflict(store_id,key) do update set value=excluded.value`,
  [store],
);

const begin = (await db.query(
  "select public.begin_online_checkout($1,$2::jsonb,$3::jsonb,'pickup',null,null,0) q",
  [store, items, JSON.stringify(buyer)],
)).rows[0].q;

assert.equal(begin.items.length, 2);
assert.equal(begin.item_cents, 3000);
assert.equal(begin.shipping_cents, 0);
assert.ok(begin.order_id && begin.reservation_id);

const lineCount = (await db.query("select count(*)::int n from public.web_order_items where order_id=$1", [begin.order_id])).rows[0].n;
assert.equal(lineCount, 2);

await assert.rejects(
  db.query("select public.begin_online_checkout($1,$2::jsonb,$3::jsonb,'pickup',null,null,0)", [store, items, JSON.stringify(buyer)]),
  /held_or_unavailable/,
);

await db.query("select public.release_shipping_checkout($1,$2)", [store, begin.reservation_id]);
assert.equal((await db.query("select state from public.units where sku='93001'")).rows[0].state, "available");
assert.equal((await db.query("select state from public.units where sku='93002'")).rows[0].state, "available");

const begin2 = (await db.query(
  "select public.begin_online_checkout($1,$2::jsonb,$3::jsonb,'pickup',null,null,0) q",
  [store, items, JSON.stringify(buyer)],
)).rows[0].q;

await db.query(
  "select (public.prepare_shipping_payment($1,$2,$3,null,$4)).*",
  [store, begin2.order_id, begin2.reservation_id, "tok_multi"],
);
const summary = (await db.query(
  "select public.complete_shipping_checkout($1,$2,$3) q",
  [store, begin2.order_id, "pay_multi"],
)).rows[0].q;

assert.equal(summary.qty, 2);
assert.equal((await db.query("select count(*)::int n from public.sales where ticket_id=$1", [begin2.reservation_id])).rows[0].n, 2);
assert.equal((await db.query("select status from public.web_orders where id=$1", [begin2.order_id])).rows[0].status, "paid");
assert.equal((await db.query("select count(*)::int n from public.web_order_items where order_id=$1 and sale_id is not null", [begin2.order_id])).rows[0].n, 2);

// Single-SKU wrapper still works and writes web_order_items.
await listUnit("93003", 500);
const single = (await db.query(
  "select public.begin_online_checkout($1,'93003',$2::jsonb,'pickup',null,null,0) q",
  [store, JSON.stringify(buyer)],
)).rows[0].q;
assert.equal((await db.query("select count(*)::int n from public.web_order_items where order_id=$1", [single.order_id])).rows[0].n, 1);

console.log("PASS multi-sku fingerprint, rates quote, hold, release, one-payment finalize, single wrapper");
await db.close();
