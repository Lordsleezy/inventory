import test from "node:test";
import assert from "node:assert/strict";
import { collectReceiveStockUrls } from "./receive-stock-photos.mjs";

test("title-only receive does not auto-attach fuzzy catalog lookalikes", async () => {
  const urls = await collectReceiveStockUrls(
    {},
    "store",
    { title: "Artificial Topiary Tree, Green", brand: "Unbranded" },
    { live: !!1 },
  );
  assert.deepEqual(urls, []);
});
