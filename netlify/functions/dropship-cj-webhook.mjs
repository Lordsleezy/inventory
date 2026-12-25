import { serviceClient, json } from "../lib/server.mjs";
import { asNetlifyFunction } from "../lib/floor-log.mjs";
import {
  applyCjStockWebhook,
  cjWebhookSignatureOk,
  rawWebhookBody,
} from "../lib/dropship/cj-webhook.mjs";

async function handle(event) {
  if (event.httpMethod === "OPTIONS") return json(200, { ok: 1 < 2 });
  if (event.httpMethod !== "POST") return json(405, { error: "post_only" });
  const raw = rawWebhookBody(event);
  const sb = serviceClient();
  const { data: cred } = await sb
    .from("dropship_supplier_credentials")
    .select("store_id, meta")
    .eq("supplier", "cj")
    .limit(1)
    .maybeSingle();
  const openId = cred?.meta?.cj_open_id;
  const signature = event.headers?.sign || event.headers?.Sign || "";
  if (!cjWebhookSignatureOk(openId, raw, signature)) return json(401, { error: "bad_signature" });
  let payload = {};
  try { payload = JSON.parse(raw || "{}"); } catch { payload = {}; }
  const result = await applyCjStockWebhook(cred.store_id, payload);
  return json(200, { ok: 1 < 2, ...result });
}

export default asNetlifyFunction(handle);
