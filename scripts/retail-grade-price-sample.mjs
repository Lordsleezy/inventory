/**
 * Dry-run the retailer-grade price engine on a fixed 10-SKU sample.
 * Does not write Floor or eBay.
 *
 *   node --experimental-strip-types scripts/retail-grade-price-sample.mjs
 */
import { writeFileSync } from "node:fs";
import { serviceClient } from "../netlify/lib/server.mjs";
import { ebayFetch } from "../netlify/lib/ebay.mjs";
import { quoteRetailGradePrice, ebayCompBand } from "../netlify/lib/retail-grade-price.mjs";

/** Mix of cheap / mid / high — known from recent pricing talks. */
const SAMPLE_SKUS = [
  "12693", // Belkin 3-in-1 ~$60
  "12672", // Boom 3i used ~$100
  "12487", // Boom 3i open box
  "12680", // Galaxy Buds Pro used ~$170
  "12679", // Bose QC Ultra used ~$300
  "12686", // Sony XM5
  "12684", // Netgear AX5400
  "12668", // Belkin tripod
  "12536", // Boom 3i open box blue
  "12683", // Netgear Wi-Fi 7
];

function money(c) {
  if (c == null) return "—";
  return `$${(c / 100).toFixed(2)}`;
}

async function loadManifestRetailBySku(sb, units) {
  // Fill missing manifest_unit_retail from UPC → manifest_lines when needed.
  const byUpc = new Map();
  let from = 0;
  for (;;) {
    const { data, error } = await sb
      .from("manifest_lines")
      .select("upc_normalized,unit_retail_cents")
      .range(from, from + 999);
    if (error) throw error;
    for (const row of data || []) {
      const upc = String(row.upc_normalized || "").replace(/\D/g, "");
      const retail = Math.round(Number(row.unit_retail_cents) || 0);
      if (upc && retail > 0) {
        const prev = byUpc.get(upc) || 0;
        if (retail > prev) byUpc.set(upc, retail);
      }
    }
    if (!data || data.length < 1000) break;
    from += 1000;
  }

  return units.map((unit) => {
    const specs = { ...(unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {}) };
    if (specs.manifest_unit_retail_cents > 0) return { ...unit, listing_specs: specs };
    const upc = String(unit.upc || specs.upc || specs.gtin || "").replace(/\D/g, "");
    const keys = upc
      ? [upc, upc.replace(/^0+/, "") || "0", upc.padStart(12, "0"), upc.padStart(13, "0")]
      : [];
    for (const key of keys) {
      if (byUpc.get(key)) {
        specs.manifest_unit_retail_cents = byUpc.get(key);
        break;
      }
    }
    // Fall back to stamped msrp when it is the Costco unit retail we already trust.
    if (!(specs.manifest_unit_retail_cents > 0) && unit.msrp_cents > 0) {
      specs.manifest_unit_retail_cents = unit.msrp_cents;
    }
    return { ...unit, listing_specs: specs };
  });
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  const { data: rawUnits, error } = await sb
    .from("units")
    .select(
      "sku,title,brand,condition,ask_cents,msrp_cents,acquisition_cost_cents,listed_on,listing_specs,upc,package_weight_lb",
    )
    .in("sku", SAMPLE_SKUS);
  if (error) throw error;

  const bySku = new Map((rawUnits || []).map((u) => [u.sku, u]));
  const ordered = SAMPLE_SKUS.map((sku) => bySku.get(sku)).filter(Boolean);
  const units = await loadManifestRetailBySku(sb, ordered);

  const rows = [];
  for (const unit of units) {
    const quote = quoteRetailGradePrice(unit);
    let liveEbay = null;
    if ((unit.listed_on || []).includes("ebay")) {
      try {
        const found = await ebayFetch(
          storeId,
          "GET",
          `/sell/inventory/v1/offer?sku=${encodeURIComponent(unit.sku)}`,
        );
        const dollars = found?.offers?.[0]?.pricingSummary?.price?.value;
        if (dollars != null) liveEbay = Math.round(Number(dollars) * 100);
      } catch {
        liveEbay = null;
      }
    }
    const band = quote.ok ? ebayCompBand(quote.sticker_cents, liveEbay) : null;
    rows.push({
      sku: unit.sku,
      title: String(unit.title || "").slice(0, 60),
      condition: unit.condition,
      grade: quote.grade || null,
      retailer: quote.retailer_cents || null,
      retailer_source: quote.retailer_source || null,
      current_ask: unit.ask_cents,
      live_ebay: liveEbay,
      proposed: quote.ok ? quote.sticker_cents : null,
      open_box_target: quote.open_box_target_cents || null,
      used_target: quote.used_target_cents || null,
      new_target: quote.new_target_cents || null,
      label: quote.label_cents || null,
      floor: quote.free_ship_floor_cents || null,
      profit: quote.profit_cents || null,
      caps: quote.caps || [],
      conflict: quote.conflict || null,
      ebay_band: band,
      math: quote.math || quote.error,
      ok: !!quote.ok,
      error: quote.error || null,
    });
  }

  const report = {
    generated_at: new Date().toISOString(),
    policy: {
      anchor: "source retailer sell price (manifest Unit Retail / big-box), not manufacturer MSRP",
      new: "10% off",
      open_box: "30% off",
      used: "50% off",
      ship: "baked into free-ship sticker (not added on top)",
      guards: ["sticker < retailer", "used ≤ open box target", "sticker ≥ cost+fees+label floor"],
      ebay_comps: "check only ±10% band — not the setter",
    },
    sample_size: rows.length,
    rows,
  };

  const outPath = "/tmp/retail-grade-price-sample.json";
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`\nWrote ${outPath}`);

  // Human table
  console.log("\nSKU\tCond\tRetailer\tAsk\teBay\tProposed\tDelta eBay\tNotes");
  for (const r of rows) {
    const delta = r.live_ebay != null && r.proposed != null ? r.live_ebay - r.proposed : null;
    console.log(
      [
        r.sku,
        r.grade || r.condition,
        money(r.retailer),
        money(r.current_ask),
        money(r.live_ebay),
        money(r.proposed),
        delta == null ? "—" : money(delta),
        r.conflict || (r.ebay_band && !r.ebay_band.in_band ? "outside_ebay_band" : r.ok ? "ok" : r.error),
      ].join("\t"),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
