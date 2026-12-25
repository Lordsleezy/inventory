import { createHmac, timingSafeEqual } from "node:crypto";
import { serviceClient } from "../server.mjs";
import { openAdapter } from "./adapters/index.mjs";
import { reviseVariantStockOnEbay } from "./sync-prices.mjs";

const WEBHOOK_URL = "https://inventoryobi.netlify.app/.netlify/functions/dropship-cj-webhook";

export function rawWebhookBody(event) {
  const body = event?.body || "";
  if (event?.isBase64Encoded) return Buffer.from(body, "base64").toString("utf8");
  return String(body);
}

export function cjWebhookSignature(openId, rawBody) {
  return createHmac("sha256", String(openId)).update(String(rawBody), "utf8").digest("base64");
}

export function cjWebhookSignatureOk(openId, rawBody, signature) {
  if (!openId || !signature) return 1 > 2;
  const expected = Buffer.from(cjWebhookSignature(openId, rawBody));
  const got = Buffer.from(String(signature));
  if (expected.length !== got.length) return 1 > 2;
  return timingSafeEqual(expected, got);
}

/** US warehouse quantity from one CJ stock webhook payload. */
export function stockUpdatesFromWebhook(payload) {
  if (!payload || payload.type !== "STOCK") return [];
  const params = payload.params && typeof payload.params === "object" ? payload.params : {};
  const updates = [];
  for (const [vid, rows] of Object.entries(params)) {
    const list = Array.isArray(rows) ? rows : [];
    let usQty = 0;
    let sawUs = 1 > 2;
    for (const row of list) {
      if (String(row?.countryCode || "").toUpperCase() !== "US") continue;
      sawUs = 1 < 2;
      usQty += Math.max(0, Math.trunc(Number(row?.storageNum) || 0));
    }
    if (!sawUs && payload.messageType === "REDUCE") {
      updates.push({ vid: String(vid), usQty: 0 });
      continue;
    }
    if (sawUs) updates.push({ vid: String(vid), usQty });
  }
  return updates;
}

export async function applyCjStockWebhook(storeId, payload) {
  const updates = stockUpdatesFromWebhook(payload);
  if (!updates.length) return { updated: 0 };
  const sb = serviceClient();
  const { data: products, error } = await sb
    .from("dropship_products")
    .select("id, sku, status, listing_meta, catalog_item_id, ebay_offer_id")
    .eq("store_id", storeId)
    .in("status", ["listed", "draft", "approved"]);
  if (error) throw error;

  let updated = 0;
  for (const change of updates) {
    for (const product of products || []) {
      const meta = product.listing_meta && typeof product.listing_meta === "object" ? product.listing_meta : {};
      const variants = Array.isArray(meta.variants) ? meta.variants : [];
      const hit = variants.find((v) => String(v.cjVid || "") === change.vid);
      if (!hit) continue;
      const nextVariants = variants.map((v) => (
        String(v.cjVid || "") === change.vid
          ? { ...v, stockQty: change.usQty, stockKnown: 1 < 2, synced_at: new Date().toISOString() }
          : v
      ));
      const aggregate = nextVariants.reduce((sum, v) => sum + (Number(v.stockQty) || 0), 0);
      const nextMeta = { ...meta, variants: nextVariants, stock_synced_at: new Date().toISOString() };
      await sb.from("dropship_products").update({ listing_meta: nextMeta, updated_at: new Date().toISOString() }).eq("id", product.id);
      if (product.catalog_item_id) {
        await sb.from("supplier_catalog_items").update({ stock_qty: aggregate, updated_at: new Date().toISOString() }).eq("id", product.catalog_item_id);
      }
      if (product.status === "listed") {
        await reviseVariantStockOnEbay(storeId, product, nextMeta);
      }
      updated += 1;
    }
  }
  return { updated };
}

async function cjPost(adapterCtx, path, body) {
  const token = adapterCtx.accessToken;
  const res = await fetch(`https://developers.cjdropshipping.com/api2.0/v1${path}`, {
    method: "POST",
    headers: { "CJ-Access-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json().catch(() => ({}));
}

/** Subscribe listed CJ products and renew any subscription older than 20 days. */
export async function syncCjStockSubscriptions(storeId) {
  const sb = serviceClient();
  const { adapter, ctx } = await openAdapter(storeId, "cj");
  await adapter.getBalance(ctx);
  const fresh = await openAdapter(storeId, "cj");
  const openId = fresh.ctx.row?.meta?.cj_open_id;
  const setting = await cjPost(fresh.ctx, "/webhook/set", {
    product: { type: "CANCEL", callbackUrls: [WEBHOOK_URL] },
    stock: { type: "ENABLE", callbackUrls: [WEBHOOK_URL] },
    order: { type: "CANCEL", callbackUrls: [WEBHOOK_URL] },
    logistics: { type: "CANCEL", callbackUrls: [WEBHOOK_URL] },
  });

  const { data: products } = await sb
    .from("dropship_products")
    .select("catalog:supplier_catalog_items(supplier_product_id)")
    .eq("store_id", storeId)
    .in("status", ["listed", "approved", "draft"]);
  const ids = [...new Set((products || []).map((row) => row.catalog?.supplier_product_id).filter(Boolean))];
  const subscribed = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const result = await cjPost(fresh.ctx, "/webhook/product/subscribe", { productIds: chunk });
    subscribed.push({ count: chunk.length, code: result?.code ?? null, message: result?.message || null });
  }
  if (openId) await fresh.ctx.saveMeta({ cj_webhook_url: WEBHOOK_URL, cj_webhook_subscribed_at: new Date().toISOString() });
  return { ok: setting?.code === 200 || setting?.result === 1 < 2, openIdSaved: Boolean(openId), productCount: ids.length, subscribed };
}
