import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assessChecks, classifyDeploy, migrationsFromPushOutput, prTitlesFromLog, REQUIRED_CHECK_NAMES } from "./release/plan.mjs";
import { mergePlan } from "./release/merge-open-prs.mjs";
import { RELEASE_CRON, RELEASE_HOUR, isReleaseWindow } from "./release/schedule.mjs";
import { EBAY_SYNC_CRON, isEbaySyncWindow } from "../netlify/lib/ebay-sync-schedule.mjs";
import { sitesForFiles } from "./release/sites.mjs";
import { envProbeHealthy, envRowsFromApi, summarizeEnvKeys } from "./release/function-health.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("daily release schedule is paused and the old clock stays 6 Pacific", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/daily-release.yml"), "utf8");
  assert.doesNotMatch(workflow, /schedule:/);
  assert.doesNotMatch(workflow, new RegExp(RELEASE_CRON.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(workflow, /Daily release is paused/);
  assert.equal(RELEASE_HOUR, 6);
  assert.equal(isReleaseWindow(new Date("2026-07-01T13:30:00Z")), true);
  assert.equal(isReleaseWindow(new Date("2026-07-01T14:30:00Z")), false);
  assert.equal(isReleaseWindow(new Date("2026-01-15T14:10:00Z")), true);
  assert.equal(isReleaseWindow(new Date("2026-01-15T13:10:00Z")), false);
  assert.equal(isReleaseWindow(new Date("2026-11-02T14:05:00Z")), true);
  assert.equal(isReleaseWindow(new Date("2026-10-30T13:00:00Z")), true);
});

test("daily release merges ready green master pull requests and waits on the rest", () => {
  const green = REQUIRED_CHECK_NAMES.map((name) => ({
    name,
    status: "COMPLETED",
    conclusion: "SUCCESS",
    startedAt: "2026-12-29T12:00:00Z",
  }));
  const plan = mergePlan([
    { number: 12, title: "later", isDraft: false, baseRefName: "master", mergeable: "MERGEABLE", statusCheckRollup: green },
    { number: 4, title: "draft", isDraft: true, baseRefName: "master", mergeable: "MERGEABLE", statusCheckRollup: green },
    { number: 8, title: "conflict", isDraft: false, baseRefName: "master", mergeable: "CONFLICTING", statusCheckRollup: green },
    { number: 9, title: "other base", isDraft: false, baseRefName: "release", mergeable: "MERGEABLE", statusCheckRollup: green },
    { number: 3, title: "ready", isDraft: false, baseRefName: "master", mergeable: "MERGEABLE", statusCheckRollup: green },
    { number: 6, title: "pending", isDraft: false, baseRefName: "master", mergeable: "UNKNOWN", statusCheckRollup: [], updatedAt: "2026-12-29T12:00:00Z" },
    { number: 7, title: "stale missing", isDraft: false, baseRefName: "master", mergeable: "MERGEABLE", statusCheckRollup: [], updatedAt: "2026-01-01T12:00:00Z" },
  ]);
  assert.deepEqual(plan.merge.map((pr) => pr.number), [3, 12]);
  assert.equal(plan.skip.find((pr) => pr.number === 4).reason, "draft");
  assert.equal(plan.skip.find((pr) => pr.number === 8).reason, "conflicts with master");
  assert.equal(plan.skip.find((pr) => pr.number === 6).retry, true);
  assert.equal(plan.skip.find((pr) => pr.number === 7).retry, false);
  const promote = readFileSync(path.join(root, "scripts/release/promote.mjs"), "utf8");
  assert.match(promote, /if \(reason === "schedule"\) \{\n    await mergeOpenPullRequests\(\);/);
  assert.match(promote, /"pr", "view"/);
  const daily = readFileSync(path.join(root, ".github/workflows/daily-release.yml"), "utf8");
  const manual = readFileSync(path.join(root, ".github/workflows/release-now.yml"), "utf8");
  assert.doesNotMatch(daily, /schedule:/);
  assert.match(daily, /Daily release is paused/);
  // The reusable promote workflow requests this permission, so the manual
  // caller must grant it or Release now fails before any job starts.
  // promote.mjs still merges open pull requests only when reason is schedule.
  assert.match(manual, /pull-requests: write/);
});

test("eBay sync wakes for both Pacific offsets and runs only at 10 AM and 10 PM", () => {
  const toml = readFileSync(path.join(root, "netlify.toml"), "utf8");
  assert.match(toml, new RegExp(EBAY_SYNC_CRON.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(isEbaySyncWindow(new Date("2026-07-01T17:00:00Z")), true);
  assert.equal(isEbaySyncWindow(new Date("2026-07-01T05:00:00Z")), true);
  assert.equal(isEbaySyncWindow(new Date("2026-07-01T18:00:00Z")), false);
  assert.equal(isEbaySyncWindow(new Date("2026-01-15T18:00:00Z")), true);
  assert.equal(isEbaySyncWindow(new Date("2026-01-15T06:00:00Z")), true);
  assert.equal(isEbaySyncWindow(new Date("2026-01-15T17:00:00Z")), false);
  assert.equal(isEbaySyncWindow(new Date("2026-01-15T05:00:00Z")), false);
});

test("required CI names are the sql-tests jobs", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/sql-tests.yml"), "utf8");
  for (const name of REQUIRED_CHECK_NAMES) assert.match(workflow, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("CI assessment waits on pending and rejects failures", () => {
  const names = REQUIRED_CHECK_NAMES;
  const runs = names.map((name) => ({ name, status: "completed", conclusion: "success", started_at: "2026-10-30T12:00:00Z" }));
  assert.equal(assessChecks(runs).ok, true);
  runs[0] = { ...runs[0], status: "in_progress", conclusion: null };
  const pending = assessChecks(runs);
  assert.equal(pending.ok, false);
  assert.equal(pending.pending.length, 1);
  const older = { name: names[1], status: "completed", conclusion: "failure", started_at: "2026-10-30T11:00:00Z" };
  const newer = { name: names[1], status: "completed", conclusion: "success", started_at: "2026-10-30T12:30:00Z" };
  const mixed = assessChecks([older, newer, runs[0], runs[2]]);
  assert.deepEqual(mixed.failed, []);
});

test("ignore skips and path filters", () => {
  assert.equal(classifyDeploy({ state: "error", error_message: "Canceled build due to no content change" }), "skipped");
  assert.equal(classifyDeploy({ state: "ready" }), "deployed");
  assert.equal(classifyDeploy({ state: "building" }), "pending");
  assert.equal(classifyDeploy({ state: "error", error_message: "build failed" }), "failed");
  const admin = sitesForFiles(["apps/admin/netlify.toml", "AGENTS.md"]);
  assert.deepEqual(admin.map((site) => site.name), ["openbox-floor-admin"]);
  const both = sitesForFiles(["shared/foo.js", "package.json"]);
  assert.equal(both.length, 2);
  assert.equal(sitesForFiles(["AGENTS.md", ".github/workflows/daily-release.yml"]).length, 0);
});

function ignoreCommand(file) {
  const text = readFileSync(path.join(root, file), "utf8");
  const match = text.match(/ignore = '([^']+)'/);
  assert.ok(match, `${file} ignore command`);
  return match[1];
}

function runIgnore(command, cached, commit) {
  const result = spawnSync("bash", ["-lc", command], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CACHED_COMMIT_REF: cached, COMMIT_REF: commit },
  });
  return result.status;
}

test("Netlify ignore builds when the cache commit is missing or unchanged", () => {
  const admin = ignoreCommand("apps/admin/netlify.toml");
  const functions = ignoreCommand("netlify.toml");
  const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  assert.equal(runIgnore(admin, "", commit), 1);
  assert.equal(runIgnore(admin, commit, commit), 1);
  assert.equal(runIgnore(functions, "", commit), 1);
  assert.equal(runIgnore(functions, commit, commit), 1);
});

test("function env probe treats a missing setting as down", () => {
  assert.equal(envProbeHealthy(500, '{"error":"Missing env SUPABASE_URL"}'), false);
  assert.equal(envProbeHealthy(400, '{"error":"identifier_required"}'), true);
  assert.equal(envProbeHealthy(200, '{"ok":true}'), false);
});

test("function env summary names missing keys and never needs a secret value", () => {
  const rows = envRowsFromApi([
    { key: "SUPABASE_URL", scopes: ["builds"], values: [{ context: "production", value: "https://example.supabase.co" }] }, // pragma: allowlist secret
    { key: "CONNECTIONS_KEY", scopes: ["functions"], values: [{ context: "production", value: "" }] }, // pragma: allowlist secret
  ]);
  const summary = summarizeEnvKeys(rows, ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE", "CONNECTIONS_KEY"]);
  assert.deepEqual(summary.missing, ["SUPABASE_SERVICE_ROLE"]);
  assert.deepEqual(summary.wrongScope, ["SUPABASE_URL"]);
  assert.deepEqual(summary.empty, ["CONNECTIONS_KEY"]);
  assert.equal(JSON.stringify(summary).includes("https://example.supabase.co"), false);
});

test("migration names and PR titles", () => {
  const text = "Would push these migrations:\n • 20261030120000_release_note.sql\nRemote database is up to date.\n";
  assert.deepEqual(migrationsFromPushOutput(text), ["20261030120000_release_note.sql"]);
  assert.deepEqual(migrationsFromPushOutput("Remote database is up to date."), []);
  const log = "Merge pull request #204 from Lordsleezy/codex/daily-release\nPublish from the release branch\n---\nFix a typo in a comment\n---\n";
  assert.deepEqual(prTitlesFromLog(log), ["#204 Publish from the release branch", "Fix a typo in a comment"]);
});
