/**
 * Live checks for the Floor functions site.
 * Reports whether functions can read their environment. Never prints secret values.
 */
import { inFunctionsScope } from "../lib/deploy-guard.mjs";

export const FUNCTIONS_BASE = "https://inventoryobi.netlify.app";
export const FUNCTIONS_SITE_ID = "458b95f4-4adb-4721-97bc-400f8bb97597";

export function envProbeHealthy(status, body) {
  const text = String(body || "");
  if (/Missing env\b/.test(text)) return false;
  // login-attempt reaches this only after the service client is created.
  if (status === 400 && /identifier_required/.test(text)) return true;
  return false;
}

export async function probeFunctionsEnv(fetchImpl = fetch, base = FUNCTIONS_BASE) {
  const url = `${String(base).replace(/\/$/, "")}/.netlify/functions/login-attempt`;
  let last = { ok: false, status: 0, detail: "no_response" };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      const body = await response.text();
      const ok = envProbeHealthy(response.status, body);
      last = {
        ok,
        status: response.status,
        detail: ok ? "functions_env_ok" : summarizeProbe(response.status, body),
      };
      if (ok) return last;
    } catch (err) {
      last = { ok: false, status: 0, detail: String(err?.message || err).slice(0, 160) };
    }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return last;
}

function summarizeProbe(status, body) {
  const text = String(body || "").replace(/\s+/g, " ").slice(0, 180);
  if (/Missing env ([A-Z0-9_]+)/.test(text)) {
    return `missing_env:${text.match(/Missing env ([A-Z0-9_]+)/)[1]}`;
  }
  return `unexpected_probe:${status}:${text}`;
}

export function summarizeEnvKeys(rows, required) {
  const byKey = new Map((rows || []).map((row) => [row.key, row]));
  const missing = [];
  const wrongScope = [];
  const empty = [];
  for (const key of required || []) {
    const row = byKey.get(key);
    if (!row) {
      missing.push(key);
      continue;
    }
    if (!inFunctionsScope(row.scopes)) wrongScope.push(key);
    if (!row.has_value) empty.push(key);
  }
  return { missing, wrongScope, empty, present: (required || []).length - missing.length };
}

export function envRowsFromApi(payload) {
  const list = Array.isArray(payload) ? payload : [];
  return list.map((row) => {
    const values = Array.isArray(row.values) ? row.values : [];
    const production = values.find((item) => item.context === "production" || item.context === "all" || item.context === "branch-deploy") || values[0];
    const raw = production?.value ?? row.value ?? "";
    return {
      key: row.key,
      scopes: row.scopes || [],
      has_value: String(raw || "").length > 0,
    };
  });
}
