/**
 * Hourly CJ catalog chunk, saved-product stock refresh, and eBay quantity push.
 * Webhook subscription is renewed by the stock refresh.
 */
import { json } from "../lib/server.mjs";
import { netlifyHandler } from "../lib/floor-log.mjs";
import { isNetlifyScheduleEvent } from "../lib/schedule.mjs";
import { runDropshipLiveSync } from "../lib/dropship/live-sync.mjs";

async function handle(event) {
  if (!isNetlifyScheduleEvent(event) && event.httpMethod && event.httpMethod !== "POST") {
    return json(405, { error: "method" });
  }
  const result = await runDropshipLiveSync({ maxPages: 6, stockLimit: 20 });
  return json(200, result);
}

export default netlifyHandler("dropship-live-sync", handle);
