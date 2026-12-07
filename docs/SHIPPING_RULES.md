# Store shipping rules (eBay)

These rules are enforced in listing code. Do not list or revise around them.

## Under $20 — buyer pays shipping

Any live ask **under $20.00** (`ask < 2000` cents) must use **calculated / buyer-pays** shipping.

- Free shipping is **not** allowed under $20.
- Applies even when the Shippo/label estimate is cheap enough that the old label-cutoff would have chosen free.
- Free-ship bump jobs must not promote a listing to free unless the **bumped** ask is at least $20.

Canonical helpers: `MIN_FREE_SHIP_ASK_CENTS`, `allowsFreeShipping`, `shippingModeForAskAndLabel` in `netlify/lib/ebay-price.mjs`.

Wired into:

- eBay drafts pricing (`ebay-drafts.mjs` `applyPrice`)
- Photo-day list (`ebay-photo-day-list.mjs`)
- Daily list script (`scripts/list-today-inventory-ebay.mjs`)
- Free-ship bump eligibility (`ebay-free-ship-bump.mjs`)

## Label cutoff (still applies at $20+)

When the ask is **$20 or more**, free vs buyer-pays still follows the label estimate vs `ebay_free_ship_cutoff_cents` (default $15): cheap labels can free-ship; expensive labels stay buyer-pays.
