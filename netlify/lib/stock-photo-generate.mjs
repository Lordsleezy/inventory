/**
 * Make a studio stock photo from the real unit photo.
 * The listing main image stays a clean catalog shot of this exact item.
 */

const IMAGE_MODELS = () => {
  const named = String(process.env.GEMINI_IMAGE_MODEL || "").trim();
  return [...new Set([named, "gemini-3.1-flash-image", "gemini-2.5-flash-image"].filter(Boolean))];
};

export function stockPhotoPrompt(identity = {}) {
  const bits = [
    identity.title || identity.expanded_title,
    identity.brand && `Brand: ${identity.brand}`,
    identity.model && `Model: ${identity.model}`,
    identity.color && `Color: ${identity.color}`,
  ].filter(Boolean).join("\n");
  return [
    "Create one high quality studio catalog photo of the exact product in the reference photo.",
    "Match the real item: same color, pattern, shape, material, pack count, and printed branding.",
    "Pure white background. Product centered with a small even margin. No props, no box unless the real photo is only the sealed retail box.",
    "No text overlay, no watermark, no lifestyle scene, no collage, and no extra objects.",
    "Do not substitute a similar product, a different color, or a different pattern.",
    bits ? `Product:\n${bits}` : "",
  ].filter(Boolean).join("\n");
}

export function imageFromGeminiBody(body) {
  const parts = body?.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    const inline = part.inlineData || part.inline_data;
    const data = inline?.data;
    if (!data) continue;
    const mime = String(inline.mimeType || inline.mime_type || "image/png").split(";")[0].toLowerCase();
    return { bytes: Buffer.from(data, "base64"), mime: mime === "image/jpg" ? "image/jpeg" : mime };
  }
  return null;
}

async function requestImage(model, parts) {
  const key = String(process.env.GEMINI_API_KEY || "").trim();
  if (!key) throw new Error("gemini_key_unavailable");
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
    }),
    signal: AbortSignal.timeout(55000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `gemini_${response.status}`);
  const image = imageFromGeminiBody(body);
  if (!image?.bytes?.length) throw new Error("generated_image_missing");
  return image;
}

/** Studio shots need a white margin. A lifestyle photo with a colored edge is rejected. */
export async function studioBackgroundOk(bytes) {
  const { default: sharp } = await import("sharp");
  const { data, info } = await sharp(bytes).resize(48, 48, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const white = (x, y) => {
    const i = (y * info.width + x) * info.channels;
    return data[i] >= 245 && data[i + 1] >= 245 && data[i + 2] >= 245;
  };
  const samples = [[0, 0], [47, 0], [0, 47], [47, 47], [24, 0], [0, 24], [47, 24], [24, 47]];
  return samples.filter(([x, y]) => white(x, y)).length >= 6;
}

/** Studio stock photo of the item in `bytes`. Throws when the model returns no image. */
export async function generateStudioStockPhoto(bytes, mime, identity = {}, { request = requestImage } = {}) {
  if (!bytes?.length) throw new Error("real_photo_required");
  const parts = [
    { text: stockPhotoPrompt(identity) },
    { inlineData: { mimeType: mime || "image/jpeg", data: Buffer.from(bytes).toString("base64") } },
  ];
  let lastError = null;
  for (const model of IMAGE_MODELS()) {
    try {
      const image = await request(model, parts);
      const { default: sharp } = await import("sharp");
      const jpeg = await sharp(image.bytes).rotate().jpeg({ quality: 90 }).toBuffer();
      const info = await sharp(jpeg).metadata();
      if (jpeg.length < 8000 || Math.max(info.width || 0, info.height || 0) < 400) {
        throw new Error("generated_image_too_small");
      }
      if (!(await studioBackgroundOk(jpeg))) throw new Error("generated_background_not_white");
      return { bytes: jpeg, mime: "image/jpeg", model };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("generated_image_missing");
}
