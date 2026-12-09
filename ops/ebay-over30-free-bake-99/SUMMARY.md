# eBay $30+ free bake + .99

**When:** 2026-12-09 (Pacific)

## Rule

- Ask **under $30** → calculated / buyer-pays
- Ask **$30+** → free shipping, label (+ buffer) baked into ask
- Every published ask ends in **.99**

## Live apply (ikonikdeals2026)

| Metric | Count |
| --- | --- |
| Planned | 30 |
| Applied OK | 27 |
| Failed | 3 |

Actions among planned: bake_free 19, round_99 9, to_calculated 2.

### Failures

SKU `11856` / `11857` / `11858` (identical Hearth & Hand plant titles). Inventory PUT/bulk rejected as duplicate listings; Trading `ReviseFixedPriceItem` hit call usage limit. Live price remains **$22.59** (buyer-pays, under $30) — only the .99 round to **$22.99** is pending.

## Code

- `MIN_FREE_SHIP_ASK_CENTS = 3000`
- `shippingModeForAskAndLabel`: under $30 calculated; $30+ always free
- Sweep script: `scripts/ebay-over30-free-bake-99.mjs`
