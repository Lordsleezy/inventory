/**
 * Used goods: Floor ask = 30% off MSRP/retail (any price point).
 * Cuts asks that were wrongly priced like New (10% off) — e.g. Galaxy Buds Pro Used ~$153.
 * Syncs live eBay offers to Floor ask + $5 (same free-ship bake as list-today).
 *
 *   node --experimental-strip-types scripts/fix-used-ask-30-off.mjs
 *   node --experimental-strip-types scripts/fix-used-ask-30-off.mjs --apply
 *   node --experimental-strip-types scripts/fix-used-ask-30-off.mjs --apply --skip-ebay
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { resolveEbayAccount, userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { ebayTradingCall } from "../netlify/lib/ebay-trading.mjs";
import { ebayFetch } from "../netlify/lib/ebay.mjs";
import { isUsedCondition, normalizeUpc } from "./fix-manifest-msrp-pricing.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const PACE_MS = 700;
const USED_KEEP = 0.7; // 30% off
/** eBay free-ship bake used by list-today-inventory-ebay.mjs */
const EBAY_BUMP_CENTS = 500;
/** Only cut when ask is materially above the 30% target (ignore pennies / already-deal). */
const CUT_SLACK_CENTS = 200;
/** New/Open-box receive path is ~10% off; match that band only. */
const NEW_PATH_OFF_MIN = 0.07;
const NEW_PATH_OFF_MAX = 0.13;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function usedAsk30OffCents(retailCents) {
  const retail = Math.round(Number(retailCents) || 0);
  if (!(retail > 0)) return null;
  return Math.round(retail * USED_KEEP);
}

/** Prefer stamped MSRP / manifest Unit Retail / catalog retail on the unit. */
export function usedRetailCents(unit, manifestRetailByUpc = new Map()) {
  const specs = unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  const fromUnit = [
    unit.msrp_cents,
    specs.manifest_unit_retail_cents,
    specs.msrp_cents,
    specs.retail_cents,
  ]
    .map((n) => Math.round(Number(n) || 0))
    .filter((n) => n > 0);
  if (fromUnit.length) return Math.max(...fromUnit);

  const upcKeys = [];
  for (const raw of [unit.upc, specs.upc, specs.gtin]) {
    const n = normalizeUpc(raw);
    if (!n) continue;
    upcKeys.push(n, n.replace(/^0+/, "") || "0", n.padStart(12, "0"), n.padStart(13, "0"));
  }
  for (const key of upcKeys) {
    const retail = manifestRetailByUpc.get(key);
    if (retail > 0) return retail;
  }
  return null;
}

export function shouldCutUsedAsk(askCents, targetCents, retailCents) {
  const ask = Math.round(Number(askCents) || 0);
  const target = Math.round(Number(targetCents) || 0);
  const retail = Math.round(Number(retailCents) || 0);
  if (!(target > 0) || !(ask > 0) || !(retail > 0)) return !!0; // pragma: allowlist secret
  if (ask <= target + CUT_SLACK_CENTS) return !!0; // pragma: allowlist secret
  // Only rewrite used units that were still priced like New (~10% off MSRP).
  const off = 1 - ask / retail;
  if (off < NEW_PATH_OFF_MIN || off > NEW_PATH_OFF_MAX) return !!0; // pragma: allowlist secret
  return !!1; // pragma: allowlist secret
}

async function loadUnits(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("units")
      .select(
        "sku,title,brand,condition,state,ask_cents,msrp_cents,listing_specs,listed_on,acquisition_cost_cents,qty_on_hand,upc,manifest_id",
      )
      .eq("store_id", storeId)
      .in("state", ["available", "reserved", "listed", "delisted"])
      .range(from, from + page - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < page) break;
    from += page;
  }
  return out;
}

async function loadManifestRetailByUpc(sb) {
  const map = new Map();
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("manifest_lines")
      .select("upc_normalized,upc_raw,unit_retail_cents")
      .range(from, from + page - 1);
    if (error) throw error;
    for (const row of data || []) {
      const retail = Math.round(Number(row.unit_retail_cents) || 0);
      if (!(retail > 0)) continue;
      for (const raw of [row.upc_normalized, row.upc_raw]) {
        const n = normalizeUpc(raw);
        if (!n) continue;
        const keys = [n, n.replace(/^0+/, "") || "0", n.padStart(12, "0"), n.padStart(13, "0")];
        for (const key of keys) {
          const prev = map.get(key) || 0;
          if (retail > prev) map.set(key, retail);
        }
      }
    }
    if (!data || data.length < page) break;
    from += page;
  }
  return map;
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;
  const [units, manifestRetail] = await Promise.all([loadUnits(sb, storeId), loadManifestRetailByUpc(sb)]);

  const patches = [];
  for (const unit of units) {
    if (!isUsedCondition(unit.condition)) continue;
    const retail = usedRetailCents(unit, manifestRetail);
    const target = usedAsk30OffCents(retail);
    if (target == null) continue;
    if (!shouldCutUsedAsk(unit.ask_cents, target, retail)) continue;

    const ask = Math.round(Number(unit.ask_cents) || 0);
    const specs = { ...(unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {}) };
    specs.used_ask_30_off_at = new Date().toISOString();
    specs.used_ask_30_off_retail_cents = retail;
    specs.used_ask_30_off_rule = "used_30_off_msrp";
    specs.manifest_unit_retail_cents = specs.manifest_unit_retail_cents || retail;

    patches.push({
      sku: unit.sku,
      ask_cents: target,
      msrp_cents: unit.msrp_cents > 0 ? unit.msrp_cents : retail,
      listing_specs: specs,
      _meta: {
        oldAsk: ask,
        retail,
        ebayCents: target + EBAY_BUMP_CENTS,
        title: unit.title,
        condition: unit.condition,
        listed_on: unit.listed_on || [],
      },
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        patches: patches.length,
        ebay_syncs: patches.filter((p) => (p._meta.listed_on || []).includes("ebay")).length,
        sample: patches.slice(0, 30).map((p) => ({
          sku: p.sku,
          ask: `${(p._meta.oldAsk / 100).toFixed(2)}→${(p.ask_cents / 100).toFixed(2)}`,
          ebay: (p._meta.ebayCents / 100).toFixed(2),
          retail: (p._meta.retail / 100).toFixed(2),
          off_before: p._meta.retail ? `${Math.round((1 - p._meta.oldAsk / p._meta.retail) * 100)}%` : null,
          off_after: "30%",
          title: String(p._meta.title || "").slice(0, 48),
        })),
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("Re-run with --apply to write Floor (+ eBay unless --skip-ebay).");
    return;
  }

  let floorOk = 0;
  let floorFail = 0;
  for (const patch of patches) {
    const { sku, _meta, ...fields } = patch;
    const { error } = await sb
      .from("units")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("store_id", storeId)
      .eq("sku", sku);
    if (error) {
      floorFail++;
      console.error("floor_fail", sku, error.message);
    } else {
      floorOk++;
      console.log("floor_ok", sku, (_meta.oldAsk / 100).toFixed(2), "→", (fields.ask_cents / 100).toFixed(2));
    }
  }
  console.log({ floorOk, floorFail });

  if (SKIP_EBAY) {
    console.log("Skipped eBay sync.");
    return;
  }

  let ebayOk = 0;
  let ebayFail = 0;
  let account = null;
  let token = null;
  async function tradingPriceOnly(sku, priceCents) {
    if (!account) {
      account = await resolveEbayAccount(storeId, { role: "selling" });
      token = await userTokenForAccount(account);
    }
    const found = await ebayFetch(storeId, "GET", `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`);
    const itemId = String(found?.offers?.[0]?.listing?.listingId || "").replace(/\D/g, "");
    if (!itemId) throw new Error("no_listing_id");
    const xml = await ebayTradingCall(
      token,
      "ReviseInventoryStatus",
      `<InventoryStatus>
    <ItemID>${itemId}</ItemID>
    <StartPrice>${(priceCents / 100).toFixed(2)}</StartPrice>
  </InventoryStatus>`,
      account,
    );
    const ack = /<Ack>([^<]+)</.exec(xml)?.[1] || "";
    if (!/success|warning/i.test(ack)) throw new Error(`trading_${ack || "fail"}`);
    return { itemId, ack };
  }

  for (const patch of patches) {
    if (!(patch._meta.listed_on || []).includes("ebay")) continue;
    const result = await patchEbayListing(storeId, {
      sku: patch.sku,
      priceCents: patch._meta.ebayCents,
      syncFloorAsk: !!0, // pragma: allowlist secret — Floor already at 30% off; eBay keeps +$5 bake
    });
    if (result?.ok) {
      ebayOk++;
      console.log("ebay_ok", patch.sku, (patch._meta.ebayCents / 100).toFixed(2));
    } else if (/picture|25002|21919137/i.test(String(result?.error || ""))) {
      try {
        const traded = await tradingPriceOnly(patch.sku, patch._meta.ebayCents);
        ebayOk++;
        console.log("ebay_ok_trading", patch.sku, (patch._meta.ebayCents / 100).toFixed(2), traded.ack);
      } catch (err) {
        ebayFail++;
        console.error("ebay_fail", patch.sku, err instanceof Error ? err.message : err);
      }
    } else {
      ebayFail++;
      console.error("ebay_fail", patch.sku, result?.error || result);
    }
    await sleep(PACE_MS);
  }
  console.log({ ebayOk, ebayFail });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("fix-used-ask-30-off.mjs")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
