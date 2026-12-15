# CJ payment for Floor dropship

## What Floor can do (OpenAPI)

CJ `createOrderV2` only supports:

| payType | Floor mode | What happens |
|--------:|------------|--------------|
| **2** | **Live · wallet balance** | Order is created and paid from CJ wallet immediately. Needs funded balance. |
| **3** | **Test · create unpaid** | Order is created unpaid. Floor status → `awaiting_payment`. You pay in My CJ, then tap **Mark paid on CJ**. |
| 1 | *(not used)* | Old payment-page URL (`cjPayUrl`) — **deprecated** by CJ. |

There is **no API parameter to charge a debit/credit card**. Card happens only in the CJ website UI (or CJ Cart Auto Payment for cart/store-sync orders).

## Test orders tonight (manual debit)

1. Floor → Dropship → Settings → **Test · create unpaid**.
2. Place the order from Floor (after a website/eBay sale, or Place order on the desk).
3. Open [CJ Dropshipping](https://www.cjdropshipping.com/) → **Orders** / **Store Orders** → **Awaiting Payment**.
4. Open the order → **Pay** → choose **Credit/Debit card** or PayPal.
5. Back in Floor → that order → **Mark paid on CJ**.

## Add a debit card on CJ (for paying unpaid orders)

1. Sign in as the **primary** CJ account (not a sub-account).
2. Start any unpaid order **Pay** flow (or Wallet / Finance payment methods if shown).
3. Choose **Credit Card** / bank card and complete Stripe/CJ checkout so the card is on file for later pays.
4. Confirm the same card appears when you Pay another Awaiting Payment order.

Exact menus move around; look for **Pay**, **Payment methods**, or Stripe card entry on the payment page.

## “Auto charge card when orders come through”

### Floor OpenAPI path (what we use)

- **Auto** = wallet only (`payType: 2`). Keep wallet topped up, or Floor pauses `balance_too_low`.
- Card is **not** auto-charged by Floor. Use **Test · unpaid** + manual Pay in My CJ, or fund the wallet for live auto.

### CJ Cart Auto Payment (wallet **or** Stripe card)

CJ has a separate product for **cart / Orders Picking** (store-sync style), not Floor’s OpenAPI create:

1. Primary account only (sub-accounts cannot enable it).
2. In My CJ, find **Auto Payment** / **Cart Orders Auto Payment**.
3. Turn it on, pick schedule, choose **Wallet** or **Stripe bank card**, save.
4. Orders must be **added to the cart (Orders Picking)** after Auto Payment is saved; older cart rows are skipped.

That does **not** replace Floor’s OpenAPI placer. If you later want card auto for Floor sales, options are: (a) keep wallet funded for `balance` mode, or (b) a future integration that lands unpaid API orders into a CJ flow that Auto Payment can settle — not built yet.

## Sources

- [CJ Create Order V2 — payType](https://developers.cjdropshipping.com/en/api/api2/api/shopping.html)
- [CJ Cart Orders Auto Payment Guide (Wallet / Card)](https://cjdropshipping.com/article-details/CJ-Cart-Orders-Auto-Payment-Guide--Wallet---Card)
- [API orders auto-paid with CJ balance](https://cjdropshipping.com/article-details/How-can-API-orders-be-automatically-paid-using-CJ-balance)
