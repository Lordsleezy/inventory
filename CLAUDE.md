# Live site

Merge to master. Never push to or merge into release. Never run netlify deploy, the Netlify CLI deploy, or scripts/deploy-prod-netlify.mjs. Never apply migrations to live. The live site updates once a day at 6 AM via the release job, or when someone runs **Release now**.

When the user explicitly asks to release / ship now, run `gh workflow run "Release now" --ref master`, wait for the promote job, and report the Actions result. Do not release unprompted. Do not push to `release`, migrate live, or use emergency Netlify scripts yourself.

Otherwise, in your report, say "merged to master, ships at the next release" instead of claiming it's live.

The same rules are in `AGENTS.md`.
