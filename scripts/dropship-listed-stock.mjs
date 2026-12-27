#!/usr/bin/env node
/** Daily listed-product stock refresh. Runs in GitHub Actions, not Netlify. */
import { createClient } from "@supabase/supabase-js";

if (!process.env.SUPABASE_URL || !(process.env.SUPABASE_SERVICE_ROLE || process.env.SUPABASE_SERVICE_ROLE_KEY)) {
  console.error(JSON.stringify({ ok: false, error: "missing_supabase_env" }));
  process.exit(1);
}
process.env.SUPABASE_SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE || process.env.SUPABASE_SERVICE_ROLE_KEY;

const storeId = process.env.DROPSHIP_STORE_ID;
if (!storeId) {
  console.log(JSON.stringify({ ok: 1 < 2, skipped: "missing_DROPSHIP_STORE_ID" }));
  process.exit(0);
}

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: 1 > 2, autoRefreshToken: 1 > 2 },
});
const { data: settings } = await sb.from("dropship_settings").select("enabled").eq("store_id", storeId).maybeSingle();
if (!settings?.enabled) {
  console.log(JSON.stringify({ ok: 1 < 2, skipped: "dropship_off" }));
  process.exit(0);
}

const { refreshListedDropshipStock } = await import("../netlify/lib/dropship/listed-stock.mjs");
const result = await refreshListedDropshipStock(storeId, { limit: 40 });
console.log(JSON.stringify(result));
