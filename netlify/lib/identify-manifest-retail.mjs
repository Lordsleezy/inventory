/**
 * After AI / carton identify, attach Floor Unit Retail so Receive can auto-fill ask.
 * identify_manifest already returns a full Costco card; identify_only needs this lighter attach.
 */
import { textConflictsWithNote } from "./clerk-note-identity.mjs";
import { findManifestLine } from "./costco-receive.mjs";
import { pickManifestItem } from "./manifest-pick.mjs";

/** Merge Unit Retail (+ item # / UPC) onto an identify card without replacing catalog fields. */
export function mergeIdentifyManifestRetail(card, ref) {
  if (!ref || (!ref.retail_cents && !ref.item_number)) return card;
  const base = card && typeof card === "object" ? card : {};
  const receive = {
    ...(base.receive || {}),
    suggested: !!1, // pragma: allowlist secret
    item_number: ref.item_number || base.receive?.item_number || null,
    manifest_retail_cents: Number.isInteger(ref.retail_cents) ? ref.retail_cents : (base.receive?.manifest_retail_cents ?? null),
    manifest_id: ref.manifest_id || base.receive?.manifest_id || null,
    lot_id: ref.lot_id || base.receive?.lot_id || null,
  };
  let gtin = base.gtin && typeof base.gtin === "object" ? { ...base.gtin } : { gtin14: null, upcA: null, ean13: null };
  const upc = String(ref.upc_normalized || "").replace(/\D/g, "");
  if (upc && !gtin.upcA && !gtin.ean13 && !gtin.gtin14) {
    gtin = {
      gtin14: upc.padStart(14, "0"),
      upcA: upc.length === 12 ? upc : null,
      ean13: upc.length >= 13 ? upc.slice(-13) : null,
    };
  }
  return { ...base, receive, gtin };
}

async function loadStoreManifestLines(sb, storeId) {
  const { data: manifests } = await sb.from("store_manifests").select("id").eq("store_id", storeId);
  const ids = (manifests || []).map((row) => row.id);
  if (!ids.length) return [];
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = await sb.from("manifest_lines")
      .select("item_number,tcin,brand,description,upc_normalized,lot_id,manifest_id")
      .in("manifest_id", ids)
      .range(from, from + 999);
    if (page.error) throw page.error;
    rows.push(...(page.data || []));
    if (!page.data || page.data.length < 1000) break;
  }
  return rows;
}

/**
 * Best-effort Floor Unit Retail for an identified product.
 * @returns {Promise<{ item_number: string, retail_cents: number|null, upc_normalized: string|null, manifest_id: string|null, lot_id: string|null }|null>}
 */
export async function lookupIdentifyManifestRetail(sb, storeId, { brand, title, model, upc, note } = {}, deps = {}) {
  const pick = deps.pickManifestItem || pickManifestItem;
  const findLine = deps.findManifestLine || findManifestLine;
  const loadLines = deps.loadStoreManifestLines || loadStoreManifestLines;
  const lines = await loadLines(sb, storeId);
  if (!lines.length) return null;
  let item = "";
  try {
    item = await pick({ brand, title, model, upc, note, lines });
  } catch {
    return null;
  }
  if (!item) return null;
  const found = await findLine(sb, storeId, item);
  const line = found?.line;
  if (!line) return null;
  const cardText = `${line.description || ""} ${line.brand || ""}`;
  if (textConflictsWithNote(note, cardText)) return null;
  const retail = line.unit_retail_cents;
  return {
    item_number: String(line.tcin || line.item_number || item),
    retail_cents: Number.isInteger(retail) ? retail : null,
    upc_normalized: line.upc_normalized ? String(line.upc_normalized) : null,
    manifest_id: line.manifest_id || null,
    lot_id: line.lot_id || null,
  };
}
