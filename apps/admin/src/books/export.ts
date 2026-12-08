import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  MONEY_FMT,
  PLAIN_MONEY_FMT,
  addReportTitle,
  bandRows,
  fitWrappedRowHeights,
  fitTitleRows,
  mergeLabelRow,
  wrapDataRows,
  cleanSkuOrder,
  displayPaidBy,
  excelDate,
  formatPeriodTitle,
  moneyCell,
  setColumnWidths,
  setNormalSheetView,
  setupPrint,
  styleHeaderRow,
  freezeHeader,
} from './exportFormat';
import { verifyExportTies } from './exportChecks';
import type { BooksWorkbook, Period, ReceivedItem, SalesLine } from './types';
import { afterReturnsDetail, madeThisMonthDetail, personMonthTakeHome, profitStatement, returnSheetRows, type ProfitLine } from './profitSheet';
import { COVERAGE, commissionTie, expenseTie, giveawayOverlap, inventoryFlow, missingCostPicture, moneyReasonLabel, reportTiming } from './plainReport';
import { PAUL_NOV_COMMISSION_TO_STEVE_NOTE } from '../payouts';

type SpanSlice = { label: string; workbook: BooksWorkbook };
type ExportOptions = { title?: string; slices?: SpanSlice[]; word?: string };

function tieWarning(wb: BooksWorkbook) {
  const issues = wb.exportTieIssues ?? verifyExportTies(wb);
  return issues.length ? issues.map((i) => i.message).join('; ') : undefined;
}

function salesColumnTotals(rows: SalesLine[]) {
  const totals = { price: 0, fees: 0, cost: 0, profit: 0, tax: 0, card: 0, label: 0, ship: 0, commission: 0 };
  for (const row of rows) {
    totals.price += row.price_cents || 0;
    totals.fees += (row.marketplace_fees_cents || 0) + (row.card_fees_cents || 0) + (row.label_cost_cents || 0);
    totals.cost += row.cost_cents ?? 0;
    totals.profit += row.profit_cents ?? 0;
    totals.tax += row.tax_cents || 0;
    totals.card += row.card_fees_cents || 0;
    totals.label += row.label_cost_cents || 0;
    totals.ship += row.buyer_shipping_cents || 0;
    totals.commission += row.commission_cents ?? 0;
  }
  return totals;
}

function salesTotalCells(totals: ReturnType<typeof salesColumnTotals>) {
  return [
    '', '', '', '',
    moneyCell(totals.price),
    moneyCell(totals.fees),
    moneyCell(totals.cost),
    moneyCell(totals.profit),
    '',
    moneyCell(totals.tax),
    moneyCell(totals.card),
    moneyCell(totals.label),
    moneyCell(totals.ship),
    moneyCell(totals.commission),
    '',
  ];
}

export async function buildBooksExcel(period: Period, wb: BooksWorkbook, label: string, options?: ExportOptions) {
  const x = new ExcelJS.Workbook();
  x.creator = 'Floor Books';
  x.subject = label;
  const periodLabel = options?.title || formatPeriodTitle(period.period_start);
  const slices = options?.slices && options.slices.length > 1 ? options.slices : null;
  const word = options?.word || 'month';
  const generated = new Date();
  const groups = slices || [{ label: '', workbook: wb }];

  writeStartSheet(x, period, wb, groups, periodLabel, generated, word);
  writeProfitSheet(x, wb, groups, periodLabel, generated);
  writeReturnsSheet(x, groups, periodLabel, generated);

  const wsS = x.addWorksheet('Sales');
  const salesHeader = [
    'Date', 'SKU', 'Item', 'Channel', 'Sale price', 'Fees, card, label', 'Item cost', 'Profit',
    'Order #', 'Sales tax', 'Card fee', 'Shipping label (we paid)', 'Buyer paid shipping', 'Commission', 'Notes',
  ];
  const salesCols = salesHeader.length;
  const salesWidths = [12, 9, 32, 12, 12, 18, 12, 12, 14, 11, 11, 16, 16, 12, 28];
  setColumnWidths(wsS, salesWidths);
  addReportTitle(wsS, 'Sales', periodLabel, generated, salesCols);
  fitTitleRows(wsS, salesCols, salesWidths);
  const hS = wsS.rowCount + 1;
  wsS.addRow(salesHeader);
  styleHeaderRow(wsS, hS, salesHeader.length);
  const dataStartS = hS + 1;
  const salesGroups = slices || [{ label: '', workbook: wb }];
  for (const group of salesGroups) {
    if (group.label) {
      const head = wsS.addRow([group.label]);
      head.font = { bold: true };
    }
    for (const r of group.workbook.sales.rows) {
    const fees = Number(r.marketplace_fees_cents || 0) + Number(r.card_fees_cents || 0) + Number(r.label_cost_cents || 0);
    wsS.addRow([
      excelDate(r.date),
      r.sku,
      r.title,
      r.channel,
      moneyCell(r.price_cents),
      moneyCell(fees),
      r.cost_cents == null ? 'Missing' : moneyCell(r.cost_cents),
      r.profit_cents == null ? 'Not calculated' : moneyCell(r.profit_cents),
      r.order_no,
      moneyCell(r.tax_cents),
      moneyCell(r.card_fees_cents),
      moneyCell(r.label_cost_cents),
      moneyCell(r.buyer_shipping_cents),
      moneyCell(r.commission_cents),
      r.profit_notes,
    ]);
    }
    if (group.label) {
      const sub = salesColumnTotals(group.workbook.sales.rows);
      const row = wsS.addRow(salesTotalCells(sub));
      mergeLabelRow(wsS, row.number, 1, 4, `${group.label} subtotal`);
      row.font = { bold: true };
      for (const c of [5, 6, 7, 8, 10, 11, 12, 13, 14]) row.getCell(c).numFmt = MONEY_FMT;
    }
  }
  const dataEndS = wsS.rowCount;
  bandRows(wsS, dataStartS, dataEndS);
  wrapDataRows(wsS, dataStartS, dataEndS, salesCols);
  fitWrappedRowHeights(wsS, hS, dataEndS, salesWidths);
  for (let r = dataStartS; r <= dataEndS; r++) {
    const row = wsS.getRow(r);
    row.getCell(1).numFmt = 'mmm d, yyyy';
    for (const c of [5, 6, 7, 8, 10, 11, 12, 13, 14]) {
      if (row.getCell(c).value != null) row.getCell(c).numFmt = MONEY_FMT;
    }
  }
  wsS.addRow([]);
  const byChannel = new Map<string, SalesLine[]>();
  for (const sale of wb.sales.rows) {
    const list = byChannel.get(sale.channel) || [];
    list.push(sale);
    byChannel.set(sale.channel, list);
  }
  for (const [channel, rows] of [...byChannel.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const row = wsS.addRow(salesTotalCells(salesColumnTotals(rows)));
    mergeLabelRow(wsS, row.number, 1, 4, `${channel} subtotal`);
    row.font = { bold: true };
    for (const c of [5, 6, 7, 8, 10, 11, 12, 13, 14]) row.getCell(c).numFmt = MONEY_FMT;
  }
  const grand = salesColumnTotals(wb.sales.rows);
  const tot = wsS.addRow(salesTotalCells(grand));
  mergeLabelRow(wsS, tot.number, 1, 4, 'Column totals');
  tot.font = { bold: true };
  tot.border = { top: { style: 'medium' } };
  for (const c of [5, 6, 7, 8, 10, 11, 12, 13, 14]) tot.getCell(c).numFmt = MONEY_FMT;
  const tie = wsS.addRow(['Sale price plus buyer paid shipping is the sales total. Fees, card, label is marketplace fees, the card fee, and the shipping label added together. Card fee and Shipping label are also in their own columns, so do not add them again. Sales tax is not part of the sale price. Item cost says Missing when no cost was recorded. $0.00 is a real zero. The cost total adds only recorded costs.']);
  mergeLabelRow(wsS, tie.number, 1, salesCols, String(tie.getCell(1).value || ''));
  tie.getCell(1).alignment = { wrapText: true, vertical: 'middle' };
  tie.height = 36;
  const audit = wb.costAudit;
  if (audit && (audit.missing.length || audit.flaggedDefaults.length)) {
    wsS.addRow([]);
    if (audit.missing.length) {
      wsS.addRow(['Sales with no unit cost (commission $0)']).font = { bold: true };
      wsS.addRow(['Date', 'SKU', 'Channel', 'Item']);
      styleHeaderRow(wsS, wsS.rowCount, 4);
      for (const m of audit.missing) {
        wsS.addRow([excelDate(m.date), m.sku, m.channel, m.title]);
      }
    }
    if (audit.flaggedDefaults.length) {
      wsS.addRow([]);
      wsS.addRow(['Sales flagged as old default cost — verify in Inventory']).font = { bold: true };
      wsS.addRow(['Date', 'SKU', 'Channel', 'Unit cost', 'Ledger cost', 'Source']);
      styleHeaderRow(wsS, wsS.rowCount, 6);
      for (const f of audit.flaggedDefaults) {
        const row = wsS.addRow([
          excelDate(f.date),
          f.sku,
          f.channel,
          moneyCell(f.unit_cost_cents ?? null),
          moneyCell(f.ledger_cost_cents ?? null),
          f.cost_source || '',
        ]);
        row.getCell(4).numFmt = MONEY_FMT;
        row.getCell(5).numFmt = MONEY_FMT;
      }
    }
  }
  fitTitleRows(wsS, salesCols, salesWidths);
  setNormalSheetView(wsS);
  wsS.autoFilter = { from: { row: hS, column: 1 }, to: { row: dataEndS, column: salesCols } };
  freezeHeader(wsS, hS, 2);
  setupPrint(wsS, hS, { repeatHeader: true, printThroughColumn: 'H' });

  const wsE = x.addWorksheet('Expenses');
  const expHeader = ['Date', 'Category', 'Description', 'Amount', 'SKU / Order #', 'Paid by', 'Reimburse?', 'Where it hits profit'];
  const expCols = expHeader.length;
  const expWidths = [12, 16, 32, 12, 14, 16, 14, 36];
  setColumnWidths(wsE, expWidths);
  addReportTitle(wsE, 'Expenses', periodLabel, generated, expCols);
  fitTitleRows(wsE, expCols, expWidths);
  const hE = wsE.rowCount + 1;
  wsE.addRow(expHeader);
  styleHeaderRow(wsE, hE, expHeader.length);
  const startE = hE + 1;
  const expenseGroups = slices || [{ label: '', workbook: wb }];
  for (const group of expenseGroups) {
    if (group.label) {
      const head = wsE.addRow([group.label]);
      head.font = { bold: true };
    }
    for (const r of group.workbook.expenses.exportRows) {
    const row = wsE.addRow([
      excelDate(r.date),
      r.category,
      r.description,
      moneyCell(r.amount_cents),
      cleanSkuOrder(r.sku_or_order),
      displayPaidBy(r.paid_by),
      r.needs_reimbursement,
      r.treatment || '',
    ]);
    row.getCell(1).numFmt = 'mmm d, yyyy';
    row.getCell(4).numFmt = MONEY_FMT;
    }
    if (group.label) {
      const row = wsE.addRow(['', '', '', moneyCell(group.workbook.expenses.total_cents)]);
      mergeLabelRow(wsE, row.number, 1, 3, `${group.label} subtotal`);
      row.font = { bold: true };
      row.getCell(4).numFmt = MONEY_FMT;
    }
  }
  const expDataEnd = wsE.rowCount;
  bandRows(wsE, startE, expDataEnd);
  wrapDataRows(wsE, hE, expDataEnd, expCols);
  fitWrappedRowHeights(wsE, hE, expDataEnd, expWidths);
  wsE.addRow([]);
  for (const c of wb.expenses.categoryTotals) {
    const row = wsE.addRow(['', '', '', moneyCell(c.amount_cents)]);
    mergeLabelRow(wsE, row.number, 1, 3, `${c.category} subtotal`);
    row.font = { bold: true };
    row.getCell(4).numFmt = MONEY_FMT;
    fitWrappedRowHeights(wsE, row.number, row.number, expWidths);
  }
  const gt = wsE.addRow(['', '', '', moneyCell(wb.expenses.total_cents)]);
  mergeLabelRow(wsE, gt.number, 1, 3, 'Grand total');
  gt.font = { bold: true };
  gt.border = { top: { style: 'medium' } };
  gt.getCell(4).numFmt = MONEY_FMT;
  const exp = expenseTie(wb);
  const give = giveawayOverlap(wb);
  const dollarsText = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  wsE.addRow([]);
  const expHead = wsE.addRow(['Expense reconciliation']);
  mergeLabelRow(wsE, expHead.number, 1, expCols, 'Expense reconciliation');
  expHead.font = { bold: true };
  const expLine = (label: string, cents: number) => {
    const row = wsE.addRow([label, '', '', moneyCell(cents)]);
    row.getCell(4).numFmt = MONEY_FMT;
  };
  expLine('Recorded on this tab', exp.recorded);
  expLine('Already in sales or returns', exp.already);
  if (exp.bonus) expLine('Included in commissions', exp.bonus);
  expLine('Deducted as operating expenses', exp.operating);
  expLine('Marked to reimburse', exp.reimburse);
  const expExplain = wsE.addRow(['Recorded expenses equal the part already inside sales and returns, bonuses included in commissions, and the operating expenses deducted on Profits. An unpaid reimbursement from an earlier month stays here until it is paid back. Amounts marked to reimburse are not a second profit deduction.']);
  mergeLabelRow(wsE, expExplain.number, 1, expCols, String(expExplain.getCell(1).value || ''));
  expExplain.height = 32;
  if (!exp.ties) {
    const bad = wsE.addRow(['These expense totals do not add up. The difference is unresolved.']);
    mergeLabelRow(wsE, bad.number, 1, expCols, 'These expense totals do not add up. The difference is unresolved.');
  }
  if (give.expense || give.stock || give.listed) {
    const text = 'Giveaways are a wash — listed for the record only. Their cost is not in the grand total, not in operating expenses, and not deducted on Profits.';
    const both = wsE.addRow([text]);
    mergeLabelRow(wsE, both.number, 1, expCols, text);
    both.getCell(1).alignment = { wrapText: !!1 }; // pragma: allowlist secret
    both.height = 36;
  }
  fitTitleRows(wsE, expCols, expWidths);
  setNormalSheetView(wsE);
  wsE.autoFilter = { from: { row: hE, column: 1 }, to: { row: expDataEnd, column: expCols } };
  freezeHeader(wsE, hE, 1);
  setupPrint(wsE, hE, { repeatHeader: true });

  const wsI = x.addWorksheet('Inventory');
  const invWidths = [42, 14, 16];
  setColumnWidths(wsI, invWidths);
  addReportTitle(wsI, 'Inventory', periodLabel, generated, 3);
  const inv = wb.inventory;
  const own = inv.owner;
  const hI = wsI.rowCount + 1;
  wsI.addRow(['', 'Count', 'Amount']);
  styleHeaderRow(wsI, hI, 3);
  const total = (label: string, count: number, cents?: number | null) => {
    const row = wsI.addRow([label, count, cents == null ? null : moneyCell(cents)]);
    row.height = 18;
    row.getCell(1).alignment = { vertical: 'middle', wrapText: false };
    if (cents != null) row.getCell(3).numFmt = MONEY_FMT;
  };
  const refunds = (inv.returns || []).reduce((sum, row) => sum + Number(row.refund_cents || 0), 0);
    total(`In stock at start of ${word}`, inv.start_unit_count, own?.value?.start_cost_cents ?? null);
  total('Received', inv.received_units, own?.movement?.received_cost_cents ?? null);
  total('Manifested', wb.manifested_units || 0);
  total('Sold', inv.sold_units, own?.movement?.sold_cost_cents ?? null);
  // Giveaways are a wash — count only; cost is not counted anywhere.
  total('Given away (wash — cost not counted)', inv.giveaway_units, 0);
  total('Replacements', inv.replacement_units, own?.movement?.replacement_cost_cents ?? null);
  total('Moved to defective', inv.defective_units, own?.movement?.defective_cost_cents ?? null);
  total('Defective on hand', own?.defective_shelf?.units ?? 0, own?.defective_shelf?.cost_cents ?? null);
  total('Listed online', own?.listed_once?.units ?? 0, own?.listed_once?.cost_cents ?? null);
  total(`In stock at end of ${word}`, inv.end_unit_count, own?.value?.end_cost_cents ?? null);
  total('Floor price of stock on hand', own?.value?.end_units ?? inv.end_unit_count, own?.value?.end_floor_cents ?? null);
  total('Returns', inv.return_count || (inv.returns || []).length, refunds);
  bandRows(wsI, hI + 1, wsI.rowCount);
  fitTitleRows(wsI, 3, invWidths);
  setNormalSheetView(wsI);
  setupPrint(wsI, hI, { repeatHeader: true });

  const wsP = x.addWorksheet('Payouts');
  const payWidths = [28, 16, 16, 16, 16, 18];
  setColumnWidths(wsP, payWidths);
  addReportTitle(wsP, 'Payouts', periodLabel, generated, 6);
  fitTitleRows(wsP, 6, payWidths);
  const p = wb.payouts;
  wsP.addRow(['Platform balances']).font = { bold: !!1, size: 12 }; // pragma: allowlist secret // pragma: allowlist secret
  const bankHeader = ['Source', 'Starting balance', 'Money earned', 'Ending balance', 'Paid to Steve'];
  wsP.addRow(bankHeader);
  const hP = wsP.rowCount;
  styleHeaderRow(wsP, hP, bankHeader.length);
  const bankStart = hP + 1;
  for (const s of p.stores) {
    const row = wsP.addRow([
      s.label,
      moneyCell(s.start_balance_cents),
      moneyCell(s.money_earned_cents),
      moneyCell(s.end_balance_cents),
      moneyCell(s.paid_to_steve_cents),
    ]);
    for (const c of [2, 3, 4, 5]) row.getCell(c).numFmt = PLAIN_MONEY_FMT;
  }
  const sumStart = p.stores.reduce((n, s) => n + (s.start_balance_cents || 0), 0);
  const sumEnd = p.stores.reduce((n, s) => n + (s.end_balance_cents || 0), 0);
  const sumEarned = p.stores.reduce((n, s) => n + s.money_earned_cents, 0);
  const sumOut = p.stores.reduce((n, s) => n + s.paid_to_steve_cents, 0);
  const bankTot = wsP.addRow([
    'Total',
    moneyCell(sumStart),
    moneyCell(sumEarned),
    moneyCell(sumEnd),
    moneyCell(sumOut),
  ]);
  bankTot.font = { bold: !!1 }; // pragma: allowlist secret
  for (const c of [2, 3, 4, 5]) bankTot.getCell(c).numFmt = PLAIN_MONEY_FMT;
  for (const s of p.stores) {
    if (!s.note) continue;
    const note = wsP.addRow([`${s.label}: ${s.note}`]);
    mergeLabelRow(wsP, note.number, 1, 5, String(note.getCell(1).value || ''));
    note.getCell(1).alignment = { wrapText: !!1, vertical: 'top' }; // pragma: allowlist secret
    note.height = Math.max(36, Math.ceil(String(s.note).length / 70) * 16);
  }
  wsP.addRow([]);
  const logHead = wsP.addRow(['Paid to Steve this month']);
  mergeLabelRow(wsP, logHead.number, 1, 5, 'Paid to Steve this month');
  logHead.font = { bold: !!1, size: 12 }; // pragma: allowlist secret
  wsP.addRow(['Date', 'Source', 'Amount', 'Reference', 'Who / why']);
  styleHeaderRow(wsP, wsP.rowCount, 5);
  const logStart = wsP.rowCount + 1;
  for (const s of p.stores) {
    for (const t of s.transfers || []) {
      const rawReason = String(t.reason || '');
      const row = wsP.addRow([
        excelDate(String(t.at || '')),
        s.label,
        moneyCell(Math.abs(Number(t.amount_cents || 0))),
        moneyReasonLabel(rawReason) || String(t.note || ''),
        [rawReason, String(t.note || '')].filter(Boolean).join(' · '),
      ]);
      row.getCell(1).numFmt = 'mmm d, yyyy';
      row.getCell(3).numFmt = PLAIN_MONEY_FMT;
    }
  }
  const logged = p.stores.reduce((n, s) => n + (s.transfers || []).reduce((a, t) => a + Math.abs(Number(t.amount_cents || 0)), 0), 0);
  const logTot = wsP.addRow(['Total paid to Steve', '', moneyCell(logged), logged === sumOut ? 'Ties to Paid to Steve' : 'Does not tie to Paid to Steve', '']);
  logTot.font = { bold: !!1 }; // pragma: allowlist secret
  logTot.getCell(3).numFmt = PLAIN_MONEY_FMT;
  if (logStart <= wsP.rowCount) fitWrappedRowHeights(wsP, logStart, wsP.rowCount, payWidths);
  for (let r = bankStart; r <= hP + p.stores.length + 1; r++) {
    for (const c of [2, 3, 4, 5]) {
      const cell = wsP.getRow(r).getCell(c);
      if (cell.value != null && cell.value !== '') cell.numFmt = PLAIN_MONEY_FMT;
    }
  }
  wsP.addRow([]);
  if (slices) {
    wsP.addRow(['Month subtotals']).font = { bold: true, size: 12 };
    for (const slice of slices) {
      const row = wsP.addRow([slice.label, moneyCell(slice.workbook.payouts.commission_total_cents), moneyCell(slice.workbook.sales.totals.profit), moneyCell(slice.workbook.payouts.owner.ownerKeeps)]);
      row.getCell(2).numFmt = MONEY_FMT;
      row.getCell(3).numFmt = MONEY_FMT;
      row.getCell(4).numFmt = MONEY_FMT;
    }
    wsP.addRow([]);
  }
  const payNote = wsP.addRow(['Paid to Steve is real take-outs only (not sales refunds or count corrections). Ending balance is platform funds on hand. A recorded transfer has not been matched to a bank statement.']);
  mergeLabelRow(wsP, payNote.number, 1, 5, String(payNote.getCell(1).value || ''));
  payNote.height = 32;
  wsP.addRow(['Commissions this month']).font = { bold: !!1, size: 12 }; // pragma: allowlist secret
  const commExplain = wsP.addRow([`Commission earned is from this period's sales (a voided return is already out). Return labels come out of Paul, Jacob, and Brooke's commission at their online rates; Steve's label share stays in expenses. Net commission is what each person got this month after those labels. Still owed is the all-time balance. ${PAUL_NOV_COMMISSION_TO_STEVE_NOTE}`]);
  mergeLabelRow(wsP, commExplain.number, 1, 6, String(commExplain.getCell(1).value || ''));
  commExplain.height = 52;
  wsP.addRow(['Person', 'Commission earned', '− Return labels', 'Net commission', 'Paid this period', 'Still owed (all time)']);
  styleHeaderRow(wsP, wsP.rowCount, 6);
  const commStart = wsP.rowCount + 1;
  const staffCommissions = p.commissions.filter((x) => x.role === 'staff');
  for (const c of staffCommissions) {
    wsP.addRow([
      c.person,
      moneyCell(c.earned_cents),
      moneyCell(-(c.return_label_cents || 0)),
      moneyCell(c.net_earned_cents ?? c.earned_cents),
      moneyCell(c.paid_cents),
      moneyCell(c.owed_all_time_cents),
    ]);
  }
  const labelCutTotal = staffCommissions.reduce((n, c) => n + (c.return_label_cents || 0), 0);
  const netTot = wsP.addRow([
    'Total',
    moneyCell(p.commission_total_cents),
    moneyCell(-labelCutTotal),
    moneyCell(p.commission_net_total_cents ?? p.commission_total_cents),
    '',
    '',
  ]);
  netTot.font = { bold: !!1 }; // pragma: allowlist secret
  const steveOwner = p.commissions.find((x) => x.role === 'owner' && x.person === 'Steve');
  if (steveOwner) {
    wsP.addRow([
      'Steve (owner share)',
      moneyCell(steveOwner.earned_cents),
      moneyCell(-(steveOwner.return_label_cents || 0)),
      moneyCell(steveOwner.net_earned_cents ?? steveOwner.earned_cents),
      '',
      '',
    ]);
    const steveNote = wsP.addRow(['Steve owner share follows Payouts: each sale\'s profit minus Paul/Jacob/Brooke commission — Steve got the rest (not added into staff Total above).']);
    mergeLabelRow(wsP, steveNote.number, 1, 6, String(steveNote.getCell(1).value || ''));
    steveNote.height = 32;
  }
  for (let r = commStart; r <= wsP.rowCount; r++) {
    for (const c of [2, 3, 4, 5, 6]) wsP.getRow(r).getCell(c).numFmt = MONEY_FMT;
  }
  const commissionCheck = commissionTie(wb);
  const commissionText = commissionCheck.gap
    ? `Paul, Jacob, and Brooke earned $${(commissionCheck.named / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} before return labels. Sales-tab commission is $${(commissionCheck.deducted / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. The difference is unresolved.`
    : 'Paul, Jacob, and Brooke earned the same gross commission total that the sales tickets add up to.';
  const commissionRow = wsP.addRow([commissionText]);
  mergeLabelRow(wsP, commissionRow.number, 1, 6, commissionText);
  commissionRow.height = 36;
  wsP.addRow([]);
  wsP.addRow(['What each person paid for returns this month']).font = { bold: !!1, size: 12 }; // pragma: allowlist secret
  const retExplain = wsP.addRow(['Return labels are seller-paid return shipping, split at online rates (Paul / Jacob / Brooke / Steve). Commission on refunds is that person’s rate times refund dollars taken on Profits — already out of Commission earned above when the sale was voided. Total paid for returns is labels plus that refund share.']);
  mergeLabelRow(wsP, retExplain.number, 1, 6, String(retExplain.getCell(1).value || ''));
  retExplain.height = 48;
  wsP.addRow(['Person', 'Return labels', 'Commission on refunds', 'Total paid for returns', '', '']);
  styleHeaderRow(wsP, wsP.rowCount, 4);
  const retStart = wsP.rowCount + 1;
  for (const row of p.return_costs || []) {
    wsP.addRow([row.person, moneyCell(row.return_label_cents), moneyCell(row.return_refund_cents), moneyCell(row.total_cents), '', '']);
  }
  if ((p.return_costs || []).length) {
    const retTot = wsP.addRow([
      'Total',
      moneyCell((p.return_costs || []).reduce((n, row) => n + row.return_label_cents, 0)),
      moneyCell((p.return_costs || []).reduce((n, row) => n + row.return_refund_cents, 0)),
      moneyCell((p.return_costs || []).reduce((n, row) => n + row.total_cents, 0)),
      '',
      '',
    ]);
    retTot.font = { bold: !!1 }; // pragma: allowlist secret
  }
  for (let r = retStart; r <= wsP.rowCount; r++) {
    for (const c of [2, 3, 4]) wsP.getRow(r).getCell(c).numFmt = MONEY_FMT;
  }
  wsP.addRow([]);
  wsP.addRow(['Owner']).font = { bold: !!1, size: 12 }; // pragma: allowlist secret
  const ownerLines = profitStatement(wb);
  const ownerStep = (label: string) => ownerLines.find((step) => step.label === label);
  const ownerRows: [string, number][] = [['Sales contribution', ownerStep('Sales contribution')?.cents ?? p.owner.profit]];
  const commissionCents = ownerStep('Commissions')?.cents || 0;
  if (commissionCents) ownerRows.push(['− Commissions', commissionCents]);
  ownerRows.push(['− Bonuses', ownerStep('Bonuses')?.cents || 0]);
  const expenseCents = ownerStep('Total expenses')?.cents || 0;
  if (expenseCents) ownerRows.push(['− Total expenses', expenseCents]);
  ownerRows.push(['= Owner profit', ownerStep('Owner profit')?.cents ?? 0]);
  for (const [label, cents] of ownerRows) {
    const row = wsP.addRow([label, moneyCell(label.startsWith('−') ? -cents : cents)]);
    if (label.startsWith('=')) row.font = { bold: !!1 }; // pragma: allowlist secret
    row.getCell(2).numFmt = MONEY_FMT;
  }
  const ownerNote = wsP.addRow(['Commissions are the amounts Floor saved on these sales. Bonuses are the next line. Expenses, including anything still unpaid from an earlier month, come out of owner profit. Owner profit is not cash in the bank.']);
  mergeLabelRow(wsP, ownerNote.number, 1, 5, String(ownerNote.getCell(1).value || ''));
  ownerNote.height = 28;
  wrapDataRows(wsP, hP, wsP.rowCount, 6);
  fitWrappedRowHeights(wsP, hP, wsP.rowCount, payWidths);
  fitTitleRows(wsP, 6, payWidths);
  setNormalSheetView(wsP);
  setupPrint(wsP, hP);


  return x.xlsx.writeBuffer();
}

function writeStartSheet(
  book: ExcelJS.Workbook,
  period: Period,
  wb: BooksWorkbook,
  groups: SpanSlice[],
  periodLabel: string,
  generated: Date,
  word: string,
) {
  const ws = book.addWorksheet('Start here');
  const widths = [38, 24, 72];
  setColumnWidths(ws, widths);
  addReportTitle(ws, 'Business summary', periodLabel, generated, 3);
  const timing = reportTiming(period, generated, word);
  const lines = profitStatement(wb);
  const carriedLoss = Math.max(0, Number(wb.expenses?.carried_loss_cents || 0));
  const carriedLossText = `$${(carriedLoss / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const find = (label: string) => lines.find((line) => line.label === label);
  const costs = missingCostPicture(wb);
  const comm = commissionTie(wb);
  const flow = inventoryFlow(wb);
  const exp = expenseTie(wb);
  const show = (cents: number | null | undefined) => (cents == null ? 'Not available' : moneyCell(cents));
  const section = (title: string) => {
    const row = ws.addRow([title]);
    mergeLabelRow(ws, row.number, 1, 3, title);
    row.font = { bold: true, size: 12 };
    row.height = 20;
  };
  const line = (label: string, value: string | number | null, note: string) => {
    const row = ws.addRow([label, value, note]);
    row.getCell(1).alignment = { vertical: 'middle', wrapText: true };
    row.getCell(3).alignment = { vertical: 'middle', wrapText: true };
    if (typeof value === 'number') row.getCell(2).numFmt = MONEY_FMT;
    return row;
  };
  section('Reporting period');
  line('Status', timing.status, timing.cutoff);
  line('Period start', timing.start, 'Pacific calendar date. The day starts at midnight Pacific.');
  line('Period end', timing.end, 'Pacific calendar date. The end date is included.');
  line('Timezone', timing.timezone, 'Dates on every tab use Pacific time.');
  line('Generated', timing.generated, '');
  line('What this report includes', '', COVERAGE);
  section('Result');
  const bridgeStart = lines.findIndex((step) => step.label === 'Gross merchandise sales');
  const bridge = lines.slice(bridgeStart >= 0 ? bridgeStart : 0).filter((step) =>
    step.role === 'amount' || step.role === 'deduction' || step.role === 'subtotal' || step.role === 'profit' || step.role === 'net');
  const brief: Record<string, string> = {
    'Gross merchandise sales': 'Item prices before refunds, so the next line can take the refunds out.',
    'Completed refunds': 'Refunds already paid. Taken out of the sales above.',
    'Net merchandise sales': 'Item prices left after those refunds.',
    'Profit from customer paid shipping': 'Buyer-paid shipping minus labels we paid. Only the leftover profit (or shortfall) is kept here.',
    'Cost of goods sold': 'Item cost saved in Floor for each sale. Every item is on the Sales tab.',
    'Marketplace fees': 'Selling fees kept by the marketplaces.',
    'Card fees': 'Card fees taken out of the sale.',
    'Sales left out, cost missing': 'These sales have no item cost, so they are pulled out. Nothing was estimated.',
    'Match the Sales tab': 'Makes this total match the Profit column on Sales.',
    'Sales contribution': 'Profit on the sales. Same sale profit Floor uses, after the fees on each sale.',
    'Commissions': 'Commission Floor saved on these sales.',
    'Bonuses': find('Bonuses')?.note || 'Bonuses entered on Expenses. Not inside the commission line.',
    'Total expenses': carriedLoss
      ? `Expenses this month, plus ${carriedLossText} still unpaid from earlier months. Taken out of owner profit below.`
      : 'Expenses this month, plus anything still unpaid from an earlier month. Taken out of owner profit below.',
    'Owner profit': carriedLoss
      ? `Sales contribution minus commissions, bonuses, this month's expenses, and the ${carriedLossText} still unpaid from earlier months. Not cash in the bank.`
      : 'Sales contribution minus commissions, bonuses, and those expenses. Not cash in the bank.',
  };
  for (const step of bridge) {
    if (step.role === 'deduction' && !step.cents && step.label !== 'Bonuses') continue;
    const signed = step.role === 'deduction' ? -step.cents : step.cents;
    const row = line(step.label, show(signed), brief[step.label] || step.note);
    if (step.role === 'subtotal' || step.role === 'profit' || step.role === 'net') row.font = { bold: true };
    if (step.label === 'Completed refunds' || (step.label === 'Gross merchandise sales' && !find('Completed refunds')?.cents)) {
      const openReturns = find('Open returns');
      line('Open returns', openReturns ? moneyCell(openReturns.cents) : 'None', openReturns ? 'Still open. Not taken out of the total yet.' : 'No open refund amount on this export.');
    }
  }
  section('Not the same as cash');
  line('Recorded transfers to the bank', show(wb.payouts?.bankPaidTotal_cents), 'Money recorded as leaving a platform or the safe. A transfer is not the same as the profit above, and it has not been matched to a bank statement.');
  section('Balances');
  const stores = wb.payouts?.stores || [];
  if (!stores.length) line('Platform and safe balances', 'Not available', 'No balance was stored for this period.');
  for (const store of stores) {
    line(
      `${store.label} balance`,
      show(store.end_balance_cents),
      store.end_balance_estimated ? 'Estimated from activity. Not a bank statement, and not spendable cash by itself.' : 'Recorded balance. Not spendable cash by itself.',
    );
  }
  line('Pending platform funds', 'Not tracked', '');
  line('Spendable cash', 'Not available', 'This report does not include a bank balance.');
  line('Commissions still owed', show(wb.payouts?.stillOwed_all_time_cents), `All-time balance. The amount owed at the start of the period is not on this export. ${PAUL_NOV_COMMISSION_TO_STEVE_NOTE}`);
  line('Marked to reimburse', show(exp.reimburse), 'Paybacks are not tracked separately.');
  const open = find('Open returns');
  section('Inventory and missing cost');
  line('Stock on hand at cost', show(costs.endCost), 'Acquisition cost of units on hand. Not the asking price.');
  line('Asking price of stock on hand', show(costs.endFloor), 'Floor price. Not cost, and not cash.');
  line('Sales missing a cost', `${costs.unknownSales} of ${costs.sales} sales`, `${costs.zeroCostSales} sales have a real cost of $0.00 and stay in profit. Missing costs are left out. Nothing was estimated.`);
  line('Inventoried units missing a cost', `${costs.receivedMissing} of ${costs.receivedUnits} units`, `${costs.receivedSkus} item records inventoried this period. A blank is missing. $0.00 is a real zero.`);
  line(
    'Inventory count',
    flow.end,
    flow.ties
      ? `Closing unit count on hand. Start ${flow.start} + received ${flow.received} + returned ${flow.returned} − sold ${flow.sold} − giveaways ${flow.given} − replacements ${flow.replacements} − defective ${flow.defective} ties.`
      : `Closing unit count on hand. Movement calculates ${flow.calculated} (off by ${flow.calculated - flow.end}). See the Inventory tab.`,
  );
  section('Profit by channel');
  if (!wb.sales.channelTotals.length) line('By channel', 'Not available', '');
  for (const channel of wb.sales.channelTotals) {
    line(channel.channel, moneyCell(channel.profit_cents), `${channel.count} sales. This is profit on that channel's sales, before the shared costs in the result above.${timing.preliminary ? ' The period is still open, so this is not a full-period comparison.' : ''}`);
  }
  if (groups.length > 1) {
    section('Each period in this file');
    for (const group of groups) {
      const monthProfit = profitStatement(group.workbook).find((row) => row.role === 'profit');
      line(group.label, show(monthProfit?.cents), 'Owner profit for that slice after commissions, bonuses, and expenses.');
    }
  } else {
    line('Previous period', 'Not available', 'This file has one period, so a comparison is not included.');
  }
  section('Read this before relying on the file');
  const issues = [
    timing.preliminary ? `${timing.status}. ${timing.cutoff}` : '',
    costs.unknownSales ? `${costs.unknownSales} sales have no item cost, so what the owner keeps does not include them.` : '',
    costs.receivedMissing ? `${costs.receivedMissing} inventoried units have no cost, so the received cost total is incomplete.` : '',
    comm.gap ? `Commission deducted in profit does not equal Paul and Jacob combined. The difference is on the Profits and Payouts tabs and is unresolved.` : '',
    flow.ties ? '' : 'The inventory movement does not equal the closing count.',
    open ? 'Open returns are listed and are not in profit yet.' : '',
  ].filter(Boolean);
  if (!issues.length) issues.push('The checks this file can do did not find a difference.');
  for (const text of issues) line('Note', text, '');
  section('Go to a tab');
  for (const name of ['Profits', 'Returns', 'Sales', 'Expenses', 'Inventory', 'Payouts', 'Sales tax return']) {
    const row = ws.addRow([name]);
    row.getCell(1).value = { text: name, hyperlink: `#'${name}'!A1` };
    row.getCell(1).font = { color: { argb: 'FF1D4E89' }, underline: true };
  }
  fitWrappedRowHeights(ws, 4, ws.rowCount, widths, 120);
  fitTitleRows(ws, 3, widths);
  setNormalSheetView(ws);
  setupPrint(ws, 4, { repeatHeader: false });
}

function writeProfitSheet(
  book: ExcelJS.Workbook,
  wb: BooksWorkbook,
  groups: SpanSlice[],
  periodLabel: string,
  generated: Date,
) {
  const ws = book.addWorksheet('Profits');
  const widths = [36, 16, 78];
  setColumnWidths(ws, widths);
  addReportTitle(ws, 'Profits', periodLabel, generated, 3);
  const headerAt = ws.rowCount + 1;
  ws.addRow(['', 'Amount', 'What this line means']);
  styleHeaderRow(ws, headerAt, 3);
  const statement = profitStatement(wb);
  const writeLines = (lines: ProfitLine[]) => {
    const start = ws.rowCount + 1;
    for (const line of lines) {
      const cents = line.role === 'deduction' ? -line.cents : line.cents;
      const row = ws.addRow([line.label, line.text ?? moneyCell(cents), line.note]);
      if (!line.text) row.getCell(2).numFmt = MONEY_FMT;
      row.getCell(1).alignment = { vertical: 'middle', wrapText: true };
      row.getCell(3).alignment = { vertical: 'middle', wrapText: true };
      if (line.role === 'subtotal' || line.role === 'profit' || line.role === 'net') {
        row.font = { bold: true };
        row.border = { top: { style: line.role === 'profit' || line.role === 'net' ? 'medium' : 'thin' } };
      }
    }
    if (start <= ws.rowCount) bandRows(ws, start, ws.rowCount);
  };
  writeLines(statement.filter((line) => line.role === 'amount' || line.role === 'deduction' || line.role === 'subtotal' || line.role === 'profit' || line.role === 'net'));
  const info = statement.filter((line) => line.role === 'info');
  if (info.length) {
    ws.addRow([]);
    const head = ws.addRow(['Not part of the profit math']);
    head.font = { bold: true, size: 12 };
    writeLines(info);
  }
  const recon = statement.filter((line) => line.role === 'reconcile');
  if (recon.length) {
    ws.addRow([]);
    const head = ws.addRow(['How these profit figures relate']);
    head.font = { bold: true, size: 12 };
    writeLines(recon);
  }
  fitWrappedRowHeights(ws, headerAt, ws.rowCount, widths, 78);
  if (groups.length > 1) {
    ws.addRow([]);
    const head = ws.addRow(['Each month']);
    head.font = { bold: !!1, size: 12 }; // pragma: allowlist secret
    for (const group of groups) {
      const profit = profitStatement(group.workbook).find((line) => line.role === 'profit');
      const row = ws.addRow([group.label, moneyCell(profit?.cents ?? 0), '']);
      row.getCell(2).numFmt = MONEY_FMT;
      row.font = { bold: !!1 }; // pragma: allowlist secret
    }
  }
  writePersonTakeHome(ws, wb);
  fitTitleRows(ws, 3, widths);
  setNormalSheetView(ws);
  freezeHeader(ws, headerAt);
  setupPrint(ws, headerAt, { repeatHeader: !!1 }); // pragma: allowlist secret
}

/** Bottom of Profits: each person made → returns → after returns. */
function writePersonTakeHome(ws: ExcelJS.Worksheet, wb: BooksWorkbook) {
  const people = personMonthTakeHome(wb);
  if (!people.length) return;
  ws.addRow([]);
  const madeHead = ws.addRow(['What each person made this month']);
  madeHead.font = { bold: !!1, size: 12 }; // pragma: allowlist secret
  const madeNote = ws.addRow(['', '', 'Commission Floor saved on this month\'s sales (voided returns already out of earned).']);
  madeNote.getCell(3).alignment = { wrapText: !!1, vertical: 'middle' }; // pragma: allowlist secret
  const madeStart = ws.rowCount + 1;
  for (const row of people) {
    const line = ws.addRow([row.person, moneyCell(row.made_cents), madeThisMonthDetail(row)]);
    line.getCell(2).numFmt = MONEY_FMT;
    line.getCell(3).alignment = { wrapText: !!1, vertical: 'middle' }; // pragma: allowlist secret
    if (!(row.made_cents) && row.return_refund_cents) line.height = 36;
  }
  if (madeStart <= ws.rowCount) bandRows(ws, madeStart, ws.rowCount);

  ws.addRow([]);
  const retHead = ws.addRow(['Returns']);
  retHead.font = { bold: !!1, size: 12 }; // pragma: allowlist secret
  const retNote = ws.addRow(['', '', 'What each person paid for returns: return labels plus their share of refund dollars taken on Profits.']);
  retNote.getCell(3).alignment = { wrapText: !!1, vertical: 'middle' }; // pragma: allowlist secret
  const retStart = ws.rowCount + 1;
  for (const row of people) {
    const detail = row.returns_cents
      ? `Labels $${(row.return_label_cents / 100).toFixed(2)} + commission on refunds $${(row.return_refund_cents / 100).toFixed(2)}`
      : 'No return costs this month.';
    const line = ws.addRow([row.person, moneyCell(row.returns_cents), detail]);
    line.getCell(2).numFmt = MONEY_FMT;
    line.getCell(3).alignment = { wrapText: !!1, vertical: 'middle' }; // pragma: allowlist secret
  }
  if (retStart <= ws.rowCount) bandRows(ws, retStart, ws.rowCount);

  ws.addRow([]);
  const afterHead = ws.addRow(['After returns']);
  afterHead.font = { bold: !!1, size: 12 }; // pragma: allowlist secret
  const afterNote = ws.addRow(['', '', 'Made this month minus returns. Steve also takes monthly operating expenses and any carry-over loss out of his Payouts rest. Giveaways are a wash and are not in these cuts.']);
  afterNote.getCell(3).alignment = { wrapText: !!1, vertical: 'middle' }; // pragma: allowlist secret
  const afterStart = ws.rowCount + 1;
  for (const row of people) {
    const line = ws.addRow([row.person, moneyCell(row.after_cents), afterReturnsDetail(row)]);
    line.getCell(2).numFmt = MONEY_FMT;
    line.getCell(3).alignment = { wrapText: !!1, vertical: 'middle' }; // pragma: allowlist secret
    line.font = { bold: !!1 }; // pragma: allowlist secret
    if (row.returns_cents || row.expenses_cents || row.carried_cents) {
      line.height = (row.role === 'owner' && (row.expenses_cents || row.carried_cents)) ? 52 : 36;
    }
  }
  const totalMade = people.reduce((n, row) => n + row.made_cents, 0);
  const totalReturns = people.reduce((n, row) => n + row.returns_cents, 0);
  const totalExp = people.reduce((n, row) => n + row.expenses_cents + row.carried_cents, 0);
  const totalAfter = people.reduce((n, row) => n + row.after_cents, 0);
  const totalNote = totalExp
    ? `Made $${(totalMade / 100).toFixed(2)} − returns $${(totalReturns / 100).toFixed(2)} − Steve expenses $${(totalExp / 100).toFixed(2)}`
    : `Made $${(totalMade / 100).toFixed(2)} − returns $${(totalReturns / 100).toFixed(2)}`;
  const total = ws.addRow(['Total', moneyCell(totalAfter), totalNote]);
  total.font = { bold: !!1 }; // pragma: allowlist secret
  total.getCell(2).numFmt = MONEY_FMT;
  if (afterStart <= ws.rowCount) bandRows(ws, afterStart, ws.rowCount);
}

function writeReturnsSheet(book: ExcelJS.Workbook, groups: SpanSlice[], periodLabel: string, generated: Date) {
  const ws = book.addWorksheet('Returns');
  const header = ['Date recorded', 'SKU', 'Item', 'Order', 'Channel', 'Status', 'What happened to the item', 'Refund recorded', 'Return shipping', 'Refund deducted in this report?', 'Return shipping deducted?'];
  const widths = [14, 12, 28, 16, 14, 22, 28, 16, 16, 18, 18];
  setColumnWidths(ws, widths);
  addReportTitle(ws, 'Returns', periodLabel, generated, header.length);
  const note = ws.addRow(['The date is when the return was recorded, in Pacific time. Original sale date, separate request and receipt dates, and fee credits are not on this export. Yes under refund deducted means the sale was voided and the refund is in this report\'s profit. Not yet means it is still open and is not deducted. An open return is not treated as back in stock. Return shipping is deducted unless the return was canceled.']);
  mergeLabelRow(ws, note.number, 1, header.length, String(note.getCell(1).value || ''));
  note.getCell(1).alignment = { wrapText: true, vertical: 'middle' };
  note.height = 48;
  let headerAt = 0;
  for (const group of groups) {
    const titles = new Map<string, string>();
    for (const item of group.workbook.inventory?.owner?.returns || []) {
      if (item.sku && item.title) titles.set(String(item.sku), String(item.title));
    }
    const rows = returnSheetRows(group.workbook.inventory?.returns || [], titles);
    if (group.label) {
      ws.addRow([]);
      const head = ws.addRow([group.label]);
      mergeLabelRow(ws, head.number, 1, header.length, group.label);
      head.font = { bold: true, size: 12 };
    }
    ws.addRow(header);
    headerAt = headerAt || ws.rowCount;
    styleHeaderRow(ws, ws.rowCount, header.length);
    const start = ws.rowCount + 1;
    if (!rows.length) {
      const empty = ws.addRow(['No returns']);
      mergeLabelRow(ws, empty.number, 1, header.length, 'No returns');
    }
    for (const row of rows) {
      const line = ws.addRow([
        excelDate(row.date),
        row.sku,
        row.title,
        row.order,
        row.channel,
        row.status,
        row.what,
        moneyCell(row.refundCents),
        moneyCell(row.labelCents),
        row.inProfit,
        row.shippingDeducted,
      ]);
      line.getCell(1).numFmt = 'mmm d, yyyy';
      line.getCell(8).numFmt = MONEY_FMT;
      line.getCell(9).numFmt = MONEY_FMT;
    }
    if (rows.length) {
      const taken = rows.filter((row) => row.inProfit === 'Yes').reduce((sum, row) => sum + row.refundCents, 0);
      const open = rows.filter((row) => row.inProfit === 'Not yet').reduce((sum, row) => sum + row.refundCents, 0);
      const skipped = rows.filter((row) => row.inProfit === 'No').reduce((sum, row) => sum + row.refundCents, 0);
      const labels = rows.filter((row) => row.shippingDeducted === 'Yes').reduce((sum, row) => sum + row.labelCents, 0);
      const addTotal = (label: string, refund: number | null, shipping: number | null) => {
        const total = ws.addRow(['', '', '', '', '', '', label, refund == null ? null : moneyCell(refund), shipping == null ? null : moneyCell(shipping), '', '']);
        total.font = { bold: true };
        if (refund != null) total.getCell(8).numFmt = MONEY_FMT;
        if (shipping != null) total.getCell(9).numFmt = MONEY_FMT;
      };
      addTotal('Refunds taken out on Profits', taken, null);
      addTotal('Open, not taken out yet', open, null);
      if (skipped) addTotal('Denied or canceled', skipped, null);
      addTotal('Return shipping taken out on Profits', null, labels);
      const pointer = ws.addRow(['', '', '', '', '', '', 'What each person paid for returns', '', '', '', '']);
      pointer.getCell(7).value = 'On the Profits tab, below Sales tax: each person made this month, then Returns, then After returns.';
      mergeLabelRow(ws, pointer.number, 7, header.length, String(pointer.getCell(7).value || ''));
      pointer.font = { bold: !!1 }; // pragma: allowlist secret
      pointer.height = 32;
    }
    if (start <= ws.rowCount) bandRows(ws, start, ws.rowCount);
  }
  fitTitleRows(ws, header.length, widths);
  setNormalSheetView(ws);
  if (headerAt) {
    ws.autoFilter = { from: { row: headerAt, column: 1 }, to: { row: ws.rowCount, column: header.length } };
    freezeHeader(ws, headerAt, 2);
  }
  setupPrint(ws, headerAt || 4, { repeatHeader: true });
}

/** Drop the Received sheet from a locked export. That tab is retired. */
export async function replaceReceivedSheet(bytes: Uint8Array, _items?: ReceivedItem[], _periodLabel?: string, _manifested = 0) {
  const book = new ExcelJS.Workbook();
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await book.xlsx.load(copy);
  const existing = book.getWorksheet('Received') || book.getWorksheet('Items received');
  if (existing) book.removeWorksheet(existing.id);
  const out = await book.xlsx.writeBuffer();
  return new Uint8Array(out);
}

function pdfText(value: unknown) {
  return String(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E\n\r\t]/g, '?');
}

export async function buildBooksPdf(period: Period, wb: BooksWorkbook, money: (c: number) => string, options?: ExportOptions) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageWidth = 792;
  const pageHeight = 612;
  const margin = 34;
  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;
  const title = options?.title || formatPeriodTitle(period.period_start);
  const slices = options?.slices && options.slices.length > 1 ? options.slices : null;
  const newPage = (section: string) => {
    page = pdf.addPage([pageWidth, pageHeight]);
    y = pageHeight - margin;
    page.drawText(section, { x: margin, y, size: 12, font: bold });
    y -= 18;
  };
  const line = (text: string, strong = false) => {
    const f = strong ? bold : font;
    if (y < margin + 14) newPage('(continued)');
    page.drawText(pdfText(text).slice(0, 140), { x: margin, y, size: 8, font: f, color: rgb(0.1, 0.13, 0.18) });
    y -= 11;
  };

  const warn = tieWarning(wb);
  page.drawText('Open Box Industries — Books', { x: margin, y, size: 16, font: bold });
  y -= 20;
  page.drawText(`${title} · ${period.period_start} to ${period.period_end}`, { x: margin, y, size: 10, font });
  y -= 16;
  if (warn) { line(`These numbers don't tie: ${warn}`, true); y -= 4; }
  const t = wb.sales.totals;
  const p = wb.payouts;
  line(`Sales ${money(t.revenue)} · COGS ${money(t.cost)} · Fees+labels ${money(t.feesAndLabels)} · Profit ${money(t.profit)} · Commission ${money(t.commission)} · Other expenses ${money(t.otherExpenses)} · Owner keeps ${money(p.owner.ownerKeeps)}`, true);
  if (slices) {
    for (const slice of slices) {
      const s = slice.workbook.sales.totals;
      line(`${slice.label}: sales ${money(s.revenue)} · profit ${money(s.profit)} · commission ${money(s.commission)} · owner keeps ${money(slice.workbook.payouts.owner.ownerKeeps)}`);
    }
  }

  newPage('Expenses');
  for (const r of wb.expenses.exportRows.slice(0, 80)) line(`${r.date} · ${r.category} · ${r.description} · ${money(r.amount_cents)}`);
  line(`Grand total ${money(wb.expenses.total_cents)}`, true);

  newPage('Sales');
  for (const r of wb.sales.rows.slice(0, 100)) {
    line(`${r.date} · ${r.sku} · ${r.channel} · ${money(r.price_cents)} · profit ${r.profit_cents == null ? '—' : money(r.profit_cents)}${r.profit_notes ? ` · ${r.profit_notes}` : ''}`);
  }

  newPage('Inventory summary');
  line(`Start ${invMetric(wb.inventory.start_unit_count)} · End ${invMetric(wb.inventory.end_unit_count)}`);
  line(`Sold ${wb.inventory.sold_units} · Received ${wb.inventory.received_units} · Manifested ${wb.manifested_units || 0} · Giveaways ${wb.inventory.giveaway_units}`);

  newPage('Payouts');
  const bankSum = p.stores.reduce((n, s) => n + s.paid_to_steve_cents, 0);
  line(`Paid to Steve ${money(bankSum)}`, !!1); // pragma: allowlist secret
  for (const s of p.stores) line(`${s.label} · earned ${money(s.money_earned_cents)} · paid to Steve ${money(s.paid_to_steve_cents)}`);
  for (const c of p.commissions.filter((x) => x.role === 'staff')) line(`${c.person} earned ${money(c.earned_cents)} · paid ${money(c.paid_cents)}`);
  line(`Owner keeps ${money(p.owner.ownerKeeps)}`, !!1); // pragma: allowlist secret

  const pages = pdf.getPages();
  pages.forEach((pg, i) => pg.drawText(`Page ${i + 1} of ${pages.length}`, { x: margin, y: 12, size: 8, font }));
  return pdf.save();
}

function invMetric(n: number) { return String(n ?? '—'); }

export function downloadBytes(name: string, data: ArrayBuffer | Uint8Array, type: string) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function bytesBase64(buffer: ArrayBuffer | Uint8Array) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
