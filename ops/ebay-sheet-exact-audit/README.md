# eBay sheet exact audit

Full cross-check of handwritten `eBay_prices_738b` (~847 SKUs) against live ikonikdeals2026.

## Sheet rules (after full workbook re-read)
- **X** / vertical OK brace → keep sheet live price
- **||** + handwritten New price → fee-grossed ask (13.6% + 40¢, ends `.99`)
- **Remove** → Floor Defective/`do_not_list` + eBay withdraw

`sheet-truth-v3.json` is the canonical digitization (v2 plus full 20-page re-OCR price digit fixes) after re-reading OK braces that prior OCR missed (especially page 2 / SKUs 11252–11297).

Inventory slim PUT can fail on shipping-package / category aspects; scripts fall back to `bulk_update_price_quantity` (used to finish 11638–11651 at $89.50). Trading-era listings with no Inventory offer still need `ReviseFixedPriceItem` when the hourly Trading limit allows.

See `SUMMARY.json` for apply totals.
