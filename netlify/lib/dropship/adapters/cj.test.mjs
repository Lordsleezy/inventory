import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cjAdapter, createCjContext, __test } from "./cj.mjs";
import { ThrottledQueue, CJ_POINTS } from "../throttle.mjs";

test("CJ GET booleans are sent as true or false", () => {
  const src = readFileSync(new URL("./cj.mjs", import.meta.url), "utf8");
  assert.match(src, /v \? "true" : "false"/);
  assert.doesNotMatch(src, /v \? "!!1"/);
});

test("category walk lists jewelry before home goods", () => {
  const rows = __test.flattenCategoryIds([
    {
      categoryFirstName: "Home, Garden & Furniture",
      categoryFirstList: [{ categorySecondList: [{ categoryId: "home-1", categoryName: "Decor" }] }],
    },
    {
      categoryFirstName: "Jewelry & Watches",
      categoryFirstList: [{ categorySecondList: [{ categoryId: "jewel-1", categoryName: "Necklaces" }] }],
    },
  ]);
  assert.equal(rows[0].categoryId, "jewel-1");
  assert.equal(rows[1].categoryId, "home-1");
});

test("flattenListV2 unwraps nested productList blocks", () => {
  const rows = __test.flattenListV2({
    content: [{ productList: [{ id: "a", nameEn: "A" }, { id: "b", nameEn: "B" }] }],
  });
  assert.equal(rows.length, 2);
});

test("mapListRow marks US list rows as shipsFromUs", () => {
  const item = __test.mapListRow({
    id: "pid1",
    nameEn: "Widget",
    nowPrice: "4.50",
    warehouseInventoryNum: 12,
    deliveryCycle: "2-4",
    bigImage: "https://example.com/x.png",
    threeCategoryName: "Tools",
  });
  assert.equal(item.supplierProductId, "pid1");
  assert.equal(item.costCents, 450);
  assert.equal(item.shipsFromUs, true);
  assert.equal(item.processingDays, 4);
  assert.equal(item.stockQty, 12);
});

test("mapListRow parses CJ range sellPrice and defaults missing delivery", () => {
  const item = __test.mapListRow({
    id: "pid2",
    nameEn: "Range Widget",
    sellPrice: "2.86 -- 3.35",
    warehouseInventoryNum: 8,
    deliveryCycle: null,
    threeCategoryName: "Flats",
  });
  assert.equal(item.costCents, 286);
  assert.equal(item.processingDays, 5);
  assert.equal(item.category, "Flats");
});

test("mapListRow caps absurd delivery cycles at 14 days", () => {
  const item = __test.mapListRow({
    id: "pid3",
    nameEn: "Slow",
    nowPrice: "1.00",
    warehouseInventoryNum: 8,
    deliveryCycle: "20-30",
  });
  assert.equal(item.processingDays, 14);
});

test("mapProductDetail prefers US inventory row", () => {
  const item = __test.mapProductDetail(
    {
      pid: "p",
      productNameEn: "Thing",
      variants: [
        {
          vid: "v1",
          nowPrice: "3.00",
          inventory: [
            { countryCode: "CN", totalInventoryNum: 99, areaId: 9 },
            { countryCode: "US", totalInventoryNum: 5, areaId: 2, city: "Los Angeles", state: "CA", zip: "90001" },
          ],
        },
      ],
    },
    "v1",
  );
  assert.equal(item.shipsFromUs, true);
  assert.equal(item.stockQty, 5);
  assert.equal(item.warehouseCity, "Los Angeles");
  assert.equal(item.warehousePostal, "90001");
  assert.equal(item.supplierVariantId, "v1");
});

test("throttle refuses to burn past soft floor", () => {
  // 2040 - 50 = 1990 < softFloor 2000 → refuse
  const q = new ThrottledQueue({ pointsRemaining: 2040, softFloor: 2000, maxPointsPerRun: 8000 });
  assert.equal(q.canSpend(CJ_POINTS.LIST), false);
  q.pointsRemaining = 5000;
  assert.equal(q.canSpend(CJ_POINTS.LIST), true);
  q.recordSpend(CJ_POINTS.LIST);
  assert.equal(q.pointsSpent, 50);
  assert.equal(q.pointsRemaining, 4950);
});

test("throttle withBackoff retries 429 then succeeds", async () => {
  const q = new ThrottledQueue({ minIntervalMs: 0, pointsRemaining: 10000 });
  let n = 0;
  const result = await q.withBackoff(async () => {
    n += 1;
    if (n < 3) {
      const err = new Error("rate");
      err.status = 429;
      err.code = 1600200;
      throw err;
    }
    return "ok";
  });
  assert.equal(result, "ok");
  assert.equal(n, 3);
});

test("cj placeOrder fails closed on bad address", async () => {
  const ctx = createCjContext({
    apiKey: "x",
    accessToken: "tok",
    row: { token_expires_at: new Date(Date.now() + 3600_000).toISOString() },
    pointsRemaining: 10000,
    async saveTokens() {},
  });
  await assert.rejects(
    () =>
      cjAdapter.placeOrder(ctx, {
        externalOrderId: "o1",
        supplierVariantId: "v",
        quantity: 1,
        address: { name: "A" },
      }),
    /bad_address/,
  );
});

test("createCjContext attaches queue", () => {
  const ctx = createCjContext({ pointsRemaining: 1000, row: {} });
  assert.ok(ctx.queue);
  assert.equal(ctx.queue.pointsRemaining, 1000);
});

test("mapProductDetail prefers storageId for warehouseId", () => {
  const item = __test.mapProductDetail(
    {
      pid: "p",
      productNameEn: "Thing",
      variants: [
        {
          vid: "v9",
          nowPrice: "3.00",
          inventory: [
            {
              countryCode: "US",
              totalInventoryNum: 5,
              storageId: "STOR-77",
              areaId: 2,
              city: "Los Angeles",
              state: "CA",
              zip: "90001",
            },
          ],
        },
      ],
    },
    "v9",
  );
  assert.equal(item.warehouseId, "STOR-77");
  assert.equal(item.supplierVariantId, "v9");
});

test("tip freight rows keep a real postage and drop a zero supplier quote", () => {
  const rows = __test.parseTipFreightRows([
    { option: { enName: "Fedex US to US #9" }, postage: 0 },
    { option: { enName: "GOFO+", arrivalTime: "3-8" }, postage: 12.41 },
    { logisticName: "USPS+", logisticAging: "2-5", postage: 24.59 },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].method, "GOFO+");
  assert.equal(rows[0].cents, 1241);
  assert.equal(rows[1].cents, 2459);
});

test("shipping estimate falls back to the CJ trial quote when the simple quote is all zero", async () => {
  const ctx = createCjContext({
    apiKey: "x",
    accessToken: "tok",
    row: { token_expires_at: new Date(Date.now() + 3600_000).toISOString() },
    pointsRemaining: 10000,
    async saveTokens() {},
  });
  const origFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    urls.push(href);
    if (href.includes("/logistic/freightCalculateTip")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          code: 200,
          data: [
            { option: { enName: "GOFO+", arrivalTime: "3-8" }, postage: 12.41 },
            { option: { enName: "USPS+", arrivalTime: "2-5" }, postage: 24.59 },
          ],
        }),
      };
    }
    if (href.includes("/logistic/freightCalculate")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          code: 200,
          data: [{ logisticName: "Fedex US to US #9", logisticPrice: 0, logisticAging: "3-5" }],
        }),
      };
    }
    if (href.includes("/product/query")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          code: 200,
          data: {
            productSku: "CJCJ1",
            packingWeight: "1501",
            productProEnSet: ["COMMON"],
            variants: [{ vid: "vid-1", variantSku: "CJCJ1", variantWeight: 1501, variantVolume: 12000 }],
          },
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ success: false, message: href }) };
  };
  try {
    const est = await cjAdapter.shippingEstimate(ctx, {
      supplierVariantId: "vid-1",
      supplierProductId: "pid-1",
      quantity: 1,
      address: { country: "US", postal: "90210" },
      startCountryCode: "US",
    });
    assert.equal(est.shippingCents, 1241);
    assert.equal(est.method, "GOFO+");
    assert.equal(est.shipMaxCents, 2459);
    assert.equal(urls.some((href) => href.includes("freightCalculateTip")), true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("cj adapter exposes queryVidStock and liveStock US summary", () => {
  assert.equal(typeof cjAdapter.queryVidStock, "function");
  assert.equal(typeof cjAdapter.liveStock, "function");
  const src = readFileSync(new URL("./cj.mjs", import.meta.url), "utf8");
  assert.match(src, /queryByVid/);
  assert.match(src, /summarizeCjVidStock/);
  assert.match(src, /fromCountryCode: input\.fromCountryCode/);
});

test("cj placeOrder sends payType 3 when unpaid", async () => {
  let body = null;
  const ctx = createCjContext({
    apiKey: "x",
    accessToken: "tok",
    row: { token_expires_at: new Date(Date.now() + 3600_000).toISOString() },
    pointsRemaining: 10000,
    async saveTokens() {},
  });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(String(init.body || "{}"));
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, code: 200, data: { orderId: "CJ-1", amount: 0 } }),
    };
  };
  try {
    const out = await cjAdapter.placeOrder(ctx, {
      externalOrderId: "web-1",
      supplierVariantId: "vid-1",
      quantity: 1,
      payType: 3,
      logisticName: "Jewel Shipping+",
      address: {
        name: "Paul",
        line1: "1 Main",
        city: "Austin",
        region: "TX",
        postal: "78701",
        country: "US",
        phone: "5125550100",
      },
    });
    assert.equal(body.payType, 3);
    assert.equal(body.logisticName, "Jewel Shipping+");
    assert.equal(out.supplierOrderId, "CJ-1");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("cj getTracking reads the order detail, then the tracking number", async () => {
  const urls = [];
  const ctx = createCjContext({
    apiKey: "x",
    accessToken: "tok",
    row: { token_expires_at: new Date(Date.now() + 3600_000).toISOString() },
    pointsRemaining: 10000,
    async saveTokens() {},
  });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    const href = String(url);
    if (href.includes("/shopping/order/getOrderDetail")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          code: 200,
          data: { orderStatus: "SHIPPED", logisticName: "CJPacket Ordinary", trackNumber: "SF1" },
        }),
      };
    }
    if (href.includes("/logistic/trackInfo")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          code: 200,
          data: [{ trackingNumber: "SF1", logisticName: "CJPacket Ordinary", trackingStatus: "Dispatched" }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ success: false, message: href }) };
  };
  try {
    const out = await cjAdapter.getTracking(ctx, "SD1");
    assert.equal(out.trackingNumber, "SF1");
    assert.equal(out.carrier, "CJPacket Ordinary");
    assert.equal(out.status, "Dispatched");
    assert.match(urls[0], /getOrderDetail/);
    assert.match(urls[1], /trackInfo/);
    assert.doesNotMatch(urls.join(" "), /getTrackInfo/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
