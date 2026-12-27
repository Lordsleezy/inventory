/**
 * Parse CJ product/query payloads into gallery images + sellable variants
 * (color / size / etc.) for eBay inventory item groups.
 */
import { parseMoneyToCents } from "./types.mjs";

/**
 * @param {unknown} data CJ product object (product/query data)
 * @returns {string[]}
 */
export function collectCjGallery(data) {
  if (!data || typeof data !== "object") return [];
  const out = [];
  const push = (v) => {
    if (!v) return;
    if (typeof v === "string") {
      const s = v.trim();
      if (!s) return;
      if (s.startsWith("[")) {
        try {
          const parsed = JSON.parse(s);
          if (Array.isArray(parsed)) parsed.forEach(push);
        } catch {
          out.push(s);
        }
        return;
      }
      out.push(s);
      return;
    }
    if (Array.isArray(v)) v.forEach(push);
  };
  push(data.bigImage);
  push(data.productImage);
  push(data.productImageSet);
  // de-dupe, keep order
  const seen = new Set();
  return out.filter((u) => {
    if (seen.has(u)) return false;
    seen.add(u);
    return /^https?:\/\//i.test(u);
  });
}

/**
 * Infer Color + Size (or Style) from CJ variantKey / variantSku / name.
 * @param {object} variant
 * @returns {{ color: string|null, size: string|null, key: string }}
 */
export function parseCjVariantAspects(variant) {
  const key = String(variant?.variantKey || "").trim();
  const sku = String(variant?.variantSku || "").trim();
  const name = String(variant?.variantNameEn || variant?.variantName || "").trim();

  let color = null;
  let size = null;

  // Preferred: "Gold2-13" or SKU "...-Gold2-13"
  const fromKey = key.match(/^(.+?)-(\d{1,2})$/);
  if (fromKey) {
    color = cleanColor(fromKey[1]);
    size = fromKey[2];
  } else {
    const fromSku = sku.match(/-([A-Za-z][A-Za-z0-9]*)-(\d{1,2})$/);
    if (fromSku) {
      color = cleanColor(fromSku[1]);
      size = fromSku[2];
    } else {
      const fromName = name.match(/\b([A-Za-z][A-Za-z0-9]*)\s+(\d{1,2})\s*$/);
      if (fromName) {
        color = cleanColor(fromName[1]);
        size = fromName[2];
      }
    }
  }

  // variantProperty sometimes JSON array of {name,value}
  try {
    const props = typeof variant?.variantProperty === "string"
      ? JSON.parse(variant.variantProperty || "[]")
      : variant?.variantProperty;
    if (Array.isArray(props)) {
      for (const p of props) {
        const n = String(p?.name || p?.nameEn || "").toLowerCase();
        const val = String(p?.value || p?.valueEn || "").trim();
        if (!val) continue;
        if (!color && /color|colour|finish/.test(n)) color = cleanColor(val);
        if (!size && /size|ring/.test(n)) size = val.replace(/[^\d.]/g, "") || val;
      }
    }
  } catch {
    /* ignore */
  }

  return {
    color,
    size,
    key: key || [color, size].filter(Boolean).join("-") || sku || String(variant?.vid || ""),
  };
}

function cleanColor(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  // Gold2 → Gold 2 (readable on eBay)
  const m = s.match(/^([A-Za-z]+)(\d+)$/);
  if (m) return `${m[1]} ${m[2]}`;
  return s;
}

/**
 * US warehouse stock for one CJ variant row.
 * Returns { qty, known }. product/query often omits inventories — that is
 * unknown (known=false), not a hard zero. Do not use product-level warehouse
 * totals as every variant's qty (that faked in-stock on eBay).
 * @param {object} variant
 * @param {object} [product]
 */
export function readCjVariantStock(variant, product = null) {
  const inventories = variant?.inventory || variant?.inventories || product?.inventories || [];
  const invList = Array.isArray(inventories) ? inventories : [];
  const usInv = invList.find((inv) => String(inv.countryCode || inv.country || "").toUpperCase() === "US");
  const raw =
    usInv?.totalInventoryNum ??
    usInv?.cjInventoryNum ??
    usInv?.inventoryNum ??
    variant?.warehouseInventoryNum ??
    variant?.inventoryNum;
  if (raw == null || raw === "") return { qty: null, known: false };
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return { qty: 0, known: true };
  return { qty: Math.trunc(n), known: true };
}

/**
 * US warehouse stock for one CJ variant row (0 when unknown — prefer readCjVariantStock).
 * @param {object} variant
 * @param {object} [product]
 */
export function stockFromCjVariant(variant, product = null) {
  const { qty, known } = readCjVariantStock(variant, product);
  return known ? qty : 0;
}

/**
 * Build variation rows for eBay + CJ place mapping.
 * @param {object} data CJ product
 * @param {{ baseSku: string, maxVariants?: number, sizeAspectName?: string }} opts
 */
export function buildCjVariationPlan(data, opts = {}) {
  const baseSku = String(opts.baseSku || "DS").trim();
  const maxVariants = Math.min(250, Math.max(1, Number(opts.maxVariants) || 250));
  const sizeAspectName = String(opts.sizeAspectName || "Ring Size").trim() || "Ring Size";
  const gallery = collectCjGallery(data);
  const rawVariants = Array.isArray(data?.variants)
    ? data.variants
    : Array.isArray(data?.productSkuReqs)
      ? data.productSkuReqs
      : Array.isArray(data?.productVariantList)
        ? data.productVariantList
        : [];

  const colors = new Set();
  const sizes = new Set();
  const variants = [];
  const usedEbaySkus = new Set();

  for (const v of rawVariants) {
    const vid = v?.vid || v?.id;
    if (!vid) continue;
    const aspects = parseCjVariantAspects(v);
    const costCents = parseMoneyToCents(v.variantSellPrice ?? v.nowPrice ?? v.sellPrice ?? 0);
    let ebaySku = `${baseSku}-${sanitizeSkuPart(aspects.key || String(vid).slice(0, 12))}`;
    ebaySku = ebaySku.slice(0, 50);
    if (usedEbaySkus.has(ebaySku)) {
      ebaySku = `${baseSku}-${String(vid).replace(/[^a-zA-Z0-9]/g, "").slice(0, 16)}`.slice(0, 50);
    }
    usedEbaySkus.add(ebaySku);
    if (aspects.color) colors.add(aspects.color);
    if (aspects.size) sizes.add(aspects.size);
    const image = v.variantImage || gallery[0] || null;
    const stock = readCjVariantStock(v, data);
    variants.push({
      ebaySku,
      cjVid: String(vid),
      cjVariantSku: v.variantSku ? String(v.variantSku) : null,
      color: aspects.color,
      size: aspects.size,
      key: aspects.key,
      costCents,
      stockQty: stock.known ? stock.qty : 0,
      stockKnown: stock.known,
      image,
      titleSuffix: [aspects.color, aspects.size].filter(Boolean).join(" / "),
    });
    if (variants.length >= maxVariants) break;
  }

  // eBay requires each variesBy specification to have 2+ values.
  const variesBy = [];
  if (colors.size > 1) {
    variesBy.push({ name: "Color", values: [...colors].sort((a, b) => a.localeCompare(b)) });
  }
  if (sizes.size > 1) {
    variesBy.push({
      name: sizeAspectName,
      values: [...sizes].sort((a, b) => Number(a) - Number(b) || String(a).localeCompare(String(b))),
    });
  }

  const isVariation = variants.length > 1 && variesBy.length > 0;

  return {
    gallery: gallery.length ? gallery : [...new Set(variants.map((v) => v.image).filter(Boolean))],
    variants,
    variesBy,
    isVariation,
    inventoryItemGroupKey: String(baseSku).replace(/[^a-zA-Z0-9]/g, "").slice(0, 50) || "DSGRP",
    colorCount: colors.size,
    sizeCount: sizes.size,
    sizeAspectName,
  };
}

function sanitizeSkuPart(s) {
  return String(s || "")
    .replace(/\s+/g, "")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 32) || "VAR";
}

/**
 * Map an eBay line SKU back to a CJ variant using listing_meta.
 * @param {string} lineSku
 * @param {object|null} listingMeta
 */
export function resolveCjVariantFromEbaySku(lineSku, listingMeta) {
  const sku = String(lineSku || "").trim();
  const variants = Array.isArray(listingMeta?.variants) ? listingMeta.variants : [];
  const hits = variants.filter((v) => String(v.ebaySku) === sku);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return hits.find((v) => Number(v.stockQty) > 0) || hits[0];
  // Parent DS-00001 with no suffix — prefer a variant that still has stock
  if (/^DS-\d+$/i.test(sku) && variants.length) {
    return variants.find((v) => Number(v.stockQty) > 0) || variants[0];
  }
  return null;
}
