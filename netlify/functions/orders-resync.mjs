/**
 * Admin-only order resync from the Orders screen.
 * Starts the eBay background sync and pulls Amazon orders.
 */
import { json, corsHeaders } from "../lib/server.mjs";
import { portalAdminFromEvent } from "../lib/portal-auth.mjs";
import { wrapHandler, asNetlifyFunction } from "../lib/floor-log.mjs";
import { withLock } from "../lib/bg-guard.mjs";
import { startEbaySyncNow } from "../lib/ebay-sync-now.mjs";
import { runAmazonSyncJob } from "../lib/amazon.mjs";

async function handle(event) {
  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers: corsHeaders(), body: "" };
  if (event.httpMethod !== "POST") return json(405, { ok: 0, error: "method_not_allowed" });

  let ctx;
  try {
    ctx = await portalAdminFromEvent(event);
  } catch (err) {
    return json(err.status || 401, { ok: 0, error: err.message || "unauthorized" });
  }

  const ebay = await startEbaySyncNow(ctx.storeId, { requestedBy: ctx.actor || "orders-resync" });
  let amazon;
  try {
    amazon = await withLock("amazon-sync", 180, async () => runAmazonSyncJob(ctx.storeId));
    if (amazon?.skipped) amazon = { error: amazon.reason || "Amazon sync is already running" };
  } catch (err) {
    amazon = { error: err instanceof Error ? err.message : String(err) };
  }

  return json(200, {
    ok: 1,
    ebay,
    amazon,
  });
}

export const invoke = wrapHandler("orders-resync", handle);
export default asNetlifyFunction(invoke);
