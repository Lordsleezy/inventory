# eBay +9% across all live asks

**When:** 2026-12-09 (Pacific)

## Rule

Raise every published ikonikdeals2026 ask by **9%**, then round up to **.99**. Shipping policies unchanged.

## Live apply

| Pass | OK | Fail |
| --- | ---: | ---: |
| Inventory bulk (+ Trading leftovers) | 691 | 139 |
| Retry (resolve missing offer ids) | +113 | 26 left |
| Duplicate-title uniquify + price | +19 | 7 left |

**Total updated: 823.** Floor `units.ask_cents` / `ebay_drafts.price_cents` synced on success.

### Still blocked (7)

Sale-locked (`blockPriceIncreaseInItemRevision` / markdown sale): `11769`, `11884`, `12680`, `11549`, `12686`, `12515`.  
Ended listing: `12501`.

## Scripts

- `scripts/ebay-plus9-all-99.mjs` — scan + apply
- `scripts/ebay-plus9-apply-from-plan.mjs` — apply from saved `plan.json`
