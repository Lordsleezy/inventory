#!/usr/bin/env node
/**
 * Promote origin/master onto origin/release.
 * Live migrations run before the branch moves. Release is fast-forwarded only.
 *
 *   RELEASE_REASON=schedule node scripts/release/promote.mjs
 *   RELEASE_REASON=manual   node scripts/release/promote.mjs
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { git, gitOut } from "./git.mjs";
import { sendReleaseMail } from "./mail.mjs";
import { assessChecks, classifyDeploy, migrationsFromPushOutput, prTitlesFromLog, redact, REQUIRED_CHECK_NAMES } from "./plan.mjs";
import { readAdminBuild, verifyAdminLive } from "./verify-live.mjs";
import { isReleaseWindow } from "./schedule.mjs";
import { mergePlan } from "./merge-open-prs.mjs";
import { MASTER_BRANCH, PREVIOUS_TAG, PROJECT_REF, RELEASE_BRANCH, SITES, sitesForFiles } from "./sites.mjs";
import { FUNCTIONS_SITE_ID, envRowsFromApi, probeFunctionsEnv, summarizeEnvKeys } from "./function-health.mjs";
import { loadManifest } from "../lib/deploy-guard.mjs";

const reason = process.env.RELEASE_REASON || "manual";
const repo = process.env.GITHUB_REPOSITORY || "Lordsleezy/inventory";
const CI_WAIT_MS = 40 * 60 * 1000;
const NETLIFY_WAIT_MS = 20 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function run(cmd, args, { allowFailure = false } = {}) {
  const result = spawnSync(cmd, args, { encoding: "utf8" });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`${cmd} ${args.join(" ")} failed:\n${redact(output).slice(0, 4000)}`);
  }
  return { status: result.status ?? 1, output };
}

async function fail(subject, text) {
  console.error(subject);
  console.error(text);
  try {
    await sendReleaseMail({ subject, text });
  } catch (err) {
    console.error(`email failed: ${redact(err?.message || err)}`);
  }
  process.exit(1);
}

function ghJson(path) {
  const result = run("gh", ["api", path]);
  return JSON.parse(result.output);
}

function listOpenPullRequests() {
  const listed = run("gh", [
    "pr", "list",
    "--repo", repo,
    "--state", "open",
    "--limit", "200",
    "--json", "number,title,isDraft,baseRefName,updatedAt",
  ]);
  return JSON.parse(listed.output || "[]").map((pr) => {
    if (pr.isDraft || pr.baseRefName !== "master") return pr;
    const detail = run("gh", [
      "pr", "view", String(pr.number),
      "--repo", repo,
      "--json", "number,title,isDraft,baseRefName,mergeable,statusCheckRollup,updatedAt",
    ]);
    return JSON.parse(detail.output);
  });
}

async function mergeOpenPullRequests() {
  const failedMerge = new Set();
  const deadline = Date.now() + CI_WAIT_MS;
  while (Date.now() < deadline) {
    const plan = mergePlan(listOpenPullRequests());
    const next = plan.merge.find((pr) => !failedMerge.has(pr.number));
    if (next) {
      const merged = run("gh", ["pr", "merge", String(next.number), "--repo", repo, "--merge"], { allowFailure: true });
      if (merged.status === 0) {
        console.log(`merged PR #${next.number}: ${next.title}`);
        await sleep(5_000);
        continue;
      }
      failedMerge.add(next.number);
      console.log(`could not merge PR #${next.number}: ${redact(merged.output).slice(0, 500)}`);
      continue;
    }
    const waiting = plan.skip.filter((item) => item.retry && !failedMerge.has(item.number));
    if (waiting.length) {
      console.log(`waiting on ${waiting.length} open pull request(s): ${waiting.map((item) => `#${item.number}`).join(", ")}`);
      await sleep(30_000);
      continue;
    }
    for (const skipped of plan.skip) console.log(`skip PR #${skipped.number}: ${skipped.reason}`);
    for (const number of failedMerge) console.log(`skip PR #${number}: merge failed`);
    return;
  }
  const leftover = mergePlan(listOpenPullRequests());
  for (const skipped of leftover.skip) console.log(`skip PR #${skipped.number}: ${skipped.reason}`);
  for (const pr of leftover.merge) console.log(`skip PR #${pr.number}: still open when the merge wait ended`);
}

async function checksFor(sha) {
  const runs = [];
  for (let page = 1; page <= 5; page += 1) {
    const data = ghJson(`repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`);
    const batch = data.check_runs || [];
    runs.push(...batch);
    if (batch.length < 100) break;
  }
  return assessChecks(runs, REQUIRED_CHECK_NAMES);
}

async function waitForChecks(sha) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < CI_WAIT_MS) {
    last = await checksFor(sha);
    if (last.ok || last.failed.length) return last;
    console.log(`CI not green yet for ${sha.slice(0, 7)}: pending=${last.pending.join(",") || "-"} missing=${last.missing.join(",") || "-"}`);
    await sleep(30_000);
  }
  return last;
}

function changedFiles(from, to) {
  const out = gitOut(["diff", "--name-only", from, to]);
  return out ? out.split(/\n/).filter(Boolean) : [];
}

function titles(from, to) {
  const log = gitOut(["log", "--format=%s%n%b%n---", `${from}..${to}`]);
  return prTitlesFromLog(log);
}

async function pushMigrations() {
  const args = ["supabase", "db", "push", "--project-ref", PROJECT_REF, "--yes", "--skip-vault"];
  const dry = run("npx", ["--no-install", ...args, "--dry-run"]);
  console.log(redact(dry.output));
  const planned = migrationsFromPushOutput(dry.output);
  const apply = run("npx", ["--no-install", ...args]);
  console.log(redact(apply.output));
  const applied = migrationsFromPushOutput(apply.output);
  return applied.length ? applied : planned;
}

function fastForward(sha) {
  const pushed = git(["push", "origin", `${sha}:refs/heads/${RELEASE_BRANCH}`], { allowFailure: true });
  if (pushed.status !== 0) {
    throw new Error(`fast-forward of ${RELEASE_BRANCH} refused:\n${redact(pushed.stderr || pushed.stdout)}`);
  }
}

function pointPreviousTag(sha) {
  const pushed = git(["push", "origin", `${sha}:refs/tags/${PREVIOUS_TAG}`, "--force"], { allowFailure: true });
  if (pushed.status !== 0) {
    throw new Error(`could not record previous release tag:\n${redact(pushed.stderr || pushed.stdout)}`);
  }
}

async function netlifyDeploys(siteId) {
  const token = process.env.NETLIFY_AUTH_TOKEN;
  if (!token) throw new Error("NETLIFY_AUTH_TOKEN is not set");
  const res = await fetch(`https://api.netlify.com/api/v1/sites/${siteId}/deploys?per_page=20`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`netlify deploys ${res.status}`);
  return res.json();
}

async function triggerNetlifyBuild(siteId, { clearCache = true } = {}) {
  const token = process.env.NETLIFY_AUTH_TOKEN;
  if (!token) throw new Error("NETLIFY_AUTH_TOKEN is not set");
  const res = await fetch(`https://api.netlify.com/api/v1/sites/${siteId}/builds`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ clear_cache: clearCache }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`netlify build trigger ${res.status}: ${redact(body).slice(0, 400)}`);
  }
  return res.json();
}

/** Admin must always publish master after release — Netlify may skip when apps/admin did not change. */
async function netlifyJson(apiPath) {
  const token = process.env.NETLIFY_AUTH_TOKEN;
  if (!token) throw new Error("NETLIFY_AUTH_TOKEN is not set");
  const res = await fetch(`https://api.netlify.com/api/v1${apiPath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`netlify ${apiPath} ${res.status}`);
  return res.json();
}

async function describeFunctionsEnv() {
  try {
    const site = await netlifyJson(`/sites/${FUNCTIONS_SITE_ID}`);
    const account = site.account_slug || site.account_name;
    if (!account) return "env_list_unavailable";
    const payload = await netlifyJson(`/accounts/${encodeURIComponent(account)}/env?site_id=${FUNCTIONS_SITE_ID}`);
    const manifest = loadManifest(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."));
    const summary = summarizeEnvKeys(envRowsFromApi(payload), manifest.required_env || []);
    const bits = [];
    if (summary.missing.length) bits.push(`missing ${summary.missing.join(",")}`);
    if (summary.wrongScope.length) bits.push(`not_in_functions_scope ${summary.wrongScope.join(",")}`);
    if (summary.empty.length) bits.push(`empty ${summary.empty.join(",")}`);
    if (!bits.length) bits.push(`required env keys present (${summary.present})`);
    return bits.join("; ");
  } catch (err) {
    return `env_list_failed:${String(err?.message || err).slice(0, 160)}`;
  }
}

async function ensureFunctionsEnv(sha) {
  let probe = await probeFunctionsEnv();
  if (probe.ok) {
    console.log("functions env verified");
    return probe;
  }
  const envNote = await describeFunctionsEnv();
  console.log(`functions cannot read env (${probe.detail}); ${envNote}`);
  console.log("triggering Netlify rebuild for functions (inventoryobi)");
  const startedMs = Date.now();
  await triggerNetlifyBuild(FUNCTIONS_SITE_ID, { clearCache: true });
  const site = SITES.find((row) => row.id === FUNCTIONS_SITE_ID);
  const siteResults = await waitForSites(sha, site ? [site] : [], startedMs);
  const state = site ? siteResults[site.name]?.state : "pending";
  if (state !== "deployed" && state !== "skipped") {
    throw new Error(`functions rebuild did not publish (${state || "unknown"})`);
  }
  probe = await probeFunctionsEnv();
  if (!probe.ok) {
    throw new Error(`functions still cannot read env after rebuild (${probe.detail}; ${envNote})`);
  }
  console.log("functions env verified after rebuild");
  return probe;
}

function adminPathsChanged(fromSha, toSha) {
  if (!fromSha || !toSha) return true;
  try {
    return sitesForFiles(changedFiles(fromSha, toSha)).some((site) => site.name === "openbox-floor-admin");
  } catch {
    return true;
  }
}

async function ensureAdminLive(sha, startedMs) {
  const adminSite = SITES.find((site) => site.name === "openbox-floor-admin");
  if (!adminSite) throw new Error("openbox-floor-admin is not configured");
  try {
    return await verifyAdminLive(sha);
  } catch (first) {
    const live = await readAdminBuild().catch(() => null);
    if (live?.sha && !adminPathsChanged(live.sha, sha)) {
      console.log(`admin paths unchanged since ${live.sha.slice(0, 7)}; keeping that admin build for release ${sha.slice(0, 7)}`);
      return live;
    }
    console.log(`admin build.json does not match ${sha.slice(0, 7)}; triggering Netlify rebuild`);
    await triggerNetlifyBuild(adminSite.id);
    const deadline = Date.now() + NETLIFY_WAIT_MS;
    while (Date.now() < deadline) {
      await sleep(20_000);
      try {
        return await verifyAdminLive(sha);
      } catch {
        const deploys = await netlifyDeploys(adminSite.id);
        const deploy = matchingDeploy(deploys, sha, startedMs);
        const kind = classifyDeploy(deploy);
        if (kind === "failed") {
          throw new Error(`admin rebuild failed after live mismatch: ${redact(first.message)}`);
        }
        if (kind !== "deployed") continue;
      }
    }
    throw first;
  }
}

function matchingDeploy(deploys, sha, notBeforeMs) {
  return (deploys || []).find((deploy) => {
    if (deploy.context && deploy.context !== "production") return false;
    if (!String(deploy.commit_ref || "").startsWith(sha)) return false;
    const created = Date.parse(deploy.created_at || 0);
    return !notBeforeMs || created >= notBeforeMs - 15_000;
  });
}

async function waitForSites(sha, expected, startedMs) {
  const deadline = Date.now() + NETLIFY_WAIT_MS;
  const results = Object.fromEntries(SITES.map((site) => [site.name, { site, state: "pending" }]));
  while (Date.now() < deadline) {
    let waiting = false;
    for (const site of SITES) {
      const deploys = await netlifyDeploys(site.id);
      const deploy = matchingDeploy(deploys, sha, startedMs);
      const wanted = expected.some((item) => item.name === site.name);
      let kind = classifyDeploy(deploy);
      if (!wanted && !deploy) {
        results[site.name] = { site, state: "skipped", deploy: null };
        continue;
      }
      // Netlify records a custom ignore skip as state error, and this token cannot read the build log.
      // If this release did not touch the site, keep the deploy that is already published.
      if (!wanted && kind === "failed") kind = "skipped";
      results[site.name] = { site, state: kind, deploy, wanted };
      if (kind === "pending") waiting = true;
    }
    if (!waiting && SITES.every((site) => results[site.name].state !== "pending")) return results;
    await sleep(20_000);
  }
  return results;
}

async function main() {
  if (reason === "schedule" && !isReleaseWindow(new Date())) {
    console.log("Skipping. This UTC wake-up is not 6:00 America/Los_Angeles.");
    return;
  }

  if (reason === "schedule") {
    await mergeOpenPullRequests();
  }

  git(["fetch", "origin", MASTER_BRANCH]);
  git(["fetch", "origin", RELEASE_BRANCH], { allowFailure: true });
  const releaseRef = git(["rev-parse", "--verify", `origin/${RELEASE_BRANCH}`], { allowFailure: true });
  if (releaseRef.status !== 0) {
    await fail(
      "[Floor] Release aborted: release branch missing",
      "origin/release does not exist, so production was not moved and no migrations were applied.",
    );
  }
  const releaseSha = releaseRef.stdout.trim();
  const masterSha = gitOut(["rev-parse", `origin/${MASTER_BRANCH}`]);
  console.log(`master ${masterSha} release ${releaseSha}`);

  if (masterSha === releaseSha) {
    try {
      const live = await ensureAdminLive(masterSha, Date.now());
      const functions = await probeFunctionsEnv();
      const published = await netlifyJson(`/sites/${FUNCTIONS_SITE_ID}`);
      const functionsSha = String(published?.published_deploy?.commit_ref || "");
      if (functions.ok && functionsSha.startsWith(masterSha.slice(0, 7))) {
        console.log(`master and release are the same commit. Admin is live at ${live.sha.slice(0, 7)}. Functions are live at ${functionsSha.slice(0, 7)}.`);
        return;
      }
      console.log(`admin is live at ${live.sha.slice(0, 7)}, functions commit ${functionsSha.slice(0, 7) || "unknown"}, env ${functions.detail}.`);
    } catch (err) {
      console.log(`release already points at ${masterSha.slice(0, 7)}, but live check failed: ${redact(err?.message || err)}`);
    }
    const startedMs = Date.now();
    for (const site of SITES) {
      console.log(`triggering Netlify rebuild for ${site.name}`);
      await triggerNetlifyBuild(site.id);
    }
    const siteResults = await waitForSites(masterSha, SITES, startedMs);
    const bad = SITES.filter((site) => siteResults[site.name].state !== "deployed");
    if (bad.length) {
      await fail(
        "[Floor] Release failed: Netlify rebuild did not succeed",
        `release is already ${masterSha}. Rebuild did not publish every site.`,
      );
    }
    const live = await ensureAdminLive(masterSha, startedMs);
    console.log(`admin live verified: ${live.sha.slice(0, 7)} (${live.builtAt || "no date"})`);
    try {
      await ensureFunctionsEnv(masterSha);
    } catch (err) {
      await fail(
        "[Floor] Release failed: functions cannot read their environment",
        [
          `release is already ${masterSha}.`,
          redact(err?.message || err),
          "Label upload and the other Floor functions stay down until this check passes.",
        ].join("\n"),
      );
    }
    return;
  }

  const ancestor = git(["merge-base", "--is-ancestor", releaseSha, masterSha], { allowFailure: true });
  if (ancestor.status !== 0) {
    await fail(
      "[Floor] Release aborted: release has diverged",
      [
        "release is not an ancestor of master, so this job will not force-push.",
        `release ${releaseSha}`,
        `master  ${masterSha}`,
        "Fix the branches, then run Release now.",
      ].join("\n"),
    );
  }

  const checks = await waitForChecks(masterSha);
  if (!checks?.ok) {
    await fail(
      "[Floor] Release skipped: CI is not green",
      [
        `master ${masterSha} was not released. release is still ${releaseSha}.`,
        `missing: ${(checks?.missing || []).join(", ") || "none"}`,
        `pending: ${(checks?.pending || []).join(", ") || "none"}`,
        `failed: ${(checks?.failed || []).join(", ") || "none"}`,
        "No migrations were applied and release was not moved.",
      ].join("\n"),
    );
  }

  let migrations = [];
  try {
    migrations = await pushMigrations();
  } catch (err) {
    await fail(
      "[Floor] Release aborted: migration failed",
      [
        "Live migration failed. release was not moved and Netlify was not deployed.",
        `master ${masterSha}`,
        `release stayed at ${releaseSha}`,
        "",
        redact(err?.message || err),
      ].join("\n"),
    );
  }

  const files = changedFiles(releaseSha, masterSha);
  const expected = sitesForFiles(files);
  const notes = titles(releaseSha, masterSha);
  pointPreviousTag(releaseSha);
  const pushedAt = Date.now();
  try {
    fastForward(masterSha);
  } catch (err) {
    await fail(
      "[Floor] Release aborted: fast-forward failed",
      [
        "Migrations may already be applied. release was not moved.",
        `previous release tag points at ${releaseSha}`,
        redact(err?.message || err),
      ].join("\n"),
    );
  }

  let siteResults;
  try {
    siteResults = await waitForSites(masterSha, expected, pushedAt);
  } catch (err) {
    await fail(
      "[Floor] Release moved, Netlify status unknown",
      [
        `release is now ${masterSha}.`,
        "Use Roll back release if production looks wrong. Migrations are not rolled back automatically.",
        redact(err?.message || err),
      ].join("\n"),
    );
  }

  const lines = SITES.map((site) => {
    const row = siteResults[site.name];
    const wanted = expected.some((item) => item.name === site.name);
    return `${site.label}: ${row.state}${wanted ? "" : " (paths unchanged)"}`;
  });
  const bad = SITES.filter((site) => {
    const row = siteResults[site.name];
    const wanted = expected.some((item) => item.name === site.name);
    if (wanted) return row.state !== "deployed";
    return row.state === "failed" || row.state === "pending";
  });
  const summary = [
    `Release ${releaseSha.slice(0, 7)} → ${masterSha.slice(0, 7)} (${reason}).`,
    "",
    "Changes:",
    ...(notes.length ? notes.map((title) => `- ${title}`) : ["- (no pull request titles)"]),
    "",
    "Migrations applied:",
    ...(migrations.length ? migrations.map((name) => `- ${name}`) : ["- none"]),
    "",
    "Sites:",
    ...lines.map((line) => `- ${line}`),
  ].join("\n");

  if (bad.length) {
    await fail("[Floor] Release failed: Netlify deploy did not succeed", `${summary}\n\nrelease points at the new commit. Roll back release if you need the previous build. Migrations are not rolled back automatically.`);
  }

  try {
    const live = await ensureAdminLive(masterSha, pushedAt);
    console.log(`admin live verified: ${live.sha.slice(0, 7)} (${live.builtAt || "no date"})`);
  } catch (err) {
    await fail(
      "[Floor] Release failed: admin is not serving the new build",
      [
        summary,
        "",
        redact(err?.message || err),
        "release moved but admin.openboxindustries.com is not on this commit.",
        "Phones can still show an older bundle until the PWA updates — Restart app in Settings after admin matches.",
        "Roll back release if needed.",
      ].join("\n"),
    );
  }

  try {
    await ensureFunctionsEnv(masterSha);
  } catch (err) {
    await fail(
      "[Floor] Release failed: functions cannot read their environment",
      [
        summary,
        "",
        redact(err?.message || err),
        "Label upload and the other Floor functions stay down until this check passes.",
      ].join("\n"),
    );
  }

  await sendReleaseMail({ subject: `[Floor] Released ${masterSha.slice(0, 7)}`, text: summary });
  console.log(summary);
}

main().catch(async (err) => {
  await fail("[Floor] Release aborted", redact(err?.stack || err?.message || err));
});
