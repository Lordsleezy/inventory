/**
 * Deterministic scan → Floor manifesto pairing for Receive AI identify.
 * Order: unique UPC → unique carton Model:/box_sku → Gemini shortlist (never invent).
 */
import { textConflictsWithNote } from "./clerk-note-identity.mjs";
import {
  exactModelManifestItem,
  exactModelManifestLines,
  normalizeModelKey,
  pickManifestItem,
  shortlistManifestLines,
} from "./manifest-pick.mjs";

function itemOf(line) {
  return String(line?.item_number || line?.tcin || "").trim();
}

function uniqueItem(hits, note) {
  const allowed = [];
  const seen = new Set();
  for (const line of hits || []) {
    const item = itemOf(line);
    if (!item || seen.has(item)) continue;
    if (textConflictsWithNote(note, `${line.brand || ""} ${line.description || ""}`)) continue;
    seen.add(item);
    allowed.push({ item, line });
  }
  return allowed.length === 1 ? allowed[0] : null;
}

/** Unique Floor line whose UPC matches the scanned / catalog GTIN. */
export function exactUpcManifestMatch({ upc, lines, note } = {}) {
  const digits = String(upc || "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  const hits = (Array.isArray(lines) ? lines : []).filter((line) => {
    const u = String(line.upc_normalized || line.upc_raw || "").replace(/\D/g, "");
    if (!u) return !!0; // pragma: allowlist secret
    return u === digits || u.endsWith(digits.slice(-8)) || digits.endsWith(u.slice(-8));
  });
  return uniqueItem(hits, note);
}

/** Unique Floor line that carries the carton Model: / box_sku. */
export function exactModelManifestMatch({ model, lines, note } = {}) {
  const hits = exactModelManifestLines({ model, lines });
  return uniqueItem(hits, note);
}

/**
 * Pair an AI / carton scan with one Floor manifesto line.
 * @returns {Promise<{ item_number: string, line: object|null, method: 'upc'|'model'|'gemini' }|null>}
 */
export async function matchScanToManifest({
  brand,
  title,
  model,
  upc,
  note,
  lines,
  pick = pickManifestItem,
} = {}) {
  const rows = Array.isArray(lines) ? lines : [];
  if (!rows.length) return null;

  const byUpc = exactUpcManifestMatch({ upc, lines: rows, note });
  if (byUpc) return { item_number: byUpc.item, line: byUpc.line, method: "upc" };

  const byModel = exactModelManifestMatch({ model, lines: rows, note });
  if (byModel) return { item_number: byModel.item, line: byModel.line, method: "model" };

  // Carton model printed but absent from Floor (incl. finish SKU → base model) → stop.
  // Do not Gemini-guess a sibling "frame" / "light" line.
  const modelKey = normalizeModelKey(model);
  if (modelKey.length >= 4) {
    const modelHits = exactModelManifestLines({ model, lines: rows });
    if (!modelHits.length) {
      const upcDigits = String(upc || "").replace(/\D/g, "");
      if (upcDigits.length < 8) return null;
    }
  }

  const shortlist = shortlistManifestLines({ brand, title, model, upc, note, lines: rows, limit: 450 });
  if (!shortlist.length) return null;

  let item = "";
  try {
    // pickManifestItem already prefers exact model; pass shortlist-sized universe via lines.
    item = await pick({ brand, title, model, upc, note, lines: shortlist });
  } catch {
    return null;
  }
  // Fall through when pick re-ran exact on shortlist and returned blank.
  if (!item) {
    item = exactModelManifestItem({ model, lines: shortlist, note }) || "";
  }
  if (!item) return null;
  const line = shortlist.find((row) => itemOf(row) === item)
    || rows.find((row) => itemOf(row) === item)
    || null;
  if (line && textConflictsWithNote(note, `${line.brand || ""} ${line.description || ""}`)) return null;
  return { item_number: item, line, method: "gemini" };
}
