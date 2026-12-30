# Under-$20 buyer-pays shipping (live apply)

Store rule: live ask under $20 must use calculated (buyer-pays) fulfillment, never free shipping.

## Result (2026-12-08)

- Active under $20: **154**
- Free-shipping among them after apply: **0**
- Switched 8 free-ship leftovers onto `OBI Calculated Shipping` (`267792814017`)
- 7 needed Floor JPEG photo cleanup first (eBay picture policy blocked policy-only revises)

## Files

- `targets.json` — the 8 free-ship under-$20 listings found in the audit
- `apply.json` / `retry-floor-only.json` — apply attempts
- `restore-prices.json` — restored asks that drifted during photo/policy rewrite
- `reaudit.json` — post-apply GetItem check (0 free under $20)
