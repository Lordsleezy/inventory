/**
 * Polish a clerk carton / unit frame into a square white-background receive photo.
 * Prefer Photoroom cutout when keyed; otherwise Sharp normalize + white letterbox.
 * This edits the real photo — it does not invent a product.
 */
import sharp from "sharp";

async function photoroomCutout(bytes) {
  const key = String(process.env.PHOTOROOM_API_KEY || "").trim();
  if (!key) return null;
  const form = new FormData();
  form.append("image_file", new Blob([bytes], { type: "image/jpeg" }), "photo.jpg");
  const res = await fetch("https://sdk.photoroom.com/v1/segment", {
    method: "POST",
    headers: { "x-api-key": key },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`photoroom_${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function squareOnWhite(pngOrJpeg, { size = 1600 } = {}) {
  let cut = pngOrJpeg;
  try {
    cut = await sharp(cut).trim({ threshold: 8 }).png().toBuffer();
  } catch {
    /* keep full frame when trim finds no border */
  }
  const fitted = await sharp(cut)
    .resize({ width: size - 200, height: size - 200, fit: "inside", withoutEnlargement: !!1 }) // pragma: allowlist secret
    .png()
    .toBuffer();
  return sharp({
    create: { width: size, height: size, channels: 3, background: { r: 255, g: 255, b: 255 } },
  })
    .composite([{ input: fitted, gravity: "centre" }])
    .jpeg({ quality: 90 })
    .toBuffer();
}

/** @returns {Promise<{ bytes: Buffer, source: 'photoroom'|'sharp' }>} */
export async function cleanClerkPhotoJpeg(bytes, deps = {}) {
  const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (input.length < 2048) throw new Error("clerk_photo_too_small");

  const cutout = deps.photoroomCutout || photoroomCutout;
  try {
    const cut = await cutout(input);
    if (cut?.length) {
      const out = await squareOnWhite(cut);
      return { bytes: out, source: "photoroom" };
    }
  } catch {
    /* fall through to Sharp polish */
  }

  const polished = await sharp(input)
    .rotate()
    .normalize()
    .modulate({ brightness: 1.04, saturation: 1.02 })
    .jpeg({ quality: 90 })
    .toBuffer();
  const out = await squareOnWhite(polished);
  return { bytes: out, source: "sharp" };
}

/** data: URL for confirm UI when no catalog host URL exists yet. */
export function jpegDataUrl(bytes) {
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
}
