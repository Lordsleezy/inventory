import { serviceClient } from "../server.mjs";
import { evaluateItem, allInCostCents, DEFAULT_HUNTER } from "./hunter.mjs";
import { effectiveCatalogStock } from "./types.mjs";

export const HUB_CHANNELS = ["ebay", "website", "tiktok", "amazon", "etsy"];

/** Channels Floor can stage today (publish comes later). */
export const STAGEABLE_CHANNELS = ["ebay", "website", "tiktok", "amazon", "etsy"];

/**
 * Browse imported CJ (or other) catalog for the hub desk.
 * Defaults to US warehouse rows. Does not place orders or publish.
 */
export async function browseCatalog(storeId, opts = {}) {
  const sb = serviceClient();
  const limit = Math.min(100, Math.max(1, Number(opts.limit) || 40));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const q = String(opts.q || "").trim();
  const usOnly = opts.usOnly !== !!0;
  const pricedOnly = opts.pricedOnly !== !!0;
  const category = String(opts.category || "").trim();
  const inStock = opts.inStock === true || opts.inStock === "true" || opts.inStock === 1;
  const maxCost = opts.maxCostCents != null ? Number(opts.maxCostCents) : null;
  const maxLanded = opts.maxLandedCents != null ? Number(opts.maxLandedCents) : null;
  const maxShipDays = Math.min(
    14,
    Math.max(1, Number(opts.maxShipDays != null ? opts.maxShipDays : 14) || 14),
  );

  let query = sb
    .from("supplier_catalog_items")
    .select(
      "id, supplier, supplier_product_id, title, brand, category, image_url, cost_cents, shipping_cents, ship_min_cents, ship_max_cents, landed_cents, ships_from_us, processing_days, stock_qty, warehouse_city, warehouse_region, preferred, raw",
      { count: "exact" },
    )
    .eq("store_id", storeId)
    .lte("processing_days", maxShipDays)
    .order("landed_cents", { ascending: !!1 })
    .range(offset, offset + limit - 1);

  if (usOnly) query = query.eq("ships_from_us", !!1);
  if (pricedOnly) query = query.gt("cost_cents", 0);
  if (category) query = query.eq("category", category);
  if (inStock) query = query.gt("stock_qty", 0);
  if (maxCost != null && Number.isFinite(maxCost)) query = query.lte("cost_cents", maxCost);
  if (maxLanded != null && Number.isFinite(maxLanded)) query = query.lte("landed_cents", maxLanded);
  if (q) query = query.ilike("title", `%${q.replace(/[%_]/g, "")}%`);

  const { data, error, count } = await query;
  if (error) throw error;

  const { data: settingsRow } = await sb.from("dropship_settings").select("settings").eq("store_id", storeId).maybeSingle();
  const settings = {
    ...DEFAULT_HUNTER,
    ...(settingsRow?.settings || {}),
    max_ships_in_days: Math.min(14, Number(settingsRow?.settings?.max_ships_in_days ?? 14) || 14),
  };

  const ids = (data || []).map((r) => r.id);
  const selectedMap = await loadSelectionMap(storeId, ids);

  const items = (data || []).map((row) => {
    const floor = row.raw && typeof row.raw === "object" ? row.raw._floor || {} : {};
    const stock_qty = effectiveCatalogStock(row.stock_qty, row.raw);
    const scored = {
      ...row,
      stock_qty,
      comp_median_cents: floor.comp_median_cents ?? row.comp_median_cents ?? null,
    };
    const allIn = allInCostCents(scored, settings);
    const ev = evaluateItem(scored, "ebay", settings);
    const { raw: _raw, ...publicRow } = row;
    const shipMin =
      Number(row.ship_min_cents) > 0
        ? Number(row.ship_min_cents)
        : Number(floor.freight_min_cents) > 0
          ? Number(floor.freight_min_cents)
          : Number(row.shipping_cents) > 0
            ? Number(row.shipping_cents)
            : Number(floor.freight_cents) > 0
              ? Number(floor.freight_cents)
              : null;
    const shipMax =
      Number(row.ship_max_cents) > 0
        ? Number(row.ship_max_cents)
        : Number(floor.freight_max_cents) > 0
          ? Number(floor.freight_max_cents)
          : shipMin;
    const quotedShip = shipMin;
    return {
      ...publicRow,
      stock_qty,
      ebay_ok: !!ev.ok,
      ebay_skip: ev.ok ? null : ev.reason || null,
      item_cents: allIn.item_cents,
      // Display + math: prefer real CJ freight; estimate only for margin math when still quoting.
      ship_cents: quotedShip != null ? quotedShip : allIn.ship_cents,
      quoted_ship_cents: quotedShip,
      ship_min_cents: shipMin,
      ship_max_cents: shipMax,
      all_in_cents: quotedShip != null ? allIn.item_cents + quotedShip : allIn.all_in_cents,
      all_in_max_cents: shipMax != null ? allIn.item_cents + shipMax : null,
      ship_estimated: quotedShip != null ? false : allIn.ship_estimated,
      ship_missing: quotedShip != null ? false : allIn.ship_missing,
      ship_quoted: quotedShip != null,
      freight_method: floor.freight_method || null,
      freight_error: quotedShip != null ? null : floor.freight_error || null,
      freight_days: floor.freight_days ?? row.processing_days ?? null,
      processing_days: floor.freight_days ?? row.processing_days ?? null,
      comp_median_cents: floor.comp_median_cents ?? null,
      comp_count: floor.comp_count ?? null,
      // Keep market ask / make even when margin fails so the desk shows real comps.
      suggested_price_cents: ev.suggested_price_cents ?? null,
      profit_cents: ev.profit_cents ?? null,
      margin_bps: ev.margin_bps ?? null,
      price_from_comps: !!ev.price_from_comps,
      selection: selectedMap.get(row.id) || null,
    };
  });

  return {
    items,
    total: count ?? items.length,
    limit,
    offset,
    hasMore: offset + items.length < (count ?? 0),
    filters: { usOnly, pricedOnly, category: category || null, inStock, maxCostCents: maxCost, maxShipDays },
  };
}

/** Distinct categories in the imported catalog (US by default). */
export async function listCatalogCategories(storeId, opts = {}) {
  const sb = serviceClient();
  const usOnly = opts.usOnly !== !!0;
  const inStock = opts.inStock === true || opts.inStock === "true" || opts.inStock === 1;
  const maxCost = opts.maxCostCents != null ? Number(opts.maxCostCents) : null;
  const data = [];
  for (let from = 0; from < 20000; from += 1000) {
    let query = sb
      .from("supplier_catalog_items")
      .select("category")
      .eq("store_id", storeId)
      .not("category", "is", null)
      .gt("cost_cents", 0)
      .range(from, from + 999);
    if (usOnly) query = query.eq("ships_from_us", !!1);
    if (inStock) query = query.gt("stock_qty", 0);
    if (maxCost != null && Number.isFinite(maxCost)) query = query.lte("cost_cents", maxCost);
    const { data: page, error } = await query;
    if (error) throw error;
    data.push(...(page || []));
    if (!page || page.length < 1000) break;
  }
  const counts = new Map();
  for (const row of data || []) {
    const name = String(row.category || "").trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const categories = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));
  return { categories };
}

async function loadSelectionMap(storeId, catalogIds) {
  const map = new Map();
  if (!catalogIds.length) return map;
  const sb = serviceClient();
  const { data, error } = await sb
    .from("dropship_hub_selections")
    .select("id, catalog_item_id, channels, status, note, updated_at")
    .eq("store_id", storeId)
    .in("catalog_item_id", catalogIds)
    .neq("status", "removed");
  if (error) return map; // table may not be live until release
  for (const row of data || []) map.set(row.catalog_item_id, row);
  return map;
}

export async function listHubSelections(storeId, opts = {}) {
  const sb = serviceClient();
  const status = opts.status || "staged";
  const { data, error } = await sb
    .from("dropship_hub_selections")
    .select(
      "id, catalog_item_id, channels, status, note, draft, updated_at, catalog:supplier_catalog_items(id, title, image_url, cost_cents, shipping_cents, landed_cents, ships_from_us, stock_qty, processing_days, supplier)",
    )
    .eq("store_id", storeId)
    .eq("status", status)
    .order("updated_at", { ascending: !!0 })
    .limit(Math.min(200, Number(opts.limit) || 100));
  if (error) throw error;
  return { selections: data || [] };
}

/**
 * Stage catalog items onto the hub with marketplace checkmarks.
 * Does not publish, place CJ orders, or create DS- SKUs.
 */
export async function stageHubSelections(storeId, body, userId = null) {
  const sb = serviceClient();
  const ids = Array.isArray(body.catalog_item_ids) ? body.catalog_item_ids.map(String) : [];
  if (!ids.length) throw Object.assign(new Error("catalog_item_ids_required"), { code: "catalog_item_ids_required" });

  let channels = Array.isArray(body.channels) ? body.channels.map(String) : ["ebay"];
  channels = [...new Set(channels.filter((c) => STAGEABLE_CHANNELS.includes(c)))];
  if (!channels.length) throw Object.assign(new Error("channels_required"), { code: "channels_required" });

  const { data: cats, error: catErr } = await sb
    .from("supplier_catalog_items")
    .select("id")
    .eq("store_id", storeId)
    .in("id", ids);
  if (catErr) throw catErr;
  const found = new Set((cats || []).map((c) => c.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) {
    throw Object.assign(new Error(`unknown_catalog_items:${missing.slice(0, 3).join(",")}`), {
      code: "unknown_catalog_items",
    });
  }

  const draftsIn =
    body.drafts && typeof body.drafts === "object" && !Array.isArray(body.drafts) ? body.drafts : {};
  const now = new Date().toISOString();
  const rows = ids.map((catalog_item_id) => ({
    store_id: storeId,
    catalog_item_id,
    channels,
    status: "staged",
    note: body.note != null ? String(body.note).slice(0, 500) : null,
    draft: normalizeHubDraft(draftsIn[catalog_item_id] ?? body.draft),
    updated_at: now,
    created_by: userId,
  }));

  const { data, error } = await sb
    .from("dropship_hub_selections")
    .upsert(rows, { onConflict: "store_id,catalog_item_id" })
    .select("id, catalog_item_id, channels, status, draft");
  if (error) throw error;
  return { ok: !!1, staged: (data || []).length, selections: data || [] };
}

/** Sanitize listing draft from Review & stage. */
export function normalizeHubDraft(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  const title = raw.title != null ? String(raw.title).trim().slice(0, 80) : "";
  if (title) out.title = title;
  const description = raw.description != null ? String(raw.description).trim().slice(0, 4000) : "";
  if (description) out.description = description;
  const condition = raw.condition != null ? String(raw.condition).trim().slice(0, 40) : "";
  if (condition) out.condition = condition;
  const category = raw.category != null ? String(raw.category).trim().slice(0, 80) : "";
  if (category) out.category = category;
  const brand = raw.brand != null ? String(raw.brand).trim().slice(0, 80) : "";
  if (brand) out.brand = brand;
  const returnsNote = raw.returns_note != null ? String(raw.returns_note).trim().slice(0, 200) : "";
  if (returnsNote) out.returns_note = returnsNote;
  const sell = Number(raw.sell_cents);
  if (Number.isFinite(sell) && sell > 0) out.sell_cents = Math.round(sell);
  return out;
}

export async function updateHubSelectionChannels(storeId, selectionId, channels) {
  const sb = serviceClient();
  const next = [...new Set((channels || []).map(String).filter((c) => STAGEABLE_CHANNELS.includes(c)))];
  if (!next.length) throw Object.assign(new Error("channels_required"), { code: "channels_required" });
  const { data, error } = await sb
    .from("dropship_hub_selections")
    .update({ channels: next, updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("id", selectionId)
    .select("id, catalog_item_id, channels, status")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw Object.assign(new Error("selection_not_found"), { code: "selection_not_found" });
  return { ok: !!1, selection: data };
}

export async function removeHubSelections(storeId, selectionIds) {
  const sb = serviceClient();
  const ids = Array.isArray(selectionIds) ? selectionIds.map(String) : [];
  if (!ids.length) return { ok: !!1, removed: 0 };
  const { data, error } = await sb
    .from("dropship_hub_selections")
    .update({ status: "removed", updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .in("id", ids)
    .select("id");
  if (error) throw error;
  return { ok: !!1, removed: (data || []).length };
}

/** Lightweight ship/comp status for frozen browse ids (no re-sort). */
export async function quoteStatus(storeId, ids = []) {
  const sb = serviceClient();
  const list = Array.isArray(ids) ? ids.map(String).filter(Boolean).slice(0, 48) : [];
  if (!list.length) return { quotes: [] };
  const { data, error } = await sb
    .from("supplier_catalog_items")
    .select("id, cost_cents, shipping_cents, ship_min_cents, ship_max_cents, processing_days, raw")
    .eq("store_id", storeId)
    .in("id", list);
  if (error) throw error;
  const byId = new Map((data || []).map((r) => [r.id, r]));
  const quotes = list.map((id) => {
    const row = byId.get(id);
    if (!row) return { id, missing: !!1 };
    const floor = row.raw && typeof row.raw === "object" ? row.raw._floor || {} : {};
    const ship = Number(row.shipping_cents) || 0;
    const shipMin = Number(row.ship_min_cents) > 0 ? Number(row.ship_min_cents) : Number(floor.freight_min_cents) || ship;
    const shipMax = Number(row.ship_max_cents) > 0 ? Number(row.ship_max_cents) : Number(floor.freight_max_cents) || shipMin;
    const cost = Number(row.cost_cents) || 0;
    const days = floor.freight_days ?? row.processing_days ?? null;
    return {
      id,
      cost_cents: cost,
      shipping_cents: ship,
      ship_min_cents: shipMin,
      ship_max_cents: shipMax,
      ship_quoted: ship > 0 || shipMin > 0,
      all_in_cents: shipMin > 0 ? cost + shipMin : ship > 0 ? cost + ship : null,
      all_in_max_cents: shipMax > 0 ? cost + shipMax : null,
      freight_method: floor.freight_method || null,
      freight_error: floor.freight_error || null,
      freight_days: days,
      processing_days: days,
      comp_median_cents: floor.comp_median_cents ?? null,
    };
  });
  return { quotes };
}
