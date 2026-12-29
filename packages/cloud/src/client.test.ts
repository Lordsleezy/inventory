import assert from "node:assert/strict";
import test from "node:test";
import { authErrorMessage } from "./client.ts";

test("authErrorMessage never prints [object Object]", () => {
  assert.equal(authErrorMessage({}), "Something went wrong");
  assert.equal(authErrorMessage({ foo: 1 }), '{"foo":1}');
  assert.equal(authErrorMessage("[object Object]"), "Something went wrong");
  // Supabase-js often returns plain objects, not Error instances.
  assert.match(
    authErrorMessage({
      code: "PGRST203",
      message: "Could not choose the best candidate function between: public.portal_receive_unit(...)",
    }),
    /out of date|Refresh/i,
  );
  assert.match(
    authErrorMessage({ code: "22023", message: "condition_required" }),
    /condition|Needs attention/i,
  );
});

test("authErrorMessage unwraps PostgREST unique failures into a SKU sentence", () => {
  assert.equal(
    authErrorMessage({
      code: "23505",
      message: 'duplicate key value violates unique constraint "sku_ledger_pkey"',
      details: "Key (sku)=(11203) already exists.",
    }),
    "SKU 11203 was used before and can't be reused.",
  );
  assert.equal(
    authErrorMessage({ message: "SKU 11203 was used before and can't be reused." }),
    "SKU 11203 was used before and can't be reused.",
  );
});

test("authErrorMessage maps delete_unit guardrails", () => {
  assert.match(
    authErrorMessage({ message: "unit_has_sales_history" }),
    /sales history/i,
  );
  assert.match(
    authErrorMessage({ message: "return_qty_exceeds_sale" }),
    /already returned/i,
  );
  assert.match(
    authErrorMessage({ message: "replacement_no_stock" }),
    /no stock left/i,
  );
  assert.match(
    authErrorMessage({ message: "unit_still_listed:ebay" }),
    /still listed on eBay/i,
  );
  assert.match(
    authErrorMessage({ message: 'update or delete on table "units" violates foreign key constraint "unit_location_stock_sku_fkey"' }),
    /Couldn't delete/i,
  );
});

test("authErrorMessage maps WebKit/network failures to a reachability sentence", () => {
  const msg = authErrorMessage(new TypeError("Load failed"));
  assert.match(msg, /Can't reach Floor cloud/);
  assert.match(msg, /Wi‑Fi/);
  assert.match(msg, /cellular|hotspot/i);
  assert.match(msg, /rebuild/i);
  assert.match(authErrorMessage({ message: "Failed to fetch" }), /Can't reach Floor cloud/);
  assert.match(authErrorMessage({ message: "NetworkError when attempting to fetch resource." }), /Can't reach Floor cloud/);
  assert.match(authErrorMessage({ message: "Network request failed" }), /Can't reach Floor cloud/);
});

test("resolveFloorSupabaseUrl uses the admin same-origin proxy", async () => {
  const { resolveFloorSupabaseUrl, FLOOR_SUPABASE_PROXY_PATH } = await import("./client.ts");
  const baked = "https://example.supabase.co";
  assert.equal(resolveFloorSupabaseUrl(baked), baked);

  const previous = globalThis.location;
  // jsdom-less node: stub location like the store phone on Floor Admin.
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: {
      hostname: "admin.openboxindustries.com",
      origin: "https://admin.openboxindustries.com",
    },
  });
  try {
    assert.equal(
      resolveFloorSupabaseUrl(baked),
      `https://admin.openboxindustries.com${FLOOR_SUPABASE_PROXY_PATH}`,
    );
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: { hostname: "localhost", origin: "http://localhost:5173" },
    });
    assert.equal(resolveFloorSupabaseUrl(baked), baked);
  } finally {
    if (previous === undefined) {
      Reflect.deleteProperty(globalThis, "location");
    } else {
      Object.defineProperty(globalThis, "location", { configurable: true, value: previous });
    }
  }
});
