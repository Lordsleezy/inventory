export type Row = Record<string, unknown>;

export type Period = {
  id: string;
  period_type: 'month' | 'week';
  period_start: string;
  period_end: string;
  status: 'draft' | 'ready' | 'locked';
  locked_at: string | null;
  locked_by_name?: string | null;
};

export type Check = {
  key: string;
  label: string;
  ok: boolean;
  count: number;
  detail: string;
  explanation: string | null;
};

export type FrozenMap = Map<string, number | null>;

export type BooksPayoutContext = {
  rules: import('../payouts').Rule[];
  cfg: import('../payouts').OnlineCfg;
  frozen: FrozenMap;
  staff: { user_id: string; display_name: string; email?: string | null }[];
  peopleSlots: { slot: string; employee_id: string | null }[];
};

export type DuplicatePair = {
  id: string;
  primary: ExpenseDisplayLine;
  duplicate: ExpenseDisplayLine;
};

export type DuplicateNote = { message: string; lineIds: string[]; pair?: DuplicatePair };

export type ExpenseDisplayLine = {
  id: string;
  date: string;
  category: string;
  title: string;
  amount_cents: number;
  sourceDisplay: string;
  sku_or_order: string;
  needs_reimbursement: boolean;
  countsInProfit: boolean;
  kindKey: string;
  excludeFromTotals: boolean;
  duplicateFlag?: boolean;
  meta?: string;
  /** Unpaid reimbursement from before this period. Stays until a payment covers it. */
  carried?: boolean;
  children?: ExpenseDisplayLine[];
};

export type MoneyOverviewRow = { account: string; balance_cents: number; available_cents?: number | null };

export type MoneyActivityRow = {
  id: string;
  at: string;
  direction: 'in' | 'out' | 'none';
  amount_cents: number;
  reason: string;
  note: string;
  auto?: boolean;
};

export type StoreMoneyMonth = {
  account: string;
  label: string;
  start_balance_cents: number | null;
  start_balance_estimated?: boolean;
  /** Net sales credited to this account in the period (refunds already netted). */
  money_earned_cents: number;
  /** Real take-outs to Steve / the bank. Not sales refunds or count corrections. */
  paid_to_steve_cents: number;
  end_balance_cents: number | null;
  end_balance_estimated?: boolean;
  /** Platform available-to-withdraw when known (eBay funds summary). */
  available_cents?: number | null;
  note?: string;
  transfers: MoneyActivityRow[];
};

export type CommissionPayoutLine = {
  person: string;
  role: 'staff' | 'owner';
  /** Commission Floor saved on this period's sales (voided returns already out). */
  earned_cents: number;
  /** This person's share of seller-paid return labels (comes out of commission for staff). */
  return_label_cents: number;
  /** Online-rate share of refund dollars taken in Profits — already reflected in lower earned when the sale was voided. */
  return_refund_cents: number;
  /** earned_cents minus return_label_cents (staff). What they got this month after return labels. */
  net_earned_cents: number;
  paid_cents: number;
  owed_all_time_cents: number;
};

export type ReturnCostPayoutLine = {
  person: string;
  return_label_cents: number;
  return_refund_cents: number;
  total_cents: number;
};

export type PayoutsWorkbook = {
  stores: StoreMoneyMonth[];
  bankPaidTotal_cents: number;
  commissions: CommissionPayoutLine[];
  /** Sum of staff earned_cents (gross, before return-label cut). */
  commission_total_cents: number;
  /** Sum of staff net_earned_cents after return labels. */
  commission_net_total_cents: number;
  /** Paul / Jacob / Brooke / Steve: what each paid for returns this month. */
  return_costs: ReturnCostPayoutLine[];
  stillOwed_all_time_cents: number;
  owner: { profit: number; commission: number; otherExpenses: number; ownerKeeps: number };
};

export type OnlineLabelRates = {
  paul: number;
  jacob: number;
  brooke: number;
};

export type Report = {
  period: Period;
  checks: Check[];
  books_workbook_version?: number;
  books_attributed_fee_ids?: string[];
  books_label_dedup_expense_ids?: string[];
  books_label_dedup_label_ids?: string[];
  books_unmatched_labels?: { id: string; date: string; amount_cents: number; title: string }[];
  sales: Row[];
  fees: Row[];
  labels: Row[];
  expenses: Row[];
  returns: Row[];
  dispositions: Row[];
  inventory_bought: Row[];
  manifests: Row[];
  payouts: Row[];
  payout_balances: Row[];
  payments: Row[];
  square_payments?: Row[];
  adjustments: Row[];
  /** Bonus expenses from before this period that a bonus adjustment this period split. */
  prior_bonuses?: Row[];
  prior_corrections: Row[];
  withdrawals: Row[];
  money_trail: Row[];
  inventory_summary?: InventorySummary;
  items_received?: ReceivedItem[];
};

export type InventorySummary = {
  start_unit_count: number;
  end_unit_count: number;
  start_source: string;
  end_source: string;
  sold_units: number;
  received_units: number;
  giveaway_units: number;
  replacement_units: number;
  return_count: number;
  return_to_stock_units: number;
  defective_units: number;
  giveaways: Row[];
  replacements: Row[];
  returns: Row[];
  defective_moves: Row[];
  owner?: InventoryOwner;
};

export type InventoryOwner = {
  value?: {
    start_units?: number; end_units?: number;
    start_cost_cents?: number; end_cost_cents?: number;
    start_floor_cents?: number | null; end_floor_cents?: number;
    start_source?: string; end_source?: string; start_note?: string;
  };
  categories?: { category: string; units: number; cost_cents: number; floor_cents: number; sold_units: number; sell_through: number }[];
  listed?: { channel: string; units: number; cost_cents: number }[];
  listed_once?: { units: number; cost_cents: number };
  unlisted?: { reason: string; units: number; cost_cents: number }[];
  defective_shelf?: { units: number; cost_cents: number };
  aging?: { bucket: string; units: number; cost_cents: number }[];
  movement?: Record<string, number>;
  slowest?: { sku: string; title: string; days: number | null; cost_cents: number; floor_cents: number; listed: string }[];
  returns?: { sku: string; title: string; channel: string; status: string; refund_cents: number }[];
};

export type ReceivedItem = Row;

export type BookTotals = {
  revenue: number;
  cost: number;
  fees: number;
  labelCostsOnSales: number;
  feesAndLabels: number;
  commission: number;
  profit: number;
  expense: number;
  otherExpenses: number;
  ownerKeeps: number;
  /** Bonuses included in the commission line, not in other expenses. */
  bonus_cents?: number;
  /** Buyer shipping above label cost (included in derived profit). */
  shippingSurplus: number;
  /** Ledger profit minus derived — should be ~0 after fee attribution. */
  ledgerProfitGap: number;
};

export type ExpenseLine = {
  date: string;
  category: string;
  description: string;
  amount_cents: number;
  sku_or_order: string;
  paid_by: string;
  needs_reimbursement: string;
  source: string;
  /** Already inside a sale or return line, or deducted later as an operating expense. */
  treatment?: string;
};

export type SalesLine = {
  sale_id: string;
  date: string;
  sku: string;
  title: string;
  channel: string;
  order_no: string;
  qty: number;
  price_cents: number;
  tax_cents: number;
  marketplace_fees_cents: number;
  card_fees_cents: number;
  buyer_shipping_cents: number;
  label_cost_cents: number;
  cost_cents: number | null;
  profit_cents: number | null;
  commission_cents: number | null;
  profit_notes: string;
};

export type MonthProof = {
  revenue: number;
  cost: number;
  feesAndLabels: number;
  profit: number;
  commission: number;
  ownerBeforeOther: number;
  saleCount: number;
  pendingCost: number;
};

export type CostAuditLine = {
  sale_id: string;
  date: string;
  sku: string;
  channel: string;
  title: string;
  ledger_cost_cents?: number | null;
  unit_cost_cents?: number | null;
  cost_source?: string;
};

export type BooksWorkbook = {
  proof: MonthProof;
  audit: { ticketKey: string; message: string }[];
  costAudit?: { missing: CostAuditLine[]; flaggedDefaults: CostAuditLine[] };
  exportTieIssues?: { check: string; message: string }[];
  integrity?: { ok: boolean; commissionGap_cents: number; ownerGap_cents: number; issues: { kind: string; message: string; cents?: number; saleId?: string }[] };
  expenses: {
    rows: ExpenseDisplayLine[];
    exportRows: ExpenseLine[];
    categoryTotals: { category: string; amount_cents: number }[];
    total_cents: number;
    reimburse_cents: number;
    otherExpenses_cents: number;
    bonus_cents?: number;
    bonus_lines?: { person: string; cents: number; note: string }[];
    /** Net loss from earlier months that later profit has not covered. Added to total expenses. */
    carried_loss_cents?: number;
    duplicates: DuplicateNote[];
  };
  sales: { rows: SalesLine[]; channelTotals: { channel: string; revenue_cents: number; profit_cents: number; count: number }[]; totals: BookTotals };
  payouts: PayoutsWorkbook;
  inventory: InventorySummary;
  received: ReceivedItem[];
  /** Sum of manifest item counts dated in this period. */
  manifested_units: number;
  /** Online commission % used to split seller-paid return labels. */
  onlineRates?: OnlineLabelRates;
};
