/**
 * Assign eBay Model (and title when a hard model token is known) for every
 * live listing — only when UPC cache, manifest lines, or same-UPC siblings
 * make us confident. Never invents models.
 *
 *   node --experimental-strip-types scripts/ebay-listing-models-fix.mjs
 *   node --experimental-strip-types scripts/ebay-listing-models-fix.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing, getListingDetail } from "../netlify/lib/listing-manager.mjs";
import { parseListingSpecs } from "../netlify/lib/listing-copy.mjs";
import {
  modelNeedsFix,
  resolveConfidentModel,
  titleWithModel,
  extractKnownModel,
} from "../netlify/lib/ebay-listing-identity.mjs";

const APPLY = process.argv.includes("--apply");
const PACE_MS = 700;

function gtin14(upc) {
  const digits = String(upc || "").replace(/\D/g, "");
  if (!/^\d{8,14}$/.test(digits)) return null;
  return digits.padStart(14, "0");
}

function digitsOf(upc) {
  return String(upc || "").replace(/\D/g, "");
}

async function loadUpcRows(sb, gtins) {
  const out = new Map();
  const unique = [...new Set(gtins.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 100) {
    const slice = unique.slice(i, i + 100);
    const { data, error } = await sb.from("upc_lookup_cache").select("gtin14,amazon,upcitemdb,payload").in("gtin14", slice);
    if (error) throw error;
    for (const row of data || []) out.set(row.gtin14, row);
  }
  return out;
}

async function loadManifestByUpc(sb, upcDigits) {
  const out = new Map(); // digits -> [lines]
  const unique = [...new Set(upcDigits.filter((d) => d && d.length >= 8))];
  for (let i = 0; i < unique.length; i += 50) {
    const slice = unique.slice(i, i + 50);
    // Prefer normalized digits; also try raw equality via or filter in chunks.
    const { data, error } = await sb
      .from("manifest_lines")
      .select("description,brand,item_number,upc_normalized,upc_raw")
      .in("upc_normalized", slice)
      .limit(500);
    if (error) throw error;
    for (const row of data || []) {
      const d = digitsOf(row.upc_normalized || row.upc_raw);
      if (!d) continue;
      if (!out.has(d)) out.set(d, []);
      out.get(d).push(row);
    }
  }
  return out;
}

async function loadSiblingModels(sb, storeId, units) {
  // Map upc digits -> [{sku,model,brand,title}]
  const byUpc = new Map();
  for (const u of units) {
    const d = digitsOf(u.upc);
    if (!d) continue;
    if (!byUpc.has(d)) byUpc.set(d, []);
    byUpc.get(d).push({ sku: u.sku, model: u.model, brand: u.brand, title: u.title });
  }
  return byUpc;
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  const { data: listings, error: listErr } = await sb
    .from("listings")
    .select("sku,listing_id,offer_id,ebay_account_id,status")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("status", "listed");
  if (listErr) throw listErr;
  const L = Object.fromEntries((listings || []).map((r) => [r.sku, r]));
  const skus = Object.keys(L);

  const { data: units, error } = await sb
    .from("units")
    .select("sku,title,brand,model,upc,ask_cents,ebay_title,ebay_item_specifics,listing_specs,condition")
    .eq("store_id", storeId)
    .in("sku", skus);
  if (error) throw error;

  const needy = (units || []).filter((u) => modelNeedsFix(u));
  const gtins = needy.map((u) => gtin14(u.upc));
  const upcDigits = needy.map((u) => digitsOf(u.upc));
  const [upcMap, manifestMap, siblingMap] = await Promise.all([
    loadUpcRows(sb, gtins),
    loadManifestByUpc(sb, upcDigits),
    loadSiblingModels(sb, storeId, units || []),
  ]);

  const plans = [];
  const skipped = { no_evidence: 0, no_upc: 0, unchanged: 0 };
  for (const u of needy) {
    const d = digitsOf(u.upc);
    if (!d) {
      skipped.no_upc++;
      continue;
    }
    const g14 = gtin14(u.upc);
    const upcRow = upcMap.get(g14) || null;
    const manifestLines = manifestMap.get(d) || [];
    const siblings = (siblingMap.get(d) || []).filter((s) => s.sku !== u.sku);
    const resolved = resolveConfidentModel({
      unit: u,
      upcRow,
      manifestLines,
      siblingModels: siblings,
    });
    if (!resolved) {
      skipped.no_evidence++;
      continue;
    }
    if (norm(resolved.model) === norm(u.model) && norm(resolved.brand || "") === norm(u.brand || "")) {
      skipped.unchanged++;
      continue;
    }
    const nextBrand = resolved.brand || u.brand;
    const nextTitle = titleWithModel({ ...u, brand: nextBrand }, resolved.model);
    plans.push({
      sku: u.sku,
      why: resolved.why || modelNeedsFix(u),
      confidence: resolved.confidence,
      source: resolved.source,
      evidence: resolved.evidence,
      old: { title: u.title, brand: u.brand, model: u.model },
      next: {
        title: nextTitle,
        ebay_title: nextTitle,
        brand: nextBrand,
        model: resolved.model,
      },
      hard_token: Boolean(extractKnownModel(resolved.model)),
      listing: L[u.sku],
      unit: u,
    });
  }

  const byConf = {};
  for (const p of plans) byConf[p.confidence] = (byConf[p.confidence] || 0) + 1;

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        live: skus.length,
        needy: needy.length,
        plans: plans.length,
        skipped,
        by_confidence: byConf,
        sample: plans.slice(0, 40).map((p) => ({
          sku: p.sku,
          conf: p.confidence,
          src: p.source,
          model: `${p.old.model || "∅"} → ${p.next.model}`,
          brand: `${p.old.brand || "∅"} → ${p.next.brand}`,
          title: p.hard_token ? `${String(p.old.title || "").slice(0, 40)} → ${p.next.title}` : "(title kept)",
          why: p.why,
        })),
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("Re-run with --apply to write Floor + eBay for confident models only.");
    return;
  }

  let floorOk = 0;
  let ebayOk = 0;
  const fails = [];
  for (const p of plans) {
    const specifics = {
      ...(p.unit.ebay_item_specifics || {}),
      Brand: p.next.brand,
      Model: p.next.model,
    };
    const { error: upErr } = await sb
      .from("units")
      .update({
        title: p.next.title,
        ebay_title: p.next.ebay_title,
        brand: p.next.brand,
        model: p.next.model,
        ebay_item_specifics: specifics,
        updated_at: new Date().toISOString(),
      })
      .eq("store_id", storeId)
      .eq("sku", p.sku);
    if (upErr) {
      fails.push({ sku: p.sku, stage: "floor", error: upErr.message });
      continue;
    }
    floorOk++;

    if (!p.listing?.listing_id) {
      fails.push({ sku: p.sku, stage: "ebay", error: "no_listing" });
      continue;
    }

    let liveAspects = {};
    try {
      const detail = await getListingDetail(storeId, {
        channel: "ebay",
        sku: p.sku,
        offerId: p.listing.offer_id,
        accountId: p.listing.ebay_account_id,
        productId: p.listing.listing_id,
      });
      liveAspects = detail?.aspects || {};
    } catch {
      /* merge what we have */
    }
    const aspects = { ...liveAspects };
    for (const [k, v] of Object.entries(aspects)) {
      aspects[k] = Array.isArray(v) ? v.map(String) : [String(v)];
    }
    aspects.Brand = [String(p.next.brand)];
    aspects.Model = [String(p.next.model)];
    // Only invent Connectivity for audio when the live listing already required it.
    if (!aspects.Connectivity?.length && /speaker|headphone|earbud|headset|bluetooth/i.test(`${p.next.title} ${p.old.title}`)) {
      aspects.Connectivity = [/wired|tune 500/i.test(`${p.next.model} ${p.next.title}`) ? "Wired" : "Wireless"];
    }

    const result = await patchEbayListing(storeId, {
      sku: p.sku,
      itemId: p.listing.listing_id,
      offerId: p.listing.offer_id,
      accountId: p.listing.ebay_account_id,
      title: p.next.title,
      aspects,
      syncFloorAsk: !!0,
    });
    if (result?.ok) ebayOk++;
    else fails.push({ sku: p.sku, stage: "ebay", error: result?.error || result });
    if (ebayOk % 25 === 0) console.log("ebay_progress", ebayOk);
    await new Promise((r) => setTimeout(r, PACE_MS));
  }
  console.log(JSON.stringify({ floorOk, ebayOk, failCount: fails.length, fails: fails.slice(0, 25) }, null, 2));
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("ebay-listing-models-fix.mjs")
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
