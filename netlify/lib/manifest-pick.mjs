import { requireEnv } from "./server.mjs";

const model = () => process.env.GEMINI_RECEIVE_MODEL || "gemini-3.5-flash-lite";

export function identityCanPick({ brand, title }) {
  const name = String(brand || "").replace(/\s+/g, " ").trim();
  const product = String(title || "").replace(/\s+/g, " ").trim();
  return name.length >= 2 || product.length >= 8;
}

/** Rank Floor manifest lines so electronics MIR lots and Costco TRA lots both get a fair pick. */
export function shortlistManifestLines({ brand, title, upc, lines, limit = 450 }) {
  const all = Array.isArray(lines) ? lines : [];
  const brandKey = String(brand || "").toLowerCase().trim();
  const titleWords = String(title || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  const upcDigits = String(upc || "").replace(/\D/g, "");
  const scored = [];
  for (const line of all) {
    let score = 0;
    const b = String(line.brand || "").toLowerCase();
    const d = String(line.description || "").toLowerCase();
    const u = String(line.upc_normalized || line.upc_raw || "").replace(/\D/g, "");
    if (brandKey && (b.includes(brandKey) || brandKey.includes(b) && b.length >= 2)) score += 5;
    if (brandKey && d.includes(brandKey)) score += 2;
    for (const word of titleWords) if (d.includes(word)) score += 1;
    if (upcDigits.length >= 8 && u) {
      if (u === upcDigits || u.endsWith(upcDigits.slice(-8)) || upcDigits.endsWith(u.slice(-8))) score += 8;
    }
    if (score > 0) scored.push({ line, score });
  }
  scored.sort((left, right) => right.score - left.score || String(left.line.item_number || "").localeCompare(String(right.line.item_number || "")));
  if (scored.length) return scored.slice(0, limit).map((row) => row.line);
  return all.slice(0, limit);
}

/** Ask Gemini to choose one item number from Floor manifests. An unknown product comes back blank. */
export async function pickManifestItem({ brand, title, model: productModel, upc, note, lines }) {
  if (!identityCanPick({ brand, title })) return "";
  const picked = shortlistManifestLines({ brand, title, upc, lines, limit: 450 });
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
    "Manifests include Costco lots (TRA-*) and electronics lots (MIR-*), not only one Costco lot.",
    `Photo: brand ${brand || "unknown"}, name ${title || "unknown"}, model ${productModel || "unknown"}.`,
    upc ? `The box barcode was ${upc}. It may be a club-pack code rather than the item UPC.` : "There was no barcode.",
    note ? `Clerk note: ${String(note).trim().slice(0, 400)}` : "",
    "The list columns are item_number|brand|description|upc prefix|lot_id.",
    "Return the one item_number that is the same product. If none match, return an empty item_number.",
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
  const allowed = new Set((lines || []).map((line) => String(line.item_number || line.tcin || "")));
  return allowed.has(item) ? item : "";
}
