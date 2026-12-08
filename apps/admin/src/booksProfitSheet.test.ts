import test from 'node:test';
import assert from 'node:assert/strict';
import { afterReturnsDetail, madeThisMonthDetail, personMonthTakeHome, profitStatement, returnSheetRows } from './books/profitSheet.ts';
import type { BooksWorkbook, SalesLine } from './books/types.ts';

function sale(partial: Partial<SalesLine>): SalesLine {
  return {
    sale_id: '1', date: '2026-11-01', sku: '12153', title: 'Tool set', channel: 'eBay',
    order_no: '123', qty: 1, price_cents: 0, tax_cents: 0, marketplace_fees_cents: 0,
    card_fees_cents: 0, buyer_shipping_cents: 0, label_cost_cents: 0, cost_cents: 0,
    profit_cents: 0, commission_cents: 0, profit_notes: '', ...partial,
  };
}

function workbook(sales: SalesLine[], returns: Record<string, unknown>[], extra: Partial<BooksWorkbook> = {}): BooksWorkbook {
  const profit = sales.reduce((sum, row) => sum + (row.profit_cents ?? 0), 0);
  return {
    sales: {
      rows: sales,
      channelTotals: [],
      totals: { commission: extra.sales?.totals?.commission ?? 0, profit } as BooksWorkbook['sales']['totals'],
    },
    inventory: { returns, ...(extra.inventory || {}) } as unknown as BooksWorkbook['inventory'],
    expenses: extra.expenses,
    payouts: extra.payouts,
  } as unknown as BooksWorkbook;
}

test('profit is sales after tax is shown, and shipping, fees, refunds, and cost come out', () => {
  const pricedProfit = 10000 + 500 - 400 - 1200 - 300 - 2000;
  const lines = profitStatement(workbook([
    sale({
      price_cents: 10000, tax_cents: 800, buyer_shipping_cents: 500, label_cost_cents: 400,
      marketplace_fees_cents: 1200, card_fees_cents: 300, cost_cents: 2000, profit_cents: pricedProfit,
      commission_cents: 1800,
    }),
    sale({ sale_id: '2', sku: '12140', price_cents: 1500, cost_cents: null, marketplace_fees_cents: 100, profit_cents: null }),
  ], [
    { sku: '12100', order_id: '999', channel: 'ebay', status: 'closed', refund_cents: 3000, label_cents: 700, date: '2026-11-04' },
    { sku: '12101', order_id: '998', channel: 'ebay', status: 'requested', refund_cents: 1500, label_cents: 0, date: '2026-11-05' },
  ]));
  const byLabel = new Map(lines.map((line) => [line.label, line]));
  assert.equal(byLabel.get('Gross merchandise sales')?.cents, 10000 + 1500 + 3000);
  assert.equal(byLabel.get('Completed refunds')?.cents, 3000);
  assert.equal(byLabel.get('Net merchandise sales')?.cents, 10000 + 1500);
  assert.equal(byLabel.get('Sales tax collected')?.cents, 800);
  assert.equal(byLabel.get('Sales tax collected')?.role, 'info');
  assert.equal(byLabel.get('Profit from customer paid shipping')?.cents, 100);
  assert.equal(byLabel.get('Customer-paid shipping'), undefined);
  assert.equal(byLabel.get('Outbound shipping'), undefined);
  assert.equal(byLabel.get('Marketplace fees')?.cents, 1300);
  assert.equal(byLabel.get('Card fees')?.cents, 300);
  assert.equal(byLabel.get('Open returns')?.cents, 1500);
  assert.equal(byLabel.get('Open returns')?.role, 'info');
  assert.equal(byLabel.get('Cost of goods sold')?.cents, 2000);
  assert.equal(byLabel.get('Sales left out, cost missing')?.cents, 1500 - 100);
  assert.equal(byLabel.get('Sales contribution')?.cents, pricedProfit);
  assert.equal(byLabel.get('Return shipping'), undefined);
  assert.equal(byLabel.get('Commissions')?.cents, 1800 - 350);
  assert.equal(byLabel.get('Total expenses')?.cents, 700);
  assert.equal(byLabel.get('Owner profit')?.cents, pricedProfit - (1800 - 350) - 700);
  assert.equal(byLabel.get('Owner profit')?.role, 'profit');
  assert.equal(byLabel.get('Net after expenses'), undefined);
  assert.match(byLabel.get('Owner profit')?.note || '', /expenses/i);

  const listed = returnSheetRows([
    { sku: '12153', order_id: '240352', channel: 'ebay', status: 'refunded_no_return', refund_cents: 2000, date: '2026-11-12', buyer_keeps_item: true },
    { sku: '12140', order_id: '55', channel: 'ebay', status: 'requested', refund_cents: 800, date: '2026-11-13' },
  ]);
  assert.equal(listed[0].channel, 'eBay');
  assert.equal(listed[0].status, 'Refunded, buyer kept it');
  assert.equal(listed[0].what, 'Buyer kept it');
  assert.equal(listed[0].countsInProfit, true);
  assert.equal(listed[0].inProfit, 'Yes');
  assert.equal(listed[1].countsInProfit, false);
  assert.equal(listed[1].inProfit, 'Not yet');
});

test('in-store card fees stay out; expenses come out of profit; giveaways are a wash', () => {
  const lines = profitStatement(workbook(
    [sale({ channel: 'In-store', price_cents: 2000, card_fees_cents: 60, cost_cents: 500, profit_cents: 1500, commission_cents: 400 })],
    [],
    {
      expenses: { otherExpenses_cents: 250, total_cents: 400 } as unknown as BooksWorkbook['expenses'],
      sales: { totals: { commission: 300 } } as unknown as BooksWorkbook['sales'],
      inventory: { giveaways: [{ cost_cents: 125 }] } as unknown as BooksWorkbook['inventory'],
      payouts: { owner: { ownerKeeps: 1500 - 300 - 250 } } as unknown as BooksWorkbook['payouts'],
    },
  ));
  const byLabel = new Map(lines.map((line) => [line.label, line]));
  assert.equal(byLabel.get('Card fees')?.cents, 0);
  assert.equal(byLabel.get('Card fees the customer paid')?.cents, 60);
  assert.equal(byLabel.get('Card fees the customer paid')?.role, 'info');
  assert.equal(byLabel.get('Sales contribution')?.cents, 1500);
  assert.equal(byLabel.get('Commissions')?.cents, 400);
  assert.equal(byLabel.get('Total expenses')?.cents, 250);
  assert.equal(byLabel.get('Giveaways')?.cents, 0);
  assert.equal(byLabel.get('Giveaways')?.role, 'info');
  assert.equal(byLabel.get('Owner profit')?.cents, 1500 - 400 - 250);
  assert.equal(byLabel.get('Net after expenses'), undefined);
  assert.equal(byLabel.get('Bonuses')?.cents, 0);
  assert.match(byLabel.get('Owner profit')?.note || '', /expenses/i);
});

test('already-refunded returns are not open on books even if desk status is still requested', () => {
  const lines = profitStatement(workbook(
    [sale({ price_cents: 5000, cost_cents: 1000, profit_cents: 4000 })],
    [
      { sku: '1', status: 'requested', refund_cents: 72225, refunded_at: '2026-11-25T03:00:41Z' },
      { sku: '2', status: 'requested', refund_cents: 1500 },
    ],
  ));
  const byLabel = new Map(lines.map((line) => [line.label, line]));
  assert.equal(byLabel.get('Open returns')?.cents, 1500);
});

test('personMonthTakeHome takes monthly + carry expenses out of Steve only', () => {
  const paul = 126727;
  const jacob = 43195;
  const steveMade = 500000;
  const rows = personMonthTakeHome(workbook([], [], {
    expenses: { otherExpenses_cents: 267054, carried_loss_cents: 10000 } as unknown as BooksWorkbook['expenses'],
    payouts: {
      commissions: [
        { person: 'Paul', role: 'staff', earned_cents: paul, return_label_cents: 2405, return_refund_cents: 19888, net_earned_cents: paul - 2405, paid_cents: 0, owed_all_time_cents: 0 },
        { person: 'Jacob', role: 'staff', earned_cents: jacob, return_label_cents: 802, return_refund_cents: 6629, net_earned_cents: jacob - 802, paid_cents: 0, owed_all_time_cents: 0 },
        { person: 'Brooke', role: 'staff', earned_cents: 0, return_label_cents: 802, return_refund_cents: 6629, net_earned_cents: 0, paid_cents: 0, owed_all_time_cents: 0 },
        { person: 'Steve', role: 'owner', earned_cents: steveMade, return_label_cents: 4009, return_refund_cents: 33148, net_earned_cents: steveMade - 4009, paid_cents: 0, owed_all_time_cents: 0 },
      ],
      return_costs: [
        { person: 'Paul', return_label_cents: 2405, return_refund_cents: 19888, total_cents: 22293 },
        { person: 'Jacob', return_label_cents: 802, return_refund_cents: 6629, total_cents: 7431 },
        { person: 'Brooke', return_label_cents: 802, return_refund_cents: 6629, total_cents: 7431 },
        { person: 'Steve', return_label_cents: 4009, return_refund_cents: 33148, total_cents: 37157 },
      ],
    } as BooksWorkbook['payouts'],
  }));
  const steve = rows.find((row) => row.person === 'Steve');
  const jacobRow = rows.find((row) => row.person === 'Jacob');
  assert.equal(jacobRow?.made_cents, jacob);
  assert.equal(jacobRow?.expenses_cents, 0);
  assert.equal(jacobRow?.after_cents, jacob - 7431);
  assert.equal(steve?.role, 'owner');
  assert.equal(steve?.expenses_cents, 267054);
  assert.equal(steve?.carried_cents, 10000);
  assert.equal(steve?.after_cents, steveMade - 37157 - 267054 - 10000);
});

test('afterReturnsDetail shows Steve expenses and carry-over with returns', () => {
  const made = 500000;
  const note = afterReturnsDetail({
    person: 'Steve',
    role: 'owner',
    rate_pct: 0,
    made_cents: made,
    returns_cents: 37157,
    return_label_cents: 4009,
    return_refund_cents: 33148,
    expenses_cents: 267054,
    carried_cents: 10000,
    after_cents: made - 37157 - 267054 - 10000,
  });
  assert.match(note, /Payouts rest after Paul\/Jacob/);
  assert.match(note, /labels \$40\.09/);
  assert.match(note, /monthly expenses \$2,670\.54/);
  assert.match(note, /carry-over expenses \$100\.00/);
});

test('madeThisMonthDetail explains Steve as Payouts rest after Paul and Jacob', () => {
  const note = madeThisMonthDetail({
    person: 'Steve',
    role: 'owner',
    rate_pct: 0,
    made_cents: 500000,
    returns_cents: 37157,
    return_label_cents: 4009,
    return_refund_cents: 33148,
    expenses_cents: 0,
    carried_cents: 0,
    after_cents: 500000 - 37157,
  });
  assert.match(note, /Paul and Jacob/);
  assert.match(note, /Steve got the rest/);
});

test('afterReturnsDetail explains positive after when returns came out of commission', () => {
  const note = afterReturnsDetail({
    person: 'Paul',
    role: 'staff',
    rate_pct: 30,
    made_cents: 126727,
    returns_cents: 22293,
    return_label_cents: 2405,
    return_refund_cents: 19888,
    expenses_cents: 0,
    carried_cents: 0,
    after_cents: 104434,
  });
  assert.match(note, /Should have kept \$1,267\.27/);
  assert.match(note, /labels \$24\.05/);
  assert.match(note, /commission on refunds \$198\.88/);
  assert.match(note, /=\ \$1,044\.34/);
});
