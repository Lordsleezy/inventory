// node --experimental-strip-types --test scripts/test-admin-payouts.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  payout, payoutCardIncludesSale, remainingProfit, isOnline, profit, commissionProfit, commissionBreakdown, reportProfitCents, isBonusCategory, reimbursementStillOwed,
  paymentAppliesToCommission, withCommissionPaymentTag, displayPaymentNote, ownerPayoutSummary, ownerWeekStart, paymentAllocation,
  frozenCutsForTicket, frozenCommissionBase, frozenOwnerShare, ticketIsFrozen,
} from "../apps/admin/src/payouts.ts";
import { effectiveCostCents } from "../apps/admin/src/books/costTruth.ts";

// Per-store payout people and SKU rates now come from store_payout_people / store_payout_sku_rates.
const PAYOUT_PAUL_ID = "f17e6163-b10a-4fe1-a373-75c0094e5363";
const PAYOUT_JACOB_ID = "c851c8ee-2cc2-490f-935f-1e2d7e093d88";
const slots = { paul: PAYOUT_PAUL_ID, jacob: PAYOUT_JACOB_ID };
const skuRates = Object.fromEntries(Object.entries({ "11314": [25, 5], "11386": [20, 10], "11415": [20, 10], "11522": [25, 5],
  "99694": [0, 30], "11629": [20, 10], "99695": [20, 10] }).map(([sku, [j, p]]) => [sku, { [PAYOUT_JACOB_ID]: j, [PAYOUT_PAUL_ID]: p }]));

const PAUL = "paul", JACOB = "jacob";
const rules = [{ employee_id: PAUL, method: "percent_sale", rate: 30 }, { employee_id: JACOB, method: "percent_sale", rate: 20 }];
const cfg = { channels: ["website"], pct: 30, employeeId: PAUL, slots, skuRates };
// Ticket subtotal is merchandise only: sales tax, card fee, shipping charged and label cost are never in it.
const online = (subtotal, cost) => ({ subtotal, cost, channel: "website" });
const store = (subtotal, cost) => ({ subtotal, cost, channel: "floor" });

test("online sale with cost: Paul gets 30% of sale − cost, Jacob nothing", () => {
  const t = online(10000, 4000); // $100.00 sale, $40.00 cost -> $60.00 commission base
  assert.equal(payout(t, rules[0], cfg), 1800);
  assert.equal(payout(t, rules[1], cfg), 0);
  assert.equal(commissionProfit(t), 6000);
  assert.equal(profit(t), 6000);
  assert.equal(remainingProfit(t, rules, cfg), 6000 - 1800);
});
test("online sale missing cost is flagged, not guessed, and pays once cost is filled in", () => {
  const t = online(10000, null);
  assert.equal(payout(t, rules[0], cfg), null);
  assert.equal(payout(t, rules[1], cfg), null);
  assert.equal(remainingProfit(t, rules, cfg), null);
  assert.equal(payout({ ...t, cost: 2500 }, rules[0], cfg), 2250);
});
test("eBay sale of a sold unit stays on the Payouts card, including when cost is missing", () => {
  const ebay = { channels: ["ebay"], pct: 30, employeeId: PAUL, absorbFees: true, slots };
  const rule = { employee_id: PAUL, method: "percent_profit", rate: 20 };
  const missing = { subtotal: 1452, cost: null, channel: "ebay", shippingCents: 922, feeCents: 373, shipCostCents: 0, processingFeeCents: 0 };
  assert.equal(payout(missing, rule, ebay), null);
  assert.equal(payoutCardIncludesSale(payout(missing, rule, ebay)), true);
  const sold = { ...missing, cost: 400 };
  assert.equal(commissionProfit(sold, true), 1452 + 922 - 400);
  const owed = payout(sold, rule, ebay);
  assert.equal(owed, Math.round((1452 + 922 - 400) * 0.3));
  assert.equal(payoutCardIncludesSale(owed), true);
});
test("online: zero cost is a real cost; selling below cost pays nothing", () => {
  assert.equal(payout(online(5000, 0), rules[0], cfg), 1500);
  assert.equal(payout(online(2000, 3000), rules[0], cfg), 0);
});
test("online rounding and a different percent", () => {
  assert.equal(payout(online(999, 100), rules[0], cfg), Math.round(899 * 0.3));
  assert.equal(payout(online(10000, 4000), rules[0], { ...cfg, pct: 25 }), 1500);
});
test("Payouts profit matches Reports after eBay insertion and subscription fees", () => {
  assert.equal(reportProfitCents(280546, 6834), 273712);
  assert.equal(reportProfitCents(null, 6834), null);
  assert.equal(reportProfitCents(100, 0), 100);
  assert.equal(reportProfitCents(-50, 10), -60);
});
test("Reports profit and commissions use pre-tax merchandise plus buyer shipping", () => {
  // Depop sale: $80 item, real fee, prepaid label, $9 default cost
  const t = { subtotal: 8000, cost: 900, channel: "depop", feeCents: 309, shipCostCents: 999, processingFeeCents: 0 };
  assert.equal(profit(t), 5792);
  assert.equal(commissionProfit(t), 5792);
  const withCfg = { ...cfg, channels: ["depop"], pct: 30 };
  assert.equal(payout(t, rules[0], withCfg), Math.round(5792 * 0.3));
  assert.equal(profit({ ...t, taxOwedCents: 500 }), 5792);
  assert.equal(commissionProfit({ ...t, taxOwedCents: 500 }), 5792);
  assert.equal(profit({ ...t, taxCollectedCents: 500, taxOwedCents: 500 }), 5792);
  assert.equal(commissionProfit({ ...t, taxCollectedCents: 500, taxOwedCents: 500 }), 5792);
});
test("buyer-paid shipping is revenue for both Reports profit and commissions", () => {
  const t = { subtotal: 8000, cost: 2000, channel: "website", shippingCents: 1200, shipCostCents: 1399, processingFeeCents: 313 };
  assert.equal(profit(t), 8000 + 1200 - 1399 - 313 - 2000);
  assert.equal(commissionProfit(t), 8000 + 1200 - 1399 - 313 - 2000);
  assert.equal(profit({ ...t, profitCents: 9999 }), 5488);
  assert.equal(commissionProfit({ ...t, profitCents: 9999 }), 5488);
});
test("losses are not floored in profit(); commissions still floor at zero", () => {
  const t = { subtotal: 1000, cost: 5000, channel: "floor", feeCents: 0, shipCostCents: 0, processingFeeCents: 0 };
  assert.equal(profit(t), -4000);
  assert.equal(payout(t, { employee_id: PAUL, method: "percent_profit", rate: 20 }, cfg), 0);
});
test("in-store card sale: Square fee lowers profit and commission base", () => {
  // $100 sale, $40 cost, $2.75 Square fee → $57.25 profit and commission base.
  const t = { subtotal: 10000, cost: 4000, channel: "floor", processingFeeCents: 275 };
  const r20 = { employee_id: PAUL, method: "percent_profit", rate: 20 };
  const r10 = { employee_id: JACOB, method: "percent_profit", rate: 10 };
  assert.equal(payout(t, r20, cfg), Math.round(5725 * 0.2)); // $11.45
  assert.equal(payout(t, r10, cfg), Math.round(5725 * 0.1)); // $5.73
  assert.equal(remainingProfit(t, [r20, r10], cfg), 5725 - 1145 - 573);
});
test("in-store percent_of_sale and flat rules still require a real cost", () => {
  const t = store(10000, 4000);
  assert.equal(payout(t, rules[0], cfg), 3000);
  assert.equal(payout(t, rules[1], cfg), 2000);
  assert.equal(payout(store(10000, null), rules[0], cfg), null);
  assert.equal(payout(store(10000, 4000), { employee_id: PAUL, method: "flat_ticket", rate: 5 }, cfg), 500);
  assert.equal(payout(store(10000, null), { employee_id: PAUL, method: "flat_ticket", rate: 5 }, cfg), null);
  assert.equal(remainingProfit(t, rules, cfg), 6000 - 5000);
});
test("negative fees/shipping can never inflate Reports profit", () => {
  const t = { subtotal: 10000, cost: 4000, channel: "ebay", feeCents: -500, shipCostCents: -100, processingFeeCents: -1 };
  assert.equal(profit(t), 6000);
});
test("percent_profit applies to all sales regardless of sold date (no cutover)", () => {
  const rule = { employee_id: PAUL, method: "percent_profit", rate: 20 };
  const old = { subtotal: 10000, cost: 4000, channel: "floor", at: "2025-06-01T12:00:00Z" };
  const recent = { ...old, at: "2026-06-01T12:00:00Z" };
  assert.equal(payout(old, rule, cfg), Math.round(6000 * 0.2));
  assert.equal(payout(recent, rule, cfg), Math.round(6000 * 0.2));
});
test("in-store SKU overrides: Jacob 25% / Paul 5% on 11314, 11522; 20/10 on 11386, 11415", () => {
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 20 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 10 };
  for (const line of [
    { sku: "11314", price_cents: 5252, cost_cents: 1000 },
    { sku: "11522", price_cents: 1399, cost_cents: 1000 },
  ]) {
    const base = line.price_cents - line.cost_cents;
    const t = { subtotal: line.price_cents, cost: line.cost_cents, channel: "floor", lines: [line] };
    assert.equal(payout(t, rJacob, cfg), Math.round(base * 0.25));
    assert.equal(payout(t, rPaul, cfg), Math.round(base * 0.05));
  }
  for (const line of [
    { sku: "11386", price_cents: 3000, cost_cents: 1000 },
    { sku: "11415", price_cents: 2099, cost_cents: 1000 },
  ]) {
    const base = line.price_cents - line.cost_cents;
    const t = { subtotal: line.price_cents, cost: line.cost_cents, channel: "floor", lines: [line] };
    assert.equal(payout(t, rJacob, cfg), Math.round(base * 0.2));
    assert.equal(payout(t, rPaul, cfg), Math.round(base * 0.1));
  }
  // Other floor SKUs keep the global 20/10 rules on sale − cost.
  const other = { subtotal: 10000, cost: 4000, channel: "floor", lines: [{ sku: "99999", price_cents: 10000, cost_cents: 4000 }] };
  assert.equal(payout(other, rPaul, cfg), 1200);
  assert.equal(payout(other, rJacob, cfg), 600);
});
test("jersey ticket: Paul 30% of $500; Paul 10% / Jacob 20% on other lines (sale − cost)", () => {
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 20 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 10 };
  const lines = [
    { sku: "99694", price_cents: 70000, cost_cents: 20000 },
    { sku: "11629", price_cents: 1000, cost_cents: 900 },
    { sku: "99695", price_cents: 3000, cost_cents: 900 },
  ];
  const t = {
    subtotal: 74000,
    cost: 21800,
    channel: "floor",
    processingFeeCents: 2161,
    profitCents: 50039,
    lines,
  };
  // Jersey $700 − $200 = $500 → Paul $150; others ($10−$9)+($30−$9) → Paul $2.20, Jacob $4.40
  assert.equal(payout(t, rPaul, cfg), 15000 + 10 + 210);
  assert.equal(payout(t, rJacob, cfg), 0 + 20 + 420);
});
test("channel matching is case-insensitive and eBay plugs in by adding the channel", () => {
  assert.equal(isOnline({ subtotal: 1, cost: 1, channel: "Website" }, cfg), true);
  assert.equal(isOnline({ subtotal: 1, cost: 1, channel: "ebay" }, cfg), false);
  const withEbay = { ...cfg, channels: ["website", "ebay"] };
  assert.equal(payout({ subtotal: 10000, cost: 4000, channel: "ebay" }, rules[0], withEbay), 1800);
  assert.equal(payout({ subtotal: 10000, cost: 4000, channel: "ebay" }, rules[1], withEbay), 0);
  // Fees and label costs are deducted from the $129.99 item amount.
  const ebay = { subtotal: 12999, cost: 4000, channel: "ebay", ebayFeeCents: 1722, bakedShipCents: 1200 };
  assert.equal(payout(ebay, rules[0], withEbay), Math.round((12999 - 1722 - 1200 - 4000) * 0.3));
  assert.equal(payout({ ...ebay, cost: null }, rules[0], withEbay), null);
  const depop = { subtotal: 12999, cost: 4000, channel: "depop", feeCents: 474, shipCostCents: 800 };
  assert.equal(payout(depop, rules[0], { ...cfg, channels: ["depop"] }), Math.round((12999 - 474 - 800 - 4000) * 0.3));
});

test("per-sale override replaces defaults for Paul and Jacob", () => {
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 20 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 10 };
  const t = {
    subtotal: 10000, cost: 4000, channel: "floor",
    commissionOverride: { paulPct: 10, jacobPct: 20 },
  };
  // Commission base $60 → Paul $6, Jacob $12 (flipped from default 20/10)
  assert.equal(payout(t, rPaul, cfg), 600);
  assert.equal(payout(t, rJacob, cfg), 1200);
  assert.equal(remainingProfit(t, [rPaul, rJacob], cfg), 6000 - 600 - 1200);
});

test("custom override on online sale can pay Jacob (default is Paul 30% and Jacob 5%)", () => {
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 20 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 10 };
  const onlineCfg = { channels: ["website"], pct: 30, jacobPct: 5, employeeId: PAYOUT_PAUL_ID, slots, skuRates };
  const base = { subtotal: 10000, cost: 4000, channel: "website" };
  assert.equal(payout(base, rPaul, onlineCfg), 1800);
  assert.equal(payout(base, rJacob, onlineCfg), 300);
  const old = { ...base, frozenOnline: { paulPct: 25, jacobPct: 5 } };
  assert.equal(payout(old, rPaul, onlineCfg), 1500);
  assert.equal(payout(old, rJacob, onlineCfg), 300);
  const flipped = { ...base, commissionOverride: { paulPct: 0, jacobPct: 30 } };
  assert.equal(payout(flipped, rPaul, onlineCfg), 0);
  assert.equal(payout(flipped, rJacob, onlineCfg), 1800);
});

test("ticket override wins over per-SKU in-store rates", () => {
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 20 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 10 };
  const line = { sku: "11314", price_cents: 5252, cost_cents: 1000 }; // SKU would be 25/5
  const t = {
    subtotal: 5252, cost: 1000, channel: "floor", lines: [line],
    commissionOverride: { paulPct: 15, jacobPct: 15 },
  };
  const base = 4252;
  assert.equal(payout(t, rPaul, cfg), Math.round(base * 0.15));
  assert.equal(payout(t, rJacob, cfg), Math.round(base * 0.15));
});

test("override on already-paid sale only changes commission cents (payments untouched)", () => {
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 20 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 10 };
  const t = { subtotal: 10000, cost: 4000, channel: "floor" };
  const beforePaul = payout(t, rPaul, cfg); // 1200
  const beforeJacob = payout(t, rJacob, cfg); // 600
  const paidPaul = 1200; // fully paid Paul's commission for this sale conceptually
  const paidJacob = 600;
  const after = { ...t, commissionOverride: { paulPct: 10, jacobPct: 20 } };
  const afterPaul = payout(after, rPaul, cfg); // 600
  const afterJacob = payout(after, rJacob, cfg); // 1200
  // Running balances move by delta; payment records stay
  assert.equal(beforePaul - paidPaul, 0);
  assert.equal(beforeJacob - paidJacob, 0);
  assert.equal(afterPaul - paidPaul, -600); // Paul owes $6 back / balance down
  assert.equal(afterJacob - paidJacob, 600); // Jacob owed $6 more
});

test("sum over 100% is allowed in math (UI warns)", () => {
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 20 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 10 };
  const t = {
    subtotal: 10000, cost: 4000, channel: "floor",
    commissionOverride: { paulPct: 60, jacobPct: 50 },
  };
  assert.equal(payout(t, rPaul, cfg), 3600);
  assert.equal(payout(t, rJacob, cfg), 3000);
  assert.equal(remainingProfit(t, [rPaul, rJacob], cfg), 6000 - 3600 - 3000);
});

test("in-store: Brooke matches Jacob at 20% of commission profit", () => {
  const brookeId = "brooke-employee-id";
  const rPaul = { employee_id: PAYOUT_PAUL_ID, method: "percent_profit", rate: 10 };
  const rJacob = { employee_id: PAYOUT_JACOB_ID, method: "percent_profit", rate: 20 };
  const rBrooke = { employee_id: brookeId, method: "percent_profit", rate: 20 };
  const t = store(10000, 2500); // $75 base → Paul $7.50, Jacob $15, Brooke $15
  const matchCfg = { ...cfg, brookePct: 10, slots: { ...slots, brooke: brookeId } };
  assert.equal(payout(t, rPaul, matchCfg), 750);
  assert.equal(payout(t, rJacob, matchCfg), 1500);
  assert.equal(payout(t, rBrooke, matchCfg), 1500);
  assert.equal(remainingProfit(t, [rPaul, rJacob, rBrooke], matchCfg), 7500 - 750 - 1500 - 1500);
});

// ---- Store absorbs fees ----
const ebay = { subtotal: 10000, cost: 4000, channel: "ebay", shippingCents: 1000, feeCents: 1500, shipCostCents: 800, processingFeeCents: 0 };
const cfgEbay = { ...cfg, channels: ["ebay"] };
test("fees ON: channel and card fees are not subtracted; label subtracts and buyer shipping adds", () => {
  // 100.00 + 10.00 ship - 8.00 label - 40.00 cost = 62.00 (the 15.00 channel fee is eaten by the store)
  assert.equal(commissionProfit(ebay, true), 6200);
  assert.equal(payout(ebay, rules[0], { ...cfgEbay, absorbFees: true }), 1860);
});
test("fees OFF keeps the current rule exactly", () => {
  assert.equal(commissionProfit(ebay), 4700);
  assert.equal(commissionProfit(ebay, false), 4700);
  assert.equal(payout(ebay, rules[0], cfgEbay), 1410);
  assert.equal(payout(ebay, rules[0], { ...cfgEbay, absorbFees: false }), 1410);
});
test("store profit still shows every fee when commissions ignore them", () => {
  assert.equal(profit(ebay), 4700);
});
test("card fee leftover only: in-store card sale with a net card fee", () => {
  const card = { subtotal: 20000, cost: 5000, channel: "floor", processingFeeCents: 168 }; // 1.68 left after the surcharge
  assert.equal(commissionProfit(card), 14832);
  assert.equal(commissionProfit(card, true), 15000);
});
test("bonus is a commission category, not a reimbursement label", () => {
  assert.equal(isBonusCategory("Bonus"), true);
  assert.equal(isBonusCategory(" bonus "), true);
  assert.equal(isBonusCategory("Supplies"), false);
  assert.equal(isBonusCategory(null), false);
});
test("each payment covers reimbursements already owed, and a later expense stays unpaid", () => {
  const still = reimbursementStillOwed(
    [
      { at: "2026-10-01", amount: 10000 },
      { at: "2026-10-10T12:00:00", amount: 500 },
      { at: "2026-10-30", amount: 2000 },
    ],
    [{ at: "2026-10-10T19:00:00+00:00", amount: 12000 }],
  );
  assert.equal(still, 2000);
  assert.equal(reimbursementStillOwed(
    [{ at: "2026-10-01", amount: 1000 }, { at: "2026-11-01T12:00:00", amount: 400 }],
    [{ at: "2026-10-02T19:00:00Z", amount: 5000 }],
  ), 400);
});
test("commission-tagged payments do not reduce reimbursements", () => {
  assert.equal(paymentAppliesToCommission("[commission] Venmo"), true);
  assert.equal(displayPaymentNote("[commission] Venmo"), "Venmo");
  assert.equal(withCommissionPaymentTag("Venmo", true), "[commission] Venmo");
  assert.equal(reimbursementStillOwed(
    [{ at: "2026-11-01T12:00:00", amount: 5000 }, { at: "2026-11-05T12:00:00", amount: 15686 }],
    [{ at: "2026-11-07T20:00:00Z", amount: 10000, note: "[commission] Commission payout" }],
  ), 20686);
});
test("payment allocation separates commission paid from reimbursements repaid", () => {
  const split = paymentAllocation(
    [
      { at: "2026-10-01", amount: 400000 },
      { at: "2026-11-05T12:00:00", amount: 20000 },
    ],
    [
      { at: "2026-10-10T19:00:00Z", amount: 326000 },
      { at: "2026-10-22T19:00:00Z", amount: 229000 },
      { at: "2026-11-07T20:00:00Z", amount: 10000, note: "[commission] Commission payout" },
    ],
  );
  // Oct payments clear $4000 reimburse and put $1550 into commission; Nov expense stays open; tagged pay is commission.
  assert.equal(split.reimbursePaid, 400000);
  assert.equal(split.commissionPaid, 155000 + 10000);
  assert.equal(split.reimburseOwed, 20000);
});
test("owner payout rolls up all-time and week-by-week", () => {
  assert.equal(ownerWeekStart("2026-11-07"), "2026-11-02");
  const summary = ownerPayoutSummary(
    [
      { at: "2026-10-28T19:00:00Z", profitCents: 10000, commissionCents: 3000 },
      { at: "2026-11-04T19:00:00Z", profitCents: 5000, commissionCents: 1000 },
      { at: "2026-11-05T19:00:00Z", profitCents: 2000, commissionCents: 500 },
    ],
    [{ at: "2026-11-07T12:00:00", amountCents: 10000 }],
    200,
  );
  assert.equal(summary.allTimeOwnerCents, 10000 + 5000 + 2000 - 200 - 3000 - 1000 - 500 - 10000);
  assert.equal(summary.weeks.length, 2);
  assert.equal(summary.weeks[0].weekStart, "2026-11-02");
  assert.equal(summary.weeks[0].ownerCents, 5000 + 2000 - 1000 - 500 - 10000);
  assert.equal(summary.weeks[1].weekStart, "2026-10-26");
  assert.equal(summary.weeks[1].ownerCents, 7000);
});
test("Mercari out-of-pocket label counts on sale profit and commission", () => {
  const t = { subtotal: 1999, cost: 900, channel: "mercari", feeCents: 199, shipCostCents: 992, processingFeeCents: 0 };
  assert.equal(profit(t), 1999 - 199 - 992 - 900);
  assert.equal(commissionProfit(t, true), 1999 - 992 - 900);
  assert.equal(commissionProfit(t, false), 1999 - 199 - 992 - 900);
  const shown = commissionBreakdown(t, true);
  const label = shown.rows.find(r => r.label.includes("Shipping label"));
  assert.equal(label.cents, -992);
});

test("breakdown lists every fee, marks absorbed ones, and adds up to the commission profit", () => {
  const on = commissionBreakdown(ebay, true);
  assert.equal(on.base, 6200);
  assert.equal(on.absorbedCents, 1500);
  assert.equal(on.rows.find(r => r.label.includes("Channel")).note, "absorbed by the store");
  const sumOn = on.rows.reduce((n, r) => n + (r.note?.startsWith("absorbed") ? 0 : r.cents), 0);
  assert.equal(sumOn, on.base);
  const off = commissionBreakdown(ebay, false);
  assert.equal(off.base, 4700);
  assert.equal(off.rows.reduce((n, r) => n + r.cents, 0), off.base);
  assert.equal(commissionBreakdown({ ...ebay, cost: null }, true).base, null);
});

// Sale 99785-style: frozen ledger cut stays put while live math inflates on unpaid label.
test("frozen commission helpers prefer recorded sale_commissions over live label-pending math", () => {
  const ticketKey = "sale:154";
  const frozen = new Map([
    [`${ticketKey}|${PAYOUT_PAUL_ID}`, 330],
  ]);
  assert.equal(ticketIsFrozen(frozen, ticketKey), true);
  assert.equal(ticketIsFrozen(frozen, "sale:999"), false);
  const cuts = frozenCutsForTicket(frozen, ticketKey, cfg);
  assert.deepEqual(cuts, { paulCents: 330, jacobCents: 0 });
  assert.equal(frozenCommissionBase(cuts, 30, 0), 1100);
  // Live absorb pool with buyer ship and $0 label is much larger than the frozen base.
  const live = {
    subtotal: 1999, cost: 900, channel: "ebay", shippingCents: 3862,
    feeCents: 260, shipCostCents: 0, processingFeeCents: 0,
  };
  assert.equal(commissionProfit(live, true), 4961);
  assert.equal(Math.round(4961 * 0.3), 1488);
  assert.equal(frozenOwnerShare(live, cuts), profit(live) - 330);
});

test("Books cost truth uses live unit cost; legacy default amounts are real", () => {
  assert.equal(effectiveCostCents({ qty: 1, unit_cost_cents: 500, cost_cents: 500, cost_source: "default" }), 500);
  assert.equal(effectiveCostCents({ qty: 2, unit_cost_cents: 900, cost_source: "builtin" }), 1800);
  assert.equal(effectiveCostCents({ qty: 1, unit_cost_cents: 25000, cost_source: "estimated" }), 25000);
  assert.equal(effectiveCostCents({ qty: 1, unit_cost_cents: null, cost_cents: 30000, cost_source: "default" }), 30000);
});
test("Books missing cost stays null (no commission base)", () => {
  assert.equal(effectiveCostCents({ qty: 1, unit_cost_cents: 0, cost_cents: null }), null);
  assert.equal(effectiveCostCents({ qty: 1, unit_cost_cents: null, cost_cents: 0 }), null);
  assert.equal(effectiveCostCents({ qty: 1, unit_cost_cents: 0, cost_cents: 0, cost_source: "unit" }), 0);
  assert.equal(effectiveCostCents({ qty: 1, is_collectible: true, unit_cost_cents: 500 }), 0);
});

