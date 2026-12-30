# Live site

Merge to master. Never push to or merge into release. Never run netlify deploy, the Netlify CLI deploy, or scripts/deploy-prod-netlify.mjs. Never apply migrations to live. The live site updates once a day at 6 AM via the release job, or when someone runs **Release now**. The 6 AM job first merges every open pull request that targets master, is ready, merges cleanly, and has green required checks, then ships master.

## Release now (when the user asks)

When the user explicitly asks to release, ship now, or run Release now:

1. Confirm the changes they want are on `master` (merge open PRs first if they said to).
2. Run `gh workflow run "Release now" --ref master`.
3. Watch Actions for the new **Release now** run and report whether promote succeeded. Do not claim the site is live until promote finishes.

**Cloud agent note (Paul, Dec 2026):** `gh workflow run` may print HTTP 403 for the Cursor app token. That does **not** mean release failed or that Paul must click Actions himself. Cursor still dispatches **Release now** for this cloud agent as GitHub user `Lordsleezy`. If `gh` 403s, immediately check `gh run list --workflow "Release now" --limit 3` for a new in-progress/completed run and watch that. Never tell Paul "you have to click Release now" or "another agent released it" — it is this cloud agent’s release path.

Do not release unprompted. Do not fast-forward `release` yourself, apply live migrations, or use emergency Netlify scripts — the Release now job does promote + migrate + deploy.

Otherwise, in your report, say "merged to master, ships at the next release" instead of claiming it's live.

<!-- Proof comment: merging this to master must not deploy. -->

Manual Netlify deploys stay disabled unless `FLOOR_EMERGENCY_DEPLOY=yes-paul-approved`. That flag is only for Paul-approved emergency recovery.

# Live database migrations

The live Supabase project is `floor`. Agents never apply migrations to live. The release job does, from `master`, before it fast-forwards `release`.

- Put the migration file on `master` through a pull request. Do not run `supabase db push` against the live project.
- CI on `master` still runs migration replay, pgTAP, the live-baseline check, and the test suite. A red check blocks that day's release.
- Do not use `supabase migration repair --status reverted` to hide drift. Investigate the live schema and migration ledger, recover the original SQL when possible, and test against a copy of live before changing live.
- Do not deploy backend or admin from a dirty checkout. Live deploys come from the `release` branch only.

# Floor mobile eyes

When Paul asks to see the Floor UI, walk a flow, fake a receive, or check a screen bug, run mobile eyes and read the screenshots. Do not answer from source alone.

```bash
npx --yes -p playwright@1.66.0 node scripts/agent-eyes.mjs --path receive
```

Cloud Agents have `FLOOR_AGENT_USERNAME`, `FLOOR_AGENT_EMAIL`, and `FLOOR_AGENT_PASSWORD` when the agent starts. Never print the password, never commit it, and never create another Floor user. Screenshots go to `/opt/cursor/artifacts/agent-eyes/`. Details: `ops/agent-eyes/README.md`.

# Depop listing agents

After every confirmed Depop publication, call the service-role floor_depop_record_listing RPC and verify the canonical listings row before publishing the next item. See docs/depop-listing-agent.md. Never mark a draft as listed, and never retry publication when only tracker confirmation failed.
