import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { cleanClerkPhotoJpeg, jpegDataUrl } from "./receive-clerk-photo-clean.mjs";

test("clerk photo cleanup returns a white-backed jpeg data url", async () => {
  const input = await sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 40, g: 40, b: 40 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
  const cleaned = await cleanClerkPhotoJpeg(input, {
    photoroomCutout: async () => null,
  });
  assert.equal(cleaned.source, "sharp");
  const meta = await sharp(cleaned.bytes).metadata();
  assert.equal(meta.width, 1600);
  assert.equal(meta.height, 1600);
  assert.match(jpegDataUrl(cleaned.bytes), /^data:image\/jpeg;base64,/);
});
