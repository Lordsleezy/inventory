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

const account = await netlify("/accounts/paulggreen15");
const accountBody = account.body && typeof account.body === "object" ? account.body : {};
console.log(JSON.stringify({
  account_status: account.status,
  account_keys: accountBody && typeof accountBody === "object" ? Object.keys(accountBody).sort() : [],
  type: accountBody.type_name || accountBody.type || null,
  capabilities_keys: accountBody.capabilities && typeof accountBody.capabilities === "object" ? Object.keys(accountBody.capabilities).sort() : [],
}));

for (const site of SITES) {
  const info = await netlify(`/sites/${site.id}`);
  const siteBody = info.body && typeof info.body === "object" ? info.body : {};
  console.log(JSON.stringify({
    site: site.name,
    site_status: info.status,
    site_name: siteBody.name || null,
    account: siteBody.account_slug || null,
    site_state: siteBody.state || null,
    stop_builds: siteBody.build_settings?.stop_builds ?? siteBody.stop_builds ?? null,
    published_commit: String(siteBody.published_deploy?.commit_ref || "").slice(0, 8) || null,
    published_state: siteBody.published_deploy?.state || null,
    site_keys: Object.keys(siteBody).sort(),
    build_settings_keys: siteBody.build_settings && typeof siteBody.build_settings === "object" ? Object.keys(siteBody.build_settings).sort() : [],
  }));
  const builds = await netlify(`/sites/${site.id}/builds?per_page=5`);
  const buildRows = Array.isArray(builds.body) ? builds.body : [];
  console.log(JSON.stringify({
    site: site.name,
    builds_status: builds.status,
    builds: buildRows.slice(0, 5).map((row) => ({
      id: row.id || null,
      deploy: row.deploy_id || null,
      done: row.done ?? null,
      error: row.error || null,
      sha: String(row.sha || "").slice(0, 8) || null,
      created_at: row.created_at || null,
    })),
    builds_error: builds.status === 200 ? null : builds.body,
  }));

  const env = await netlify(`/sites/${site.id}/env`);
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
      const detail = await netlify(`/deploys/${deploy.id}`);
      const body = detail.body && typeof detail.body === "object" ? detail.body : {};
      console.log(JSON.stringify({
        site: site.name,
        deploy_detail_status: detail.status,
        deploy_keys: body && typeof body === "object" ? Object.keys(body).sort() : [],
        error_message: body.error_message || null,
        summary_status: body.summary?.status || null,
        summary_messages: Array.isArray(body.summary?.messages)
          ? body.summary.messages.slice(0, 8).map((row) => ({
              type: row.type || null,
              title: row.title || null,
              description: String(row.description || "").slice(0, 240),
            }))
          : null,
        title: body.title || null,
        branch: body.branch || null,
        context: body.context || null,
        skipped: body.skipped ?? null,
        deploy_time: body.deploy_time ?? null,
        created_at: body.created_at || null,
        updated_at: body.updated_at || null,
        plugin_state: body.plugin_state || null,
        build_id: body.build_id || deploy.build_id || null,
        deploy_url: body.deploy_url || body.url || null,
        admin_url: body.admin_url || null,
      }));
      const buildId = body.build_id || deploy.build_id;
      if (buildId) {
        const build = await netlify(`/builds/${buildId}`);
        console.log(JSON.stringify({
          site: site.name,
          build_status: build.status,
          build_error: typeof build.body === "object" ? (build.body?.error || null) : String(build.body || "").slice(0, 240),
          build_done: typeof build.body === "object" ? build.body?.done ?? null : null,
        }));
      }
      for (const path of [`/deploys/${deploy.id}/log`, `/builds/${buildId}/log`]) {
        if (path.includes("null") || path.includes("undefined")) continue;
        const log = await netlify(path);
        const text = typeof log.body === "string" ? log.body : JSON.stringify(log.body);
        console.log(JSON.stringify({
          site: site.name,
          log_path: path.replace(deploy.id, "deploy").replace(String(buildId), "build"),
          log_status: log.status,
          log_head: String(text || "").replace(/\s+/g, " ").slice(0, 300),
        }));
      }
    }
  }
}
