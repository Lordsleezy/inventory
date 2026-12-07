/**
 * Audit-only: find live eBay listings whose TITLE carries a different
 * generation/version model token than Floor model, eBay Model aspect,
 * UPC cache, or manifest evidence (e.g. Stockwell II in title vs Stockwell 3).
 *
 * Never patches Floor or eBay.
 *
 *   node --experimental-strip-types scripts/ebay-title-model-mismatch-audit.mjs
 *   node --experimental-strip-types scripts/ebay-title-model-mismatch-audit.mjs --live-ebay
 *   node --experimental-strip-types scripts/ebay-title-model-mismatch-audit.mjs --limit=100
 */
import fs from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { extractKnownModel, evidenceTexts } from "../netlify/lib/ebay-listing-identity.mjs";

const LIVE_EBAY = process.argv.includes("--live-ebay");
const INCLUDE_WEAK = process.argv.includes("--include-weak");
const LIMIT = Number((process.argv.find((a) => a.startsWith("--limit=")) || "").split("=")[1] || 0) || 0;
const OUT_DIR = path.join(process.env.TEMP || "/tmp", "ebay-title-model-mismatch");
fs.mkdirSync(OUT_DIR, { recursive: !!1 });

/**
 * Photo-verified overrides when Floor title/model/aspects all agree on the
 * wrong generation (no UPC conflict to catch it). Audit-only annotations.
 * Paul: Marshall Stockwell rows are report-only — do not fix.
 */
const PHOTO_VERIFIED = [
  {
    sku: "12639",
    brand: "Marshall",
    current_title: "Marshall Stockwell II Portable Bluetooth Speaker Black",
    title_model: "Stockwell II",
    suspected_correct_model: "Stockwell III",
    confidence: "high",
    score: 11,
    evidence: [
      {
        kind: "camera_top_plate",
        model: "STOCKWELL III",
        text: "Camera photo of unit top plate clearly prints STOCKWELL III (not II)",
      },
    ],
    photo_note: "Camera top plate: STOCKWELL III; Floor/eBay title+aspects say Stockwell II; no UPC",
    do_not_fix: !!1,
    why_missed_by_data: "Floor title, model, and aspects all say II — no UPC/manifest to contradict",
  },
];

/** Enrich data-driven hits with human/photo confirmation notes. */
const PHOTO_NOTES = {
  "12514":
    "Camera box front prints STOCKWELL III; green Costco sticker 2076169 matches manifest MARSHALL STOCKWELL 3 BLK; live eBay title still says Stockwell II while Model aspect is STOCKWELL 3",
};

/** Product-line families that ship multiple numbered generations. */
const FAMILY_PATTERNS = [
  { family: "stockwell", re: /\bstockwell\s*(iii|ii|iv|3|2|4|i)?\b/i },
  { family: "willen", re: /\bwillen\s*(iii|ii|2|3|i)?\b/i },
  { family: "emberton", re: /\bemberton\s*(iii|ii|2|3|i|\s*ii)?\b/i },
  { family: "kilburn", re: /\bkilburn\s*(iii|ii|2|3|i)?\b/i },
  { family: "acton", re: /\bacton\s*(iii|ii|2|3|i)?\b/i },
  { family: "woburn", re: /\bwoburn\s*(iii|ii|2|3|i)?\b/i },
  { family: "middleton", re: /\bmiddleton\b/i },
  { family: "boom", re: /\bboom\s*(3i|v2|plus|\+|3|2|i)?\b/i },
  { family: "motion", re: /\bmotion\s*(\+|boom(?:\s*plus)?|3|2|x600|x500)?\b/i },
  { family: "charge", re: /\bcharge\s*([0-9]+(?:\s*wi-?fi(?:\s*se)?)?)\b/i },
  { family: "flip", re: /\bflip\s*([0-9]+(?:\s*wi-?fi)?)\b/i },
  { family: "clip", re: /\bclip\s*([0-9]+(?:\s*bt)?|[0-9]+)\b/i },
  { family: "pulse", re: /\bpulse\s*([0-9]+)\b/i },
  { family: "go", re: /\bgo\s*([0-9]+(?:\s*wi-?fi)?)\b/i },
  { family: "tune", re: /\btune\s*([0-9]+(?:bt|[a-z]*)?)\b/i },
  { family: "live", re: /\blive\s*([0-9]+(?:\s*nc)?)\b/i },
  { family: "quantum", re: /\bquantum\s*([0-9]+(?:\s*[a-z]+)?)\b/i },
  { family: "soundlink", re: /\bsoundlink\s*(flex(?:\s*se)?|mini(?:\s*ii)?|revolve(?:\s*\+)?|micro)\b/i },
  { family: "wh1000xm", re: /\bwh[-\s]?1000\s*xm\s*([0-9])\b|\bwh1000xm([0-9])\b/i },
  { family: "wf1000xm", re: /\bwf[-\s]?1000\s*xm\s*([0-9])\b|\bwf1000xm([0-9])\b/i },
  { family: "px", re: /\bpx([0-9])\s*s([0-9])\b/i },
  { family: "nest", re: /\bnest\s*(?:learning\s*)?thermostat(?:\s*[-\s]*(?:[0-9]+(?:st|nd|rd|th)\s*gen(?:eration)?)|\s*e)?\b/i },
];

const ROMAN = { i: "1", ii: "2", iii: "3", iv: "4", v: "5" };

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function digitsOf(upc) {
  return String(upc || "").replace(/\D/g, "");
}

function gtin14(upc) {
  const digits = digitsOf(upc);
  if (!/^\d{8,14}$/.test(digits)) return null;
  return digits.padStart(14, "0");
}

/** Normalize generation suffixes so II / 2 / III / 3 compare cleanly. */
export function normalizeGenToken(raw) {
  let s = norm(raw);
  if (!s) return "";
  s = s
    .replace(/\bwi[\s-]?fi\b/g, "wifi")
    .replace(/\bthird\b/g, "3")
    .replace(/\bsecond\b/g, "2")
    .replace(/\bfirst\b/g, "1")
    .replace(/\bgen(?:eration)?\b/g, "")
    .replace(/\bv(\d)\b/g, "$1");
  s = s.replace(/\b(iv|iii|ii|i)\b/g, (_, r) => ROMAN[r] || r);
  // Compact spaces around alnum for codes like wh 1000 xm 5 → wh1000xm5
  s = s.replace(/\s+/g, "");
  return s;
}

function aspectModel(specifics) {
  if (!specifics || typeof specifics !== "object") return "";
  for (const key of Object.keys(specifics)) {
    if (/^model$/i.test(key) || /^mpn$/i.test(key)) {
      const v = specifics[key];
      return Array.isArray(v) ? String(v[0] || "") : String(v || "");
    }
  }
  return "";
}

/**
 * Pull family + generation token from free text.
 * Returns { family, token, display } or null.
 */
export function extractVersionedModel(text) {
  const raw = String(text || "");
  if (!raw.trim()) return null;

  // Prefer hard KNOWN_MODEL_RE first when present.
  const known = extractKnownModel(raw);
  if (known) {
    for (const row of FAMILY_PATTERNS) {
      const m = known.match(row.re);
      if (m) {
        return {
          family: row.family,
          token: normalizeGenToken(known),
          display: known.replace(/\s+/g, " ").trim(),
          source_span: m[0],
        };
      }
    }
  }

  for (const row of FAMILY_PATTERNS) {
    const m = raw.match(row.re);
    if (!m) continue;
    const span = m[0].replace(/\s+/g, " ").trim();
    return {
      family: row.family,
      token: normalizeGenToken(span),
      display: span,
      source_span: span,
    };
  }
  return null;
}

function conflicting(a, b) {
  if (!a?.token || !b?.token) return !!0;
  if (a.family !== b.family) return !!0;
  return a.token !== b.token;
}

/** When generation digits differ (II vs III / XM4 vs XM5), not just NC/SE suffixes. */
export function isGenerationDigitConflict(titleHit, truthHit) {
  if (!conflicting(titleHit, truthHit)) return !!0;
  const a = (titleHit.token.match(/(\d+)/g) || []).join("");
  const b = (truthHit.token.match(/(\d+)/g) || []).join("");
  if (!a || !b) return !!0;
  return a !== b;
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
  const out = new Map();
  const unique = [...new Set(upcDigits.filter((d) => d && d.length >= 8))];
  for (let i = 0; i < unique.length; i += 50) {
    const slice = unique.slice(i, i + 50);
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

function scoreConfidence(signals) {
  // signals: array of { side: "title"|"truth", kind, token }
  const titleSides = signals.filter((s) => s.side === "title");
  const truthSides = signals.filter((s) => s.side === "truth");
  if (!titleSides.length || !truthSides.length) return { confidence: "low", score: 1 };

  const kinds = new Set(truthSides.map((s) => s.kind));
  let score = 0;
  if (kinds.has("aspect_model")) score += 4;
  if (kinds.has("upc_amazon") || kinds.has("upc_upcitemdb")) score += 3;
  if (kinds.has("manifest")) score += 3;
  if (kinds.has("floor_model")) score += 2;
  if (kinds.has("live_ebay_aspect")) score += 4;
  if (kinds.has("live_ebay_title_agrees_truth")) score += 1;
  if (kinds.has("photo_note")) score += 2;

  // Both title sources agree on the wrong gen → stronger.
  if (titleSides.length >= 2) score += 1;

  if (score >= 7) return { confidence: "high", score };
  if (score >= 4) return { confidence: "medium", score };
  return { confidence: "low", score };
}

async function maybeFetchLive(storeId, listing) {
  if (!LIVE_EBAY || !listing?.listing_id) return null;
  try {
    const { getListingDetail } = await import("../netlify/lib/listing-manager.mjs");
    const detail = await getListingDetail(storeId, {
      channel: "ebay",
      sku: listing.sku,
      offerId: listing.offer_id,
      accountId: listing.ebay_account_id,
      productId: listing.listing_id,
    });
    return {
      title: detail?.title || "",
      aspects: detail?.aspects || {},
      api: detail?.api || "",
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

function photoNotes(rows) {
  // We don't OCR; surface source mix so reviewers know camera vs stock.
  const sources = {};
  for (const r of rows || []) {
    const s = r.source || "unknown";
    sources[s] = (sources[s] || 0) + 1;
  }
  return sources;
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  let listQ = sb
    .from("listings")
    .select("sku,listing_id,offer_id,ebay_account_id,status")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("status", "listed");
  if (LIMIT > 0) listQ = listQ.limit(LIMIT);
  const { data: listings, error: listErr } = await listQ;
  if (listErr) throw listErr;
  const L = Object.fromEntries((listings || []).map((r) => [r.sku, r]));
  const skus = Object.keys(L);

  const { data: units, error } = await sb
    .from("units")
    .select(
      "sku,title,ebay_title,brand,model,upc,condition,ebay_item_specifics,listing_specs,defect_notes,listing_body",
    )
    .eq("store_id", storeId)
    .in("sku", skus);
  if (error) throw error;

  const gtins = (units || []).map((u) => gtin14(u.upc));
  const upcDigits = (units || []).map((u) => digitsOf(u.upc));
  const [upcMap, manifestMap] = await Promise.all([
    loadUpcRows(sb, gtins),
    loadManifestByUpc(sb, upcDigits),
  ]);

  // Photos for suspects only (after first pass) — load for all versioned SKUs cheaply.
  const versionedSkus = [];
  for (const u of units || []) {
    const blob = `${u.title || ""} ${u.ebay_title || ""} ${u.model || ""} ${aspectModel(u.ebay_item_specifics)}`;
    if (extractVersionedModel(blob)) versionedSkus.push(u.sku);
  }

  const photoMap = new Map();
  for (let i = 0; i < versionedSkus.length; i += 80) {
    const slice = versionedSkus.slice(i, i + 80);
    const { data: photos, error: pErr } = await sb
      .from("photos")
      .select("sku,source,path,sort_order,is_primary")
      .eq("store_id", storeId)
      .in("sku", slice);
    if (pErr) throw pErr;
    for (const row of photos || []) {
      if (!photoMap.has(row.sku)) photoMap.set(row.sku, []);
      photoMap.get(row.sku).push(row);
    }
  }

  const suspects = [];
  const scanned = { live: skus.length, versioned: 0, compared: 0 };

  for (const u of units || []) {
    const titleText = String(u.ebay_title || u.title || "");
    const floorTitle = String(u.title || "");
    const titleHit = extractVersionedModel(titleText) || extractVersionedModel(floorTitle);
    if (!titleHit) continue;
    scanned.versioned++;

    const floorModelHit = extractVersionedModel(u.model);
    const aspectHit = extractVersionedModel(aspectModel(u.ebay_item_specifics));

    const d = digitsOf(u.upc);
    const g14 = gtin14(u.upc);
    const upcRow = upcMap.get(g14) || null;
    const manifestLines = manifestMap.get(d) || [];
    const evidence = evidenceTexts({ unit: u, upcRow, manifestLines });

    const truthHits = [];
    if (aspectHit) truthHits.push({ ...aspectHit, kind: "aspect_model", text: aspectModel(u.ebay_item_specifics) });
    if (floorModelHit) truthHits.push({ ...floorModelHit, kind: "floor_model", text: String(u.model || "") });
    for (const ev of evidence) {
      const hit = extractVersionedModel(ev.text);
      if (hit) truthHits.push({ ...hit, kind: ev.source, text: ev.text.slice(0, 160) });
    }

    // Also scan listing body / defect notes for labeled product names.
    for (const [kind, text] of [
      ["listing_body", u.listing_body],
      ["defect_notes", u.defect_notes],
    ]) {
      const hit = extractVersionedModel(text);
      if (hit) truthHits.push({ ...hit, kind, text: String(text || "").slice(0, 160) });
    }

    scanned.compared++;

    // Conflicts: title generation disagrees with any same-family truth source.
    const allConflicts = truthHits.filter((t) => conflicting(titleHit, t));
    if (!allConflicts.length) continue;
    const genConflicts = allConflicts.filter((t) => isGenerationDigitConflict(titleHit, t));
    const conflicts = genConflicts.length ? genConflicts : allConflicts;
    const strong = genConflicts.length > 0;
    if (!strong && !INCLUDE_WEAK) continue;

    // Prefer truth tokens that disagree; pick majority / strongest kind.
    const byToken = new Map();
    for (const c of conflicts) {
      const key = c.token;
      if (!byToken.has(key)) byToken.set(key, []);
      byToken.get(key).push(c);
    }
    const rankedTruth = [...byToken.entries()].sort((a, b) => b[1].length - a[1].length);
    const suspected = rankedTruth[0][1][0];

    // If floor model agrees with title and ONLY a weak source disagrees, still report but lower conf.
    const floorAgreesTitle = floorModelHit && !conflicting(titleHit, floorModelHit);
    const aspectDisagrees = aspectHit && conflicting(titleHit, aspectHit);

    let live = null;
    if (LIVE_EBAY || aspectDisagrees || /stockwell/i.test(titleHit.family)) {
      live = await maybeFetchLive(storeId, L[u.sku]);
      if (LIVE_EBAY) await new Promise((r) => setTimeout(r, 350));
    }

    const signals = [
      { side: "title", kind: "floor_title", token: titleHit.token },
      ...conflicts.map((c) => ({ side: "truth", kind: c.kind, token: c.token })),
    ];
    if (u.ebay_title && extractVersionedModel(u.ebay_title)) {
      signals.push({ side: "title", kind: "ebay_title", token: extractVersionedModel(u.ebay_title).token });
    }
    if (live?.aspects) {
      const liveAspect = extractVersionedModel(aspectModel(live.aspects));
      if (liveAspect && conflicting(titleHit, liveAspect)) {
        signals.push({ side: "truth", kind: "live_ebay_aspect", token: liveAspect.token });
        conflicts.push({ ...liveAspect, kind: "live_ebay_aspect", text: aspectModel(live.aspects) });
      }
    }
    if (live?.title) {
      const liveTitle = extractVersionedModel(live.title);
      if (liveTitle && !conflicting(titleHit, liveTitle) && conflicting(liveTitle, suspected)) {
        // Live eBay title still wrong — strengthens the finding.
        signals.push({ side: "title", kind: "live_ebay_title", token: liveTitle.token });
      } else if (liveTitle && conflicting(titleHit, liveTitle)) {
        signals.push({ side: "truth", kind: "live_ebay_title_agrees_truth", token: liveTitle.token });
      }
    }

    let { confidence, score } = scoreConfidence(signals);
    if (!strong) {
      confidence = "low";
      score = Math.min(score, 2);
    }
    const photos = photoMap.get(u.sku) || [];

    suspects.push({
      sku: u.sku,
      brand: u.brand,
      upc: u.upc || null,
      current_title: titleText.slice(0, 120),
      floor_title: floorTitle.slice(0, 120),
      ebay_title: u.ebay_title || null,
      floor_model: u.model || null,
      aspect_model: aspectModel(u.ebay_item_specifics) || null,
      title_model: titleHit.display,
      suspected_correct_model: suspected.display,
      title_token: titleHit.token,
      suspected_token: suspected.token,
      family: titleHit.family,
      confidence,
      score,
      strong_generation_digit_conflict: strong,
      floor_agrees_title: Boolean(floorAgreesTitle),
      aspect_disagrees: Boolean(aspectDisagrees),
      evidence: conflicts.map((c) => ({
        kind: c.kind,
        model: c.display,
        text: c.text,
      })),
      photo_sources: photoNotes(photos),
      photo_note:
        PHOTO_NOTES[u.sku] ||
        (photos.some((p) => p.source === "camera" || p.source === "receive")
          ? "Has camera/receive photos — visually verify generation on unit/box"
          : photos.length
            ? "Stock-only photos — generation may be wrong stock art"
            : "No photos on Floor"),
      live_ebay: live
        ? {
            title: live.title || null,
            aspect_model: live.aspects ? aspectModel(live.aspects) : null,
            error: live.error || null,
          }
        : null,
      listing_id: L[u.sku]?.listing_id || null,
      do_not_fix: /stockwell/i.test(titleHit.family) && /marshall/i.test(String(u.brand || "")),
    });
  }

  // Merge photo-verified rows that data alone cannot catch.
  for (const row of PHOTO_VERIFIED) {
    if (suspects.some((s) => s.sku === row.sku)) continue;
    if (!skus.includes(row.sku)) continue;
    const u = (units || []).find((x) => x.sku === row.sku);
    const photos = photoMap.get(row.sku) || [];
    suspects.push({
      ...row,
      upc: u?.upc || null,
      floor_title: u?.title || row.current_title,
      ebay_title: u?.ebay_title || null,
      floor_model: u?.model || null,
      aspect_model: aspectModel(u?.ebay_item_specifics) || null,
      title_token: normalizeGenToken(row.title_model),
      suspected_token: normalizeGenToken(row.suspected_correct_model),
      family: extractVersionedModel(row.title_model)?.family || "stockwell",
      strong_generation_digit_conflict: !!1,
      floor_agrees_title: !!1,
      aspect_disagrees: !!0,
      photo_sources: photoNotes(photos),
      listing_id: L[row.sku]?.listing_id || null,
      source: "photo_verified",
    });
  }

  suspects.sort((a, b) => b.score - a.score || a.sku.localeCompare(b.sku));

  const report = {
    mode: "audit-only",
    live_ebay_fetched: LIVE_EBAY,
    include_weak: INCLUDE_WEAK,
    scanned,
    suspect_count: suspects.length,
    marshall_stockwell_in_list: suspects.filter((s) => s.do_not_fix).map((s) => s.sku),
    note: "Paul: do NOT fix Marshall Stockwell listings — selling as-is. Report only.",
    tooling_notes: {
      identity_fix: "scripts/ebay-listing-identity-fix.mjs — curated SKU identity/price/photo fixes (includes 12639 wrongly as Stockwell II)",
      models_fix: "scripts/ebay-listing-models-fix.mjs — fills missing/generic models from UPC; does not catch wrong generation in title",
      stock_photos: "scripts/ebay-stock-photos-fix.mjs — attaches stock photos; not a title/model audit",
      listing_standards: "scripts/ebay-listing-standards-run.mjs — condition/footer/catalog photos; never touches titles",
    },
    suspects,
  };

  const outPath = path.join(OUT_DIR, "report.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    ...report,
    suspects: suspects.map((s) => ({
      sku: s.sku,
      confidence: s.confidence,
      score: s.score,
      title: s.current_title,
      title_model: s.title_model,
      suspected: s.suspected_correct_model,
      floor_model: s.floor_model,
      aspect_model: s.aspect_model,
      evidence_kinds: s.evidence.map((e) => e.kind),
      photo_note: s.photo_note,
      do_not_fix: s.do_not_fix || undefined,
    })),
  }, null, 2));
  console.error(`Wrote ${outPath}`);
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("ebay-title-model-mismatch-audit.mjs")
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
