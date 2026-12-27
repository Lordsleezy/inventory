import assert from 'node:assert/strict';
import test from 'node:test';
import { amazonImageLocatorPatches, cameraFirstRows, listingPhotoRows, listingStockMatch, orderedListingImages, stockFirstRows, tiktokMainImagePayload } from './listing-image-payloads.mjs';

test("camera photos lead when a listing gallery is built", () => {
  const ordered = cameraFirstRows([
    { path: "unit.jpg", source: "camera", sort_order: 0 },
    { path: "stock-b.jpg", source: "stock", sort_order: 1 },
    { path: "stock-a.jpg", source: "stock", sort_order: 0 },
  ]);
  assert.deepEqual(ordered.map((row) => row.path), ["unit.jpg", "stock-a.jpg", "stock-b.jpg"]);
});

test("a matching stock photo leads the listing gallery", () => {
  const rows = [
    { path: "unit.jpg", source: "camera", sort_order: 1 },
    { path: "stock.jpg", source: "stock", sort_order: 0 },
  ];
  assert.equal(listingStockMatch("match"), true);
  assert.equal(listingStockMatch("mismatch"), false);
  assert.equal(listingStockMatch(""), null);
  assert.deepEqual(listingPhotoRows(rows, true).map((row) => row.path), ["stock.jpg", "unit.jpg"]);
  assert.deepEqual(listingPhotoRows(rows, false).map((row) => row.path), ["unit.jpg"]);
  assert.deepEqual(listingPhotoRows(rows, null).map((row) => row.path), ["unit.jpg", "stock.jpg"]);
});

test("a generated stock photo leads and the rejected catalog photo stays off", () => {
  const rows = [
    { path: "wrong.jpg", source: "stock", source_url: "https://catalog.example/wrong.jpg", sort_order: 1 },
    { path: "made.jpg", source: "stock", source_url: "generated:stock:89029", sort_order: 0 },
    { path: "unit.jpg", source: "camera", sort_order: 2 },
  ];
  assert.deepEqual(listingPhotoRows(rows, true).map((row) => row.path), ["made.jpg", "unit.jpg"]);
  assert.deepEqual(listingPhotoRows(rows, false).map((row) => row.path), ["unit.jpg"]);
});

test("stockFirstRows still groups catalog ahead of camera for legacy attach scripts", () => {
  const ordered = stockFirstRows([
    { path: "unit.jpg", source: "camera", sort_order: 0 },
    { path: "stock-b.jpg", source: "stock", sort_order: 1 },
    { path: "stock-a.jpg", source: "stock", sort_order: 0 },
  ]);
  assert.deepEqual(ordered.map((row) => row.path), ["stock-a.jpg", "stock-b.jpg", "unit.jpg"]);
});

test('marketplace photos keep unit first, retain stock after, dedupe and honor channel limit', () => {
  assert.deepEqual(orderedListingImages(['https://stock/1', 'https://stock/2'],
    ['https://unit/1', 'https://unit/2'], 3), ['https://unit/1', 'https://unit/2', 'https://stock/1']);
  assert.deepEqual(orderedListingImages(['https://stock/1', 'https://stock/2'], ['https://unit/1']),
    ['https://unit/1', 'https://stock/1', 'https://stock/2']);
  assert.throws(() => orderedListingImages(['https://stock/1'], []), /actual_unit_photo_required/);
});

test('Amazon photo patch replaces ordered slots and deletes stale trailing slots', () => {
  const patches = amazonImageLocatorPatches(['https://unit/1', 'https://stock/1'], 'ATVPDKIKX0DER');
  assert.equal(patches.length, 9);
  assert.equal(patches[0].path, '/attributes/main_product_image_locator');
  assert.equal(patches[0].value[0].media_location, 'https://unit/1');
  assert.equal(patches[1].value[0].media_location, 'https://stock/1');
  assert.equal(patches[2].op, 'delete');
});

test('TikTok product image payload preserves order and caps at nine', () => {
  assert.deepEqual(tiktokMainImagePayload(['first', '', 'second']), [{ uri: 'first' }, { uri: 'second' }]);
});
