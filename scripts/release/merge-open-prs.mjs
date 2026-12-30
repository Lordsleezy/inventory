/**
 * Daily release picks up open pull requests before master is promoted.
 * A PR is merged only when it targets master, is ready, can merge cleanly,
 * and the required sql-tests checks are green. Anything else stays open.
 */
import { assessChecks, REQUIRED_CHECK_NAMES } from "./plan.mjs";

export function checkRunsFromRollup(rollup) {
  return (rollup || [])
    .filter((item) => item && (item.name || item.context))
    .map((item) => {
      const state = String(item.state || "").toUpperCase();
      const status = String(item.status || (state ? "completed" : "")).toLowerCase();
      const conclusion = String(
        item.conclusion || (state === "SUCCESS" ? "success" : state === "FAILURE" || state === "ERROR" ? "failure" : state === "PENDING" ? "" : item.state || ""),
      ).toLowerCase();
      return {
        name: item.name || item.context,
        status,
        conclusion,
        started_at: item.startedAt || item.started_at || "",
        completed_at: item.completedAt || item.completed_at || "",
      };
    });
}

export function skipReason(pr) {
  if (!pr || pr.baseRefName !== "master") return "base is not master";
  if (pr.isDraft) return "draft";
  if (pr.mergeable === "CONFLICTING") return "conflicts with master";
  if (pr.mergeable !== "MERGEABLE") return "mergeability is not confirmed";
  const checks = assessChecks(checkRunsFromRollup(pr.statusCheckRollup), REQUIRED_CHECK_NAMES);
  if (!checks.ok) {
    const bits = [
      checks.failed.length ? `failed ${checks.failed.join(", ")}` : "",
      checks.pending.length ? `pending ${checks.pending.join(", ")}` : "",
      checks.missing.length ? `missing ${checks.missing.join(", ")}` : "",
    ].filter(Boolean);
    return bits.join("; ") || "required checks are not green";
  }
  return null;
}

export function isRetryableSkip(pr, now = Date.now()) {
  if (!pr || pr.baseRefName !== "master" || pr.isDraft) return false;
  if (pr.mergeable === "CONFLICTING") return false;
  if (pr.mergeable !== "MERGEABLE") return true;
  const checks = assessChecks(checkRunsFromRollup(pr.statusCheckRollup), REQUIRED_CHECK_NAMES);
  if (checks.failed.length) return false;
  if (checks.pending.length) return true;
  if (!checks.missing.length) return false;
  const updated = Date.parse(pr.updatedAt || "");
  return Number.isFinite(updated) && now - updated < 3 * 60 * 60 * 1000;
}

export function mergePlan(prs) {
  const merge = [];
  const skip = [];
  for (const pr of [...(prs || [])].sort((a, b) => a.number - b.number)) {
    const reason = skipReason(pr);
    if (reason) skip.push({ number: pr.number, title: pr.title, reason, retry: isRetryableSkip(pr) });
    else merge.push({ number: pr.number, title: pr.title });
  }
  return { merge, skip };
}
