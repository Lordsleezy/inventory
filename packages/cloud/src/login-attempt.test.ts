import assert from "node:assert/strict";
import { test } from "node:test";
import { reportFailedLogin } from "./login-attempt.ts";

test("failed login reports never include the password", async () => {
  const calls: { url: string; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body || "") });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    reportFailedLogin({
      identifier: "1111",
      signInEmails: ["1111@employees.floor.local"],
      error: { message: "Invalid login credentials", code: "invalid_credentials" },
      app: "pos",
      url: "https://example.test/login-attempt",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://example.test/login-attempt");
    assert.match(calls[0].body, /"identifier":"1111"/);
    assert.equal(calls[0].body.includes("password"), false);
  } finally {
    globalThis.fetch = original;
  }
});
