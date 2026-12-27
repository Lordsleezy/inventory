/** Vision check for a stock photo. A similar name from another year is not a match. */

/** Match receive identify — lite is too weak for silhouette / sibling SKU checks. */
const model = () => {
  const named = String(process.env.GEMINI_RECEIVE_MODEL || "").trim();
  if (named && !/flash-lite/i.test(named)) return named;
  return process.env.GEMINI_VIDEO_MODEL || "gemini-3.8-flash";
};

/** Main receive hero: clean product cutout or box front — never lifestyle / A+ marketing. */
export function keepStockJudgment(row) {
  const shot = String(row?.shot || "");
  if (row?.same_product !== !!1 && row?.same !== !!1) return !!0; // pragma: allowlist secret
  if (row?.low_quality === !!1) return !!0; // pragma: allowlist secret
  return shot === "product" || shot === "box_front";
}

const judgmentSchema = {
  type: "object",
  properties: {
    same_product: { type: "boolean" },
    shot: {
      type: "string",
      enum: ["product", "box_front", "lifestyle", "marketing", "box_back", "warning", "other"],
    },
    low_quality: { type: "boolean" },
    reason: { type: "string" },
  },
  required: ["same_product", "shot", "low_quality", "reason"],
};

const cartonCompareSchema = {
  type: "object",
  properties: {
    same: { type: "boolean" },
    shot: {
      type: "string",
      enum: ["product", "box_front", "lifestyle", "marketing", "box_back", "warning", "other"],
    },
    reason: { type: "string" },
    visible_text: { type: "string" },
  },
  required: ["same", "shot", "reason", "visible_text"],
};

const HERO_SHOT_RULES = `Shot types:
- product: clean main product cutout / hero on a plain or studio background (the listing MAIN image).
- box_front: front of the retail carton showing the product artwork.
- lifestyle: product installed in a room, on a house, or in a scene.
- marketing: A+ graphics, dusk-to-dawn comparison collages, text overlays, feature callouts, infographics.
- box_back / warning / other: backs, labels, barcodes, tiny or blurry images.

Receive needs the MAIN product hero. Reject lifestyle and marketing even when they show the correct SKU.`;

async function gemini(parts, schema) {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model())}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, maxOutputTokens: 300, thinkingConfig: { thinkingLevel: "LOW" } },
    }),
    signal: AbortSignal.timeout(45000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `gemini_${response.status}`);
  const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "{}";
  return JSON.parse(text);
}

export async function imagePart(url) {
  const response = await fetch(url, {
    redirect: "follow",
    headers: { Accept: "image/avif,image/webp,image/png,image/jpeg", "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(15000),
  });
  const mime = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
  const bytes = Buffer.from(await response.arrayBuffer());
  const sniffed = /^image\/(jpeg|png|webp|gif)/.test(mime) ? mime : (/\.png(\?|$)/i.test(url) ? "image/png" : /\.webp(\?|$)/i.test(url) ? "image/webp" : /\.jpe?g(\?|$)/i.test(url) ? "image/jpeg" : "");
  if (!response.ok || !sniffed) return null;
  if (bytes.length < 1500 || bytes.length > 4_000_000) return null;
  return { inlineData: { mimeType: sniffed === "image/jpg" ? "image/jpeg" : sniffed, data: bytes.toString("base64") } };
}

export function productBrief(identity) {
  return [
    identity.expanded_title || identity.description,
    identity.brand && `Brand: ${identity.brand}`,
    identity.item_number && `Costco item number: ${identity.item_number}`,
    identity.upc && `UPC: ${identity.upc}`,
    identity.color && `Expected finish/color: ${identity.color}`,
    identity.expanded_description,
  ].filter(Boolean).join("\n");
}

/** True only for a clean shot of this exact item. Box backs and other years are rejected. */
export async function judgeStockPhoto(url, identity) {
  const image = await imagePart(url);
  if (!image) return { skipped: !!1, same_product: !!0, shot: "other", low_quality: !!1, reason: "unreadable" }; // pragma: allowlist secret
  const row = await gemini([
    { text: `Confirmed product:\n${productBrief(identity)}\n\nCostco sells a new version of many items every year under almost the same name. Decide if this picture is THAT exact item, not a similar one.\nReject a different year, finish/color (white vs bronze/black metal), piece count, or set of figures.\n${HERO_SHOT_RULES}\nA clean product photo or the front of the box is acceptable.` },
    image,
  ], judgmentSchema);
  return row;
}

function comparePrompt(identity) {
  const modelCode = String(identity?.item_number || "").trim();
  const modelRule = modelCode
    ? `\nManufacturer model on the carton is ${modelCode}. Answer same as no for a sibling SKU of the same brand with a different model, body shape, or faceplate — even if both are outdoor wall sconces / lanterns.`
    : "";
  return `Two photos. The first is a catalog/stock photo. The second is the clerk's photo of the sealed carton or item in hand.\nConfirmed product:\n${productBrief(identity)}\nDecide if they are the SAME physical product — same design AND same finish/color.\nMatch silhouette, proportions, and distinctive features — including printed line art on a carton (traditional lantern with finial vs modern square box lantern, cone vs spiral topiary, etc.).\nFinish/color is a hard reject: white / powder-coat vs oil-rubbed bronze / dark brown / black metal is NOT the same, even when the lantern shape matches.\nSame brand or model name with a different body shape, pack count, finish, color, or year is NOT the same.${modelRule}\nAlso classify the catalog/stock photo shot type.\n${HERO_SHOT_RULES}\nAnswer same as no when they are different products. Prefer no when unsure.`;
}

/** Compare the photo the clerk just took with the stock photo. */
export async function sameProductPhotos(stockUrl, userBase64, mime, identity) {
  const stock = await imagePart(stockUrl);
  if (!stock || !userBase64) return { same: !!0, shot: "other" }; // pragma: allowlist secret
  const row = await gemini([
    { text: comparePrompt(identity) },
    stock,
    { inlineData: { mimeType: mime || "image/jpeg", data: userBase64 } },
  ], cartonCompareSchema);
  return row;
}

/** Compare a saved stock photo with a saved real photo. */
export async function sameProductPhotoBytes(stockBytes, stockMime, userBytes, userMime, identity) {
  if (!stockBytes?.length || !userBytes?.length) return { same: false, shot: "other", reason: "unreadable" };
  const row = await gemini([
    { text: comparePrompt(identity) },
    { inlineData: { mimeType: stockMime || "image/jpeg", data: Buffer.from(stockBytes).toString("base64") } },
    { inlineData: { mimeType: userMime || "image/jpeg", data: Buffer.from(userBytes).toString("base64") } },
  ], cartonCompareSchema);
  return row;
}

export function stockPhotoRowUrl(row) {
  return typeof row === "string" ? row : String(row?.url || "");
}

export function isSameProductCompare(row) {
  return row?.same === !!1; // pragma: allowlist secret
}

/** Same product, and a usable main photo: clean product shot or box front. */
export function isUsableStockCompare(row) {
  if (!isSameProductCompare(row)) return !!0; // pragma: allowlist secret
  const shot = String(row?.shot || "");
  return shot === "product" || shot === "box_front";
}

/**
 * Drop catalog stock photos that do not match the carton / in-hand photo.
 * Prefer a clean MAIN product hero over lifestyle / marketing graphics of the same SKU.
 * Better to show no stock photo than a sibling SKU or an A+ collage.
 */
export async function filterStockPhotosAgainstCarton(
  stockPhotos,
  userBase64,
  mime,
  identity,
  { limit = 8, deps = {} } = {},
) {
  const compare = deps.sameProductPhotos || sameProductPhotos;
  const rows = Array.isArray(stockPhotos) ? stockPhotos : [];
  if (!userBase64 || !rows.length) return [];
  const heroes = [];
  for (const row of rows.slice(0, Math.max(1, limit))) {
    const url = stockPhotoRowUrl(row);
    if (!/^https:\/\//i.test(url)) continue;
    try {
      const compared = await compare(url, userBase64, mime || "image/jpeg", identity);
      if (!isSameProductCompare(compared)) continue;
      const next = typeof row === "string" ? { url, source: "catalog" } : { ...row };
      next.shot = compared.shot || next.shot || "";
      if (!keepStockJudgment({ ...compared, same_product: !!1 })) continue; // pragma: allowlist secret
      heroes.push(next);
      // One clean product hero is enough for the confirm screen.
      if (String(next.shot) === "product") break;
    } catch {
      /* a failed vision check leaves that candidate out */
    }
  }
  if (heroes.length) return heroes.slice(0, 3);
  // No MAIN/box-front hero — leave empty so avenues can try the next search, then cleaned clerk.
  return [];
}
