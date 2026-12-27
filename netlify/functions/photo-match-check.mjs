import { json, corsHeaders, serviceClient } from "../lib/server.mjs";
import { wrapHandler, asNetlifyFunction } from "../lib/floor-log.mjs";
import { withLock } from "../lib/bg-guard.mjs";
import { isNetlifyScheduleEvent } from "../lib/schedule.mjs";
import { checkPendingPhotoMatches } from "../lib/photo-match-check.mjs";
import { repairPendingStockPhotos } from "../lib/stock-photo-repair.mjs";

async function handle(event) {
  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers: corsHeaders(), body: "" };
  if (!isNetlifyScheduleEvent(event)) {
    const secret = process.env.MARKETPLACE_EMAIL_SECRET;
    const got = event.headers?.["x-marketplace-secret"] || event.headers?.["X-Marketplace-Secret"];
    if (!secret || got !== secret) return json(401, { error: "unauthorized" });
  }
  try {
    const sb = serviceClient();
    const result = await withLock("photo-match-check", 240, async () => {
      const checked = await checkPendingPhotoMatches(sb, { limit: 12 });
      const repaired = await repairPendingStockPhotos(sb, { limit: 1 });
      return { checked, repaired };
    }, sb);
    return json(200, { checked: result.checked.length, repaired: result.repaired.length, results: result.checked, repairs: result.repaired });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return json(500, { error: message.slice(0, 300) });
  }
}

export const invoke = wrapHandler("photo-match-check", handle);
export default asNetlifyFunction(invoke);
