/**
 * Store and list failed Floor sign-ins.
 *   POST { identifier, signInEmails, errorCode, errorMessage, app }  public, no password
 *   POST { action: "list" }  admin only
 */
import { json, corsHeaders, serviceClient } from "../lib/server.mjs";
import { portalAdminFromEvent } from "../lib/portal-auth.mjs";
import { loginAttemptRow, publicLoginAttempt } from "../lib/login-attempt.mjs";
import { wrapHandler, asNetlifyFunction } from "../lib/floor-log.mjs";

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;

async function handle(event) {
  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers: corsHeaders(), body: "" };
  if (event.httpMethod !== "POST") return json(405, { error: "post_only" });

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return json(400, { error: "invalid_json" });
  }

  const sb = serviceClient();
  if (body.action === "list") {
    try {
      await portalAdminFromEvent(event, body.store_id);
    } catch (err) {
      return json(err.status || 401, { error: err.message });
    }
    const limit = Math.min(100, Math.max(1, Number(body.limit) || 50));
    const { data, error } = await sb
      .from("login_attempts")
      .select("id,created_at,identifier,sign_in_emails,error_code,error_message,ip,user_agent,app")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) return json(500, { error: error.message });
    return json(200, { attempts: (data || []).map(publicLoginAttempt) });
  }

  let row;
  try {
    row = loginAttemptRow(body, event.headers || {});
  } catch (err) {
    return json(err.status || 400, { error: err.message });
  }

  if (row.ip) {
    const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
    const { count, error: countError } = await sb
      .from("login_attempts")
      .select("id", { count: "exact", head: true })
      .eq("ip", row.ip)
      .gte("created_at", since);
    if (countError) return json(500, { error: countError.message });
    if ((count || 0) >= RATE_MAX) return json(429, { error: "too_many_reports" });
  }

  const { error } = await sb.from("login_attempts").insert(row);
  if (error) return json(500, { error: error.message });
  return json(200, { ok: true });
}

export const invoke = wrapHandler("login-attempt", async (event) => {
  try {
    return await handle(event);
  } catch (err) {
    return json(err.status || 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

export default asNetlifyFunction(invoke);
