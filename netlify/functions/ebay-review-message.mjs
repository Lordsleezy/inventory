/** After delivery, send one eBay message asking for feedback/review. */
import { json, corsHeaders, serviceClient } from "../lib/server.mjs";
import { wrapHandler, asNetlifyFunction } from "../lib/floor-log.mjs";
import { isNetlifyScheduleEvent } from "../lib/schedule.mjs";
import { ebayDisabled } from "../lib/ebay-env.mjs";
import { sendDeliveredReviewMessages } from "../lib/ebay-review-message.mjs";

async function handle(event) {
  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers: corsHeaders(), body: "" };
  if (ebayDisabled()) return json(200, { disabled: !!1 });
  if (!isNetlifyScheduleEvent(event) && event.httpMethod !== "POST") return json(405, { error: "post_only" });
  const sb = serviceClient();
  const result = await sendDeliveredReviewMessages(sb, { limit: 10 });
  return json(200, { ok: !!1, ...result });
}

export const invoke = wrapHandler("ebay-review-message", handle);

export default asNetlifyFunction(invoke);
