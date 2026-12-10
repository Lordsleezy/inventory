# Sheet +9% price lock

Handwritten scan (`eBay_prices_738b` → `sheet-truth-v3.json`) is the source of truth.

## Locked ask

1. **Sheet base**
   - `||` + New → fee-gross handwritten New (13.6% + 40¢ → `.99`)
   - `X` / OK brace → keep sheet live / target
   - Remove → withdraw / do-not-list (not priced here)
2. **Promo cover** → × **1.09**, round up to `.99`

Example SKU **12482** (Soundcore Space One White): New `$44.99` → fee-gross `$52.99` → +9% **`$57.99`**.  
Live had been `$87.99` = sheet retail `$79.99` × 1.09 (wrong baseline).

## Why prices kept changing

1. MSRP-sale set **list = retail** + markdown to sale  
2. `ebay-plus9-all-99` multiplied **live eBay list** (often retail), then wrote Floor ask  
3. Price-sanity / MSRP-discount / ship +$5/$10 / free-ship bump ignore the sheet  

No Netlify cron auto-reprices; agent sweeps + queued bumps do.

## Commands

```bash
node --experimental-strip-types scripts/ebay-sheet-plus9-lock.mjs
node --experimental-strip-types scripts/ebay-sheet-plus9-lock.mjs --apply
```

Repricers skip sheet SKUs unless `SHEET_LOCK_OK=1`.
