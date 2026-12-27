import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("dropship live sync is scheduled on Netlify and GitHub jobs fail without Supabase env", () => {
  const toml = readFileSync(new URL("../../../netlify.toml", import.meta.url), "utf8");
  assert.match(toml, /\[functions\."dropship-live-sync"\]/);
  assert.match(toml, /schedule = "35 \* \* \* \*"/);
  const catalog = readFileSync(new URL("../../../scripts/dropship-catalog-import.mjs", import.meta.url), "utf8");
  const stock = readFileSync(new URL("../../../scripts/dropship-listed-stock.mjs", import.meta.url), "utf8");
  assert.match(catalog, /SUPABASE_SERVICE_ROLE/);
  assert.match(catalog, /process\.exit\(1\)/);
  assert.match(stock, /process\.exit\(1\)/);
  assert.doesNotMatch(catalog, /skipped: "missing_supabase_env"/);
  assert.doesNotMatch(stock, /skipped: "missing_supabase_env"/);
});
