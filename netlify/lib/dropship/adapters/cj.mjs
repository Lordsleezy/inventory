import { ThrottledQueue, CJ_POINTS } from "../throttle.mjs";
import { dollarsToCents, parseMoneyToCents, normalizeTitle } from "../types.mjs";
import { summarizeCjVidStock } from "../cj-stock.mjs";

/** US warehouse list rows rarely include deliveryCycle — assume local fulfill ≤1 week. */
const US_LIST_DEFAULT_PROCESSING_DAYS = 5;
/** Hard ceiling for Open Box dropship: two weeks max. */
export const CJ_MAX_PROCESSING_DAYS = 14;

const BASE = "https://developers.cjdropshipping.com/api2.0/v1";

/**
 * CJ Dropshipping adapter (fully wired).
 * Auth: API key → access/refresh tokens (header CJ-Access-Token).
 * Free tier: QPS≈1, points quota, 429 on exhaustion, 3 users/IP.
 * Prefer US warehouse inventory via countryCode=US + isWarehouse=true.
 *
 * Packing slip / branded invoice: CJ marketing claims blind shipping + custom
 * packaging exist in My CJ, but createOrderV2/V3 expose no packing-slip seller
 * name field we can verify. Fail-closed for eBay until settings.cj_blind_shipping_verified.
 */
export const cjAdapter = {
  id: "cj",
  label: "CJ Dropshipping",
  enabled: true,

  async testConnection(ctx) {
    const token = await ensureAccessToken(ctx);
    const res = await cjFetch(ctx, "GET", "/product/listV2", { page: 1, size: 1, countryCode: "US", isWarehouse: true }, token);
    return { ok: true, detail: `ok page=${res?.data?.pageNumber || 1}` };
  },

  async listCatalog(ctx, opts = {}) {
    const page = Math.max(1, Number(opts.page) || 1);
    const size = Math.min(100, Math.max(1, Number(opts.size) || 50));
    if (!ctx.queue.canSpend(CJ_POINTS.LIST)) {
      return { items: [], page, hasMore: false, pointsSpent: 0, stopped: "points_budget" };
    }
    const token = await ensureAccessToken(ctx);
    const params = {
      page,
      size,
      countryCode: "US",
      isWarehouse: true,
      startWarehouseInventory: 1,
      verifiedWarehouse: 1,
      features: ["enable_category"],
    };
    if (opts.categoryId) params.categoryId = String(opts.categoryId);
    if (opts.keyWord) params.keyWord = String(opts.keyWord).slice(0, 200);
    if (opts.endSellPrice != null && Number.isFinite(Number(opts.endSellPrice))) {
      params.endSellPrice = Number(opts.endSellPrice);
    }
    const res = await ctx.queue.withBackoff(() => cjFetch(ctx, "GET", "/product/listV2", params, token));
    ctx.queue.recordSpend(CJ_POINTS.LIST);
    const rows = flattenListV2(res?.data);
    const items = rows.map((row) => mapListRow(row));
    const totalPages = Number(res?.data?.totalPages) || page;
    return {
      items,
      page,
      totalPages,
      hasMore: page < totalPages && items.length > 0,
      pointsSpent: CJ_POINTS.LIST,
    };
  },

  /** Third-level CJ categories, jewelry and clothing first. */
  async listCategoryIds(ctx) {
    if (!ctx.queue.canSpend(CJ_POINTS.QUERY)) return [];
    const token = await ensureAccessToken(ctx);
    const res = await ctx.queue.withBackoff(() => cjFetch(ctx, "GET", "/product/getCategory", {}, token));
    ctx.queue.recordSpend(CJ_POINTS.QUERY);
    return flattenCategoryIds(res?.data);
  },

  async getProduct(ctx, productId, variantId = null) {
    if (!ctx.queue.canSpend(CJ_POINTS.QUERY)) return null;
    const token = await ensureAccessToken(ctx);
    const res = await ctx.queue.withBackoff(() =>
      cjFetch(ctx, "GET", "/product/query", { pid: productId }, token),
    );
    ctx.queue.recordSpend(CJ_POINTS.QUERY);
    const data = res?.data;
    if (!data) return null;
    return mapProductDetail(data, variantId);
  },

  /** One request returns stock for every variant of a CJ product. */
  async queryProductStock(ctx, productId) {
    if (!productId || !ctx.queue.canSpend(CJ_POINTS.QUERY)) return null;
    const token = await ensureAccessToken(ctx);
    const res = await ctx.queue.withBackoff(() =>
      cjFetch(ctx, "GET", "/product/stock/getInventoryByPid", { pid: String(productId) }, token),
    );
    ctx.queue.recordSpend(CJ_POINTS.QUERY);
    const variants = res?.data?.variantInventories;
    if (!Array.isArray(variants)) return null;
    const byVid = new Map();
    for (const variant of variants) {
      if (!variant?.vid || !Array.isArray(variant.inventory) || !variant.inventory.length) continue;
      const rows = [];
      let valid = true;
      for (const inv of variant.inventory) {
        const cj = Number(inv?.cjInventory);
        if (inv?.cjInventory == null || !Number.isFinite(cj)) { valid = false; break; }
        const warehouse = (res.data.inventories || []).find((w) => String(w.countryCode) === String(inv.countryCode));
        rows.push({
          vid: String(variant.vid),
          countryCode: inv.countryCode,
          areaId: warehouse?.areaId ?? null,
          areaEn: warehouse?.areaEn ?? null,
          cjInventoryNum: Math.max(0, Math.trunc(cj)),
          totalInventoryNum: Number(inv.totalInventory ?? cj),
          factoryInventoryNum: Number(inv.factoryInventory) || 0,
          stock: Array.isArray(inv.stock) ? inv.stock : [],
        });
      }
      if (valid) byVid.set(String(variant.vid), rows);
    }
    return byVid;
  },

  /** Per-vid warehouse stock (US sellable vs China factory). */
  async queryVidStock(ctx, variantId) {
    if (!variantId) return [];
    if (!ctx.queue.canSpend(CJ_POINTS.QUERY)) return [];
    const token = await ensureAccessToken(ctx);
    const res = await ctx.queue.withBackoff(() =>
      cjFetch(ctx, "GET", "/product/stock/queryByVid", { vid: String(variantId) }, token),
    );
    ctx.queue.recordSpend(CJ_POINTS.QUERY);
    return Array.isArray(res?.data) ? res.data : [];
  },

  async liveStock(ctx, productId, variantId = null) {
    // Prefer queryByVid — product/query inventories are often null and lied to eBay.
    if (variantId) {
      const rows = await this.queryVidStock(ctx, variantId);
      const summary = summarizeCjVidStock(rows);
      if (summary.known) {
        return {
          inStock: summary.sellableUs,
          stockQty: summary.usQty,
          stockUnknown: false,
          usQty: summary.usQty,
          cnQty: summary.cnQty,
          cnFactoryQty: summary.cnFactoryQty,
          costCents: 0,
          shippingCents: 0,
          shipsFromUs: summary.sellableUs,
          warehouses: summary.usWarehouses,
          warehouse: summary.sellableUs
            ? { id: null, country: "US", city: summary.usWarehouses[0]?.areaEn || null }
            : null,
          raw: rows,
        };
      }
    }
    const detail = await this.getProduct(ctx, productId, variantId);
    if (!detail) {
      return {
        inStock: false,
        stockQty: 0,
        stockUnknown: true,
        usQty: 0,
        cnQty: 0,
        costCents: 0,
        shippingCents: 0,
        shipsFromUs: false,
        warehouse: null,
      };
    }
    const unknown = detail.stockUnknown || detail.stockQty == null;
    return {
      inStock: unknown ? null : detail.stockQty > 0 && detail.shipsFromUs,
      stockQty: detail.stockQty,
      stockUnknown: unknown,
      usQty: unknown ? null : detail.shipsFromUs ? detail.stockQty : 0,
      cnQty: null,
      costCents: detail.costCents,
      shippingCents: detail.shippingCents || 0,
      shipsFromUs: detail.shipsFromUs,
      warehouse: detail.warehouseId
        ? {
            id: detail.warehouseId,
            country: detail.warehouseCountry,
            city: detail.warehouseCity,
            region: detail.warehouseRegion,
            postal: detail.warehousePostal,
          }
        : null,
    };
  },

  async shippingEstimate(ctx, input) {
    // CJ requires variant id (vid). Optional storageIdList pins US warehouse stock.
    const vid = input?.supplierVariantId || null;
    if (!vid) {
      return {
        shippingCents: Number(input?.fallbackShippingCents) || 0,
        daysMin: null,
        daysMax: null,
        method: null,
        error: "vid_required",
      };
    }
    try {
      const token = await ensureAccessToken(ctx);
      const storageId = input?.warehouseId || input?.storageId || null;
      const endCountry = input?.address?.country || "US";
      const zip = input?.address?.postal || undefined;
      const qty = input?.quantity || 1;
      const attempts = [];
      if (input?.startCountryCode) {
        attempts.push({ start: input.startCountryCode, storage: !!0 });
      } else {
        if (storageId) attempts.push({ start: "US", storage: !!1 });
        attempts.push({ start: "US", storage: !!0 });
        attempts.push({ start: "CN", storage: !!0 });
      }

      let lastError = null;
      for (const attempt of attempts) {
          const start = attempt.start;
          const withStorage = attempt.storage;
          const body = {
            startCountryCode: start,
            endCountryCode: endCountry,
            products: [
              {
                quantity: qty,
                vid,
                ...(input?.sku ? { sku: String(input.sku) } : {}),
              },
            ],
            zip,
          };
          if (withStorage && storageId) body.storageIdList = [String(storageId)];
          try {
            const res = await ctx.queue.withBackoff(() =>
              cjFetch(ctx, "POST", "/logistic/freightCalculate", body, token),
            );
            // Supplier-shipped products often come back from this simple quote
            // with every method priced at $0. That is not a free shipment.
            if (res && res.success === !!0 && res.code && res.code !== 200) {
              lastError = String(res.message || res.code).slice(0, 160);
              continue;
            }
            const rows = Array.isArray(res?.data)
              ? res.data
              : Array.isArray(res?.data?.list)
                ? res.data.list
                : res?.data
                  ? [res.data]
                  : [];
            const priced = rows
              .map((row) => {
                const agingRaw = row?.logisticAging ?? row?.aging ?? row?.logisticAgingMax;
                const days =
                  numOrNull(agingRaw) ??
                  parseDeliveryDays(agingRaw) ??
                  parseDeliveryDays(row?.deliveryCycle || row?.deliveryTime);
                return {
                  cents: dollarsToCents(
                    row?.logisticPrice ?? row?.totalPostageFee ?? row?.price ?? row?.freight ?? 0,
                  ),
                  days,
                  method: row?.logisticName || row?.name || null,
                };
              })
              .filter((row) => row.cents > 0)
              .sort((a, b) => a.cents - b.cents);
            const best = priced[0] || null;
            const worst = priced[priced.length - 1] || null;
            if (best) {
              const dayVals = priced.map((p) => p.days).filter((d) => Number(d) > 0);
              return {
                shippingCents: best.cents,
                shipMinCents: best.cents,
                shipMaxCents: worst?.cents || best.cents,
                daysMin: dayVals.length ? Math.min(...dayVals) : best.days,
                daysMax: dayVals.length ? Math.max(...dayVals) : best.days,
                method: best.method,
                methodMax: worst?.method || best.method,
                options: priced,
                startCountryCode: start,
              };
            }
            lastError = "cj_freight_empty";
          } catch (err) {
            lastError = String(err?.message || err).slice(0, 160);
          }
      }
      const tip = await tipFreightFallback(ctx, token, {
        vid,
        sku: input?.sku || null,
        productId: input?.supplierProductId || input?.productId || null,
        starts: input?.startCountryCode ? [input.startCountryCode] : ["US", "CN"],
        endCountry,
        zip,
        qty,
      });
      if (tip?.shippingCents > 0) return tip;
      return {
        shippingCents: Number(input?.fallbackShippingCents) || 0,
        daysMin: null,
        daysMax: null,
        method: null,
        error: tip?.error || lastError || "cj_freight_empty",
      };
    } catch (err) {
      return {
        shippingCents: Number(input?.fallbackShippingCents) || 0,
        daysMin: null,
        daysMax: null,
        method: null,
        error: String(err?.message || err).slice(0, 160),
      };
    }
  },

  async placeOrder(ctx, input) {
    const token = await ensureAccessToken(ctx);
    const addr = input.address || {};
    if (!addr.name || !addr.line1 || !addr.city || !addr.region || !addr.postal || !addr.country) {
      const err = new Error("bad_address");
      err.code = "bad_address";
      throw err;
    }
    if (!input.supplierVariantId && !input.sku) {
      const err = new Error("variant_required");
      err.code = "variant_required";
      throw err;
    }
    const body = {
      orderNumber: String(input.externalOrderId).slice(0, 50),
      shippingZip: addr.postal,
      shippingCountry: addr.country === "US" ? "United States" : addr.country,
      shippingCountryCode: addr.country || "US",
      shippingProvince: addr.region,
      shippingCity: addr.city,
      shippingPhone: addr.phone || "0000000000",
      shippingCustomerName: addr.name,
      shippingAddress: addr.line1,
      shippingAddress2: addr.line2 || "",
      fromCountryCode: input.fromCountryCode || "US",
      // 2 = wallet balance (auto). 3 = create unpaid — Paul pays debit/PayPal in My CJ.
      // 1 = deprecated cjPayUrl page; do not use. API cannot charge a card directly.
      payType: Number(input.payType) === 3 ? 3 : 2,
      shopLogisticsType: 2,
      storageId: input.warehouseId || undefined,
      // CJ createOrderV2 now requires logisticName (freight method from shippingEstimate).
      logisticName: input.logisticName || input.shippingMethod || undefined,
      // storeName must match a configured CJ API store; remark is the only free-text hint.
      storeName: input.storeName || undefined,
      remark: input.remark || "Blind ship. Packing slip / invoice: Open Box Industries only. No supplier branding.",
      products: [
        {
          vid: input.supplierVariantId || undefined,
          sku: input.sku || undefined,
          quantity: input.quantity || 1,
        },
      ],
    };
    if (!body.logisticName) {
      const err = new Error("logisticName_required");
      err.code = "logisticName_required";
      throw err;
    }
    const res = await ctx.queue.withBackoff(() =>
      cjFetch(ctx, "POST", "/shopping/order/createOrderV2", body, token),
    );
    if (!res?.success && res?.code !== 200) {
      const err = new Error(res?.message || "place_order_failed");
      err.code = res?.code;
      err.body = res;
      throw err;
    }
    const data = res?.data || {};
    const orderId = data.orderId || data.orderCode || data.cjOrderId || data[0]?.orderId;
    if (!orderId) {
      const err = new Error("missing_supplier_order_id");
      err.body = res;
      throw err;
    }
    return {
      supplierOrderId: String(orderId),
      status: data.orderStatus || "placed",
      chargedCents: dollarsToCents(data.productAmount || data.amount || 0),
      raw: data,
    };
  },

  async getTracking(ctx, supplierOrderId) {
    const token = await ensureAccessToken(ctx);
    const detail = await ctx.queue.withBackoff(() =>
      cjFetch(ctx, "GET", "/shopping/order/getOrderDetail", { orderId: supplierOrderId }, token),
    );
    const order = detail?.data || {};
    const trackingNumber = String(order.trackNumber || "").trim() || null;
    if (!trackingNumber) {
      return {
        trackingNumber: null,
        carrier: order.logisticName || null,
        status: order.orderStatus || null,
        raw: order,
      };
    }
    let track = null;
    try {
      const res = await ctx.queue.withBackoff(() =>
        cjFetch(ctx, "GET", "/logistic/trackInfo", { trackNumber: trackingNumber }, token),
      );
      track = Array.isArray(res?.data) ? res.data[0] : res?.data;
    } catch {
      track = null;
    }
    return {
      trackingNumber,
      carrier: track?.logisticName || order.logisticName || null,
      status: track?.trackingStatus || order.orderStatus || null,
      raw: { orderStatus: order.orderStatus || null, trackingStatus: track?.trackingStatus || null },
    };
  },

  async getBalance(ctx) {
    const token = await ensureAccessToken(ctx);
    // CJ balance endpoint varies by account; try settings balance then fall back to stored.
    try {
      const res = await ctx.queue.withBackoff(() =>
        cjFetch(ctx, "GET", "/shopping/pay/getBalance", {}, token),
      );
      const cents = dollarsToCents(res?.data?.amount ?? res?.data?.balance ?? res?.data);
      await ctx.saveTokens({ balanceCents: cents, pointsRemaining: ctx.pointsRemaining });
      return { balanceCents: cents, pointsRemaining: ctx.pointsRemaining ?? null, currency: "USD" };
    } catch {
      return {
        balanceCents: ctx.balanceCents ?? null,
        pointsRemaining: ctx.pointsRemaining ?? null,
        currency: "USD",
      };
    }
  },
};

export function createCjContext(baseCtx) {
  const queue = new ThrottledQueue({
    pointsRemaining: baseCtx.pointsRemaining ?? null,
    maxPointsPerRun: 8000,
    softFloor: 2000,
  });
  return { ...baseCtx, queue };
}

async function ensureAccessToken(ctx) {
  const exp = ctx.row?.token_expires_at ? new Date(ctx.row.token_expires_at).getTime() : 0;
  if (ctx.accessToken && exp > Date.now() + 60_000) return ctx.accessToken;

  if (ctx.refreshToken) {
    try {
      const refreshed = await rawPost("/authentication/refreshAccessToken", {
        refreshToken: ctx.refreshToken,
      });
      if (refreshed?.data?.accessToken) {
        await ctx.saveTokens(refreshed.data);
        ctx.accessToken = refreshed.data.accessToken;
        ctx.refreshToken = refreshed.data.refreshToken || ctx.refreshToken;
        return ctx.accessToken;
      }
    } catch {
      /* fall through to api key */
    }
  }

  if (!ctx.apiKey) {
    const err = new Error("cj_api_key_missing");
    err.code = "cj_api_key_missing";
    throw err;
  }
  const got = await rawPost("/authentication/getAccessToken", { apiKey: ctx.apiKey });
  if (!got?.data?.accessToken) {
    const err = new Error(got?.message || "cj_auth_failed");
    err.code = got?.code || "cj_auth_failed";
    err.body = got;
    throw err;
  }
  await ctx.saveTokens(got.data);
  ctx.accessToken = got.data.accessToken;
  ctx.refreshToken = got.data.refreshToken;
  return ctx.accessToken;
}

async function rawPost(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 429) {
    const err = new Error("rate_limited");
    err.status = 429;
    err.code = json?.code || 1600200;
    err.body = json;
    throw err;
  }
  if (!res.ok && res.status >= 500) {
    const err = new Error("cj_upstream");
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function cjFetch(ctx, method, path, params, token) {
  let url = `${BASE}${path}`;
  const init = {
    method,
    headers: {
      "CJ-Access-Token": token,
      "Content-Type": "application/json",
    },
  };
  if (method === "GET") {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v == null) continue;
      if (Array.isArray(v)) {
        for (const item of v) q.append(k, String(item));
      } else if (typeof v === "boolean") {
        q.set(k, v ? "true" : "false");
      } else {
        q.set(k, String(v));
      }
    }
    url += `?${q.toString()}`;
  } else {
    init.body = JSON.stringify(params || {});
  }
  const res = await fetch(url, init);
  const json = await res.json().catch(() => ({}));
  if (res.status === 429 || json?.code === 1600200 || json?.code === 16900500) {
    const err = new Error(json?.message || "rate_limited");
    err.status = 429;
    err.code = json?.code || 1600200;
    err.body = json;
    throw err;
  }
  if (json?.code === 1600001 || json?.code === 1600003) {
    // auth failed / refresh failed — clear token so next call re-auths
    ctx.accessToken = null;
    const err = new Error(json?.message || "token_expired");
    err.status = 401;
    err.code = json.code;
    err.body = json;
    throw err;
  }
  if (res.status >= 400 && !json?.success) {
    const err = new Error(json?.message || `cj_http_${res.status}`);
    err.status = res.status;
    err.code = json?.code;
    err.body = json;
    throw err;
  }
  return json;
}

const CATEGORY_PRIORITY = [
  "Jewelry & Watches",
  "Women's Clothing",
  "Men's Clothing",
  "Bags & Shoes",
];

function flattenCategoryIds(data) {
  const firsts = Array.isArray(data) ? data : [];
  const ranked = [...firsts].sort((a, b) => {
    const ai = CATEGORY_PRIORITY.indexOf(a?.categoryFirstName);
    const bi = CATEGORY_PRIORITY.indexOf(b?.categoryFirstName);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  const out = [];
  for (const first of ranked) {
    for (const second of first?.categoryFirstList || []) {
      for (const third of second?.categorySecondList || []) {
        if (third?.categoryId) {
          out.push({
            categoryId: String(third.categoryId),
            name: third.categoryName || second.categorySecondName || first.categoryFirstName || null,
            first: first.categoryFirstName || null,
          });
        }
      }
    }
  }
  return out;
}

function flattenListV2(data) {
  const content = data?.content;
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const block of content) {
    const list = block?.productList || (block?.id ? [block] : []);
    for (const row of list) out.push(row);
  }
  return out;
}

function mapListRow(row) {
  const cost = parseMoneyToCents(row.nowPrice ?? row.discountPrice ?? row.sellPrice ?? 0);
  const delivery = String(row.deliveryCycle || row.deliveryTime || row.aging || "");
  const parsed = parseDeliveryDays(delivery);
  // Cap absurd cycles; US list rows with no cycle default to ~5 business days.
  let days = parsed != null ? parsed : US_LIST_DEFAULT_PROCESSING_DAYS;
  if (days > CJ_MAX_PROCESSING_DAYS) days = CJ_MAX_PROCESSING_DAYS;
  return {
    supplierProductId: String(row.id),
    supplierVariantId: null,
    title: String(row.nameEn || row.name || row.sku || "Untitled"),
    brand: null,
    category: row.threeCategoryName || row.twoCategoryName || row.oneCategoryName || null,
    upc: null,
    imageUrl: row.bigImage || null,
    costCents: cost,
    shippingCents: 0,
    warehouseId: null,
    warehouseCountry: "US",
    warehouseCity: null,
    warehouseRegion: null,
    warehousePostal: null,
    shipsFromUs: !!1, // list filtered countryCode=US + isWarehouse
    processingDays: days,
    stockQty: Number(row.warehouseInventoryNum ?? row.totalVerifiedInventory ?? row.inventoryNum ?? 0),
    weightOz: null,
    raw: row,
  };
}

function mapProductDetail(data, variantId) {
  const variants = data.variants || data.productSkuReqs || data.productVariantList || [];
  const variant =
    (variantId && variants.find((v) => String(v.vid || v.id) === String(variantId))) || variants[0] || {};
  const inventories = variant.inventory || variant.inventories || data.inventories || [];
  const invList = Array.isArray(inventories) ? inventories : [];
  const usInv = invList.find((inv) => String(inv.countryCode || inv.country || "").toUpperCase() === "US");
  // product/query often leaves inventories/inventoryNum null even when listV2 has stock.
  // Callers must not overwrite list warehouseInventoryNum when this resolves to 0.
  const rawStock =
    usInv?.totalInventoryNum ??
    usInv?.cjInventoryNum ??
    usInv?.inventoryNum ??
    variant.warehouseInventoryNum ??
    variant.inventoryNum ??
    data.warehouseInventoryNum ??
    data.totalVerifiedInventory;
  // product/query often returns null inventories — treat as unknown (not hard 0).
  const stockUnknown = rawStock == null || rawStock === "";
  const stockQty = stockUnknown ? null : Number(rawStock);
  const warehouse = usInv || {};
  const cost = parseMoneyToCents(variant.nowPrice ?? variant.sellPrice ?? data.nowPrice ?? data.sellPrice ?? 0);
  return {
    supplierProductId: String(data.pid || data.id || data.productId),
    supplierVariantId: variant.vid || variant.id ? String(variant.vid || variant.id) : null,
    title: String(data.productNameEn || data.nameEn || data.name || "Untitled"),
    brand: data.brand || variant.brand || null,
    category: data.categoryName || null,
    upc: variant.barcode || variant.upc || null,
    imageUrl: (Array.isArray(data.productImage) ? data.productImage[0] : data.bigImage) || null,
    costCents: cost,
    shippingCents: 0,
    warehouseId:
      warehouse.storageId != null
        ? String(warehouse.storageId)
        : warehouse.areaId != null
          ? String(warehouse.areaId)
          : warehouse.stockId != null
            ? String(warehouse.stockId)
            : null,
    warehouseCountry: "US",
    warehouseCity: warehouse.city || warehouse.areaEn || null,
    warehouseRegion: warehouse.state || warehouse.province || warehouse.region || null,
    warehousePostal: warehouse.zip || warehouse.postalCode || null,
    shipsFromUs:
      Boolean(usInv) ||
      String(data.countryCode || "").toUpperCase() === "US" ||
      String(data.productType || "").toUpperCase().includes("WAREHOUSE"),
    processingDays:
      parseDeliveryDays(data.deliveryCycle || variant.deliveryCycle || data.deliveryTime) ??
      (String(data.countryCode || "").toUpperCase() === "US" || Boolean(usInv)
        ? US_LIST_DEFAULT_PROCESSING_DAYS
        : null),
    stockQty,
    stockUnknown,
    weightOz: variant.weight ? Number(variant.weight) * 35.274 : null, // kg→oz if kg
    raw: { product: data, variant },
  };
}

function parseDeliveryDays(cycle) {
  if (!cycle) return null;
  const m = String(cycle).match(/(\d+)\s*[-–]\s*(\d+)/) || String(cycle).match(/(\d+)/);
  if (!m) return null;
  return Number(m[2] || m[1]);
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function gramsOf(value) {
  const n = Number(String(value ?? "").split(/[-–]/)[0]);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** Tip quotes use postage, and the method name lives on option.enName. */
export function parseTipFreightRows(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : [];
  return list
    .map((row) => {
      const agingRaw = row?.logisticAging ?? row?.arrivalTime ?? row?.option?.arrivalTime;
      return {
        cents: dollarsToCents(row?.postage ?? row?.wrapPostage ?? row?.logisticPrice ?? row?.totalPostageFee ?? 0),
        days: numOrNull(agingRaw) ?? parseDeliveryDays(agingRaw),
        method: row?.option?.enName || row?.logisticName || row?.channel?.enName || row?.name || null,
      };
    })
    .filter((row) => row.cents > 0 && row.method)
    .sort((a, b) => a.cents - b.cents);
}

function freightQuoteFromRows(priced, start) {
  const best = priced[0] || null;
  const worst = priced[priced.length - 1] || null;
  if (!best) return null;
  const dayVals = priced.map((p) => p.days).filter((d) => Number(d) > 0);
  return {
    shippingCents: best.cents,
    shipMinCents: best.cents,
    shipMaxCents: worst?.cents || best.cents,
    daysMin: dayVals.length ? Math.min(...dayVals) : best.days,
    daysMax: dayVals.length ? Math.max(...dayVals) : best.days,
    method: best.method,
    methodMax: worst?.method || best.method,
    options: priced,
    startCountryCode: start,
  };
}

/**
 * freightCalculate quotes supplier-shipped goods from the supplier template.
 * When that template returns $0, the CJ trial quote is the price we can actually buy.
 */
async function tipFreightFallback(ctx, token, input) {
  if (!input?.productId || !input?.vid) return { error: "cj_freight_empty" };
  let detail;
  try {
    detail = await ctx.queue.withBackoff(() =>
      cjFetch(ctx, "GET", "/product/query", { pid: input.productId }, token),
    );
  } catch (err) {
    return { error: String(err?.message || err).slice(0, 160) };
  }
  const data = detail?.data || {};
  const variants = Array.isArray(data.variants) ? data.variants : [];
  const variant = variants.find((row) => String(row?.vid) === String(input.vid)) || variants[0] || {};
  const sku = String(input.sku || variant.variantSku || data.productSku || "").trim();
  const weight = gramsOf(variant.variantWeight || data.packingWeight || data.productWeight);
  const volume =
    Number(variant.variantVolume) ||
    (Number(variant.variantLength) || 0) * (Number(variant.variantWidth) || 0) * (Number(variant.variantHeight) || 0) ||
    1;
  const props = Array.isArray(data.productProEnSet) && data.productProEnSet.length ? data.productProEnSet : ["COMMON"];
  if (!sku || !(weight > 0)) return { error: "cj_freight_empty" };

  let lastError = "cj_freight_empty";
  for (const start of input.starts || ["US"]) {
    try {
      const res = await ctx.queue.withBackoff(() =>
        cjFetch(
          ctx,
          "POST",
          "/logistic/freightCalculateTip",
          {
            reqDTOS: [
              {
                trialCalculationType: "0",
                srcAreaCode: start,
                destAreaCode: input.endCountry || "US",
                zip: input.zip,
                weight,
                wrapWeight: weight,
                volume,
                productProp: props,
                skuList: [sku],
                freightTrialSkuList: [
                  {
                    sku,
                    vid: input.vid,
                    skuQuantity: input.qty || 1,
                    skuWeight: weight,
                    skuVolume: volume,
                    productPropList: props,
                  },
                ],
              },
            ],
          },
          token,
        ),
      );
      if (res && res.success === false && res.code && res.code !== 200) {
        lastError = String(res.message || res.code).slice(0, 160);
        continue;
      }
      const quote = freightQuoteFromRows(parseTipFreightRows(res?.data), start);
      if (quote) return quote;
      lastError = "cj_freight_empty";
    } catch (err) {
      lastError = String(err?.message || err).slice(0, 160);
    }
  }
  return { error: lastError };
}

export const __test = {
  flattenListV2,
  flattenCategoryIds,
  mapListRow,
  mapProductDetail,
  parseDeliveryDays,
  parseTipFreightRows,
  normalizeTitle,
};
