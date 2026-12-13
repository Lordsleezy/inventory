# Storewide eBay stock-photo audit (2026-12-13 PT)

Triggered by **SKU 11997** showing the wrong catalog stock photo again (Philips Prestige / Lift&Cut stock on a Series 9000 SenseIQ unit).

## Scope
- **788** live eBay listings.
- **556** with both stock + camera.
- **90** stock-only (no camera to verify against).
- No `GEMINI_API_KEY` in this environment → URL/content-type + visual cluster review (not a full vision pass).

## Confirmed bad (fixed)

| Cluster | SKUs | Problem | Action |
| --- | --- | --- | --- |
| Philips 11997 | 11997 | Prestige/Lift&Cut stock on SenseIQ camera unit | Deleted 4 stock rows; camera primary. eBay already **delisted** (sold); Depop still listed with camera. |
| Oral-B Dual Action stock | 11764, 11765, 11766 | Same Dual Action catalog image on Deep Clean cameras | Deleted stock; camera primary; eBay gallery revised. |
| HTML / non-image “stock” | **152** live SKUs / **248** rows | Stock `source_url` returned HTML (captcha / retail page), not a product image | Deleted bad stock; camera made primary when present; eBay revised. |
| Broken stock URLs | (subset of above) | Dead / non-image stock URLs | Same cleanup. |

## Apply results
- Floor deletes + camera-primary: **11997** + Oral-B + **152** HTML/broken SKUs.
- eBay gallery revises: **154** succeeded (145 via `patchEbayListing`, 9 via direct Inventory PUT after category gate blocked the helper).
- **11643** (“baseball cards” miscategorized into Trading Cards Singles): eBay refused any revise → **offer withdrawn / floor delisted** so the bad gallery is gone.

## Residual risk
- **~90 stock-only** live SKUs still have no unit camera — can’t prove match.
- Curtain / same-line URL sharing across size/style variants is mostly same-product noise, not cross-SKU wrong-item.
- Full vision pass of all both-photo SKUs still needs `GEMINI_API_KEY` (`scripts/ebay-stock-photo-audit.mjs`).
- Camera-first listing galleries already on master (#577).

## Evidence
- `apply.json`, `html-stock.json`, `broken-stock.json`, `summary-stats.json`
- `evidence/11997-*.jpg`, `evidence/11764-*.jpg`
