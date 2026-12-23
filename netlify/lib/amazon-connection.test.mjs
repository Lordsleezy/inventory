import assert from "node:assert/strict";
import test from "node:test";
import {
  amazonEnvMayBootstrap,
  amazonSellerFromConnection,
  amazonStatusConnected,
} from "./amazon-connection.mjs";

test("a disconnected Amazon row stays disconnected even when an env refresh token exists", () => {
  const row = { status: "disconnected", refresh_ciphertext: null, account_label: null };
  assert.equal(amazonEnvMayBootstrap(row), false);
  assert.equal(amazonStatusConnected(row, 80), false);
  assert.equal(amazonSellerFromConnection(row, "A1OLDSELLER01"), "");
});

test("env credentials bootstrap only when Amazon has never been stored", () => {
  assert.equal(amazonEnvMayBootstrap(null), true);
  assert.equal(amazonStatusConnected(null, 80), true);
  assert.equal(amazonSellerFromConnection(null, "A1OLDSELLER01"), "A1OLDSELLER01");
});

test("a newly authorized seller id wins over the old env seller id", () => {
  const row = {
    status: "connected",
    refresh_ciphertext: "cipher",
    account_label: "A1NEWSELLER02",
  };
  assert.equal(amazonStatusConnected(row, 80), true);
  assert.equal(amazonSellerFromConnection(row, "A1OLDSELLER01"), "A1NEWSELLER02");
});
