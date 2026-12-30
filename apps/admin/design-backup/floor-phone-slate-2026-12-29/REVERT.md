# Revert Floor phone design

This folder is a snapshot of the Floor phone look from `origin/master` at `c26448d6`, taken before the light retail redesign.

## Restore the previous look

From the repo root, copy these files back over the live sources:

```
apps/admin/src/appMode/          <- design-backup/floor-phone-slate-2026-12-29/appMode/
apps/admin/src/paul-ui.css       <- design-backup/floor-phone-slate-2026-12-29/paul-ui.css
apps/admin/src/inventory-board.css
apps/admin/src/style.css
apps/admin/src/receive-v2.css
apps/admin/src/ReceiveBarcodeScanner.tsx
apps/admin/src/main.tsx
apps/admin/src/design/bw.css
apps/admin/src/design/desk.css
```

Then delete files that only exist for the redesign:

- `apps/admin/src/floor-retail.css`
- `apps/admin/src/appMode/AppClerkHome.tsx`
- `apps/admin/src/appMode/appClerkHome.test.ts`

If `AppModeShell.tsx` was restored from this backup, clerk Home is the old three-button sitemap again.

Do not restore this snapshot onto a dirty unrelated branch. Use the redesign worktree or a clean master checkout.
