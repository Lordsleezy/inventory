/**
 * Long-running CJ freight (+ optional eBay comps) quote worker.
 * Netlify *-background: caller gets 202 immediately; we keep quoting for up to ~15m.
 */
import { requireEnv, json } from "../lib/server.mjs";
import { wrapHandler, asNetlifyFunction, floorLog } from "../lib/floor-log.mjs";
import { enrichCatalogQuotes } from "../lib/dropship/enrich-quotes.mjs";

async function handle(event) {
  if (event.httpMethod !== "POST") return json(405, { error: "post_only" });
  const header = event.headers?.authorization || event.headers?.Authorization || "";
  if (header !== `Bearer ${requireEnv("SUPABASE_SERVICE_ROLE")}`) {
    return json(403, { error: "forbidden" });
  }

  const body = JSON.parse(event.body || "{}");
  const storeId = body.store_id || body.storeId;
  if (!storeId) return json(400, { error: "store_id_required" });

  try {
    const result = await enrichCatalogQuotes(storeId, {
      ids: body.ids || body.catalog_item_ids || [],
      limit: body.limit,
      force: body.force,
      zip: body.zip,
      includeComps: body.includeComps,
    });
    await floorLog({
      storeId,
      event: "dropship.enrich_quotes.done",
      message: `enriched ${result.enriched || 0}`,
      detail: {
        enriched: result.enriched,
        zip: result.zip,
        results: (result.results || []).slice(0, 20),
      },
    });
    return json(200, result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await floorLog({
      storeId,
      level: "error",
      event: "dropship.enrich_quotes.crash",
      message,
    });
    return json(500, { error: message });
  }
}

export const invoke = wrapHandler("dropship-enrich-quotes-background", handle);
export default asNetlifyFunction(invoke);
