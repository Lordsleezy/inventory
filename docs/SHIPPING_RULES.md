# Store shipping rules (eBay)

These rules are enforced in listing code. Do not list or revise around them.

## Under $30 — buyer pays shipping

Any live ask **under $30.00** (`ask < 3000` cents) must use **calculated / buyer-pays** shipping.

- Free shipping is **not** allowed under $30.
- Applies even when the Shippo/label estimate is cheap enough that the old label-cutoff would have chosen free.
- Free-ship bump jobs must not promote a listing to free unless the **bumped** ask is at least $30.

Canonical helpers: `MIN_FREE_SHIP_ASK_CENTS`, `allowsFreeShipping`, `shippingModeForAskAndLabel` in `netlify/lib/ebay-price.mjs`.

Wired into:

- eBay drafts pricing (`ebay-drafts.mjs` `applyPrice`)
- Photo-day list (`ebay-photo-day-list.mjs`)
- Daily list script (`scripts/list-today-inventory-ebay.mjs`)
- Free-ship bump eligibility (`ebay-free-ship-bump.mjs`)

## $30+ — free ship with label baked in

When the ask is **$30.00 or more**, shipping is **always free**. Bake the label (+ buffer) into the ask with `ebayPriceCents` (`mode: "free"`) so the price ends in **.99**.

Do not leave $30+ listings on calculated / buyer-pays. Do not stack another flat ship markup on listings that already include that bake.
