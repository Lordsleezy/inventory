# eBay sheet exact audit

Cross-check of the handwritten `eBay_prices_738b` sheet (~847 SKUs) against live ikonikdeals2026 listings.

## Rules
- **X / keep_live** → buyer pays sheet live price
- **|| + New price** → buyer pays fee-grossed handwritten (13.6% + 40¢, ends in .99)
- **Remove** → Floor Defective + `do_not_list` + eBay offer withdraw
- Blanket **Floor 35%/25%/45%** markdowns that overrode sheet prices were ended

## Scripts
- `scripts/ebay-sheet-exact-audit.mjs` — offer+promo dry audit
- `scripts/ebay-sheet-exact-apply.mjs` — Trading verify/apply (hits hourly limits at this scale)
- `scripts/ebay-sheet-exact-fix-inventory.mjs` — Inventory API slim price PUT (primary fixer)
- `scripts/ebay-sheet-exact-fix-remaining.mjs` — Trading residual pass

See `SUMMARY.json` for the latest apply totals.
