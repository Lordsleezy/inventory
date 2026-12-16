import { requireEnv } from "./server.mjs";
import { noteTokens, textConflictsWithNote } from "./clerk-note-identity.mjs";
import { primaryBrandToken } from "../../shared/store-barcode.mjs";

const model = () => process.env.GEMINI_RECEIVE_MODEL || "gemini-3.5-flash-lite";

export function identityCanPick({ brand, title }) {
  const name = String(brand || "").replace(/\s+/g, " ").trim();
  const product = String(title || "").replace(/\s+/g, " ").trim();
  return name.length >= 2 || product.length >= 8;
}

/** Alphanumeric model key from carton Model: / box_sku (V81281 → v81281). */
export function normalizeModelKey(value) {
  // Strip punctuation so DZT-70-R3 and V81281 compare equally. // pragma: allowlist secret
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Carton finish SKUs (V81281BR) should also match Floor lines that only print the base model (V81281).
 * Try the full key first, then strip a trailing finish suffix.
 */
export function modelKeysToMatch(value) {
  const key = normalizeModelKey(value);
  if (key.length < 4) return [];
  const keys = [key];
  const stripped = key.replace(/(?:br|bk|wh|nk|gd)$/i, "");
  if (stripped.length >= 4 && stripped !== key) keys.push(stripped);
  return keys;
}

/** Whether the Floor line carries this manufacturer model (hyphens/spaces ignored). */
export function lineContainsModel(line, modelKey) {
  const keys = modelKeysToMatch(modelKey);
  if (!keys.length) return !!0; // pragma: allowlist secret
  const item = normalizeModelKey(line?.item_number || "");
  const tcin = normalizeModelKey(line?.tcin || "");
  // Strip punctuation so DZT-70-R3 matches description text "DZT-70-R3" / "DZT70R3".
  const blob = normalizeModelKey(
    `${line?.description || ""} ${line?.brand || ""} ${line?.item_number || ""} ${line?.tcin || ""}`,
  );
  for (const key of keys) {
    if (item === key || tcin === key) return !!1; // pragma: allowlist secret
    if (blob.includes(key)) return !!1; // pragma: allowlist secret
  }
  return !!0; // pragma: allowlist secret
}

/** Floor lines that include the carton model / box_sku. */
export function exactModelManifestLines({ model: productModel, lines } = {}) {
  const keys = modelKeysToMatch(productModel);
  if (!keys.length) return [];
  return (Array.isArray(lines) ? lines : []).filter((line) => lineContainsModel(line, productModel));
}

/**
 * When exactly one Floor line carries the carton model, return its item number.
 * Unique model match beats Gemini — this is how Floor Unit Retail attaches for sealed cartons.
 */
export function exactModelManifestItem({ model: productModel, lines, note } = {}) {
  const hits = exactModelManifestLines({ model: productModel, lines });
  if (hits.length !== 1) return "";
  const line = hits[0];
  if (textConflictsWithNote(note, `${line.brand || ""} ${line.description || ""}`)) return "";
  return String(line.item_number || line.tcin || "").trim();
}

/** Rank Floor manifest lines so electronics MIR lots and Costco TRA lots both get a fair pick. */
export function shortlistManifestLines({ brand, title, model: productModel, upc, note, lines, limit = 450 }) {
  const all = Array.isArray(lines) ? lines : [];
  const brandKey = String(brand || "").toLowerCase().trim();
  const brandToken = primaryBrandToken(brand);
  const modelKey = normalizeModelKey(productModel);
  const modelKeys = modelKeysToMatch(productModel);
  const titleWords = String(title || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  const noteWords = noteTokens(note);
  const upcDigits = String(upc || "").replace(/\D/g, "");
  // Carton Model: / box_sku is authoritative — only model-bearing lines (or a UPC hit) may shortlist.
  const pool = modelKeys.length
    ? all.filter((line) => {
      if (lineContainsModel(line, productModel)) return !!1; // pragma: allowlist secret
      if (upcDigits.length < 8) return !!0; // pragma: allowlist secret
      const u = String(line.upc_normalized || line.upc_raw || "").replace(/\D/g, "");
      return Boolean(u && (u === upcDigits || u.endsWith(upcDigits.slice(-8)) || upcDigits.endsWith(u.slice(-8))));
    })
    : all;
  const scored = [];
  for (const line of pool) {
    let score = 0;
    const b = String(line.brand || "").toLowerCase();
    const d = String(line.description || "").toLowerCase();
    const u = String(line.upc_normalized || line.upc_raw || "").replace(/\D/g, "");
    if (brandKey && (b.includes(brandKey) || brandKey.includes(b) && b.length >= 2)) score += 5;
    else if (brandToken && (b.includes(brandToken) || d.includes(brandToken))) score += 4;
    if (brandKey && d.includes(brandKey)) score += 2;
    if (modelKeys.length && lineContainsModel(line, productModel)) score += 12;
    for (const word of titleWords) if (d.includes(word)) score += 1;
    // Clerk notes (pasted website titles) beat a drifted vision title for shortlist ranking.
    for (const word of noteWords) if (d.includes(word)) score += 4;
    if (noteWords.length && textConflictsWithNote(note, `${b} ${d}`)) score -= 8;
    // Accessories on the same brand must not outrank the sealed carton product.
    if (/\b(compatible|replacement|retention\s*rings?|bag\s*rings?|refill)\b/i.test(d)
      && !/\b(compatible|replacement|retention\s*rings?|bag\s*rings?|refill)\b/i.test(String(title || ""))) {
      score -= 10;
    }
    if (upcDigits.length >= 8 && u) {
      if (u === upcDigits || u.endsWith(upcDigits.slice(-8)) || upcDigits.endsWith(u.slice(-8))) score += 8;
    }
    if (score > 0) scored.push({ line, score });
  }
  scored.sort((left, right) => right.score - left.score || String(left.line.item_number || "").localeCompare(String(right.line.item_number || "")));
  // Never dump the whole manifesto when nothing scored — that lets Gemini invent a wrong Floor line.
  return scored.slice(0, limit).map((row) => row.line);
}

/** Ask Gemini to choose one item number from Floor manifests. An unknown product comes back blank. */
export async function pickManifestItem({ brand, title, model: productModel, upc, note, lines }) {
  if (!identityCanPick({ brand, title })) return "";
  // Unique carton model on a Floor line → attach that Unit Retail without Gemini.
  const exact = exactModelManifestItem({ model: productModel, lines, note });
  if (exact) return exact;

  const modelKey = normalizeModelKey(productModel);
  if (modelKey.length >= 4) {
    const modelHits = exactModelManifestLines({ model: productModel, lines });
    // Model printed on the carton but absent from Floor manifests → no Floor Unit Retail.
    // Do not let Gemini guess a sibling "frame" / "light" line.
    if (!modelHits.length) {
      const upcDigits = String(upc || "").replace(/\D/g, "");
      if (upcDigits.length < 8) return "";
    }
  }

  const picked = shortlistManifestLines({ brand, title, model: productModel, upc, note, lines, limit: 450 });
  const rows = picked.map((line) => {
    const item = String(line.item_number || line.tcin || "").replace(/[|\n]/g, "");
    if (!item) return "";
    const name = String(line.brand || "").replace(/[|\n]/g, "");
    const description = String(line.description || "").replace(/[|\n]/g, "");
    const prefix = String(line.upc_normalized || "").replace(/\D/g, "").slice(0, 6);
    const lot = String(line.lot_id || "").replace(/[|\n]/g, "");
    return `${item}|${name}|${description}|${prefix}|${lot}`;
  }).filter(Boolean);
  if (!rows.length) return "";
  const schema = {
    type: "object",
    properties: { item_number: { type: "string" } },
    required: ["item_number"],
  };
  const prompt = [
    "A photo of one product from a Floor receive pallet was identified.",
    "Manifests include Costco lots (TRA-*), electronics lots (MIR-*), Wayfair, and Target — not only one Costco lot.",
    `Photo: brand ${brand || "unknown"}, name ${title || "unknown"}, model ${productModel || "unknown"}.`,
    upc ? `The box barcode was ${upc}. It may be a club-pack code rather than the item UPC.` : "There was no barcode.",
    note ? `Clerk note (authoritative for product type when it names one): ${String(note).trim().slice(0, 400)}` : "",
    "The list columns are item_number|brand|description|upc prefix|lot_id.",
    "Return the one item_number that is the same product. If none match, return an empty item_number.",
    "If the clerk note names a product type (for example dining chair), do not pick a conflicting type (for example corner cabinet).",
    "Never pick replacement parts, bag rings, lids, filters, or 'compatible with' accessories when the photo is a sealed product carton.",
    "When a manufacturer model is given, only pick a line that includes that model. If no line has the model, return empty.",
    "Do not guess. Do not invent an item number.",
    rows.join("\n"),
  ].join("\n");
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model())}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": requireEnv("GEMINI_API_KEY") },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: schema,
        maxOutputTokens: 200,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    }),
    signal: AbortSignal.timeout(45000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `Gemini ${response.status}`);
  const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "{}";
  const parsed = JSON.parse(text);
  const item = String(parsed.item_number || "").trim();
  const allowed = new Set(picked.map((line) => String(line.item_number || line.tcin || "")));
  if (!allowed.has(item)) return "";
  const chosen = picked.find((line) => String(line.item_number || line.tcin || "") === item);
  if (chosen && textConflictsWithNote(note, `${chosen.brand || ""} ${chosen.description || ""}`)) return "";
  if (modelKey.length >= 4 && chosen && !lineContainsModel(chosen, modelKey)) return "";
  return item;
}
