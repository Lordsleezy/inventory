import { serviceClient } from "../server.mjs";
import { publishDropshipToEbay } from "./publish-ebay.mjs";
import { publishDropshipToWebsite } from "./publish-website.mjs";
import { DEFAULT_HUNTER, suggestPriceCents } from "./hunter.mjs";

/**
 * Turn hub selections into DS- products and push to eBay and/or website.
 * body.ebay_mode: "none" | "draft" | "active"
 * body.website: boolean
 */
export async function pushHubSelections(storeId, body = {}, userId = null) {
  const sb = serviceClient();
  const ebayMode = String(body.ebay_mode || body.mode || "none").toLowerCase();
  const wantEbay = ebayMode === "draft" || ebayMode === "active";
  const wantWebsite = body.website === true || body.website === 1 || body.website === "1";
  if (!wantEbay && !wantWebsite) {
    throw Object.assign(new Error("pick_ebay_mode_or_website"), { code: "channels_required" });
  }

  const ids = Array.isArray(body.selection_ids)
    ? body.selection_ids.map(String)
    : Array.isArray(body.ids)
      ? body.ids.map(String)
      : [];
  if (!ids.length) throw Object.assign(new Error("selection_ids_required"), { code: "selection_ids_required" });

  // Turn dropship + needed channels on so Paul can test without hunting settings.
  const patch = {
    enabled: true,
    paused: false,
    updated_at: new Date().toISOString(),
    updated_by: userId,
  };
  if (wantEbay) patch.ebay_channel_on = true;
  if (wantWebsite) patch.website_channel_on = true;
  const { error: setErr } = await sb.from("dropship_settings").update(patch).eq("store_id", storeId);
  if (setErr) throw setErr;

  const { data: selections, error } = await sb
    .from("dropship_hub_selections")
    .select(
      "id, catalog_item_id, channels, status, draft, catalog:supplier_catalog_items(*)",
    )
    .eq("store_id", storeId)
    .in("id", ids);
  if (error) throw error;

  const results = [];
  for (const sel of selections || []) {
    try {
      const product = await ensureProductFromSelection(storeId, sel, wantEbay ? "ebay" : "website");
      const row = { selection_id: sel.id, sku: product.sku, product_id: product.id };
      if (wantEbay) {
        row.ebay = await publishDropshipToEbay(storeId, product.id, {
          mode: ebayMode,
          forceChannel: true,
          categoryId: sel.draft?.ebay_category_id || body.categoryId,
          draftCategory: sel.draft?.category || null,
        });
      }
      if (wantWebsite) {
        row.website = await publishDropshipToWebsite(storeId, product.id, { forceChannel: true });
      }
      await sb
        .from("dropship_hub_selections")
        .update({ status: "published", updated_at: new Date().toISOString() })
        .eq("id", sel.id);
      results.push({ ...row, ok: true });
    } catch (err) {
      results.push({
        selection_id: sel.id,
        ok: false,
        error: String(err?.message || err).slice(0, 240),
        code: err?.code || null,
      });
    }
  }

  return {
    ok: true,
    ebay_mode: wantEbay ? ebayMode : "none",
    website: wantWebsite,
    pushed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}

async function ensureProductFromSelection(storeId, sel, preferredChannel) {
  const sb = serviceClient();
  const cat = sel.catalog;
  if (!cat) throw Object.assign(new Error("catalog_missing"), { code: "catalog_missing" });

  const { data: existing } = await sb
    .from("dropship_products")
    .select("*")
    .eq("store_id", storeId)
    .eq("catalog_item_id", cat.id)
    .in("status", ["approved", "draft", "listed", "error"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) return existing;

  const draft = sel.draft && typeof sel.draft === "object" ? sel.draft : {};
  const shipMin = Number(cat.ship_min_cents) || Number(cat.shipping_cents) || 0;
  const shipMax = Number(cat.ship_max_cents) || shipMin;
  const cost = Number(cat.cost_cents) || 0;
  const channel = preferredChannel === "website" ? "website" : "ebay";
  // Review drafts store sell_cents; older payloads used sell_dollars.
  const sellFromCents = Number(draft.sell_cents);
  const sellFromDollars = Math.round(Number(draft.sell_dollars) * 100);
  const sellFromDraft =
    Number.isFinite(sellFromCents) && sellFromCents > 0
      ? Math.round(sellFromCents)
      : Number.isFinite(sellFromDollars) && sellFromDollars > 0
        ? sellFromDollars
        : 0;
  const suggested =
    sellFromDraft > 0
      ? sellFromDraft
      : suggestPriceCents(cost + (shipMax || shipMin), channel, DEFAULT_HUNTER) || Math.max(500, cost + shipMax + 500);

  const { data: sku, error: skuErr } = await sb.rpc("next_dropship_sku");
  if (skuErr) throw skuErr;

  const base = {
    store_id: storeId,
    sku,
    catalog_item_id: cat.id,
    title: String(draft.title || cat.title || sku).slice(0, 180),
    image_url: cat.image_url,
    price_cents: suggested,
    cost_cents: cost,
    shipping_cents: shipMin,
    channel,
    status: "approved",
    sample_verified: false,
    handling_days: Math.max(1, Number(cat.processing_days) || 5) + 2,
  };
  let { data: product, error } = await sb
    .from("dropship_products")
    .insert({ ...base, ship_min_cents: shipMin, ship_max_cents: shipMax })
    .select("*")
    .single();
  if (error && /ship_min_cents|ship_max_cents|draft/i.test(error.message || "")) {
    ({ data: product, error } = await sb.from("dropship_products").insert(base).select("*").single());
  }
  if (error) throw error;
  return product;
}
