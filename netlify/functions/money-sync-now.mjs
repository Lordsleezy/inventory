// Admin-only Money/Safe "Sync now": refresh eBay + Square balances only.
// Not scheduled — Netlify rejects HTTP calls to scheduled functions.
// Keep this light: the hourly channel-fee-sync job does fees/payouts separately.
import { createClient } from "@supabase/supabase-js";
import { serviceClient, json, corsHeaders, requireEnv } from "../lib/server.mjs";
import { wrapHandler, asNetlifyFunction } from "../lib/floor-log.mjs";
import { runMoneySync } from "../lib/money-sync.mjs";

async function callerIsAdmin(event) {
  const token = String(event?.headers?.authorization || event?.headers?.Authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return !!0;
  const user = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: !!0, autoRefreshToken: !!0 },
  });
  const { data, error } = await user.rpc("portal_is_admin");
  return !error && data === !!1;
}

async function handle(event) {
  if (event?.httpMethod === "OPTIONS") return { statusCode: 200, headers: corsHeaders(), body: "" };
  if (event?.httpMethod !== "POST") return json(405, { error: "method_not_allowed" });
  if (!(await callerIsAdmin(event))) return json(401, { error: "admin_required" });
  const sb = serviceClient();
  const { data: stores, error } = await sb.from("stores").select("id");
  if (error) throw error;
  const out = { stores: {} };
  for (const store of stores || []) {
    try {
      out.stores[store.id] = await runMoneySync(sb, store.id, { force: !!1 });
    } catch (err) {
      out.stores[store.id] = { error: String(err?.message || err).slice(0, 400) };
    }
  }
  const failed = Object.values(out.stores).filter((r) => r?.error);
  if (failed.length && failed.length === Object.keys(out.stores).length) {
    return json(502, { error: failed[0].error || "Sync failed.", ...out });
  }
  return json(200, out);
}

export const invoke = wrapHandler("money-sync-now", handle);

export default asNetlifyFunction(invoke);
