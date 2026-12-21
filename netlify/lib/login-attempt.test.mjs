import assert from "node:assert/strict";
import test from "node:test";
import { clientIp, loginAttemptRow } from "./login-attempt.mjs";

test("failed login rows keep the typed identifier and drop secrets", () => {
  const row = loginAttemptRow(
    {
      identifier: " 1111 ",
      signInEmails: ["1111@staff.floor.local", "1111@staff.floor.local", "not-an-email"],
      errorCode: "invalid_credentials",
      errorMessage: "Invalid login credentials",
      password: "should-not-be-stored",
      app: "admin",
    },
    { "x-nf-client-connection-ip": "203.0.113.9", "user-agent": "FloorTest" },
  );
  assert.equal(row.identifier, "1111");
  assert.deepEqual(row.sign_in_emails, ["1111@staff.floor.local"]);
  assert.equal(row.error_code, "invalid_credentials");
  assert.equal(row.ip, "203.0.113.9");
  assert.equal(row.app, "admin");
  assert.equal("password" in row, false);
  assert.equal(JSON.stringify(row).includes("should-not-be-stored"), false);
});

test("blank identifiers are rejected and unknown apps are ignored", () => {
  assert.throws(() => loginAttemptRow({ identifier: "  " }), /identifier_required/);
  const row = loginAttemptRow({ identifier: "brooke", app: "other" }, {});
  assert.equal(row.app, null);
});

test("client IP prefers the Netlify connection header", () => {
  assert.equal(
    clientIp({ "x-forwarded-for": "198.51.100.2, 10.0.0.1", "x-nf-client-connection-ip": "203.0.113.4" }),
    "203.0.113.4",
  );
});
