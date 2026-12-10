/**
 * Align Floor asks to manifest Unit Retail (MSRP on the sheet — not sale/refund):
 *   - Electronics manifest: ask = 10% off Unit Retail
 *   - Other manifests, Open box only: clamp ask into 10–30% off Unit Retail
 * Also repairs brand/title/listing_body from manifest identity when copy is wrong,
 * tags electronics units with the Electronics manifest_id, and syncs live eBay prices.
 *
 *   node --experimental-strip-types scripts/fix-manifest-msrp-pricing.mjs
 *   node --experimental-strip-types scripts/fix-manifest-msrp-pricing.mjs --apply
 *   node --experimental-strip-types scripts/fix-manifest-msrp-pricing.mjs --apply --skip-ebay
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { composeChannelDescription, parseListingSpecs } from "../netlify/lib/listing-copy.mjs";
import { sheetSkuSet, shouldSkipSheetLockedSku } from "../netlify/lib/sheet-price-lock.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const ELEC_MANIFEST_ID = "fac11b71-40ad-4d35-9eb1-fca30dfe673a";
const PACE_MS = 700;

const SMALL = new Set(["a", "an", "and", "or", "the", "of", "for", "to", "with", "in", "on", "by", "at"]);
const KEEP_UPPER = new Set([
  "usb", "usbc", "hdmi", "led", "oled", "qled", "wifi", "wi-fi", "gps", "nfc", "anc", "qc",
  "ax6000", "ac1200", "cm1100", "rbk843s", "px7", "s2", "ii", "iii", "se", "pro", "lt",
  "nc", "bt", "ip68", "qi2", "gan",
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function normalizeUpc(raw) {
  const digits = String(raw || "").replace(/[\s,-]/g, "");
  if (!/^\d{8,14}$/.test(digits)) return "";
  if (digits.length === 14 && digits.startsWith("00")) return digits.slice(2);
  if (digits.length === 13 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

function upcKeys(upc) {
  const n = normalizeUpc(upc);
  if (!n) return [];
  const bare = n.replace(/^0+/, "") || "0";
  return [...new Set([n, bare, n.padStart(12, "0"), n.padStart(13, "0"), `0${n}`])];
}

function titleCaseWord(word, index) {
  const lower = word.toLowerCase();
  if (KEEP_UPPER.has(lower)) {
    if (lower === "wifi" || lower === "wi-fi") return "Wi-Fi";
    if (lower === "usbc") return "USB-C";
    if (lower === "bt") return "Bluetooth";
    return lower.toUpperCase();
  }
  if (/^\d/.test(word) || /[0-9]/.test(word)) {
    // 3I → 3i, 10K stays 10K if trailing single letter model suffix is lowercased only when short.
    return word.replace(/^(\d+)([A-Za-z]+)$/, (_, num, letters) => num + letters.toLowerCase());
  }
  if (index > 0 && SMALL.has(lower)) return lower;
  if (lower.includes("&")) {
    return lower.split("&").map((p) => (p ? p[0].toUpperCase() + p.slice(1) : p)).join("&");
  }
  return lower ? lower[0].toUpperCase() + lower.slice(1) : lower;
}

/** Costco ALL-CAPS / terse descriptions → readable title fragment. */
export function titleCaseManifestDescription(desc) {
  return String(desc || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => titleCaseWord(w.replace(/^[+]+/, "+"), i))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isUsedCondition(condition) {
  const s = String(condition || "").trim();
  if (!s) return false;
  if (/^new(\b|$)/i.test(s) || /^open\s*box/i.test(s) || /defective/i.test(s)) return false;
  return /used|good|fair|excellent|scratch|pre-?owned|renewed/i.test(s);
}

export function manifestAskCents(retailCents, { mode, condition } = {}) {
  const retail = Math.round(Number(retailCents) || 0);
  if (retail <= 0) return null;
  // Used + MSRP under $100 → 30% off (deal that still clears cost/ship/fees).
  if (isUsedCondition(condition) && retail < 10000) return Math.round(retail * 0.7);
  if (mode === "electronics") return Math.round(retail * 0.9);
  if (mode === "open_box_min_off") return Math.round(retail * 0.9); // 10% off
  if (mode === "open_box_max_off") return Math.round(retail * 0.7); // 30% off
  return null;
}

export function clampOpenBoxAsk(askCents, retailCents) {
  const ask = Math.round(Number(askCents));
  const retail = Math.round(Number(retailCents) || 0);
  if (!Number.isFinite(ask) || retail <= 0) return null;
  const minAsk = Math.round(retail * 0.7); // 30% off floor — raise only; never cut a stronger ask
  const maxAsk = Math.round(retail * 0.9); // 10% off (legacy ceiling; kept for callers/tests)
  void maxAsk;
  if (!(ask > 0)) return minAsk;
  if (ask < minAsk) return minAsk;
  return ask;
}

/** Collapse Costco shorthand so sale + MSRP rows for the same model share a key. */
export function manifestProductFamilyKey(description, brand = "") {
  let d = String(description || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  d = d
    .replace(/\b(BLACK|WHITE|BLUE|CREAM|BLK|CRM|GREY|GRAY|GRAPHITE|SNOW|PINK|SHADOW)\b/g, " ")
    .replace(/\b(HEADPHONES?|SPEAKER|EARBUDS?|BT|WIRELESS|PORTABLE|BOOKSHELF)\b/g, " ")
    .replace(/\bWH\s*1000\s*XM\s*5\b/g, "WH1000XM5")
    .replace(/\bWH1000XM5\s*B\b/g, "WH1000XM5")
    .replace(/\s+/g, " ")
    .trim();
  const b = String(brand || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "");
  // Drop leading brand echo inside the description ("SONY WH1000XM5" under brand Sony).
  if (b && d.startsWith(b + " ")) d = d.slice(b.length).trim();
  return `${b}|${d}`;
}

/** Prefer the highest Unit Retail in the product family (MSRP over Costco sale / junk refund rows). */
export function maxFamilyRetailCents(lines, line, { minRetailCents = 500 } = {}) {
  const usable = (lines || []).filter((l) => Number(l.unit_retail_cents) >= minRetailCents);
  const key = manifestProductFamilyKey(line.description, line.brand);
  const family = usable.filter(
    (l) => manifestProductFamilyKey(l.description, l.brand) === key,
  );
  const pool = family.length ? family : usable.filter((l) => l === line);
  return Math.max(...pool.map((l) => Number(l.unit_retail_cents) || 0));
}

function brandTitle(brand, descTitle) {
  const b = String(brand || "").trim();
  const d = String(descTitle || "").trim();
  if (!b) return d;
  if (!d) return b;
  const re = new RegExp(`^${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  if (re.test(d)) return d;
  // Soundcore desc under Anker brand on some sheets — prefer manifest brand.
  return `${b} ${d}`.replace(/\s+/g, " ").trim();
}

function looksBrokenTitle(title, brand, manDesc) {
  const t = String(title || "").trim();
  if (!t) return true;
  if (/not use/i.test(t)) return true;
  if (/^(speaker|headphones?|earbuds?|charger|wifi|google wifi|jbl speaker|bose earbuds|marshall speaker|netgear box)\b/i.test(t)) return true;
  if (t.length < 12) return true;
  const man = titleCaseManifestDescription(manDesc).toLowerCase();
  const tl = t.toLowerCase();
  // Color clash: white on manifest, pink in title
  const colors = ["black", "white", "blue", "pink", "cream", "grey", "gray", "graphite", "snow"];
  for (const c of colors) {
    if (man.includes(c) && colors.some((other) => other !== c && new RegExp(`\\b${other}\\b`).test(tl))) {
      // only if manifest color is explicit and title has a different color word
      if (new RegExp(`\\b${c}\\b`).test(man) && !new RegExp(`\\b${c}\\b`).test(tl)) return true;
    }
  }
  // Brand mismatch (Anker title vs Soundcore/Bose/etc manifest) when brand differs strongly
  const mb = String(brand || "").toLowerCase();
  if (mb && /anker/i.test(t) && /soundcore/i.test(mb) && !/soundcore/i.test(t)) return true;
  if (mb && /soundcore/i.test(man) && /anker wireless headphones/i.test(t)) return true;
  return false;
}

function looksBrokenBody(body) {
  const b = String(body || "").trim();
  if (!b) return true;
  if (/not use/i.test(b)) return true;
  if (b.length < 40) return true;
  // Entire body is still ALL-CAPS manifest shorthand.
  if (b.length < 80 && b === b.toUpperCase() && /[A-Z]/.test(b)) return true;
  return false;
}

function buildListingBody(unit, { brand, title, condition }) {
  return composeChannelDescription({
    listingBody: "",
    brand,
    model: unit.model || "",
    title,
    specs: parseListingSpecs(unit.listing_specs),
    condition: condition || unit.condition,
    testStatus: unit.test_status,
    defectNotes: unit.defect_notes,
    sku: unit.sku,
  });
}

function indexLines(lines, { preferManifestId = null } = {}) {
  const map = new Map();
  for (const line of lines) {
    for (const key of upcKeys(line.upc_normalized)) {
      const cur = map.get(key);
      if (!cur || (preferManifestId && line.manifest_id === preferManifestId)) {
        map.set(key, line);
      }
    }
  }
  return map;
}

function findLine(map, upc) {
  for (const key of upcKeys(upc)) {
    if (map.has(key)) return map.get(key);
  }
  return null;
}

async function loadAllUnits(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("units")
      .select(
        "sku,title,brand,model,condition,state,upc,ask_cents,msrp_cents,listing_body,listing_specs,qty_on_hand,manifest_id,listed_on,ebay_title,test_status,defect_notes,category",
      )
      .eq("store_id", storeId)
      .range(from, from + page - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < page) break;
    from += page;
  }
  return out;
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  const { data: manifests, error: manErr } = await sb
    .from("store_manifests")
    .select("id,name,source,manifest_on")
    .eq("store_id", storeId);
  if (manErr) throw manErr;
  const manName = new Map((manifests || []).map((m) => [m.id, m.name]));

  const { data: lines, error: lineErr } = await sb.from("manifest_lines").select("*");
  if (lineErr) throw lineErr;

  const elecLines = (lines || []).filter(
    (l) => l.manifest_id === ELEC_MANIFEST_ID && Number(l.unit_retail_cents) >= 500,
  );
  const otherLines = (lines || []).filter((l) => l.manifest_id !== ELEC_MANIFEST_ID);
  const elecByUpc = indexLines(elecLines, { preferManifestId: ELEC_MANIFEST_ID });
  const otherByUpc = indexLines(otherLines);

  function findElecByProduct(unit) {
    const blob = `${unit.title || ""} ${unit.brand || ""} ${unit.model || ""} ${unit.listing_body || ""} ${unit.ebay_title || ""}`.toUpperCase();
    const probes = [
      { re: /WH[-\s]?1000\s*XM5|WH1000XM5/, needle: "WH1000XM5" },
      { re: /SPACE ONE/, needle: "SPACE ONE" },
      { re: /BOOM 3I/, needle: "BOOM 3I" },
      { re: /LIVE 675/, needle: "LIVE 675NC" },
      { re: /LIBERTY 5/, needle: "LIBERTY 5" },
      { re: /STOCKWELL/, needle: "STOCKWELL 3" },
      { re: /CHARGE 5/, needle: "CHARGE 5" },
      { re: /SOUNDLINK FLEX/, needle: "SOUNDLINK FLEX" },
      { re: /NEXTBASE 422/, needle: "NEXTBASE 422GW" },
      { re: /PX7 S2/, needle: "PX7 S2" },
    ];
    for (const { re, needle } of probes) {
      if (!re.test(blob)) continue;
      const hit = elecLines.find((l) =>
        manifestProductFamilyKey(l.description, l.brand).includes(needle.replace(/\s+/g, " ")),
      );
      if (hit) return hit;
    }
    return null;
  }

  const units = await loadAllUnits(sb, storeId);
  const sellable = new Set(["available", "reserved", "listed", "delisted"]);

  const floorPatches = [];
  const ebaySync = [];
  const lockedSkus = sheetSkuSet();
  let sheetSkipped = 0;

  for (const unit of units) {
    if (shouldSkipSheetLockedSku(unit.sku, { skuSet: lockedSkus })) {
      sheetSkipped += 1;
      continue;
    }
    if (!sellable.has(unit.state)) continue;
    if (/defective/i.test(String(unit.condition || ""))) continue;
    const elec = findLine(elecByUpc, unit.upc) || findElecByProduct(unit);
    const other = !elec ? findLine(otherByUpc, unit.upc) : null;
    const line = elec || other;
    if (!line || !(line.unit_retail_cents > 0)) continue;

    // Electronics: when the sheet has both a sale Unit Retail and a higher MSRP row
    // for the same model (e.g. XM5 $229.99 vs $399.99), use the family max.
    const retail = elec
      ? maxFamilyRetailCents(elecLines, line)
      : line.unit_retail_cents;
    if (!(retail > 0)) continue;
    const isElec = Boolean(elec);
    const isOpenBox = /^open\s*box/i.test(String(unit.condition || ""));

    // Non-electronics: only price Open box; still repair obviously broken copy when UPC matches.
    const manBrand = String(line.brand || "").trim() || unit.brand || "";
    const descTitle = titleCaseManifestDescription(line.description);
    const nextTitle = brandTitle(manBrand, descTitle);
    const brokenTitle = looksBrokenTitle(unit.title, manBrand, line.description);
    const brokenBody = looksBrokenBody(unit.listing_body);
    if (!isElec && !isOpenBox && !brokenTitle && !brokenBody) continue;

    let nextAsk = unit.ask_cents;
    if (isElec) {
      const target = manifestAskCents(retail, { mode: "electronics", condition: unit.condition });
      // Used under $100 targets 30% off as a floor (raise only). Open box / New keep exact 10% off.
      if (isUsedCondition(unit.condition) && retail < 10000) {
        const ask = Math.round(Number(unit.ask_cents) || 0);
        nextAsk = target != null && ask < target ? target : unit.ask_cents;
      } else {
        nextAsk = target;
      }
    } else if (isOpenBox) {
      nextAsk = clampOpenBoxAsk(unit.ask_cents, retail);
    }

    const useManifestTitle = brokenTitle;
    const nextBrand = manBrand || unit.brand;
    let nextBody = unit.listing_body;
    const titleChanging = useManifestTitle && nextTitle && nextTitle !== unit.title;
    if (titleChanging || brokenBody) {
      nextBody = buildListingBody(unit, {
        brand: nextBrand,
        title: useManifestTitle ? nextTitle : unit.title,
        condition: unit.condition,
      });
    }

    const patch = { sku: unit.sku };
    let changed = false;
    if (nextAsk != null && nextAsk !== unit.ask_cents) {
      patch.ask_cents = nextAsk;
      changed = true;
    }
    if (isElec && unit.msrp_cents !== retail) {
      patch.msrp_cents = retail;
      changed = true;
    }
    if (isElec && unit.manifest_id !== ELEC_MANIFEST_ID) {
      patch.manifest_id = ELEC_MANIFEST_ID;
      changed = true;
    }
    if (useManifestTitle && nextTitle && nextTitle !== unit.title) {
      patch.title = nextTitle;
      changed = true;
    }
    if (nextBrand && nextBrand !== unit.brand && (isElec || useManifestTitle)) {
      patch.brand = nextBrand;
      changed = true;
    }
    if (/not use/i.test(String(unit.model || ""))) {
      // Drop clerk placeholder models like "Boom 3i Not Use Not Use".
      const cleanedModel = titleCaseManifestDescription(String(line.description || ""))
        .replace(new RegExp(`^${String(nextBrand || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+`, "i"), "")
        .trim();
      patch.model = cleanedModel || "";
      changed = true;
    }
    if (nextBody && nextBody !== unit.listing_body && (titleChanging || brokenBody || patch.model != null)) {
      nextBody = buildListingBody(
        { ...unit, model: patch.model != null ? patch.model : unit.model },
        {
          brand: nextBrand,
          title: useManifestTitle ? nextTitle : unit.title,
          condition: unit.condition,
        },
      );
      patch.listing_body = nextBody;
      changed = true;
    }

    if (changed) {
      const specs = parseListingSpecs(unit.listing_specs) || {};
      specs.manifest_unit_retail_cents = retail;
      specs.manifest_name = manName.get(line.manifest_id) || null;
      specs.manifest_priced_at = new Date().toISOString();
      specs.manifest_price_rule = isElec
        ? isUsedCondition(unit.condition) && retail < 10000
          ? "electronics_used_30_off_msrp_under_100"
          : "electronics_10_off_msrp_max_family"
        : isOpenBox
          ? "open_box_10_to_30_off_msrp"
          : "manifest_copy_repair";
      patch.listing_specs = specs;
      patch._meta = {
        isElec,
        isOpenBox,
        retail,
        oldAsk: unit.ask_cents,
        manDesc: line.description,
        listed_on: unit.listed_on || [],
        condition: unit.condition,
        oldTitle: unit.title,
        rule: specs.manifest_price_rule,
      };
      floorPatches.push(patch);
    }

    // Electronics: always push Floor ask to eBay even when Floor is already correct —
    // earlier runs left live offers at the old sale price (e.g. XM5 stuck at $99).
    // Open-box / copy repairs only sync eBay when the Floor ask itself changed.
    const askChanged = changed && patch.ask_cents != null;
    const askForEbay = askChanged ? patch.ask_cents : isElec ? unit.ask_cents : null;
    if (
      askForEbay != null &&
      (isElec || askChanged) &&
      (unit.listed_on || []).includes("ebay") &&
      !ebaySync.some((r) => r.sku === unit.sku)
    ) {
      ebaySync.push({ sku: unit.sku, priceCents: askForEbay });
    }
  }

  const elecN = floorPatches.filter((p) => p._meta.isElec).length;
  const openN = floorPatches.filter((p) => !p._meta.isElec && p._meta.isOpenBox).length;
  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        sheetSkipped,
        floor_patches: floorPatches.length,
        electronics: elecN,
        other_open_box: openN,
        ebay_price_syncs: ebaySync.length,
        sample: floorPatches.slice(0, 12).map((p) => ({
          sku: p.sku,
          ask: `${p._meta.oldAsk}→${p.ask_cents ?? p._meta.oldAsk}`,
          retail: p._meta.retail,
          title: p.title ? `${String(p._meta.oldTitle).slice(0, 40)} → ${String(p.title).slice(0, 40)}` : undefined,
          rule: p._meta.rule,
          man: p._meta.manDesc,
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
  for (const patch of floorPatches) {
    const { sku, _meta, ...fields } = patch;
    const { error } = await sb
      .from("units")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("store_id", storeId)
      .eq("sku", sku);
    if (error) {
      floorFail++;
      console.error("floor_fail", sku, error.message);
    } else floorOk++;
  }
  console.log({ floorOk, floorFail });

  if (SKIP_EBAY) {
    console.log("Skipped eBay sync.");
    return;
  }

  let ebayOk = 0;
  let ebayFail = 0;
  for (const row of ebaySync) {
    const result = await patchEbayListing(storeId, {
      sku: row.sku,
      priceCents: row.priceCents,
      syncFloorAsk: false,
    });
    if (result?.ok) {
      ebayOk++;
      console.log("ebay_ok", row.sku, (row.priceCents / 100).toFixed(2));
    } else {
      ebayFail++;
      console.error("ebay_fail", row.sku, result?.error || result);
    }
    await sleep(PACE_MS);
  }
  console.log({ ebayOk, ebayFail });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("fix-manifest-msrp-pricing.mjs")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
