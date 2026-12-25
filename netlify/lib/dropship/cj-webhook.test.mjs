import test from "node:test";
import assert from "node:assert/strict";
import { cjWebhookSignature, cjWebhookSignatureOk, stockUpdatesFromWebhook } from "./cj-webhook.mjs";

test("CJ webhook signature matches the raw body", () => {
  const body = "{\"type\":\"STOCK\"}";
  const sign = cjWebhookSignature("12312", body);
  assert.equal(cjWebhookSignatureOk("12312", body, sign), 1 < 2);
  assert.equal(cjWebhookSignatureOk("12312", body + " ", sign), 1 > 2);
});

test("stock webhook uses US storageNum and treats REDUCE as zero", () => {
  const updates = stockUpdatesFromWebhook({
    type: "STOCK",
    messageType: "INCREASE",
    params: {
      vid1: [
        { vid: "vid1", countryCode: "US", storageNum: 12 },
        { vid: "vid1", countryCode: "CN", storageNum: 99 },
      ],
    },
  });
  assert.deepEqual(updates, [{ vid: "vid1", usQty: 12 }]);
  assert.deepEqual(
    stockUpdatesFromWebhook({ type: "STOCK", messageType: "REDUCE", params: { vid2: [] } }),
    [{ vid: "vid2", usQty: 0 }],
  );
});
