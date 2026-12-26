#!/usr/bin/env node
/**
 * Read-only Netlify diagnosis for the Floor sites.
 * Prints environment variable names and scopes. Never prints values.
 */
const token = process.env.NETLIFY_AUTH_TOKEN;
if (!token) {
  console.error("NETLIFY_AUTH_TOKEN is not set");
  process.exit(1);
}

const SITES = [
  { name: "inventoryobi", id: "458b95f4-4adb-4721-97bc-400f8bb97597" },
  { name: "openbox-floor-admin", id: "d2dd687e-3e46-4bc2-87e0-8be04affec41" },
];

const REQUIRED = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE",
  "SUPABASE_ANON_KEY",
  "CONNECTIONS_KEY",
  "EBAY_CLIENT_ID",
  "EBAY_CLIENT_SECRET",
  "VITE_SUPABASE_URL",
  "VITE_SUPABASE_ANON_KEY",
];

async function netlify(path) {
  const res = await fetch(`https://api.netlify.com/api/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text.slice(0, 300); }
  return { status: res.status, body };
}

function summarizeEnv(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byKey = new Map(list.map((row) => [row.key, row]));
  const required = REQUIRED.map((key) => {
    const row = byKey.get(key);
    if (!row) return { key, present: false };
    const values = Array.isArray(row.values) ? row.values : [];
    const production = values.find((item) => item.context === "production" || item.context === "all") || values[0];
    return {
      key,
      present: true,
      scopes: row.scopes || [],
      has_value: String(production?.value || row.value || "").length > 0,
      secret: Boolean(row.is_secret),
    };
  });
  return {
    count: list.length,
    keys: list.map((row) => row.key).sort(),
    required,
  };
}

for (const site of SITES) {
  const info = await netlify(`/sites/${site.id}`);
  console.log(JSON.stringify({
    site: site.name,
    site_status: info.status,
    site_name: info.body?.name || null,
    account: info.body?.account_slug || null,
  }));

  const account = info.body?.account_slug || info.body?.account_id;
  const env = account
    ? await netlify(`/accounts/${encodeURIComponent(account)}/env?site_id=${site.id}`)
    : { status: 0, body: { error: "missing_account" } };
  console.log(JSON.stringify({
    site: site.name,
    env_status: env.status,
    env: env.status === 200 ? summarizeEnv(env.body) : { error: env.body },
  }));

  const deploys = await netlify(`/sites/${site.id}/deploys?per_page=3`);
  const recent = Array.isArray(deploys.body) ? deploys.body : [];
  for (const deploy of recent) {
    console.log(JSON.stringify({
      site: site.name,
      deploy: deploy.id,
      state: deploy.state,
      commit: String(deploy.commit_ref || "").slice(0, 8),
      created_at: deploy.created_at,
      error_message: deploy.error_message || null,
      summary: deploy.summary?.status || null,
    }));
    if (deploy.state === "error") {
      const builds = await netlify(`/sites/${site.id}/builds?per_page=5`);
      const match = Array.isArray(builds.body)
        ? builds.body.find((row) => row.deploy_id === deploy.id) || builds.body[0]
        : null;
      console.log(JSON.stringify({
        site: site.name,
        builds_status: builds.status,
        build_error: match?.error || null,
        build_done: match?.done ?? null,
        build_sha: match?.sha ? String(match.sha).slice(0, 8) : null,
      }));
    }
  }
}
