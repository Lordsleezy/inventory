# Storewide eBay photo mismatch audit (2026-12-12 PT)

## Scope
- **795** live eBay listings checked after prior iron/pan fixes.
- **561** have both stock + camera (comparable).
- **91** stock-only (no camera to verify against — residual risk).
- No Gemini key in this environment → heuristic + visual review of high-risk clusters.

## Confirmed bad (fixed)
Deleted mismatched / promo / captcha stock; camera made primary; eBay gallery revised (or listing ended if revise blocked):

| Cluster | SKUs | Problem |
| --- | --- | --- |
| Costco Travel promo banner | 12698, 12701, 12687, 12678, 12699, 12610 | Marketing creative, not the product |
| Walmart captcha HTML | 11363, 99733, 11784 | Not a product image |
| Cookware stock ≠ unit | 11653, 11654, 11720, 11721, 11756, 11826 | Wrong set / brand / piece count vs camera |
| Boots Flex stock on Fit units | 12041, 11989 | Catalog Flex vs camera Fit boxes |
| Mesh / large package | 12499 | Bad stock removed; listing ended (package API block on republish) |

**11721** and **12499** are **off eBay** until package/publish works — safer than leaving old stock galleries up.

## Already OK / kept
- **11719** Tramontina 12-piece — stock matched camera set (kept).
- Prior fix batch (11397, 11516, 11692, 11753, 11711) already camera-only.

## Residual risk
- **91 stock-only** live SKUs (no unit camera) — can’t prove match; camera-first code doesn’t help if there’s no camera.
- Full vision pass of all 561 both-photo SKUs needs `GEMINI_API_KEY` (`scripts/ebay-stock-photo-audit.mjs`).

## Code already on master
Camera-first listing galleries (#577) so catalog stock can’t lead the gallery when a camera exists.
