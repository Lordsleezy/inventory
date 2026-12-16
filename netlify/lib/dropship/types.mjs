/**
 * Shared shapes for dropship supplier adapters.
 * One adapter file per supplier; this is the contract they implement.
 */

/** @typedef {'cj'|'eprolo'|'doba'|'printify'} SupplierId */

/**
 * @typedef {object} CatalogPage
 * @property {CatalogItem[]} items
 * @property {number} page
 * @property {number} [totalPages]
 * @property {boolean} hasMore
 * @property {number} [pointsSpent]
 */

/**
 * @typedef {object} CatalogItem
 * @property {string} supplierProductId
 * @property {string|null} [supplierVariantId]
 * @property {string} title
 * @property {string|null} [brand]
 * @property {string|null} [category]
 * @property {string|null} [upc]
 * @property {string|null} [imageUrl]
 * @property {number} costCents
 * @property {number} [shippingCents]
 * @property {string|null} [warehouseId]
 * @property {string|null} [warehouseCountry]
 * @property {string|null} [warehouseCity]
 * @property {string|null} [warehouseRegion]
 * @property {string|null} [warehousePostal]
 * @property {boolean} shipsFromUs
 * @property {number|null} [processingDays]
 * @property {number} stockQty
 * @property {number|null} [weightOz]
 * @property {object} [raw]
 */

/**
 * @typedef {object} StockQuote
 * @property {boolean} inStock
 * @property {number} stockQty
 * @property {number} costCents
 * @property {number} shippingCents
 * @property {boolean} shipsFromUs
 * @property {object|null} [warehouse]
 */

/**
 * @typedef {object} ShipEstimate
 * @property {number} shippingCents
 * @property {number|null} [daysMin]
 * @property {number|null} [daysMax]
 * @property {string|null} [method]
 */

/**
 * @typedef {object} PlaceOrderInput
 * @property {string} externalOrderId
 * @property {string} supplierProductId
 * @property {string|null} [supplierVariantId]
 * @property {number} quantity
 * @property {{ name: string, phone?: string|null, line1: string, line2?: string|null, city: string, region: string, postal: string, country: string }} address
 * @property {string|null} [warehouseId]
 * @property {boolean} [blindShipping]
 * @property {string|null} [storeName]
 * @property {string|null} [remark]
 */

/**
 * @typedef {object} PlaceOrderResult
 * @property {string} supplierOrderId
 * @property {string} [status]
 * @property {number|null} [chargedCents]
 * @property {object} [raw]
 */

/**
 * @typedef {object} TrackingInfo
 * @property {string|null} trackingNumber
 * @property {string|null} [carrier]
 * @property {string|null} [status]
 * @property {object} [raw]
 */

/**
 * @typedef {object} AccountBalance
 * @property {number|null} balanceCents
 * @property {number|null} [pointsRemaining]
 * @property {string} currency
 */

/**
 * @typedef {object} SupplierAdapter
 * @property {SupplierId} id
 * @property {string} label
 * @property {boolean} enabled
 * @property {string} [statusHint]
 * @property {(ctx: object) => Promise<{ok:boolean, detail?:string}>} testConnection
 * @property {(ctx: object, opts: {page:number, size?:number, usOnly?:boolean}) => Promise<CatalogPage>} listCatalog
 * @property {(ctx: object, productId: string, variantId?: string|null) => Promise<CatalogItem|null>} getProduct
 * @property {(ctx: object, productId: string, variantId?: string|null) => Promise<StockQuote>} liveStock
 * @property {(ctx: object, input: object) => Promise<ShipEstimate>} shippingEstimate
 * @property {(ctx: object, input: PlaceOrderInput) => Promise<PlaceOrderResult>} placeOrder
 * @property {(ctx: object, supplierOrderId: string) => Promise<TrackingInfo>} getTracking
 * @property {(ctx: object) => Promise<AccountBalance>} getBalance
 */

export const SUPPLIER_IDS = /** @type {const} */ (["cj", "eprolo", "doba", "printify"]);

export function normalizeTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parent DS-00001 or variation DS-00001-Gold2-13.
 * @returns {{ baseSku: string, variationKey: string|null, raw: string }|null}
 */
export function parseDropshipSku(sku) {
  const raw = String(sku || "").trim();
  const m = raw.match(/^(DS-\d+)(?:-(.+))?$/i);
  if (!m) return null;
  const num = m[1].replace(/^ds-/i, "DS-");
  return {
    baseSku: num,
    variationKey: m[2] ? String(m[2]) : null,
    raw,
  };
}

export function isDropshipSku(sku) {
  return Boolean(parseDropshipSku(sku));
}

export function dollarsToCents(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/**
 * CJ list prices often arrive as ranges: "2.86 -- 3.35" or "0.46-1.65".
 * Use the low end (variant "from" price) so browse/hunter aren't stuck at $0.
 */
export function parseMoneyToCents(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return dollarsToCents(v);
  const s = String(v).trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return dollarsToCents(s);
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])).filter((n) => Number.isFinite(n));
  if (!nums.length) return 0;
  return dollarsToCents(Math.min(...nums));
}

/**
 * CJ listV2 rows carry US warehouse stock on warehouseInventoryNum / totalVerifiedInventory.
 * product/query often returns null inventories — never treat that as a real zero over list stock.
 */
export function stockFromCjRaw(raw) {
  const state = cjListStockState(raw);
  return state.known ? state.qty : 0;
}

/** Explicit list/query warehouse stock: known zero vs unknown/missing. */
export function cjListStockState(raw) {
  if (!raw || typeof raw !== "object") return { qty: null, known: false };
  let sawExplicit = false;
  let bestPositive = 0;
  for (const key of ["warehouseInventoryNum", "totalVerifiedInventory", "inventoryNum"]) {
    if (raw[key] == null || raw[key] === "") continue;
    const n = Number(raw[key]);
    if (!Number.isFinite(n)) continue;
    sawExplicit = true;
    if (n > 0) bestPositive = Math.max(bestPositive, Math.trunc(n));
  }
  if (!sawExplicit) return { qty: null, known: false };
  if (bestPositive > 0) return { qty: bestPositive, known: true };
  return { qty: 0, known: true };
}

/** Prefer positive column stock; fall back to CJ list raw fields. */
export function effectiveCatalogStock(stockQty, raw) {
  const col = Number(stockQty);
  if (Number.isFinite(col) && col > 0) return Math.trunc(col);
  return stockFromCjRaw(raw);
}

/**
 * Decide whether to push variant qtys to eBay.
 * - All variants have known inventory → push (including zeros).
 * - List row explicitly says 0 → push zeros (do not keep stale Active qty).
 * - Otherwise inventories are unknown → keep prior eBay qty.
 */
export function decideEbayVariantStockPush({ variants, catalogRaw } = {}) {
  const list = Array.isArray(variants) ? variants : [];
  const allKnown = list.length > 0 && list.every((v) => v?.stockKnown === true);
  if (allKnown) {
    const aggregateStock = list.reduce((sum, v) => sum + (Number(v.stockQty) || 0), 0);
    return { push: true, reason: "variants_known", aggregateStock };
  }
  const listState = cjListStockState(catalogRaw);
  if (listState.known && listState.qty === 0) {
    return { push: true, reason: "list_warehouse_zero", aggregateStock: 0, forceZero: true };
  }
  return {
    push: false,
    reason: "cj_variant_stock_empty_kept_prior",
    aggregateStock: list.reduce((sum, v) => sum + (Number(v.stockQty) || 0), 0),
  };
}
