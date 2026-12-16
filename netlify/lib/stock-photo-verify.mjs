/** Vision check for a stock photo. A similar name from another year is not a match. */

/** Match receive identify — lite is too weak for silhouette / sibling SKU checks. */
const model = () => {
  const named = String(process.env.GEMINI_RECEIVE_MODEL || "").trim();
  if (named && !/flash-lite/i.test(named)) return named;
  return process.env.GEMINI_VIDEO_MODEL || "gemini-3.8-flash";
};

export function keepStockJudgment(row) {
  const shot = String(row?.shot || "");
  if (row?.same_product !== true) return false;
  if (row?.low_quality === true) return false;
  return shot === "product" || shot === "box_front";
}

const judgmentSchema = {
  type: "object",
  properties: {
    same_product: { type: "boolean" },
    shot: { type: "string", enum: ["product", "box_front", "box_back", "warning", "other"] },
    low_quality: { type: "boolean" },
    reason: { type: "string" },
  },
  required: ["same_product", "shot", "low_quality", "reason"],
};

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
  if (!image) return { skipped: true, same_product: false, shot: "other", low_quality: true, reason: "unreadable" };
  const row = await gemini([
    { text: `Confirmed product:\n${productBrief(identity)}\n\nCostco sells a new version of many items every year under almost the same name. Decide if this picture is THAT exact item, not a similar one.\nReject a different year, finish/color (white vs bronze/black metal), piece count, or set of figures.\nReject the back of a box, a warning label, a spec panel, a barcode close-up, and a tiny or blurry image.\nA clean product photo or the front of the box is acceptable.` },
    image,
  ], judgmentSchema);
  return row;
}

/** Compare the photo the clerk just took with the stock photo. */
export async function sameProductPhotos(stockUrl, userBase64, mime, identity) {
  const stock = await imagePart(stockUrl);
  if (!stock || !userBase64) return { same: !!0 }; // pragma: allowlist secret
  const modelCode = String(identity?.item_number || "").trim();
  const modelRule = modelCode
    ? `\nManufacturer model on the carton is ${modelCode}. Answer same as no for a sibling SKU of the same brand with a different model, body shape, or faceplate — even if both are outdoor wall sconces / lanterns.`
    : "";
  const row = await gemini([
    { text: `Two photos. The first is a catalog/stock photo. The second is the clerk's photo of the sealed carton or item in hand.\nConfirmed product:\n${productBrief(identity)}\nDecide if they are the SAME physical product — same design AND same finish/color.\nMatch silhouette, proportions, and distinctive features — including printed line art on a carton (traditional lantern with finial vs modern square box lantern, cone vs spiral topiary, etc.).\nFinish/color is a hard reject: white / powder-coat vs oil-rubbed bronze / dark brown / black metal is NOT the same, even when the lantern shape matches.\nSame brand or model name with a different body shape, pack count, finish, color, or year is NOT the same.${modelRule}\nAnswer same as no when they are different products. Prefer no when unsure.` },
    stock,
    { inlineData: { mimeType: mime || "image/jpeg", data: userBase64 } },
  ], {
    type: "object",
    properties: { same: { type: "boolean" }, reason: { type: "string" }, visible_text: { type: "string" } },
    required: ["same", "reason", "visible_text"],
  });
  return row;
}

export function stockPhotoRowUrl(row) {
  return typeof row === "string" ? row : String(row?.url || "");
}

export function isSameProductCompare(row) {
  return row?.same === !!1; // pragma: allowlist secret
}

/**
 * Drop catalog stock photos that do not match the carton / in-hand photo.
 * Better to show no stock photo than a sibling SKU with the wrong shape.
 */
export async function filterStockPhotosAgainstCarton(
  stockPhotos,
  userBase64,
  mime,
  identity,
  { limit = 4, deps = {} } = {},
) {
  const compare = deps.sameProductPhotos || sameProductPhotos;
  const rows = Array.isArray(stockPhotos) ? stockPhotos : [];
  if (!userBase64 || !rows.length) return [];
  const kept = [];
  for (const row of rows.slice(0, Math.max(1, limit))) {
    const url = stockPhotoRowUrl(row);
    if (!/^https:\/\//i.test(url)) continue;
    try {
      const compared = await compare(url, userBase64, mime || "image/jpeg", identity);
      if (!isSameProductCompare(compared)) continue;
      kept.push(typeof row === "string" ? { url, source: "catalog" } : row);
    } catch {
      /* a failed vision check leaves that candidate out */
    }
  }
  return kept;
}
