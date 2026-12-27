import test from "node:test";
import assert from "node:assert/strict";
import { imageFromGeminiBody, stockPhotoPrompt, studioBackgroundOk } from "./stock-photo-generate.mjs";
import { generatedStockUrl } from "./stock-photo-repair.mjs";

test("the studio prompt keeps the real product and a white background", () => {
  const prompt = stockPhotoPrompt({ title: "Striped Flower Pet Pillow, Yellow", brand: "Petco", color: "Yellow" });
  assert.match(prompt, /exact product in the reference photo/);
  assert.match(prompt, /Pure white background/);
  assert.match(prompt, /Striped Flower Pet Pillow, Yellow/);
  assert.match(prompt, /Do not substitute a similar product/);
});

test("a Gemini image part is read from inline data", () => {
  const image = imageFromGeminiBody({
    candidates: [{ content: { parts: [{ text: "ok" }, { inlineData: { mimeType: "image/png", data: Buffer.from("abc").toString("base64") } }] } }],
  });
  assert.equal(image.mime, "image/png");
  assert.equal(image.bytes.toString(), "abc");
  assert.equal(imageFromGeminiBody({ candidates: [] }), null);
});

test("generated stock photos use a stable source url", () => {
  assert.equal(generatedStockUrl("89029"), "generated:stock:89029");
});

test("a studio photo needs a white margin", async () => {
  const { default: sharp } = await import("sharp");
  const white = await sharp({ create: { width: 480, height: 480, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  const dark = await sharp({ create: { width: 480, height: 480, channels: 3, background: "#224466" } }).jpeg().toBuffer();
  assert.equal(await studioBackgroundOk(white), true);
  assert.equal(await studioBackgroundOk(dark), false);
});
