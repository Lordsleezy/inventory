/**
 * Printable manual-review sheet for every live eBay listing.
 * Read-only. Does not change Floor or eBay.
 *
 *   node --experimental-strip-types scripts/ebay-manual-price-sheet.mjs
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { serviceClient } from "../netlify/lib/server.mjs";
import { userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { getMyEbaySellingActive } from "../netlify/lib/ebay-trading.mjs";
import { receiveBrowsePrices } from "../netlify/lib/ebay-catalog.mjs";

const OUT_DIR = "/opt/cursor/artifacts";
const OUT_HTML = `${OUT_DIR}/ebay-price-manual-review.html`;
const OUT_JSON = `${OUT_DIR}/ebay-price-manual-review.json`;
const COMP_CONCURRENCY = 4;

function money(c) {
  if (c == null || !Number.isFinite(Number(c))) return "—";
  return `$${(Number(c) / 100).toFixed(2)}`;
}

function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n) && n > 0).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

function gradeFromCondition(condition) {
  const s = String(condition || "");
  if (/^open\s*box/i.test(s)) return "open_box";
  if (/^new(\b|$)/i.test(s)) return "new";
  if (/used|good|fair|excellent|pre-?owned|renewed/i.test(s)) return "used";
  if (/defective/i.test(s)) return "defective";
  return "new";
}

function conditionBucket(label) {
  const s = String(label || "").toLowerCase();
  if (/open\s*box/.test(s)) return "open_box";
  if (/\bnew\b/.test(s)) return "new";
  if (/used|pre-?owned|good|fair|excellent|refurb|renewed/.test(s)) return "used";
  return "other";
}

function matchesGrade(label, grade) {
  const b = conditionBucket(label);
  if (grade === "used") return b === "used";
  if (grade === "open_box") return b === "open_box";
  if (grade === "new") return b === "new";
  return !!0; // pragma: allowlist secret
}

function positiveCents(n) {
  const c = Math.round(Number(n) || 0);
  return c > 0 ? c : null;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function loadManifestRetailByUpc(sb) {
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
      const retail = positiveCents(row.unit_retail_cents);
      if (!upc || !retail) continue;
      const prev = byUpc.get(upc) || 0;
      if (retail > prev) byUpc.set(upc, retail);
    }
    if (!data || data.length < 1000) break;
    from += 1000;
  }
  return byUpc;
}

function resolveRetailerCents(unit, byUpc) {
  const specs = unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  if (positiveCents(specs.manifest_unit_retail_cents)) {
    return { cents: positiveCents(specs.manifest_unit_retail_cents), source: "manifest" };
  }
  const upc = String(unit.upc || specs.upc || specs.gtin || "").replace(/\D/g, "");
  if (upc) {
    const keys = [upc, upc.replace(/^0+/, "") || "0", upc.padStart(12, "0"), upc.padStart(13, "0"), upc.padStart(14, "0")];
    for (const key of keys) {
      if (byUpc.get(key)) return { cents: byUpc.get(key), source: "manifest_upc" };
    }
  }
  if (positiveCents(unit.msrp_cents)) return { cents: positiveCents(unit.msrp_cents), source: "msrp" };
  if (positiveCents(specs.msrp_cents)) return { cents: positiveCents(specs.msrp_cents), source: "specs_msrp" };
  if (positiveCents(specs.retail_cents)) return { cents: positiveCents(specs.retail_cents), source: "specs_retail" };
  return { cents: null, source: null };
}

function priceFromActive(row) {
  const raw = row?.currentPrice ?? row?.buyItNowPrice ?? row?.startPrice ?? row?.price;
  if (raw == null || raw === "") return null;
  if (typeof raw === "object" && raw.value != null) {
    const n = Math.round(Number(raw.value) * 100);
    return n > 0 ? n : null;
  }
  const n = Number(String(raw).replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  // Trading ActiveList returns dollar strings like "157.99".
  return Math.round(n * 100);
}

async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    for (;;) {
      const idx = i++;
      if (idx >= items.length) return;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return out;
}

function renderHtml(report) {
  const generated = new Date(report.generated_at).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const rows = report.rows
    .map((r, idx) => {
      const callClass =
        r.call === "too_high" ? "too-high" : r.call === "keep" ? "keep" : "unsure";
      return `<tr class="${callClass}">
  <td class="n">${idx + 1}</td>
  <td class="sku">${esc(r.sku)}</td>
  <td class="title">${esc(r.title)}</td>
  <td>${esc(r.condition || r.grade || "")}</td>
  <td class="num">${esc(money(r.retail_cents))}</td>
  <td class="src">${esc(r.retail_source || "")}</td>
  <td class="num">${esc(money(r.floor_ask_cents))}</td>
  <td class="num">${esc(money(r.live_ebay_cents))}</td>
  <td class="num">${esc(money(r.median_cents))}${r.median_n ? ` <span class="ncomp">n=${r.median_n}</span>` : ""}</td>
  <td class="band">${r.band_lo_cents != null ? `${esc(money(r.band_lo_cents))}–${esc(money(r.band_hi_cents))}` : "—"}</td>
  <td class="call">${esc(r.call)}</td>
  <td class="suggest">${esc(money(r.suggested_cents))}</td>
  <td class="mark">☐</td>
  <td class="note"></td>
</tr>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>eBay price manual review — ${esc(String(report.rows.length))} listings</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 11px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    color: #111;
    background: #fff;
  }
  header {
    padding: 16px 20px 8px;
    border-bottom: 2px solid #111;
  }
  h1 { margin: 0 0 4px; font-size: 18px; }
  .meta { color: #333; margin: 0; }
  .legend { margin: 8px 0 0; padding: 0; list-style: none; display: flex; gap: 16px; flex-wrap: wrap; }
  .legend li::before { content: ""; display: inline-block; width: 10px; height: 10px; margin-right: 6px; vertical-align: -1px; border: 1px solid #999; }
  .legend .keep::before { background: #d9f7e4; }
  .legend .too-high::before { background: #ffe0e0; }
  .legend .unsure::before { background: #f3f3f3; }
  .wrap { padding: 8px 12px 24px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td {
    border: 1px solid #bbb;
    padding: 3px 5px;
    vertical-align: top;
    word-wrap: break-word;
  }
  th {
    background: #111;
    color: #fff;
    font-weight: 600;
    position: sticky;
    top: 0;
    z-index: 1;
  }
  td.n, td.sku, td.num, td.call, td.suggest, td.mark, td.src { white-space: nowrap; }
  td.n { width: 36px; text-align: right; color: #555; }
  td.sku { width: 58px; font-weight: 600; }
  td.title { width: auto; }
  td.mark { width: 36px; text-align: center; font-size: 14px; }
  td.note { width: 90px; min-height: 18px; }
  td.num, td.suggest, td.band { text-align: right; font-variant-numeric: tabular-nums; }
  td.src { font-size: 9px; color: #555; }
  span.ncomp { font-size: 9px; color: #666; }
  tr.keep td { background: #f3fff7; }
  tr.too-high td { background: #fff5f5; }
  tr.unsure td { background: #fafafa; }
  footer { padding: 12px 20px 24px; font-size: 10px; color: #444; }
  @media print {
    header { border-bottom-width: 1.5px; }
    th { position: static; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    tr.keep td, tr.too-high td, tr.unsure td { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    @page { size: letter landscape; margin: 0.4in; }
  }
</style>
</head>
<body>
<header>
  <h1>eBay price manual review</h1>
  <p class="meta">${esc(String(report.rows.length))} active listings · generated ${esc(generated)} PT · read-only sheet (no prices changed)</p>
  <ul class="legend">
    <li class="keep">Keep (in/near median band)</li>
    <li class="too-high">Too high vs median (or ≥ retail)</li>
    <li class="unsure">Unsure / weak comps — you decide</li>
  </ul>
  <p class="meta">Anchor: median active eBay asks (±15%), same condition when possible. Retail = Costco/manifest unit retail when known, else stamped MSRP. Use ☐ / note columns while you mark.</p>
</header>
<div class="wrap">
<table>
  <thead>
    <tr>
      <th>#</th>
      <th>SKU</th>
      <th>Title</th>
      <th>Condition</th>
      <th>Retail</th>
      <th>Retail src</th>
      <th>Floor ask</th>
      <th>Live eBay</th>
      <th>Median</th>
      <th>Band ±15%</th>
      <th>Call</th>
      <th>Suggest</th>
      <th>OK?</th>
      <th>My note / price</th>
    </tr>
  </thead>
  <tbody>
${rows}
  </tbody>
</table>
</div>
<footer>
  Sold-comps API not available on this eBay app (403); medians are from active Browse asks and can be noisy on model variants.
  Default action for weak comps is leave alone. Do not treat Suggest as approved — this sheet is for your manual pass.
</footer>
</body>
</html>`;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: !!1 /* pragma: allowlist secret */ });
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  const { data: accounts, error: accErr } = await sb
    .from("ebay_accounts")
    .select("*")
    .eq("store_id", storeId)
    .eq("status", "connected")
    .eq("role", "selling");
  if (accErr) throw accErr;
  const selling = (accounts || [])[0];
  if (!selling) throw new Error("no connected selling eBay account");

  console.error("loading active eBay listings…");
  const token = await userTokenForAccount(selling);
  const active = await getMyEbaySellingActive(token);
  console.error(`active listings: ${active.length}`);

  const liveBySku = new Map();
  for (const row of active) {
    const sku = String(row.sku || "").trim();
    if (!sku) continue;
    const cents = priceFromActive(row);
    const prev = liveBySku.get(sku);
    // Prefer higher observed live price if duplicates (screenshot vs stale offer issues).
    if (!prev || (cents != null && cents > (prev.live_ebay_cents || 0))) {
      liveBySku.set(sku, {
        live_ebay_cents: cents,
        item_id: row.itemId || row.ItemID || null,
        title_ebay: row.title || row.Title || null,
      });
    }
  }

  console.error("loading Floor units…");
  const { data: units, error: unitErr } = await sb
    .from("units")
    .select("sku,title,brand,condition,ask_cents,msrp_cents,upc,listing_specs,listed_on")
    .eq("store_id", storeId)
    .contains("listed_on", ["ebay"]);
  if (unitErr) throw unitErr;

  console.error("loading manifest retail…");
  const byUpc = await loadManifestRetailByUpc(sb);

  const baseRows = (units || [])
    .map((unit) => {
      const retail = resolveRetailerCents(unit, byUpc);
      const live = liveBySku.get(String(unit.sku)) || {};
      const grade = gradeFromCondition(unit.condition);
      return {
        sku: String(unit.sku),
        title: String(unit.title || live.title_ebay || "").slice(0, 80),
        brand: unit.brand || "",
        condition: unit.condition || "",
        grade,
        upc: String(unit.upc || unit.listing_specs?.upc || "").replace(/\D/g, ""),
        retail_cents: retail.cents,
        retail_source: retail.source,
        floor_ask_cents: positiveCents(unit.ask_cents),
        live_ebay_cents: live.live_ebay_cents ?? null,
        item_id: live.item_id || null,
        model: unit.listing_specs?.model || "",
      };
    })
    .sort((a, b) => Number(a.sku) - Number(b.sku) || String(a.sku).localeCompare(String(b.sku)));

  // Also include active SKUs missing from Floor listed_on (still on eBay).
  for (const [sku, live] of liveBySku) {
    if (baseRows.some((r) => r.sku === sku)) continue;
    baseRows.push({
      sku,
      title: String(live.title_ebay || "").slice(0, 80),
      brand: "",
      condition: "",
      grade: "used",
      upc: "",
      retail_cents: null,
      retail_source: null,
      floor_ask_cents: null,
      live_ebay_cents: live.live_ebay_cents,
      item_id: live.item_id,
      model: "",
    });
  }
  baseRows.sort((a, b) => Number(a.sku) - Number(b.sku) || String(a.sku).localeCompare(String(b.sku)));

  console.error(`computing medians for ${baseRows.length} rows (concurrency ${COMP_CONCURRENCY})…`);
  let done = 0;
  const enriched = await mapPool(baseRows, COMP_CONCURRENCY, async (row) => {
    let pool = [];
    let medianCents = null;
    let medianN = 0;
    try {
      const activePrices = await receiveBrowsePrices({
        upc: row.upc || undefined,
        brand: row.brand,
        title: row.title,
        model: row.model,
      });
      pool = (activePrices || []).filter((p) => matchesGrade(p.store || "", row.grade));
      if (row.grade === "open_box" && pool.length < 3) {
        const usedPool = (activePrices || []).filter((p) => conditionBucket(p.store || "") === "used");
        if (usedPool.length >= 3) pool = usedPool;
      }
      medianCents = median(pool.map((p) => p.price_cents));
      medianN = pool.length;
    } catch {
      /* leave empty */
    }

    const bandLo = medianCents != null ? Math.round(medianCents * 0.85) : null;
    const bandHi = medianCents != null ? Math.round(medianCents * 1.15) : null;
    const live = row.live_ebay_cents;
    const retail = row.retail_cents;

    let call = "unsure";
    let suggested = null;
    if (live != null && retail != null && live >= retail) {
      call = "too_high";
      suggested = medianCents != null ? Math.min(medianCents, retail - 1) : retail - 1;
    } else if (live != null && medianN >= 3 && medianCents != null) {
      if (live > bandHi) {
        call = "too_high";
        suggested = medianCents;
      } else {
        call = "keep";
        suggested = live;
      }
    }

    done += 1;
    if (done % 25 === 0 || done === baseRows.length) {
      console.error(`  comps ${done}/${baseRows.length}`);
    }

    return {
      ...row,
      median_cents: medianCents,
      median_n: medianN,
      band_lo_cents: bandLo,
      band_hi_cents: bandHi,
      call,
      suggested_cents: suggested,
    };
  });

  const report = {
    generated_at: new Date().toISOString(),
    policy: {
      baseline: "median active eBay asks, same condition when possible",
      band: "±15%",
      retail: "manifest unit retail preferred, else MSRP stamp",
      default: "weak comps => unsure / leave for manual mark",
      writes: "none",
    },
    counts: {
      rows: enriched.length,
      keep: enriched.filter((r) => r.call === "keep").length,
      too_high: enriched.filter((r) => r.call === "too_high").length,
      unsure: enriched.filter((r) => r.call === "unsure").length,
      with_retail: enriched.filter((r) => r.retail_cents != null).length,
      with_live: enriched.filter((r) => r.live_ebay_cents != null).length,
      with_median: enriched.filter((r) => r.median_cents != null && r.median_n >= 3).length,
    },
    rows: enriched,
  };

  writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
  writeFileSync(OUT_HTML, renderHtml(report));
  console.log(JSON.stringify({ out_html: OUT_HTML, out_json: OUT_JSON, counts: report.counts }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
