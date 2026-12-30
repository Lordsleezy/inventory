import { floorLog } from "./floor-log.mjs";
import { dbBusy, sleep } from "./bg-guard.mjs";
import { serviceClient } from "./server.mjs";
import { ebayFetch, listSku, userToken, withdrawSku } from "./ebay.mjs";
import { ebayFailureLabel, formatEbayError } from "./ebay-errors.mjs";
import { publicPhotoUrl } from "./ebay-photos.mjs";
import { composeChannelDescription, parseListingSpecs } from "./listing-copy.mjs";
import { ebayDescription } from "./ebay-product.mjs";
import { gtinIssue } from "./gtin.mjs";
import { fillAspects, pickCategorySuggestion, rankCategorySuggestions } from "./ebay-aspects.mjs";
import {
  fetchLiveAspects,
  fetchLiveConditions,
  resolveFloorCategory,
  categoryName,
  categoryInfo,
  suggestCategories,
} from "./ebay-catalog.mjs";
import { inventoryConditionEnum, mapFloorCondition } from "./ebay-conditions.mjs";
import { appendClearanceFooter, clearanceCondition, isCollectible } from "./ebay-listing-standards.mjs";
import { ebayDraftEligibility } from "./ebay-eligibility.mjs";
import { evaluateMarketplaceEligibility } from "./marketplace-eligibility.mjs";
import { ensureMarket, summarizeMarket } from "./ebay-market.mjs";
import {
  addressTo,
  allowedCarriers,
  liveRates,
} from "./shippo.mjs";
import {
  draftReadiness,
  ebayPriceCents,
  fallbackLabelCents,
  farZoneAddress,
  priceQuotes,
  allowsFreeShipping,
  shippingModeForLabel,
} from "./ebay-price.mjs";
import { heavyFurnitureBufferCents } from "./ebay-heavy-buffer.mjs";
import { getShippingServiceDetails } from "./ebay-trading.mjs";

export const POLICY_SETUP = [
  "eBay business policies are not ready on this account.",
  "1. Sign in to Seller Hub → Account → Business policies, and opt in if eBay asks.",
  "2. Create a payment policy.",
  "3. Create a return policy (30 days is fine).",
  "4. Create a shipping policy with FREE shipping (buyer pays $0).",
  "5. Create a second shipping policy with CALCULATED shipping (buyer pays the carrier rate from the package weight and dimensions).",
  "Then come back to eBay drafts and push again.",
].join("\n");

const SETTING_KEYS = [
  "ebay_fee_pct", "ebay_per_order_cents", "ebay_free_ship_cutoff_cents", "ebay_shipping_buffer_cents", "ebay_price_ending", "ebay_far_zip",
  "ship_excluded_categories", "ship_excluded_keywords", "ship_max_weight_lb", "ship_max_length_in",
  "ship_max_length_girth_in", "ship_from", "ebay_policy_status",
];

function scalar(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === "number" || typeof value === "string") return value;
  return fallback;
}

export function readEbaySettings(rows) {
  const map = Object.fromEntries((rows || []).map((row) => [row.key, row.value]));
  const list = (key) => (Array.isArray(map[key]) ? map[key].map((x) => String(x)) : []);
  return {
    feePct: Number(scalar(map.ebay_fee_pct, 13.25)) || 13.25,
    perOrderCents: Math.round(Number(scalar(map.ebay_per_order_cents, 40)) || 0),
    cutoffCents: Math.round(Number(scalar(map.ebay_free_ship_cutoff_cents, 1500)) || 1500),
    bufferCents: Math.round(Number(scalar(map.ebay_shipping_buffer_cents, 200)) || 0),
    ending: Math.round(Number(scalar(map.ebay_price_ending, 99)) || 99),
    farZip: String(scalar(map.ebay_far_zip, "10001") || "10001"),
    excludedCategories: list("ship_excluded_categories"),
    excludedKeywords: list("ship_excluded_keywords"),
    maxWeightLb: Number(scalar(map.ship_max_weight_lb, 70)) || 70,
    maxLengthIn: Number(scalar(map.ship_max_length_in, 108)) || 108,
    maxGirthIn: Number(scalar(map.ship_max_length_girth_in, 165)) || 165,
    shipFrom: map.ship_from && typeof map.ship_from === "object" ? map.ship_from : null,
    policyStatus: map.ebay_policy_status && typeof map.ebay_policy_status === "object" ? map.ebay_policy_status : null,
  };
}

export async function loadEbaySettings(storeId) {
  const sb = serviceClient();
  const { data, error } = await sb.from("store_settings").select("key,value").eq("store_id", storeId).in("key", SETTING_KEYS);
  if (error) throw new Error(error.message);
  return readEbaySettings(data);
}

function boxOf(unit) {
  return {
    length_in: numOrNull(unit?.package_length_in),
    width_in: numOrNull(unit?.package_width_in),
    height_in: numOrNull(unit?.package_height_in),
    weight_lb: numOrNull(unit?.package_weight_lb),
  };
}

function numOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function boxKey(box) {
  if (!box?.length_in || !box.width_in || !box.height_in || !box.weight_lb) return "";
  return `${box.length_in}x${box.width_in}x${box.height_in}@${box.weight_lb}`;
}

function clipTitle(value) {
  const title = String(value || "").replace(/\s+/g, " ").trim();
  return title.length > 80 ? title.slice(0, 77).trimEnd() + "..." : title;
}

function aspectMap(unit) {
  const specs = parseListingSpecs(unit?.listing_specs) || {};
  const fromSpecs = specs.ebay_aspects && typeof specs.ebay_aspects === "object" ? specs.ebay_aspects : {};
  const fromColumn = unit?.ebay_item_specifics && typeof unit.ebay_item_specifics === "object" ? unit.ebay_item_specifics : {};
  const out = {};
  for (const [name, value] of Object.entries({ ...fromColumn, ...fromSpecs })) {
    const text = Array.isArray(value) ? value.filter(Boolean).join(", ") : value == null ? "" : String(value).trim();
    if (name.toLowerCase() === "upc" && gtinIssue(text)) continue;
    if (text) out[name] = text;
  }
  return out;
}

function locked(draft, field) {
  return Array.isArray(draft?.locks) && draft.locks.includes(field);
}

function titleBrand(brand) {
  const value = String(brand || "").replace(/\s+/g, " ").trim();
  if (!value || /^(unbranded|generic|unknown|n\/?a|none|null|no brand)$/i.test(value)) return "";
  return value;
}

function stripLeadingUnbranded(value) {
  return String(value || "").replace(/^\s*unbranded\b[\s,;:/-]*/i, "").replace(/\s+/g, " ").trim();
}

function autoTitle(unit) {
  if (unit.ebay_title) return clipTitle(stripLeadingUnbranded(unit.ebay_title));
  const brand = titleBrand(unit.brand);
  const model = stripLeadingUnbranded(unit.model);
  const title = stripLeadingUnbranded(unit.title);
  const name = [brand, model].filter(Boolean).join(" ").trim() || title || `SKU ${unit.sku}`;
  return clipTitle([name, unit.condition].filter(Boolean).join(" — "));
}

function autoDescription(unit) {
  return ebayDescription(composeChannelDescription({
    listingBody: unit.listing_body,
    brand: unit.brand,
    model: unit.model,
    title: unit.title,
    specs: parseListingSpecs(unit.listing_specs),
    condition: unit.condition,
    testStatus: unit.test_status,
    defectNotes: unit.defect_notes,
    sku: unit.sku,
  }), unit.sku);
}

function quoteKey(box, settings) {
  const key = boxKey(box);
  return key ? `${key}|${settings.farZip}|${settings.shipFrom?.zip || "95663"}` : "";
}

function needsQuote(row, settings, now = Date.now()) {
  const key = quoteKey(row.box, settings);
  if (!key || row.status === "live") return false;
  const ttl = row.label_source === "fallback" ? 30 * 60_000 : 24 * 60 * 60_000;
  return row.label_cents == null || row.label_key !== key || !row.label_quoted_at ||
    now - Date.parse(row.label_quoted_at) >= ttl;
}

function setQuote(row, quote, settings) {
  row.label_cents = quote.cents;
  row.label_source = quote.source;
  row.label_key = quoteKey(row.box, settings);
  row.label_quoted_at = new Date().toISOString();
  return withReadiness(applyPrice(row, settings));
}

function localCategoryId(unit) {
  const raw = String(unit?.ebay_category || "").trim();
  if (/^\d+$/.test(raw)) return raw;
  return resolveFloorCategory(unit?.category || raw)?.ebayCategoryId || null;
}

function applyPrice(row, settings) {
  if (row.status === "live") return row;
  const box = row.box;
  const key = quoteKey(box, settings);
  if (!key) {
    row.label_cents = null;
    row.shipping_buffer_cents = 0;
    row.label_source = null;
    row.label_key = "";
    row.label_quoted_at = null;
    if (!locked(row, "shipping")) row.shipping_mode = null;
    if (!locked(row, "price")) row.price_cents = null;
    return row;
  }
  if (row.label_key !== key) {
    row.label_cents = null;
    row.label_source = null;
    row.label_quoted_at = null;
  }
  if (row.label_cents == null) {
    if (!locked(row, "shipping")) row.shipping_mode = null;
    if (!locked(row, "price")) row.price_cents = null;
  }
  if (!locked(row, "shipping") && row.label_cents != null) {
    row.shipping_mode = shippingModeForLabel(row.label_cents, settings.cutoffCents);
  }
  const heavyCents = heavyFurnitureBufferCents(row);
  const freeBuffer = settings.bufferCents + heavyCents;
  row.shipping_buffer_cents = row.shipping_mode === "free" ? freeBuffer : heavyCents;
  if (!locked(row, "price") && row.shipping_mode && row.label_cents != null) {
    row.price_cents = ebayPriceCents({
      floorCents: row.floor_cents + (row.shipping_mode === "calculated" ? heavyCents : 0),
      labelCents: row.label_cents,
      bufferCents: row.shipping_mode === "free" ? freeBuffer : 0,
      mode: row.shipping_mode,
      feePct: settings.feePct,
      perOrderCents: settings.perOrderCents,
      ending: settings.ending,
    });
  }
  // Under $30 must be buyer-pays — never free ship, even when the label is cheap.
  const ask = row.price_cents != null ? row.price_cents : row.floor_cents;
  if (!locked(row, "shipping") && row.shipping_mode === "free" && !allowsFreeShipping(ask)) {
    row.shipping_mode = "calculated";
    row.shipping_buffer_cents = heavyCents;
    if (!locked(row, "price") && row.label_cents != null) {
      row.price_cents = ebayPriceCents({
        floorCents: row.floor_cents + heavyCents,
        labelCents: row.label_cents,
        bufferCents: 0,
        mode: "calculated",
        feePct: settings.feePct,
        perOrderCents: settings.perOrderCents,
        ending: settings.ending,
      });
    }
  }
  return row;
}

function withReadiness(row) {
  row.condition_not_supported = Boolean(row.category_id && row.aspect_defs?.length && !row.conditions?.length);
  const check = draftReadiness(row);
  row.checklist = check.items;
  row.ready = check.ready;
  return row;
}

function draftFromUnit(unit, photos, listing, previous, settings) {
  const prev = previous || {};
  const box = boxOf(unit);
  const row = {
    store_id: unit.store_id,
    sku: unit.sku,
    status: listing?.status === "listed" ? "live" : "draft",
    title: locked(prev, "title") ? prev.title : autoTitle(unit),
    description: locked(prev, "description") ? ebayDescription(prev.description, unit.sku) : autoDescription(unit),
    category_id: locked(prev, "category") ? prev.category_id : (prev.category_id || localCategoryId(unit)),
    category_name: locked(prev, "category") ? prev.category_name : (prev.category_name || null),
    suggestions: prev.suggestions || [],
    condition_id: locked(prev, "condition") ? prev.condition_id : (prev.condition_id || null),
    condition_enum: locked(prev, "condition") ? prev.condition_enum : (prev.condition_enum || null),
    condition_not_supported: Boolean(prev.category_id && prev.aspect_defs?.length && !prev.conditions?.length),
    condition_notes: locked(prev, "condition_notes") ? prev.condition_notes : (unit.defect_notes || ""),
    aspects: locked(prev, "aspects") ? prev.aspects || {} : { ...aspectMap(unit), ...(prev.aspects || {}) },
    aspect_defs: prev.aspect_defs || [],
    conditions: prev.conditions || [],
    photo_paths: locked(prev, "photos") ? prev.photo_paths || [] : photos,
    shipping_mode: prev.shipping_mode || null,
    price_cents: prev.price_cents ?? null,
    shipping_buffer_cents: prev.shipping_buffer_cents ?? 0,
    label_cents: prev.label_cents ?? null,
    label_source: prev.label_source || null,
    label_key: prev.label_key || "",
    label_quoted_at: prev.label_quoted_at || null,
    ebay_error: prev.ebay_error || null,
    listing_id: listing?.listing_id || prev.listing_id || null,
    offer_id: listing?.offer_id || prev.offer_id || null,
    view_url: prev.view_url || null,
    locks: prev.locks || [],
    floor_cents: unit.ask_cents,
    unit_brand: unit.brand,
    unit_model: unit.model,
    unit_upc: unit.upc,
    box,
    updated_at: new Date().toISOString(),
  };
  if (listing?.status === "listed" && listing.listing_id) {
    row.view_url = prev.view_url || null;
  }
  return withReadiness(applyPrice(row, settings));
}

async function unitsForDrafts(sb, storeId) {
  const units = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await sb
      .from("units")
      .select("store_id,sku,title,brand,model,upc,category,condition,test_status,defect_notes,ask_cents,state,listing_body,listing_specs,ebay_title,ebay_category,ebay_item_specifics,package_length_in,package_width_in,package_height_in,package_weight_lb,requires_power,is_electrical,is_camera,has_stock_photos,has_ai_images,has_manufacturer_photos")
      .eq("store_id", storeId)
      .eq("state", "available")
      .gt("ask_cents", 0)
      .range(from, from + 499);
    if (error) throw new Error(error.message);
    units.push(...(data || []));
    if (!data || data.length < 500) break;
  }
  return units;
}

async function photosBySku(sb, storeId, skus) {
  const map = new Map();
  for (let i = 0; i < skus.length; i += 100) {
    const slice = skus.slice(i, i + 100);
    const { data, error } = await sb
      .from("photos")
      .select("sku,path,is_primary,created_at")
      .eq("store_id", storeId)
      .in("sku", slice);
    if (error) throw new Error(error.message);
    for (const row of data || []) {
      if (!row.path || String(row.path).includes("/official-")) continue;
      const list = map.get(row.sku) || [];
      list.push(row);
      map.set(row.sku, list);
    }
  }
  for (const [sku, list] of map) {
    list.sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || String(a.created_at).localeCompare(String(b.created_at)));
    map.set(sku, list.map((row) => row.path));
  }
  return map;
}

async function loadEbayPolicyContext(sb, storeId, skus) {
  const [{ data: rule }, { data: strikes }, { data: overrides }] = await Promise.all([
    sb.from("marketplace_policy_rules").select("enabled,rules").eq("store_id", storeId).eq("channel", "ebay").maybeSingle(),
    sb.from("marketplace_policy_strikes").select("sku").eq("store_id", storeId).eq("channel", "ebay").in("sku", skus.length ? skus : ["__none__"]),
    sb.from("unit_marketplace_overrides").select("sku,decision,note").eq("store_id", storeId).eq("channel", "ebay").in("sku", skus.length ? skus : ["__none__"]),
  ]);
  return {
    rules: rule?.enabled === false ? { enabled: false } : (rule?.rules || { enabled: true }),
    strikes: new Set((strikes || []).map((r) => r.sku)),
    overrides: new Map((overrides || []).map((r) => [r.sku, r])),
  };
}

function ebayPolicyOk(unit, ctx) {
  const result = evaluateMarketplaceEligibility(unit, ctx.rules, {
    channel: "ebay",
    channelLabel: "eBay",
    strike: ctx.strikes.has(unit.sku),
    override: ctx.overrides.get(unit.sku) || null,
  });
  return result.status === "allow";
}

export async function syncDrafts(storeId, { quoteLimit = 8, pace = false } = {}) {
  const sb = serviceClient();
  const settings = await loadEbaySettings(storeId);
  const [units, existingRes, listingRes] = await Promise.all([
    unitsForDrafts(sb, storeId),
    sb.from("ebay_drafts").select("*").eq("store_id", storeId),
    sb.from("listings").select("sku,status,listing_id,offer_id").eq("store_id", storeId).eq("channel", "ebay"),
  ]);
  if (existingRes.error) throw new Error(existingRes.error.message);
  if (listingRes.error) throw new Error(listingRes.error.message);
  const photos = await photosBySku(sb, storeId, units.map((unit) => unit.sku));
  const previous = new Map((existingRes.data || []).map((row) => [row.sku, row]));
  const listings = new Map((listingRes.data || []).map((row) => [row.sku, row]));
  const policyCtx = await loadEbayPolicyContext(sb, storeId, units.map((u) => u.sku));
  const keep = [];
  for (const unit of units) {
    const paths = photos.get(unit.sku) || [];
    const gate = ebayDraftEligibility({ ...unit, photo_count: paths.length }, settings);
    const policy = ebayPolicyOk(unit, policyCtx);
    const listing = listings.get(unit.sku);
    const live = listing?.status === "listed";
    if ((!gate.ok || !policy) && !live) continue;
    keep.push(draftFromUnit({ ...unit, store_id: storeId }, paths, listing, previous.get(unit.sku), settings));
  }
  const keepSkus = new Set(keep.map((row) => row.sku));
  const drop = (existingRes.data || []).filter((row) => !keepSkus.has(row.sku)).map((row) => row.sku);
  if (drop.length) {
    const { error } = await sb.from("ebay_drafts").delete().eq("store_id", storeId).in("sku", drop);
    if (error) throw new Error(error.message);
  }
  const pending = keep.filter((row) => needsQuote(row, settings)).slice(0, quoteLimit);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(pace ? 1 : 4, pending.length) }, async () => {
    while (cursor < pending.length) {
      const row = pending[cursor++];
      const quote = await quoteLabel(sb, storeId, settings, row.box);
      setQuote(row, quote, settings);
      if (pace) await sleep(500);
    }
  }));
  const quoted = pending.length;
  // Only drafts that actually changed are written. Each draft carries ~60 kB of jsonb, so rewriting every
  // draft on every run (as this used to) is what overloaded the database.
  const changed = keep.filter((row) => rowChanged(row, previous.get(row.sku)));
  const size = pace ? 10 : 50;
  let written = 0;
  let stopped = null;
  for (let i = 0; i < changed.length; i += size) {
    if (pace && i > 0) {
      await sleep(400);
      if (await dbBusy(sb)) { stopped = "busy"; break; }
    }
    const slice = changed.slice(i, i + size).map(persistShape);
    const { error } = await sb.from("ebay_drafts").upsert(slice, { onConflict: "store_id,sku" });
    if (error) throw new Error(error.message);
    written += slice.length;
  }
  const ready = keep.filter((row) => row.ready).length;
  const needsBox = keep.filter((row) => row.checklist?.some((item) => item.label === "Needs box size" && !item.ok)).length;
  return { total: keep.length, ready, needsBox, live: keep.filter((row) => row.status === "live").length, quoted, changed: changed.length, written, stopped };
}

const canon = (value) => JSON.stringify(value ?? null, (_key, v) => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

/** True when the draft differs from what is already stored (ignoring the always-new updated_at). */
export function rowChanged(next, prev) {
  if (!prev) return true;
  const { updated_at: _ignored, ...rest } = persistShape(next);
  return Object.keys(rest).some((key) => canon(rest[key]) !== canon(prev[key]));
}

function persistShape(row) {
  const { floor_cents, box, quotes, dims_source, market, unit_brand, unit_model, unit_upc, condition_not_supported, ...rest } = row;
  return rest;
}

export async function quoteLabel(sb, storeId, settings, box) {
  const pkg = { length_in: box.length_in, width_in: box.width_in, height_in: box.height_in, weight_lb: box.weight_lb };
  try {
    const from = settings.shipFrom || {
      name: "Open Box Industries", street1: "3125 Penryn Rd", street2: "Suite 320", city: "Penryn", state: "CA", zip: "95663", country: "US", phone: "2799770722",
    };
    const live = await liveRates({
      shipFrom: from,
      to: addressTo(farZoneAddress(settings.farZip)),
      pkg,
      carriers: await allowedCarriers(sb, storeId),
    });
    const cents = live.rates?.[0]?.amount_cents || live.all?.[0]?.amount_cents;
    if (cents > 0) return { cents, source: "shippo" };
  } catch {
    /* Shippo down or no rate: use the fallback estimate. */
  }
  return { cents: fallbackLabelCents(pkg), source: "fallback" };
}

function summary(row, settings = null) {
  const fails = (row.checklist || []).filter((item) => !item.ok).map((item) => item.label);
  const formula = settings && row.label_cents != null && row.floor_cents > 0 && row.shipping_mode
    ? ebayPriceCents({ floorCents: row.floor_cents, labelCents: row.label_cents,
      bufferCents: settings.bufferCents, mode: row.shipping_mode, feePct: settings.feePct,
      perOrderCents: settings.perOrderCents, ending: settings.ending }) : null;
  return {
    sku: row.sku,
    title: row.title,
    status: row.status,
    ready: row.ready,
    price_cents: row.price_cents,
    floor_cents: row.floor_cents,
    box_ready: row.box_ready ?? Boolean(boxKey(row.box)),
    locked_price_below_formula: row.status !== "live" && (row.locks || []).includes("price") &&
      formula != null && row.price_cents < formula,
    shipping_mode: row.shipping_mode,
    label_cents: row.label_cents,
    shipping_buffer_cents: row.shipping_buffer_cents,
    label_source: row.label_source,
    category_name: row.category_name,
    category_id: row.category_id,
    photo_url: row.photo_paths?.[0] ? publicPhotoUrl(row.photo_paths[0]) : null,
    fails,
    ebay_error: row.ebay_error,
    push_state: row.push_state || null,
    view_url: row.view_url,
    listing_id: row.listing_id,
  };
}

function detail(row, unit) {
  return {
    ...summary(row),
    description: row.description,
    condition_id: row.condition_id,
    condition_enum: row.condition_enum,
    condition_used: (row.conditions || []).find((condition) => String(condition.conditionId) === String(row.condition_id))?.name || row.condition_enum || null,
    condition_not_supported: Boolean(row.category_id && row.aspect_defs?.length && !row.conditions?.length),
    condition_notes: row.condition_notes,
    suggestions: row.suggestions || [],
    conditions: row.conditions || [],
    aspect_defs: (row.aspect_defs || []).filter((def) => def.required || def.recommended),
    aspects: row.aspects || {},
    photos: (row.photo_paths || []).map((path) => ({ path, url: publicPhotoUrl(path) })),
    box: boxOf(unit),
    floor_condition: unit?.condition || "",
    floor_cents: row.floor_cents ?? unit?.ask_cents ?? null,
    upc: Object.hasOwn(row.aspects || {}, "UPC") ? row.aspects.UPC : unit?.upc || "",
    rejected_upc: row.rejected_upc || unit?.upc_rejected || null,
    dims_source: unit?.dims_source || null,
    quotes: row.quotes || null,
    market: row.market || null,
    market_needs_refresh: unit ? !(Date.now() - Date.parse(parseListingSpecs(unit.listing_specs)?.market?.checked_at || "") < 30 * 86400_000) : false,
    checklist: row.checklist || [],
    locks: row.locks || [],
  };
}

async function loadDraft(sb, storeId, sku) {
  const { data, error } = await sb.from("ebay_drafts").select("*").eq("store_id", storeId).eq("sku", sku).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`No eBay draft for SKU ${sku}`);
  return data;
}

async function loadUnit(sb, storeId, sku) {
  const { data, error } = await sb.from("units").select("*").eq("store_id", storeId).eq("sku", sku).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function listDraftPage(storeId, { refresh = false } = {}) {
  // The scheduled eBay sync runs every minute. A normal page read should not
  // requote labels and rewrite every draft before it can render.
  const sync = refresh ? await syncDrafts(storeId) : null;
  const sb = serviceClient();
  const [settings, { data: drafts, error }, connection] = await Promise.all([
    loadEbaySettings(storeId),
    sb.from("ebay_drafts").select("sku,title,status,ready,price_cents,shipping_mode,label_cents,shipping_buffer_cents,label_source,category_name,category_id,photo_paths,checklist,ebay_error,view_url,listing_id,locks,push_state").eq("store_id", storeId).order("sku"),
    sb.from("connections").select("status,last_error").eq("store_id", storeId).eq("provider", "ebay").maybeSingle(),
  ]);
  if (error) throw new Error(error.message);
  const unitMap = new Map();
  for (let i = 0; i < (drafts || []).length; i += 100) {
    const skus = drafts.slice(i, i + 100).map((row) => row.sku);
    const { data, error: unitError } = await sb.from("units")
      .select("sku,ask_cents,package_length_in,package_width_in,package_height_in,package_weight_lb")
      .eq("store_id", storeId).in("sku", skus);
    if (unitError) throw new Error(unitError.message);
    for (const unit of data || []) unitMap.set(unit.sku, unit);
  }
  const rows = (drafts || []).map((row) => {
    const unit = unitMap.get(row.sku);
    return summary({ ...row, floor_cents: unit?.ask_cents ?? null, box_ready: Boolean(boxKey(boxOf(unit))) }, settings);
  });
  return {
    sync,
    connected: connection.data?.status === "connected",
    connection_error: connection.data?.last_error || null,
    settings: {
      feePct: settings.feePct,
      perOrderCents: settings.perOrderCents,
      cutoffCents: settings.cutoffCents,
      bufferCents: settings.bufferCents,
      ending: settings.ending,
      farZip: settings.farZip,
    },
    policies: settings.policyStatus,
    drafts: rows,
    counts: {
      total: rows.length,
      ready: rows.filter((row) => row.ready && row.status !== "live").length,
      needsBox: rows.filter((row) => row.fails.includes("Needs box size")).length,
      live: rows.filter((row) => row.status === "live").length,
    },
  };
}

function draftCondition(unit, row, conditions) {
  const collectible = isCollectible({
    title: row?.title || unit?.title,
    category: unit?.category,
    categoryName: row?.category_name,
    is_collectible: unit?.is_collectible,
    aspects: row?.aspects,
  });
  if (collectible) return mapFloorCondition(unit?.condition, conditions) || clearanceCondition(conditions, unit?.condition);
  return clearanceCondition(conditions, unit?.condition);
}

function stringsToAspects(aspects) {
  const out = {};
  for (const [name, value] of Object.entries(aspects || {})) {
    const text = String(value || "").trim();
    if (text) out[name] = [text];
  }
  return out;
}

async function refreshCategoryRules(row, unit) {
  if (!row.category_id) return row;
  const [defs, conditions, category] = await Promise.all([
    fetchLiveAspects(row.category_id),
    fetchLiveConditions(row.category_id),
    categoryInfo(row.category_id),
  ]);
  if (!category.leaf || !defs.length) throw new Error(`eBay category ${row.category_id} has no listing options; choose a specific category.`);
  row.aspect_defs = defs;
  row.conditions = conditions;
  row.condition_not_supported = conditions.length === 0;
  if (row.condition_not_supported) {
    row.condition_id = null;
    row.condition_enum = null;
  }
  if (!row.condition_not_supported && !locked(row, "condition")) {
    const mapped = draftCondition(unit, row, conditions);
    row.condition_id = mapped?.conditionId || null;
    row.condition_enum = mapped ? inventoryConditionEnum(mapped) : null;
  } else if (row.condition_id) {
    const mapped = conditions.find((c) => String(c.conditionId) === String(row.condition_id));
    row.condition_enum = mapped ? inventoryConditionEnum(mapped) : row.condition_enum;
  }
  if (!locked(row, "aspects")) {
    const specs = parseListingSpecs(unit?.listing_specs) || {};
    specs.ebay_aspects = { ...aspectMap(unit), ...(row.aspects || {}) };
    const filled = fillAspects(defs, unit || {}, specs, {
      categoryName: row.category_name,
      title: row.title,
      description: row.description,
    });
    const next = {};
    for (const [name, value] of Object.entries(filled.aspects || {})) {
      next[name] = Array.isArray(value) ? value[0] : String(value);
    }
    row.aspects = next;
  }
  return row;
}

async function repairCategoryRules(row, unit) {
  if (locked(row, "category")) return false;
  const previousId = row.category_id;
  const previousName = row.category_name;
  const query = [unit?.brand, unit?.title || row.title, unit?.category].filter(Boolean).join(" ");
  const suggestions = rankCategorySuggestions(row.suggestions?.length ? row.suggestions : await suggestCategories(query), [unit?.brand, unit?.title || row.title, unit?.category]);
  row.suggestions = suggestions;
  for (const suggestion of suggestions.slice(0, 6)) {
    if (!suggestion.categoryId || String(suggestion.categoryId) === String(previousId)) continue;
    row.category_id = String(suggestion.categoryId);
    row.category_name = suggestion.categoryName;
    try {
      await refreshCategoryRules(row, unit);
      row.ebay_error = null;
      return true;
    } catch {
      // Continue to another specific category; never invent condition choices.
    }
  }
  row.category_id = previousId;
  row.category_name = previousName;
  return false;
}

function mergeBlankAspects(row, unit) {
  if (!row.aspect_defs?.length) return;
  const specs = parseListingSpecs(unit?.listing_specs) || {};
  if (specs.height_in == null && unit?.product_height_in) specs.height_in = unit.product_height_in;
  if (specs.width_in == null && unit?.product_width_in) specs.width_in = unit.product_width_in;
  if (specs.depth_in == null && unit?.product_depth_in) specs.depth_in = unit.product_depth_in;
  if (specs.weight_lb == null && unit?.product_weight_lb) specs.weight_lb = unit.product_weight_lb;
  specs.ebay_aspects = { ...aspectMap(unit), ...(row.aspects || {}) };
  const filled = fillAspects(row.aspect_defs, unit || {}, specs, {
    categoryName: row.category_name,
    title: row.title,
    description: row.description,
  });
  const next = { ...(row.aspects || {}) };
  for (const [name, value] of Object.entries(filled.aspects || {})) {
    const text = Array.isArray(value) ? value[0] : String(value || "");
    if (!String(next[name] || "").trim() && text) next[name] = text;
  }
  row.aspects = next;
}

export async function prepareDraft(storeId, sku, { metadataOnly = false } = {}) {
  const sb = serviceClient();
  const [settings, row, unit] = await Promise.all([
    loadEbaySettings(storeId), loadDraft(sb, storeId, sku), loadUnit(sb, storeId, sku),
  ]);
  row.floor_cents = unit?.ask_cents || null;
  row.unit_brand = unit?.brand;
  row.unit_model = unit?.model;
  row.unit_upc = unit?.upc;
  row.box = boxOf(unit);
  if (!locked(row, "category") && !row.suggestions?.length && !row.category_id) {
    try {
      const query = [row.title, unit?.brand, unit?.title, unit?.ebay_category].filter(Boolean).join(" ");
      const suggestions = await suggestCategories(query);
      if (suggestions.length) row.suggestions = suggestions;
      const picked = pickCategorySuggestion(row.suggestions, [row.title, unit?.title, unit?.category, unit?.ebay_category]);
      if (picked && String(picked.categoryId) !== String(row.category_id || "")) {
        row.category_id = String(picked.categoryId);
        row.category_name = picked.categoryName;
        row.aspect_defs = [];
        row.conditions = [];
        row.condition_not_supported = false;
        if (!locked(row, "condition")) row.condition_id = null;
        if (!locked(row, "aspects")) row.aspects = { ...aspectMap(unit) };
      } else if (picked) row.category_name = picked.categoryName;
    } catch (err) {
      row.ebay_error = err instanceof Error ? err.message : String(err);
    }
  } else if (!row.suggestions?.length) {
    try { row.suggestions = await suggestCategories([row.title, unit?.brand, unit?.title].filter(Boolean).join(" ")); }
    catch (err) { row.ebay_error = err instanceof Error ? err.message : String(err); }
  }
  row.condition_not_supported = Boolean(row.category_id && row.aspect_defs?.length && !row.conditions?.length);
  const needsRules = row.category_id && (
    !row.aspect_defs?.length
    || (!row.conditions?.length && !row.condition_not_supported)
    || (!row.condition_not_supported && !locked(row, "condition") && !row.condition_id)
    || /no listing options/i.test(row.ebay_error || "")
  );
  if (needsRules) {
    try {
      await refreshCategoryRules(row, unit);
      if (/no listing options/i.test(row.ebay_error || "")) row.ebay_error = null;
    } catch (err) {
      row.ebay_error = err instanceof Error ? err.message : String(err);
      try { await repairCategoryRules(row, unit); }
      catch (repairError) { row.ebay_error = repairError instanceof Error ? repairError.message : String(repairError); }
    }
  }
  if (!metadataOnly && needsQuote(row, settings)) setQuote(row, await quoteLabel(sb, storeId, settings, row.box), settings);
  if (row.category_id) {
    const known = (row.suggestions || []).find((s) => String(s.categoryId) === String(row.category_id))?.categoryName;
    if (known) row.category_name = known;
    else if (!row.category_name) {
      try {
        const official = await categoryName(row.category_id);
        if (official) row.category_name = official;
      } catch {
        /* Keep the stored name when taxonomy is unavailable. */
      }
    }
  }
  if (!locked(row, "aspects") && row.aspects) {
    for (const key of Object.keys(row.aspects)) {
      const lower = key.toLowerCase();
      const value = String(row.aspects[key] || "");
      if ((lower === "mpn" || lower === "model" || lower.includes("manufacturer part")) && !(/\d/.test(value) && !/^\d{5,}$/.test(value))) {
        delete row.aspects[key];
      }
    }
  }
  if (row.aspect_defs?.length) mergeBlankAspects(row, unit);
  if (!locked(row, "condition") && row.conditions?.length && !row.condition_not_supported) {
    const mapped = draftCondition(unit, row, row.conditions);
    if (mapped?.conditionId) {
      row.condition_id = String(mapped.conditionId);
      row.condition_enum = inventoryConditionEnum(mapped);
    }
  }
  if (row.description) row.description = appendClearanceFooter(row.description);
  if (!metadataOnly) applyPrice(row, settings);
  withReadiness(row);
  const saved = persistShape(row);
  const { error } = await sb.from("ebay_drafts").upsert(saved, { onConflict: "store_id,sku" });
  if (error) throw new Error(error.message);
  row.quotes = priceQuotes(row.floor_cents, row.label_cents, settings);
  row.market = storedMarket(unit);
  return detail(row, unit);
}

function storedMarket(unit) {
  if (!unit) return null;
  const saved = parseListingSpecs(unit.listing_specs)?.market;
  return saved || summarizeMarket("retail", unit.retail_price_sources);
}

export async function lookupDraftMarket(storeId, sku) {
  const sb = serviceClient();
  const unit = await loadUnit(sb, storeId, sku);
  if (!unit) throw new Error(`No unit for SKU ${sku}`);
  return ensureMarket(sb, storeId, unit);
}

function lock(row, field) {
  const locks = new Set(row.locks || []);
  locks.add(field);
  row.locks = [...locks];
}

export async function saveDraft(storeId, sku, fields) {
  const sb = serviceClient();
  const settings = await loadEbaySettings(storeId);
  const row = await loadDraft(sb, storeId, sku);
  const unit = await loadUnit(sb, storeId, sku);
  row.floor_cents = unit?.ask_cents || null;
  row.unit_brand = unit?.brand;
  row.unit_model = unit?.model;
  row.unit_upc = unit?.upc;
  row.box = boxOf(unit);
  if (fields.title != null) { row.title = clipTitle(fields.title); lock(row, "title"); }
  if (fields.description != null) { row.description = ebayDescription(fields.description, sku); lock(row, "description"); }
  if (fields.condition_notes != null) { row.condition_notes = String(fields.condition_notes); lock(row, "condition_notes"); }
  if (fields.condition_id != null) {
    const allowed = (row.conditions || []).find((c) => String(c.conditionId) === String(fields.condition_id));
    if (!allowed) throw new Error("That condition is not allowed for this category.");
    row.condition_id = String(allowed.conditionId);
    row.condition_enum = inventoryConditionEnum(allowed);
    lock(row, "condition");
  }
  if (fields.aspects && typeof fields.aspects === "object") {
    if (Object.hasOwn(fields.aspects, "UPC")) {
      const issue = gtinIssue(fields.aspects.UPC);
      if (issue && !/^does\s+not\s+apply$/i.test(String(fields.aspects.UPC || "").trim())) {
        throw new Error(`UPC from the scan looks wrong (${issue}); check the barcode or leave blank.`);
      }
    }
    row.aspects = { ...row.aspects, ...fields.aspects };
    lock(row, "aspects");
  }
  if (Array.isArray(fields.photo_paths)) {
    const allowed = new Set(row.photo_paths || []);
    const next = fields.photo_paths.map(String).filter((path) => allowed.has(path));
    if (!next.length) throw new Error("eBay needs at least one photo.");
    row.photo_paths = next; lock(row, "photos");
  }
  if (fields.category_id != null && String(fields.category_id) !== String(row.category_id)) {
    const suggestion = (row.suggestions || []).find((s) => String(s.categoryId) === String(fields.category_id));
    row.category_id = String(fields.category_id);
    row.category_name = suggestion?.categoryName || fields.category_name || row.category_name;
    row.aspect_defs = [];
    row.conditions = [];
    row.condition_not_supported = false;
    lock(row, "category");
    await refreshCategoryRules(row, unit);
  }
  if (fields.shipping_mode === "free" || fields.shipping_mode === "calculated") {
    row.shipping_mode = fields.shipping_mode;
    lock(row, "shipping");
  }
  if (fields.price_cents != null) {
    const cents = Math.round(Number(fields.price_cents));
    if (!(cents > 0)) throw new Error("Enter an eBay price.");
    row.price_cents = cents;
    lock(row, "price");
  }
  applyPrice(row, settings);
  withReadiness(row);
  const { error } = await sb.from("ebay_drafts").upsert(persistShape(row), { onConflict: "store_id,sku" });
  if (error) throw new Error(error.message);
  if (row.status === "live") {
    const pushed = await pushOne(storeId, sku, { revise: true });
    row.ebay_error = pushed.ok ? null : pushed.error;
    if (pushed.ok) {
      row.listing_id = pushed.listingId;
      row.view_url = pushed.viewUrl;
    }
  }
  row.quotes = priceQuotes(row.floor_cents, row.label_cents, settings);
  row.market = storedMarket(unit);
  return detail(row, unit);
}

export async function saveBox(storeId, sku, box) {
  const length = Number(box.length_in);
  const width = Number(box.width_in);
  const height = Number(box.height_in);
  const weight = Number(box.weight_lb);
  if (![length, width, height, weight].every((n) => n > 0)) throw new Error("Enter length, width, height, and weight.");
  const sb = serviceClient();
  const { error } = await sb.from("units").update({
    package_length_in: length,
    package_width_in: width,
    package_height_in: height,
    package_weight_lb: weight,
    dims_source: "measured",
    updated_at: new Date().toISOString(),
  }).eq("store_id", storeId).eq("sku", sku);
  if (error) throw new Error(error.message);
  const settings = await loadEbaySettings(storeId);
  const row = await loadDraft(sb, storeId, sku);
  const unit = await loadUnit(sb, storeId, sku);
  row.box = { length_in: length, width_in: width, height_in: height, weight_lb: weight };
  row.floor_cents = unit?.ask_cents || null;
  row.unit_brand = unit?.brand;
  row.unit_model = unit?.model;
  row.unit_upc = unit?.upc;
  const quote = await quoteLabel(sb, storeId, settings, row.box);
  setQuote(row, quote, settings);
  withReadiness(row);
  const saved = await sb.from("ebay_drafts").upsert(persistShape(row), { onConflict: "store_id,sku" });
  if (saved.error) throw new Error(saved.error.message);
  row.quotes = priceQuotes(row.floor_cents, row.label_cents, settings);
  row.market = storedMarket(unit);
  return detail(row, unit);
}

export async function repriceDraft(storeId, sku) {
  const sb = serviceClient();
  const settings = await loadEbaySettings(storeId);
  const row = await loadDraft(sb, storeId, sku).catch(() => null);
  if (!row) return null;
  const unit = await loadUnit(sb, storeId, sku);
  row.floor_cents = unit?.ask_cents || null;
  row.unit_brand = unit?.brand;
  row.unit_model = unit?.model;
  row.unit_upc = unit?.upc;
  row.box = boxOf(unit);
  if (!locked(row, "description") && unit) row.description = autoDescription(unit);
  if (needsQuote(row, settings)) setQuote(row, await quoteLabel(sb, storeId, settings, row.box), settings);
  applyPrice(row, settings);
  withReadiness(row);
  const { error } = await sb.from("ebay_drafts").upsert(persistShape(row), { onConflict: "store_id,sku" });
  if (error) throw new Error(error.message);
  return row.sku;
}

function policyMode(policy) {
  const options = policy?.shippingOptions || [];
  const services = options.flatMap((opt) => opt?.shippingServices || []);
  const calculated = options.some((opt) => String(opt.costType || "").toUpperCase() === "CALCULATED");
  const free = services.some((svc) => svc.freeShipping) || (services.length > 0 && services.every((svc) => Number(svc.shippingCost?.value || 0) === 0) && !calculated);
  if (calculated) return "calculated";
  if (free) return "free";
  return null;
}

function policyHasLocalPickup(policy) {
  if (policy?.localPickup === true) return true;
  return (policy?.shippingOptions || []).some((option) =>
    (option?.shippingServices || []).some((service) =>
      /^(pickup|localdelivery)$/i.test(String(service?.shippingServiceCode || ""))));
}

async function listPolicy(storeId, kind) {
  const market = process.env.EBAY_MARKETPLACE_ID || "EBAY_US";
  const json = await ebayFetch(storeId, "GET", `/sell/account/v1/${kind}_policy?marketplace_id=${market}`);
  return json?.[`${kind}Policies`] || [];
}

function policyId(row, kind) {
  return row?.[`${kind}PolicyId`] || null;
}

async function createSandboxPolicies(storeId) {
  const market = process.env.EBAY_MARKETPLACE_ID || "EBAY_US";
  try {
    await ebayFetch(storeId, "POST", "/sell/account/v1/program/opt_in", { programType: "SELLING_POLICY_MANAGEMENT" });
  } catch (err) {
    if (!/already/i.test(err.message || "")) console.log("ebay_opt_in", err.message);
  }
  let service = { shippingService: "USPSPriority", shippingCarrier: "USPS" };
  let calculated = { shippingService: "USPSParcel", shippingCarrier: "USPS" };
  try {
    const catalog = await getShippingServiceDetails(await userToken(storeId));
    const usable = catalog.filter((row) => row.validForSellingFlow && !row.international && /usps/i.test(row.shippingService));
    const flat = usable.find((row) => (row.serviceTypes || []).some((t) => /flat/i.test(t)));
    const calc = usable.find((row) => (row.serviceTypes || []).some((t) => /calc/i.test(t)));
    if (flat) service = flat;
    if (calc) calculated = calc;
  } catch {
    /* hardcoded USPS codes are the fallback */
  }
  const base = { marketplaceId: market, categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }], handlingTime: { value: 1, unit: "DAY" } };
  await ebayFetch(storeId, "POST", "/sell/account/v1/fulfillment_policy", {
    ...base,
    name: "Floor free shipping",
    shippingOptions: [{
      optionType: "DOMESTIC",
      costType: "FLAT_RATE",
      shippingServices: [{
        sortOrder: 1,
        shippingCarrierCode: service.shippingCarrier || "USPS",
        shippingServiceCode: service.shippingService,
        freeShipping: true,
        shippingCost: { value: "0.0", currency: "USD" },
        buyerResponsibleForShipping: false,
      }],
    }],
  });
  await ebayFetch(storeId, "POST", "/sell/account/v1/fulfillment_policy", {
    ...base,
    name: "Floor calculated shipping",
    shippingOptions: [{
      optionType: "DOMESTIC",
      costType: "CALCULATED",
      shippingServices: [{
        sortOrder: 1,
        shippingCarrierCode: calculated.shippingCarrier || "USPS",
        shippingServiceCode: calculated.shippingService,
        freeShipping: false,
        buyerResponsibleForShipping: true,
      }],
    }],
  });
}

export async function resolveBusinessPolicies(storeId, { force = false } = {}) {
  const cached = (await loadEbaySettings(storeId)).policyStatus;
  if (!force && cached?.ok && Date.now() - Date.parse(cached.checked_at || 0) < 10 * 60_000
    && cached.payment && cached.return && cached.free && cached.calculated && cached.calculatedPickup && cached.pickupOnly) {
    return { payment: cached.payment, returnP: cached.return, fulfillmentFree: cached.free, fulfillmentCalculated: cached.calculated, fulfillmentCalculatedPickup: cached.calculatedPickup, fulfillmentPickupOnly: cached.pickupOnly };
  }
  let payments = [];
  let returns = [];
  let fulfillments = [];
  try {
    [payments, returns, fulfillments] = await Promise.all([
      listPolicy(storeId, "payment"),
      listPolicy(storeId, "return"),
      listPolicy(storeId, "fulfillment"),
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${POLICY_SETUP}\n\neBay said: ${message}`);
  }
  let free = fulfillments.find((row) => policyMode(row) === "free");
  let calculated = fulfillments.find((row) => policyMode(row) === "calculated" && !policyHasLocalPickup(row));
  let calculatedPickup = fulfillments.find((row) => policyMode(row) === "calculated" && policyHasLocalPickup(row));
  let pickupOnly = fulfillments.find((row) => policyHasLocalPickup(row) && policyMode(row) !== "calculated");
  if (process.env.EBAY_ENV !== "production" && (!free || !calculated || !payments[0] || !returns[0])) {
    try {
      if (!payments[0]) {
        await ebayFetch(storeId, "POST", "/sell/account/v1/payment_policy", {
          name: "Floor payments",
          marketplaceId: process.env.EBAY_MARKETPLACE_ID || "EBAY_US",
          categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
          immediatePay: false,
        });
      }
      if (!returns[0]) {
        await ebayFetch(storeId, "POST", "/sell/account/v1/return_policy", {
          name: "Floor returns",
          marketplaceId: process.env.EBAY_MARKETPLACE_ID || "EBAY_US",
          categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", default: true }],
          returnsAccepted: true,
          returnPeriod: { value: 30, unit: "DAY" },
          refundMethod: "MONEY_BACK",
          returnShippingCostPayer: "BUYER",
        });
      }
      if (!free || !calculated) await createSandboxPolicies(storeId);
      [payments, returns, fulfillments] = await Promise.all([
        listPolicy(storeId, "payment"),
        listPolicy(storeId, "return"),
        listPolicy(storeId, "fulfillment"),
      ]);
      free = fulfillments.find((row) => policyMode(row) === "free");
      calculated = fulfillments.find((row) => policyMode(row) === "calculated");
      calculatedPickup = fulfillments.find((row) => policyMode(row) === "calculated" && policyHasLocalPickup(row));
      pickupOnly = fulfillments.find((row) => policyHasLocalPickup(row) && policyMode(row) !== "calculated");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`${POLICY_SETUP}\n\nSandbox setup failed: ${message}`);
    }
  }
  const missing = [];
  if (!payments[0]) missing.push("payment policy");
  if (!returns[0]) missing.push("return policy");
  if (!free) missing.push("free-shipping policy");
  if (!calculated) missing.push("calculated-shipping policy");
  if (!calculatedPickup) missing.push("calculated-shipping plus local-pickup policy");
  if (!pickupOnly) missing.push("local-pickup-only policy");
  const status = {
    ok: missing.length === 0,
    missing,
    payment: policyId(payments[0], "payment"),
    return: policyId(returns[0], "return"),
    free: policyId(free, "fulfillment"),
    calculated: policyId(calculated, "fulfillment"),
    calculatedPickup: policyId(calculatedPickup, "fulfillment"),
    pickupOnly: policyId(pickupOnly, "fulfillment"),
    checked_at: new Date().toISOString(),
  };
  const sb = serviceClient();
  await sb.from("store_settings").upsert({ store_id: storeId, key: "ebay_policy_status", value: status }, { onConflict: "store_id,key" });
  if (missing.length) throw new Error(`${POLICY_SETUP}\n\nMissing: ${missing.join(", ")}.`);
  return {
    payment: status.payment,
    returnP: status.return,
    fulfillmentFree: status.free,
    fulfillmentCalculated: status.calculated,
    fulfillmentCalculatedPickup: status.calculatedPickup,
    fulfillmentPickupOnly: status.pickupOnly,
  };
}

function packagePayload(box) {
  return {
    dimensions: { length: String(box.length_in), width: String(box.width_in), height: String(box.height_in), unit: "INCH" },
    weight: { value: String(box.weight_lb), unit: "POUND" },
  };
}

async function pushOne(storeId, sku, { revise = false, getPolicies = () => resolveBusinessPolicies(storeId) } = {}) {
  const sb = serviceClient();
  const row = await loadDraft(sb, storeId, sku);
  row.condition_not_supported = Boolean(row.category_id && row.aspect_defs?.length && !row.conditions?.length);
  const unit = await loadUnit(sb, storeId, sku);
  row.box = boxOf(unit);
  row.floor_cents = unit?.ask_cents || null;
  row.unit_brand = unit?.brand;
  row.unit_model = unit?.model;
  row.unit_upc = unit?.upc;
  const wasLive = row.status === "live" || revise;
  const hasBox = [row.box.length_in, row.box.width_in, row.box.height_in, row.box.weight_lb].every((n) => Number(n) > 0);
  const pickupOnly = !hasBox;
  withReadiness(row);
  const failed = (row.checklist || []).filter((item) => !item.ok && !(pickupOnly && item.label === "Needs box size"));
  if (failed.length) {
    const message = `Needs fix: Not ready: ${failed.map((item) => item.label).join("; ")}`;
    await sb.from("ebay_drafts").update({ ebay_error: message, updated_at: new Date().toISOString() })
      .eq("store_id", storeId).eq("sku", sku);
    return { sku, ok: false, error: message };
  }
  try {
    const policies = await getPolicies();
    const fulfillment = pickupOnly
      ? policies.fulfillmentPickupOnly
      : (row.shipping_mode === "free" ? policies.fulfillmentFree : policies.fulfillmentCalculatedPickup);
    const published = await listSku(storeId, sku, {
      title: row.title,
      description: row.description,
      imageUrls: (row.photo_paths || []).slice(0, 12).map((path) => publicPhotoUrl(path)),
      aspects: stringsToAspects(row.aspects),
      upcRequired: (row.aspect_defs || []).some((def) => def.required && String(def.name).toLowerCase() === "upc"),
      categoryId: row.category_id,
      conditionPayload: row.condition_not_supported ? {} : { condition: row.condition_enum, conditionId: String(row.condition_id) },
      conditionNotes: row.condition_notes || undefined,
      ...(hasBox ? { package: packagePayload(row.box) } : {}),
      pickupOnly: true,
      priceCents: row.price_cents,
      policies: { payment: policies.payment, returnP: policies.returnP, fulfillment },
    });
    await sb.from("ebay_drafts").update({
      status: "live",
      listing_id: published.listingId,
      offer_id: published.offerId,
      view_url: published.viewUrl,
      ebay_error: null,
      updated_at: new Date().toISOString(),
    }).eq("store_id", storeId).eq("sku", sku);
    return { sku, ok: true, listingId: published.listingId, viewUrl: published.viewUrl };
  } catch (err) {
    const message = formatEbayError(err.body, err instanceof Error ? err.message : String(err));
    const failure = ebayFailureLabel(err, message);
    await sb.from("ebay_drafts").update({
      status: wasLive ? "live" : "draft",
      ebay_error: failure,
      updated_at: new Date().toISOString(),
    }).eq("store_id", storeId).eq("sku", sku);
    return { sku, ok: false, error: failure };
  }
}

export async function pushDrafts(storeId, skus) {
  const results = new Array(skus.length);
  let policyPromise;
  const getPolicies = () => (policyPromise ??= resolveBusinessPolicies(storeId));
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(2, skus.length) }, async () => {
    while (cursor < skus.length) {
      const index = cursor++;
      results[index] = await pushOne(storeId, String(skus[index]), { getPolicies });
    }
  }));
  return results;
}

export async function endDraft(storeId, sku) {
  await withdrawSku(storeId, sku);
  const sb = serviceClient();
  await sb.from("ebay_drafts").delete().eq("store_id", storeId).eq("sku", sku);
  return { sku, ended: true };
}

export async function saveEbaySettings(storeId, input) {
  const feePct = Number(input.feePct);
  const perOrderCents = Math.round(Number(input.perOrderCents));
  const cutoffCents = Math.round(Number(input.cutoffCents));
  const bufferCents = Math.round(Number(input.bufferCents));
  const ending = Math.round(Number(input.ending));
  const farZip = String(input.farZip || "").replace(/\D/g, "").slice(0, 5);
  if (!(feePct >= 0 && feePct < 100)) throw new Error("eBay fee percent must be between 0 and 100.");
  if (!(perOrderCents >= 0)) throw new Error("Per-order fee must be zero or more.");
  if (!(cutoffCents >= 0)) throw new Error("Free-shipping cutoff must be zero or more.");
  if (!(bufferCents >= 0)) throw new Error("Shipping buffer must be zero or more.");
  if (!(ending >= 0 && ending <= 99)) throw new Error("Price ending must be 0 to 99.");
  if (!/^\d{5}$/.test(farZip)) throw new Error("Far-zone ZIP must be 5 digits.");
  const sb = serviceClient();
  const rows = [
    ["ebay_fee_pct", feePct],
    ["ebay_per_order_cents", perOrderCents],
    ["ebay_free_ship_cutoff_cents", cutoffCents],
    ["ebay_shipping_buffer_cents", bufferCents],
    ["ebay_price_ending", ending],
    ["ebay_far_zip", farZip],
  ].map(([key, value]) => ({ store_id: storeId, key, value }));
  const { error } = await sb.from("store_settings").upsert(rows, { onConflict: "store_id,key" });
  if (error) throw new Error(error.message);
  await syncDrafts(storeId, { quoteLimit: 0 });
  return loadEbaySettings(storeId);
}

// ---- Queued pushes -------------------------------------------------------------------------
// A push used to run inside one web request; when eBay or the database was slow the platform killed it,
// nothing was logged, and the page showed no error. Pushes are now queued, run in a background function,
// always end in done/failed with a message, and are logged step by step.
const PUSH_STALE_MS = 8 * 60_000;

export async function reapStalePushes(storeId, sb = serviceClient()) {
  const cutoff = new Date(Date.now() - PUSH_STALE_MS).toISOString();
  const { data } = await sb.from("ebay_drafts").update({
    push_state: "failed",
    push_finished_at: new Date().toISOString(),
    ebay_error: "The push did not finish in time. If the status below says Live it went through; otherwise try again.",
  }).eq("store_id", storeId).in("push_state", ["queued", "running"]).lt("push_requested_at", cutoff).select("sku");
  for (const row of data || []) await floorLog({ level: "warn", event: "ebay.push.stale", sku: row.sku, storeId, message: `push for ${row.sku} never finished; marked failed` });
  return (data || []).length;
}

export async function queuePush(storeId, skus) {
  const sb = serviceClient();
  const wanted = [...new Set((skus || []).map(String))].slice(0, 25);
  if (!wanted.length) throw new Error("Pick at least one draft to push.");
  await reapStalePushes(storeId, sb);
  const { data: rows, error } = await sb.from("ebay_drafts").select("sku,push_state").eq("store_id", storeId).in("sku", wanted);
  if (error) throw new Error(error.message);
  const found = new Map((rows || []).map((row) => [row.sku, row]));
  const queued = [];
  const skipped = [];
  for (const sku of wanted) {
    const row = found.get(sku);
    if (!row) skipped.push({ sku, error: "There is no eBay draft for this SKU." });
    else if (row.push_state === "queued" || row.push_state === "running") skipped.push({ sku, error: "This one is already being pushed. Wait for it to finish." });
    else queued.push(sku);
  }
  if (queued.length) {
    const { error: upError } = await sb.from("ebay_drafts").update({ push_state: "queued", push_requested_at: new Date().toISOString(), push_finished_at: null })
      .eq("store_id", storeId).in("sku", queued);
    if (upError) throw new Error(upError.message);
    for (const sku of queued) await floorLog({ event: "ebay.push.queued", sku, storeId, message: `push queued for ${sku}` });
  }
  return { queued, skipped };
}

export async function kickPush(storeId, skus) {
  const base = (process.env.URL || "https://inventoryobi.netlify.app").replace(/\/$/, "");
  const res = await fetch(`${base}/.netlify/functions/ebay-push-background`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}`, "Content-Type": "application/json" },
    body: JSON.stringify({ store_id: storeId, skus }),
  });
  if (!res.ok && res.status !== 202) throw new Error(`The push worker did not start (HTTP ${res.status}).`);
}

export async function runPushQueue(storeId, skus) {
  const sb = serviceClient();
  let policyPromise;
  const getPolicies = () => (policyPromise ??= resolveBusinessPolicies(storeId));
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(2, skus.length) }, async () => {
    while (cursor < skus.length) {
      const sku = String(skus[cursor++]);
      const started = Date.now();
      await sb.from("ebay_drafts").update({ push_state: "running" }).eq("store_id", storeId).eq("sku", sku);
      await floorLog({ event: "ebay.push.start", sku, storeId, message: `pushing ${sku}` });
      let result;
      try { result = await pushOne(storeId, sku, { getPolicies }); }
      catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result = { sku, ok: false, error: ebayFailureLabel(err, message), crashed: true };
      }
      const patch = { push_state: result.ok ? "done" : "failed", push_finished_at: new Date().toISOString() };
      if (!result.ok) patch.ebay_error = String(result.error || "eBay did not accept this listing.").slice(0, 2000);
      await sb.from("ebay_drafts").update(patch).eq("store_id", storeId).eq("sku", sku);
      await floorLog({
        level: result.ok ? "info" : "error",
        event: result.ok ? "ebay.push.ok" : "ebay.push.fail",
        sku, storeId,
        message: result.ok ? `SKU ${sku} is live on eBay` : `SKU ${sku}: ${patch.ebay_error}`,
        detail: { ms: Date.now() - started, listingId: result.listingId || null, error: result.error || null, crashed: Boolean(result.crashed) },
      });
    }
  }));
}

export async function pushStatus(storeId, skus) {
  const sb = serviceClient();
  await reapStalePushes(storeId, sb);
  const { data, error } = await sb.from("ebay_drafts").select("sku,status,push_state,ebay_error,view_url,listing_id")
    .eq("store_id", storeId).in("sku", (skus || []).map(String).slice(0, 50));
  if (error) throw new Error(error.message);
  return data || [];
}

export async function markPushFailed(storeId, skus, message) {
  const sb = serviceClient();
  await sb.from("ebay_drafts").update({ push_state: "failed", push_finished_at: new Date().toISOString(), ebay_error: String(message).slice(0, 2000) })
    .eq("store_id", storeId).in("sku", skus);
  for (const sku of skus) await floorLog({ level: "error", event: "ebay.push.fail", sku, storeId, message: `SKU ${sku}: ${message}`, detail: { stage: "kick" } });
}
