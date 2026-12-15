/**
 * List recently inventoried units on ikonikdeals2026.
 * Ask + $5 (+ $30 when heavy/furniture). Free shipping only when ask ≥ $30;
 * under $30 is buyer-pays calculated.
 *
 *   node --experimental-strip-types scripts/list-today-inventory-ebay.mjs
 *   node --experimental-strip-types scripts/list-today-inventory-ebay.mjs --days=2
 *   node --experimental-strip-types scripts/list-today-inventory-ebay.mjs 12493 12514
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount } from "../netlify/lib/ebay-accounts.mjs";
import { listSku } from "../netlify/lib/ebay.mjs";
import { ensureFreeShippingPolicy } from "../netlify/lib/ebay-free-ship-bump.mjs";
import { buyerPaysPolicyId } from "../netlify/lib/ebay-shipping-edit.mjs";
import { allowsFreeShipping } from "../netlify/lib/ebay-price.mjs";
import { heavyFurnitureBufferCents } from "../netlify/lib/ebay-heavy-buffer.mjs";
import { resolveBusinessPolicies } from "../netlify/lib/ebay-drafts.mjs";
import { ebayDescription } from "../netlify/lib/ebay-product.mjs";
import { composeChannelDescription, parseListingSpecs } from "../netlify/lib/listing-copy.mjs";
import { ebayItemViewUrl } from "../netlify/lib/ebay-env.mjs";
import { catalogProductByGtin, suggestCategories } from "../netlify/lib/ebay-catalog.mjs";
import { liveSpecificsForUnit } from "../netlify/lib/ebay-live-specifics.mjs";
import { ebayAspectFields } from "../netlify/functions/ebay-specifics.mjs";
import { supabaseSpecificsDeps } from "../netlify/lib/ebay-specifics.mjs";
import { autoFillUnit, supabaseAutoFillDeps } from "../netlify/lib/auto-fill.mjs";

const BUMP_CENTS = 500;
const PACE_MS = 2000;
const SELLING_USERNAME = "ikonikdeals2026";
const MODEL_MAX = 65;

const ARG_SKUS = process.argv.slice(2).filter((s) => /^\d+$/.test(s));
const DAYS_ARG = process.argv.find((a) => /^--days=\d+$/.test(a));
const DAYS = DAYS_ARG ? Math.max(1, Number(DAYS_ARG.split("=")[1])) : 1;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function laOffsetForYmd(ymd) {
  // PST/PDT: derive offset from a noon LA instant
  const noonProbe = new Date(`${ymd}T20:00:00.000Z`);
  const laNoon = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    timeZoneName: "shortOffset",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(noonProbe);
  const tzName = laNoon.find((p) => p.type === "timeZoneName")?.value || "GMT-8";
  let off = tzName.replace("GMT", "").trim();
  if (/^[+-]?\d+$/.test(off)) {
    const n = Number(off);
    off = `${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}:00`;
  }
  return off;
}

function laYmd(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Inclusive LA calendar window ending today. days=1 → today only; days=2 → yesterday+today. */
function receiveWindowUtc(days = 1) {
  const endYmd = laYmd();
  const endOff = laOffsetForYmd(endYmd);
  const end = new Date(`${endYmd}T00:00:00${endOff}`);
  end.setTime(end.getTime() + 86400000);
  // Walk back (days-1) midnights in LA
  let startYmd = endYmd;
  let cursor = new Date(`${endYmd}T12:00:00${endOff}`);
  for (let i = 1; i < days; i++) {
    cursor = new Date(cursor.getTime() - 86400000);
    startYmd = laYmd(cursor);
  }
  const startOff = laOffsetForYmd(startYmd);
  const start = new Date(`${startYmd}T00:00:00${startOff}`);
  return { ymd: endYmd, startYmd, days, start, end, off: endOff };
}

function clip(s, max) {
  const t = String(s || "").trim();
  return t.length > max ? t.slice(0, max) : t;
}

function titleForUnit(unit) {
  if (unit.ebay_title && String(unit.ebay_title).trim()) {
    let t = String(unit.ebay_title).trim();
    if (!/\bSKU\b/i.test(t)) t = `${t} | SKU ${unit.sku}`;
    return t.length > 80 ? `${t.slice(0, 77)}...` : t;
  }
  const name =
    [unit.brand, unit.model].filter((p) => String(p || "").trim()).join(" ").trim() ||
    unit.title ||
    `SKU ${unit.sku}`;
  const bits = [name, unit.condition].filter((p) => p && String(p).trim());
  let title = `${bits.join(" — ")} | SKU ${unit.sku}`;
  if (title.length > 80) title = `${title.slice(0, 77)}...`;
  return title;
}

function descriptionFor(unit) {
  const base = composeChannelDescription({
    listingBody: unit.listing_body,
    brand: unit.brand,
    model: unit.model,
    title: unit.title,
    specs: parseListingSpecs(unit.listing_specs),
    condition: unit.condition,
    testStatus: unit.test_status,
    defectNotes: unit.defect_notes,
    sku: unit.sku,
  });
  const cleaned = String(base)
    .replace(/\nSold as-is\. Local pickup unless arranged\.\s*$/i, "\nSold as-is.")
    .trim();
  return ebayDescription(`${cleaned}\n\nFREE shipping within the contiguous US.`, unit.sku);
}

function packagePayload(unit) {
  return {
    dimensions: {
      length: Number(unit.package_length_in) || 12,
      width: Number(unit.package_width_in) || 10,
      height: Number(unit.package_height_in) || 3,
      unit: "INCH",
    },
    weight: { value: Number(unit.package_weight_lb) || 2, unit: "POUND" },
  };
}

function inferTypeConnectivity(unit, categoryId) {
  const blob = `${unit.title || ""} ${unit.model || ""} ${unit.brand || ""}`.toLowerCase();
  const out = {};
  if (/headphone|earbud|ear.?bud|earphone|headset/.test(blob) || categoryId === "112529") {
    out.Type = /earbud|ear.?bud|in.?ear/.test(blob) ? "Earbuds" : "Headphones";
    out.Connectivity = /wired|3\.5mm|aux/.test(blob) && !/wireless|bluetooth/.test(blob) ? "Wired" : "Wireless";
  } else if (/speaker|boom|pill|stockwell|marshall/.test(blob) || categoryId === "111694") {
    out.Type = "Portable Speaker";
    out.Connectivity = "Bluetooth";
  } else if (/wifi|wi-fi|router|mesh|orbi|modem|nighthawk/.test(blob)) {
    out.Type = /modem/.test(blob) ? "Cable Modem" : /mesh/.test(blob) ? "Mesh System" : "Router";
  } else if (/charger|charging|power bank|cable/.test(blob)) {
    out.Type = /power bank/.test(blob) ? "Power Bank" : /cable/.test(blob) ? "Cable" : "Charger";
  } else if (/dash.?cam|camera/.test(blob)) {
    out.Type = "Dash Camera";
  } else if (/printer/.test(blob)) {
    out.Type = "Photo Printer";
  } else if (/karaoke/.test(blob)) {
    out.Type = "Karaoke System";
  } else if (/tv\s*mount|wall\s*mount|pull\s*down\s*tv/.test(blob)) {
    out.Type = "TV Mount";
  } else if (/motion\s*(sensor|light)|security\s*light|flood\s*light|twin\s*head/.test(blob)) {
    out.Type = "Security Light";
  } else if (/organizer|drawer/.test(blob)) {
    out.Type = "Organizer";
  } else if (/vest/.test(blob)) {
    out.Type = "Weighted Vest";
  } else if (/lunch|cooler/.test(blob)) {
    out.Type = "Lunch Bag";
  } else if (/sachet|gummy|vitamin|supplement|gr[uü]ns|protein powder|orgain/.test(blob)) {
    out.Type = /protein/.test(blob) ? "Protein Powder" : "Dietary Supplement";
  } else if (/heating pad|heat pad/.test(blob)) {
    out.Type = "Heating Pad";
  } else if (/frame|frames/.test(blob)) {
    out.Type = "Picture Frame";
  } else if (/range bag|gun bag|tactical bag/.test(blob)) {
    out.Type = "Range Bag";
  } else if (/metalfigs|action figure|collectible figure/.test(blob)) {
    out.Type = "Action Figure";
  }
  return out;
}

function colorFrom(unit) {
  const blob = `${unit.title || ""} ${unit.model || ""}`;
  const m = blob.match(/\b(black|white|pink|cream|brown|grey|gray|silver|blue|red|green|smoke)\b/i);
  return m ? m[1].replace(/^./, (c) => c.toUpperCase()) : null;
}

async function prepareCategory(sb, storeId, sku, unit) {
  const { data: row } = await sb
    .from("unit_channel_categories")
    .select("category_id,attributes,review_reason,enabled")
    .eq("store_id", storeId)
    .eq("sku", sku)
    .eq("channel", "ebay")
    .maybeSingle();
  if (!row?.category_id) return { ok: false, reason: "no_ebay_category" };

  const inferred = inferTypeConnectivity(unit, row.category_id);
  const color = colorFrom(unit);
  const attrs = { ...(row.attributes || {}) };
  for (const [k, v] of Object.entries(inferred)) {
    if (!attrs[k]) attrs[k] = v;
  }
  if (color && !attrs.Color) attrs.Color = color;
  // Furniture categories often require product size aspects — use package dims when missing.
  const L = Number(unit.package_length_in) || 0;
  const W = Number(unit.package_width_in) || 0;
  const H = Number(unit.package_height_in) || 0;
  if (L > 0 && !attrs["Item Length"] && !attrs.Length) attrs["Item Length"] = String(Math.round(L));
  if (W > 0 && !attrs["Item Width"] && !attrs.Width) attrs["Item Width"] = String(Math.round(W));
  if (H > 0 && !attrs["Item Height"] && !attrs.Height) attrs["Item Height"] = String(Math.round(H));
  if (attrs.Model) attrs.Model = clip(attrs.Model, MODEL_MAX);
  if (attrs.MPN) attrs.MPN = clip(attrs.MPN, MODEL_MAX);
  if (!attrs.Model && unit.model) attrs.Model = clip(unit.model, MODEL_MAX);
  if (!attrs.MPN && (attrs.Model || unit.model)) attrs.MPN = clip(attrs.Model || unit.model, MODEL_MAX);
  if (!attrs.Brand && unit.brand) attrs.Brand = String(unit.brand).trim();

  const { error } = await sb
    .from("unit_channel_categories")
    .update({
      attributes: attrs,
      review_reason: null,
      enabled: true,
      updated_at: new Date().toISOString(),
    })
    .eq("store_id", storeId)
    .eq("sku", sku)
    .eq("channel", "ebay");
  if (error) throw new Error(error.message);

  const { data: gaps, error: gapErr } = await sb.rpc("floor_category_gaps", {
    p_store: storeId,
    p_sku: sku,
    p_channel: "ebay",
  });
  if (gapErr) throw new Error(gapErr.message);
  return { ok: (gaps || []).length === 0, gaps: gaps || [], categoryId: row.category_id, attrs };
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;
  const { ymd, startYmd, days, start, end } = receiveWindowUtc(DAYS);
  console.log(
    ARG_SKUS.length
      ? `explicit SKUs ${ARG_SKUS.length}`
      : `LA ${startYmd} .. ${ymd} (${days} day${days === 1 ? "" : "s"})  window ${start.toISOString()} .. ${end.toISOString()}`,
  );

  const account = await loadEbayAccount(storeId, { username: SELLING_USERNAME });
  if (String(account.role) !== "selling") throw new Error("expected selling account");
  const freePol = await ensureFreeShippingPolicy(account);
  let paymentId = account.payment_policy_id || freePol.paymentPolicyId;
  let returnId = account.return_policy_id || freePol.returnPolicyId;
  const freeId = freePol.fulfillmentPolicyId;
  const buyerId = await buyerPaysPolicyId(account);
  try {
    const resolved = await resolveBusinessPolicies(storeId);
    paymentId = resolved.payment || paymentId;
    returnId = resolved.returnP || returnId;
  } catch {
    /* keep ensured */
  }
  if (!freeId || !paymentId || !returnId) throw new Error("missing business policies");
  console.log(`free_ship_policy ${freePol.name} ${freeId}`);

  let unitsQuery = sb.from("units").select("*").eq("store_id", storeId).order("sku");
  if (ARG_SKUS.length) {
    // Explicit SKUs: ignore the receive-day window.
    unitsQuery = unitsQuery.in("sku", ARG_SKUS);
  } else {
    unitsQuery = unitsQuery.gte("received_at", start.toISOString()).lt("received_at", end.toISOString());
  }
  const { data: units, error: unitErr } = await unitsQuery;
  if (unitErr) throw unitErr;

  const skus = (units || []).map((u) => u.sku);
  const { data: photos } = await sb.from("photos").select("sku").eq("store_id", storeId).in("sku", skus);
  const photoCount = {};
  for (const p of photos || []) photoCount[p.sku] = (photoCount[p.sku] || 0) + 1;
  const { data: listings } = await sb
    .from("listings")
    .select("sku,status,listing_id")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .in("sku", skus);
  const listed = new Map((listings || []).map((l) => [l.sku, l]));

  const candidates = [];
  const skipped = [];
  for (const unit of units || []) {
    const reasons = [];
    if (unit.ebay_never_list) reasons.push("never_list");
    if (!unit.ask_cents || unit.ask_cents <= 0) reasons.push("no_price");
    if (!unit.brand || !String(unit.brand).trim()) reasons.push("no_brand");
    if (!(photoCount[unit.sku] > 0)) reasons.push("no_photos");
    if (listed.get(unit.sku)?.status === "listed") reasons.push("already_listed");
    if (/broken|not use|dnl|defective|do not list|\bdns\b/i.test(`${unit.title} ${unit.defect_notes || ""} ${unit.model || ""}`)) {
      reasons.push("broken_or_dnl");
    }
    if (reasons.length) skipped.push({ sku: unit.sku, reasons, qty: unit.qty_on_hand });
    else candidates.push(unit);
  }
  console.log(`candidates ${candidates.length} skipped ${skipped.length}`);

  const specificsDeps = supabaseSpecificsDeps(sb, {
    catalog: catalogProductByGtin,
    aspectFields: (id) => ebayAspectFields(storeId, id),
    loadLive: (sid, sku) => liveSpecificsForUnit(sid, sku),
  });
  const af = supabaseAutoFillDeps(sb, {
    suggestCategories,
    specificsDeps,
    ebayAspectFields: (id) => ebayAspectFields(storeId, id),
  });

  const results = [];
  for (const unit of candidates) {
    const sku = unit.sku;
    const qty = Math.max(1, Math.trunc(Number(unit.qty_on_hand) || 1));
    const heavyCents = heavyFurnitureBufferCents(unit);
    const priceCents = Math.round(Number(unit.ask_cents) || 0) + BUMP_CENTS + heavyCents;

    try {
      await autoFillUnit(af, storeId, sku, { write: true });
      const prep = await prepareCategory(sb, storeId, sku, unit);
      if (!prep.ok) {
        results.push({ sku, ok: false, qty, error: `category_not_ready:${JSON.stringify(prep.gaps).slice(0, 300)}` });
        console.error(`FAIL ${sku} qty=${qty}: category_not_ready`, prep.gaps);
        continue;
      }

      const draft = {
        title: titleForUnit(unit),
        description: descriptionFor(unit),
        priceCents,
        quantity: qty,
        policies: { payment: paymentId, returnP: returnId, fulfillment: allowsFreeShipping(priceCents) ? freeId : buyerId },
        package: packagePayload(unit),
        bestOfferEnabled: true, // pragma: allowlist secret
      };
      const listedRes = await listSku(storeId, sku, draft);
      results.push({
        sku,
        ok: true,
        qty,
        floor_cents: unit.ask_cents,
        heavy_buffer_cents: heavyCents,
        price_cents: priceCents,
        listingId: listedRes.listingId,
        url: listedRes.viewUrl || ebayItemViewUrl(listedRes.listingId),
        title: draft.title,
      });
      console.log(
        `OK ${sku} qty=${qty} $${(priceCents / 100).toFixed(2)}${heavyCents ? ` (+$${heavyCents / 100} heavy)` : ""} ${allowsFreeShipping(priceCents) ? "free" : "buyer-pays"} ship → ${listedRes.listingId}`,
      );
    } catch (err) {
      const message = String(err?.message || err);
      results.push({ sku, ok: false, qty, error: message.slice(0, 400) });
      console.error(`FAIL ${sku} qty=${qty}: ${message.slice(0, 300)}`);
    }
    await sleep(PACE_MS);
  }

  const ok = results.filter((r) => r.ok);
  const pieces = ok.reduce((n, r) => n + (r.qty || 0), 0);
  console.log(
    JSON.stringify(
      {
        day: ymd,
        from: ARG_SKUS.length ? "skus" : startYmd,
        days: ARG_SKUS.length ? null : days,
        ok: ok.length,
        pieces,
        failed: results.length - ok.length,
        skipped,
        results,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
