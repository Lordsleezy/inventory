import { useCallback, useEffect, useMemo, useState } from 'react';
import { HideClerkGuidesContext } from './clerkGuideVisibility';
import type { Session } from '@supabase/supabase-js';
import { floorCloud, isNetworkAuthFailure, loadStaffSession, reportFailedLogin, staffSignInAttempts, type StaffSession } from '@floor/cloud';
import { InventoryPage } from './InventoryPage';
import { OrdersPage } from './OrdersPage';
import { ReturnsPage } from './ReturnsPage';
import { ClaimsPage } from './ClaimsPage';
import { PackingLabelsPage } from './PackingLabelsPage';
import { ReceiptsPage } from './ReceiptsPage';
import { RegisterPage } from './RegisterPage';
import { MoneyPage } from './MoneyPage';
import { BooksPage } from './BooksPage';
import './books.css';
import { ManifestsPage } from './ManifestsPage';
import { LocationsPage } from './LocationsPage';
import { AuditPage } from './AuditPage';
import { TicketsPage } from './TicketsPage';
import { InsightsPage } from './InsightsPage';
import { DropshipPage } from './dropship/DropshipPage';
import { LogsPage } from './LogsPage';
import { ClientErrorReporter } from './clientLog';
import { commissionProfit, displayPaymentNote, effectiveCommissionSplit, frozenCommissionBase, frozenCutsForTicket, inStoreOverrideRate, isBonusCategory, isOnline, NO_ONLINE, ownerPayoutSummary, PAUL_NOV_COMMISSION_TO_STEVE_NOTE, paymentAllocation, payout, payoutCardIncludesSale, payoutHoldForTicket, payoutHoldLabel, profit, reimbursementStillOwed, remainingProfit, reportProfitCents, liveSalesProfitSummary, steveBrookeEraEarned, steveMainCounterFromDay, steveRemainderRateLabel, steveTrackingWeekStart, steveTrackingWeekEnd, withCommissionPaymentTag, type CommissionOverride, type OnlineCfg, type PayoutHold, type Rule } from './payouts';
import { ebayNeedsShippingLabel, formatLabelWithPending, parseShipCostSource } from './shipCostSource';
import { splitLiveSalesShipping, type ShipEstimateSettings, type ShipPackage } from './cheapestShipEstimate';
import { loadShipEstimateSettings, loadShipPackagesForSkus, skusNeedingShipEstimate } from './liveSalesShipPackages';
import { CommissionOverrideControls, CommissionOverrideMark } from './CommissionOverride';
import { ExpensesPage, type Expense as StoreExpense } from './ExpensesPage';
import { ConnectionsPage } from './ConnectionsPage';
import { AmazonPage } from './AmazonPage';
import { ChannelListingPage } from './ChannelListingPage';
import { OnlinePage } from './OnlinePage';
import { ReportsPage } from './ReportsPage';
import { ProfitSplit } from './ProfitSplit';
import { NativePayouts } from './NativePayouts';
import { PayoutRequestQueue } from './PayoutRequestQueue';
import { SettingsPage } from './SettingsPage';
import { refreshLabelPaper } from './labelPrint';
import { AssociateSettings } from './AssociateSettings';
import { type MainPage, type NavState, defaultNavState, desktopLanding, parseNavFromLocation, writeNavToLocation } from './navigation';
import { HomePage } from './HomePage';
import { TraciHome } from './TraciHome';
import type { TraciQueue } from './traciHome';
import { DeskSidebar } from './DeskSidebar';
import { emptyPulse, loadDeskPulse } from './deskPulse';
import { firstName } from './homeGreeting';
import { deskAllowedPages, deskRoleLabel, resolveDeskAccess, viewerIsOrdersOnly, type DeskAccess } from './deskNav';
import { viewerCanSeeSafeCash, viewerIsBrooke, viewerIsJacob } from './books/personMerge';
import { clearAdminReturn, readAdminReturn } from './adminImpersonation';

/** Desktop sidebar only — channel tools, connections, and store ops not on the phone More tab. */
const DESKTOP_OTHER_PAGES: MainPage[] = ['ebay', 'depop', 'amazon', 'tiktok', 'marketplaces', 'manifests', 'insights', 'dropship', 'locations', 'audit', 'tickets', 'logs'];
import { errText } from './errText';
import { isStandaloneApp, shouldShowInstallGate, usePhoneAppShell } from './appMode/isAppMode';
import { InstallGate } from './appMode/InstallGate';
import { AppModeShell } from './appMode/AppModeShell';
import { NeedsAttentionPanel } from './NeedsAttentionPanel';
import { isInStoreChannel } from './channels';
import { replacementAddback, replacementLine, type Disposition } from './dispositions';
import { loadAllPortalExpenses } from './payoutExpenses';
import { CommissionMath } from './CommissionMath';
import { setReplacementRows, useReplacementsForSale } from './replacementsStore';

const sb = floorCloud();
const zone = 'America/Los_Angeles';
const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n / 100);
const moneyEntry = /^\d*(?:\.\d{0,2})?$/;
const cleanMoney = (value: string) => (Number(value === '.' ? 0 : value || 0)).toFixed(2);
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
const day = (d: Date) => { const p = Object.fromEntries(dateFmt.formatToParts(d).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
const today = () => day(new Date());
const datePlus = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function laMidnight(d: string) {
  const [y, m, a] = d.split('-').map(Number);
  let t = Date.UTC(y, m - 1, a, 8);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(parts.formatToParts(new Date(t)).map(x => [x.type, Number(x.value)]));
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    t += Date.UTC(y, m - 1, a) - seen;
  }
  return new Date(t).toISOString();
}
const weekStart = (d: string) => { const wd = new Date(`${d}T12:00:00Z`).getUTCDay(); return datePlus(d, -(wd + 6) % 7); };
const range = (start: string, end: string) => ({ p_from: laMidnight(start), p_to: laMidnight(end) });
const stamp = (s: string) => new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(s));

type Line = { id: number; ticket_key: string; sku: string; title: string; qty: number; sold_at: string; price_cents: number; tax_cents: number; card_fee_cents: number; cost_cents: number | null; payment_method: string | null; cash_cents: number | null; card_cents: number | null; actor_id: string | null; actor_name: string; channel: string; receipt_no: string; list_price_cents: number | null; override_price_cents: number | null; override_reason: string | null; override_by_name: string | null; ebay_fee_cents?: number | null; baked_ship_cents?: number | null; cost_source?: string | null; channel_fee_cents?: number | null; fee_source?: string | null; ship_cost_cents?: number | null; ship_cost_source?: string | null; processing_fee_cents?: number | null; processing_fee_source?: string | null; tax_remitted_by?: string | null; tax_collected_cents?: number | null; tax_owed_cents?: number | null; ask_cents?: number | null; variance_cents?: number | null; profit_cents?: number | null; shipping_cents?: number | null };
type VoidedLine = {
  id: number; ticket_key: string; sku: string; title: string; qty: number;
  sold_at: string; voided_at: string; void_reason: string | null;
  price_cents: number; tax_cents: number; card_fee_cents: number;
  cost_cents: number | null; payment_method: string | null;
  cash_cents: number | null; card_cents: number | null;
  actor_id: string | null; actor_name: string; channel: string; receipt_no: string | null;
  channel_fee_cents: number | null; ship_cost_cents: number | null;
  processing_fee_cents: number | null; profit_cents: number | null;
  shipping_cents: number | null; order_no: string | null; buyer_name: string | null;
};
type Ticket = { key: string; at: string; lines: Line[]; subtotal: number; tax: number; fee: number; total: number; cash: number; card: number; method: string; actorId: string | null; actor: string; cost: number | null; channel: string; ebayFeeCents: number; bakedShipCents: number; feeCents: number; shipCostCents: number; shipCostSource: string; pendingLabelCreditCents: number; processingFeeCents: number; shippingCents: number; costEstimated: boolean; taxOwedCents: number; taxCollectedCents: number; varianceCents: number | null; profitCents: number | null; commissionOverride: CommissionOverride | null; frozenOnline?: { paulPct: number; jacobPct: number; brookePct?: number } | null; absorbFees?: boolean | null; needsMatch?: boolean; webOrderId?: string; orderNo?: string | null; buyerName?: string | null };
type UnmatchedOrder = {
  id: string; ticket_key: string; order_no: string | null; sku: string; title: string;
  channel: string; at: string; price_cents: number; tax_cents: number; shipping_cents: number;
  total_cents: number; buyer_name: string | null; buyer_email: string | null;
  match_status: string | null; marketplace_url?: string | null;
};
type OverrideMap = Map<string, CommissionOverride>;
/** `${ticket_key}|${employee_id}` → frozen commission cents (null = waiting on cost). */
type FrozenMap = Map<string, number | null>;
type Person = { user_id: string; display_name: string; kind: string };
type Payment = { id: string; employee_id: string; amount_cents: number; paid_at: string; paid_by: string; legacy_ticket_key: string | null; note: string | null };
type PayoutAdjustment = {
  id: string; employee_id: string; amount_cents: number; reason: string; fee_rule_change?: boolean;
  return_id: string | null; replacement_id?: string | null; sale_id: number | null; ticket_key: string | null;
  sale_commission_cents: number | null; created_at: string;
};
type Expense = { description: string; category: string; amount_cents: number; needs_reimbursement?: boolean; employee_id?: string };
type Summary = { sales_cents: number; tax_cents: number; card_fee_cents: number; collected_cents: number; cash_cents: number; card_cents: number; other_cents: number; sale_count: number; payout_cents: number; payout_unset: number };
type Report = { id: string; period_type: 'daily' | 'weekly'; period_start: string; period_end: string; summary: Summary; expenses: Expense[]; notes: string; created_at: string; created_by: string; edited_at: string; edited_by: string };

function SaleItem({ line }: { line: Line }) {
  const replacements = useReplacementsForSale(line.id);
  const overridden = line.list_price_cents !== null && line.override_price_cents !== null
    && line.list_price_cents !== line.override_price_cents;
  return <div>{line.qty > 1 ? `${line.qty}× ` : ''}{line.title} <span>· SKU {line.sku}</span>
    {overridden && <small className="sale-override">Price override: {money(line.list_price_cents!)} → {money(line.override_price_cents!)}
      {line.override_by_name && ` · ${line.override_by_name}`}{line.override_reason && ` · ${line.override_reason}`}</small>}
    {line.variance_cents != null && line.variance_cents !== 0 && !overridden &&
      <small className="sale-override">Sold {line.variance_cents > 0 ? '+' : '−'}{money(Math.abs(line.variance_cents))} vs ask</small>}
    {replacements?.map(d => <small className="sale-override" key={d.id}>{replacementLine(d, money, stamp)}</small>)}
    {line.cost_source === 'default' && <small className="sale-override">cost: category default</small>}
    {line.cost_source === 'collectible' && <small className="sale-override">collectible · $0 cost</small>}
    {line.fee_source === 'estimated' && (line.channel_fee_cents ?? 0) > 0 && <small className="sale-override">{money(line.channel_fee_cents!)} est. channel fee</small>}
  </div>;
}

function tickets(lines: Line[], overrides: OverrideMap = new Map()): Ticket[] {
  const map = new Map<string, Ticket>();
  for (const l of lines) {
    let t = map.get(l.ticket_key);
    if (!t) { t = { key: l.ticket_key, at: l.sold_at, lines: [], subtotal: 0, tax: 0, fee: 0, total: 0, cash: 0, card: 0, method: l.payment_method || 'other', actorId: l.actor_id, actor: l.actor_name, cost: 0, channel: l.channel, ebayFeeCents: 0, bakedShipCents: 0, feeCents: 0, shipCostCents: 0, shipCostSource: l.ship_cost_source || 'none', pendingLabelCreditCents: 0, processingFeeCents: 0, shippingCents: 0, costEstimated: false, taxOwedCents: 0, taxCollectedCents: 0, varianceCents: null, profitCents: 0, commissionOverride: overrides.get(l.ticket_key) || null }; map.set(l.ticket_key, t); } // pragma: allowlist secret
    t.lines.push(l); t.subtotal += l.price_cents; t.tax += l.tax_cents; t.fee += l.card_fee_cents;
    t.ebayFeeCents += l.ebay_fee_cents || 0; t.bakedShipCents += l.baked_ship_cents || 0;
    t.feeCents += l.channel_fee_cents ?? l.ebay_fee_cents ?? 0;
    t.shipCostCents += l.ship_cost_cents ?? l.baked_ship_cents ?? 0;
    {
      const cur = parseShipCostSource(t.shipCostSource).base.toLowerCase();
      const next = parseShipCostSource(l.ship_cost_source).base.toLowerCase();
      if (next !== 'none' && (cur === 'none' || cur === 'estimated' || cur === 'baked')) t.shipCostSource = l.ship_cost_source || next;
    }
    t.pendingLabelCreditCents += parseShipCostSource(l.ship_cost_source).pendingCreditCents;
    t.processingFeeCents += l.processing_fee_cents || 0;
    t.shippingCents += l.shipping_cents || 0;
    t.taxOwedCents += l.tax_owed_cents ?? l.tax_cents;
    t.taxCollectedCents += l.tax_collected_cents ?? l.tax_cents;
    if (l.cost_source === 'default') t.costEstimated = true;
    if (l.variance_cents !== null && l.variance_cents !== undefined) t.varianceCents = (t.varianceCents ?? 0) + l.variance_cents;
    if (l.cost_cents === null) t.cost = null;
    else if (t.cost !== null) t.cost += l.cost_cents;
  }
  for (const t of map.values()) {
    t.total = t.subtotal + t.tax + t.fee;
    t.profitCents = t.cost === null ? null : t.subtotal + t.shippingCents - t.feeCents - t.shipCostCents
      - t.processingFeeCents - t.cost;
    const x = t.lines[0];
    t.cash = x.cash_cents ?? (t.method === 'cash' ? t.total : 0);
    t.card = x.card_cents ?? (t.method === 'card' ? t.total : 0);
  }
  return [...map.values()].sort((a, b) => b.at.localeCompare(a.at));
}
const check = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };
async function sales(start: string, end: string, overrides: OverrideMap = new Map()) { return tickets(check<Line[]>(await sb.rpc('portal_sales', range(start, end))), overrides); }
function unmatchedTickets(rows: UnmatchedOrder[]): Ticket[] {
  return (rows || []).map(o => ({
    key: o.ticket_key || `unmatched:${o.id}`,
    at: o.at,
    lines: [{
      id: 0,
      ticket_key: o.ticket_key || `unmatched:${o.id}`,
      sku: o.sku || 'UNMATCHED',
      title: o.title || `${o.channel || 'marketplace'} sale`,
      qty: 1,
      sold_at: o.at,
      price_cents: o.price_cents || 0,
      tax_cents: o.tax_cents || 0,
      card_fee_cents: 0,
      cost_cents: null,
      payment_method: 'marketplace',
      cash_cents: null,
      card_cents: null,
      actor_id: null,
      actor_name: 'Online',
      channel: o.channel,
      receipt_no: o.order_no || 'UNMATCHED',
      list_price_cents: null,
      override_price_cents: null,
      override_reason: null,
      override_by_name: null,
      profit_cents: null,
      shipping_cents: o.shipping_cents || 0,
    }],
    subtotal: o.price_cents || 0,
    tax: o.tax_cents || 0,
    fee: 0,
    total: o.total_cents || o.price_cents || 0,
    cash: 0,
    card: 0,
    method: 'marketplace',
    actorId: null,
    actor: 'Online',
    cost: null,
    channel: o.channel,
    ebayFeeCents: 0,
    bakedShipCents: 0,
    feeCents: 0,
    shipCostCents: 0,
    shipCostSource: 'none',
    pendingLabelCreditCents: 0,
    processingFeeCents: 0,
    shippingCents: o.shipping_cents || 0,
    costEstimated: false,
    taxOwedCents: o.tax_cents || 0,
    taxCollectedCents: o.tax_cents || 0,
    varianceCents: null,
    profitCents: null,
    commissionOverride: null,
    needsMatch: true,
    webOrderId: o.id,
    orderNo: o.order_no,
    buyerName: o.buyer_name,
  })).sort((a, b) => b.at.localeCompare(a.at));
}
async function unmatchedOrders(start: string, end: string) {
  try {
    return unmatchedTickets(check<UnmatchedOrder[]>(await sb.rpc('portal_unmatched_orders', range(start, end))));
  } catch (e) {
    // Older DBs without the RPC should still load matched Live Sales.
    if (/portal_unmatched_orders|PGRST202|404|does not exist/i.test(String(e))) return [];
    throw e;
  }
}
async function voidedSales(start: string, end: string) {
  return check<VoidedLine[]>(await sb.rpc('portal_voided_sales', range(start, end)));
}
async function reportLines(r: { period_start: string; period_end: string }) {
  const lines: Line[] = [];
  for (let offset = 0;; offset += 1000) {
    const batch = check<Line[]>(await sb.rpc('portal_sales', range(r.period_start, r.period_end)).range(offset, offset + 999));
    lines.push(...batch);
    if (batch.length < 1000) return lines;
  }
}
async function storedCommissionOverrides(storeId: string): Promise<OverrideMap> {
  const map: OverrideMap = new Map();
  try {
    for (let offset = 0;; offset += 1000) {
      const res = await sb.from('portal_commission_overrides')
        .select('ticket_key,paul_pct,jacob_pct')
        .eq('store_id', storeId)
        .range(offset, offset + 999);
      // Migration not applied yet / schema cache miss — don't block Live Sales or Payouts.
      if (res.error) {
        const msg = res.error.message || '';
        if (/portal_commission_overrides|schema cache|does not exist|Could not find the table/i.test(msg)) {
          return map;
        }
        throw new Error(msg);
      }
      const batch = (res.data || []) as { ticket_key: string; paul_pct: number; jacob_pct: number }[];
      for (const row of batch) {
        map.set(row.ticket_key, { paulPct: Number(row.paul_pct), jacobPct: Number(row.jacob_pct) });
      }
      if (batch.length < 1000) return map;
    }
  } catch (e) {
    const msg = errText(e);
    if (/portal_commission_overrides|schema cache|does not exist|Could not find the table/i.test(msg)) {
      return map;
    }
    throw e;
  }
}
async function storedReports(storeId: string) {
  const reports: Report[] = [];
  for (let offset = 0;; offset += 1000) {
    const batch = check<Report[]>(await sb.from('portal_reports').select('*').eq('store_id', storeId).order('created_at', { ascending: false }).range(offset, offset + 999));
    reports.push(...batch);
    if (batch.length < 1000) return reports;
  }
}
async function frozenCommissions(): Promise<{ amounts: FrozenMap; onlineRates: Map<string, { paulPct: number; jacobPct: number; brookePct?: number }>; absorbFees: Map<string, boolean> }> {
  const amounts: FrozenMap = new Map();
  const onlineRates = new Map<string, { paulPct: number; jacobPct: number; brookePct?: number }>();
  const absorbFees = new Map<string, boolean>();
  for (let offset = 0;; offset += 1000) {
    const res = await sb.rpc('portal_payout_commissions').range(offset, offset + 999);
    // Before the payout migration is applied the RPC does not exist: fall back to browser math.
    if (res.error) { if (/portal_payout_commissions|PGRST202|404|does not exist/i.test(res.error.message)) return { amounts, onlineRates, absorbFees }; throw new Error(res.error.message); }
    const batch = (res.data || []) as { ticket_key: string; employee_id: string; amount_cents: number | null; online?: boolean; online_pct?: number | null; online_jacob_pct?: number | null; online_brooke_pct?: number | null; absorb_fees?: boolean | null }[];
    for (const row of batch) {
      amounts.set(`${row.ticket_key}|${row.employee_id}`, row.amount_cents);
      if (row.online) onlineRates.set(row.ticket_key, { paulPct: Number(row.online_pct) || 0, jacobPct: Number(row.online_jacob_pct) || 0, brookePct: Number(row.online_brooke_pct) || 0 });
      if (typeof row.absorb_fees === 'boolean') absorbFees.set(row.ticket_key, row.absorb_fees);
    }
    if (batch.length < 1000) return { amounts, onlineRates, absorbFees };
  }
}
async function storedPayments(storeId: string) {
  const payments: Payment[] = [];
  for (let offset = 0;; offset += 1000) {
    const batch = check<Payment[]>(await sb.from('portal_payout_payments')
      .select('id,employee_id,amount_cents,paid_at,paid_by,legacy_ticket_key,note')
      .eq('store_id', storeId).is('voided_at', null).order('paid_at', { ascending: false })
      .range(offset, offset + 999));
    payments.push(...batch);
    if (batch.length < 1000) return payments;
  }
}
async function storedPayoutAdjustments(): Promise<PayoutAdjustment[]> {
  try {
    const rows = check<PayoutAdjustment[]>(await sb.rpc('portal_payout_adjustments'));
    return rows || [];
  } catch (e) {
    const msg = errText(e);
    if (/portal_payout_adjustments|schema cache|does not exist|PGRST202|404/i.test(msg)) return [];
    throw e;
  }
}
async function payoutSales(overrides: OverrideMap = new Map()) {
  const lines: Line[] = [];
  for (let offset = 0;; offset += 1000) {
    const batch = check<Line[]>(await sb.rpc('portal_payout_sales').range(offset, offset + 999));
    lines.push(...batch);
    if (batch.length < 1000) break;
  }
  return tickets(lines, overrides);
}
/** Same window as Reports → Profit → All time (ChannelReportPage). */
const PROFIT_ALL_TIME_START = '2020-01-01';
function profitReportEndDate() {
  return new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}
/** eBay insertion and store subscription. Not attached to a sale, so payout sales omit them. */
async function ebayInsertionFees(storeId: string) {
  const end = profitReportEndDate();
  let total = 0;
  for (let offset = 0;; offset += 1000) {
    const batch = check<{ amount_cents: number | null }[]>(await sb.from('portal_expenses')
      .select('amount_cents')
      .eq('store_id', storeId)
      .eq('source', 'ebay')
      .is('voided_at', null)
      .gte('spent_on', PROFIT_ALL_TIME_START)
      .lt('spent_on', end)
      .range(offset, offset + 999));
    total += batch.reduce((n, row) => n + (row.amount_cents || 0), 0);
    if (batch.length < 1000) return total;
  }
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [store, setStore] = useState<string | null>(null);
  const [deskAccess, setDeskAccess] = useState<DeskAccess>('staff');
  const fullAccess = deskAccess === 'admin';
  const moneyAccess = deskAccess === 'admin' || deskAccess === 'owner';
  const [staffSession, setStaffSession] = useState<StaffSession | null>(null);
  const safeCashOnly = deskAccess === 'staff' && viewerCanSeeSafeCash(staffSession?.displayName, session?.user.email);
  const staffPayoutTab = deskAccess === 'staff' && (
    viewerIsBrooke(staffSession?.displayName, session?.user.email)
    || viewerIsJacob(staffSession?.displayName, session?.user.email)
  );
  /** Slate redesign is the Floor look for every login, including the sign-in screen. */
  const paulUi = true;
  useEffect(() => {
    document.documentElement.classList.add('paul-ui', 'floor-retail');
    return () => document.documentElement.classList.remove('paul-ui', 'floor-retail');
  }, []);
  const ordersOnly = viewerIsOrdersOnly(session?.user.email);
  const deskOpts = { safeCash: safeCashOnly, ordersOnly };
  const [accessReady, setAccessReady] = useState(false);
  const [nav, setNav] = useState<NavState>(() => desktopLanding(parseNavFromLocation()));
  const [pulse, setPulse] = useState(emptyPulse());
  const page = nav.page;
  const go = (patch: Partial<NavState>) => setNav(n => ({ ...n, ...patch }));
  const [focusOrderId, setFocusOrderId] = useState<string | null>(null);
  const [focusOrdersView, setFocusOrdersView] = useState<TraciQueue | null>(null);
  const [selectedDay, setSelectedDay] = useState(today());
  const [salesScope, setSalesScope] = useState<'all' | 'instore' | 'online' | 'voided'>('all');
  const [live, setLive] = useState<Ticket[]>([]);
  const [liveShipPkgs, setLiveShipPkgs] = useState<Record<string, ShipPackage>>({});
  const [liveShipSettings, setLiveShipSettings] = useState<ShipEstimateSettings>({});
  const [voided, setVoided] = useState<VoidedLine[]>([]);
  const [allSales, setAllSales] = useState<Ticket[]>([]);
  const [ebayFees, setEbayFees] = useState(0);
  const [people, setPeople] = useState<Person[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [payoutAdjustments, setPayoutAdjustments] = useState<PayoutAdjustment[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [expenses, setExpenses] = useState<StoreExpense[]>([]);
  const [onlineCfg, setOnlineCfg] = useState<OnlineCfg>(NO_ONLINE);
  const [commissionOverrides, setCommissionOverrides] = useState<OverrideMap>(new Map());
  const [frozen, setFrozen] = useState<FrozenMap>(new Map());
  const [frozenOnlineRates, setFrozenOnlineRates] = useState<Map<string, { paulPct: number; jacobPct: number; brookePct?: number }>>(new Map());
  const [editing, setEditing] = useState<Report | 'daily' | 'weekly' | null>(null);
  const [reportReadOnly, setReportReadOnly] = useState(false);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try { return localStorage.getItem('floor_admin_nav_collapsed') === '1'; } catch { return false; }
  });
  /** Hover expands the retracted rail until the user clicks «/» (pinned until next login). */
  const [navHoverPeek, setNavHoverPeek] = useState(() => {
    try { return !window.matchMedia('(pointer: coarse)').matches; } catch { return true; }
  });
  const [navHoverOpen, setNavHoverOpen] = useState(false);
  /** Keeps hover-peek rail open after clicking a nav group (collapsed desktop). */
  const [navPeekSticky, setNavPeekSticky] = useState(false);
  const [navGroup, setNavGroup] = useState<'reports' | 'inventory' | 'other' | null>(null);
  const [showInstallGate, setShowInstallGate] = useState(() => shouldShowInstallGate());
  // Re-check on mount so store-phone Chrome / kiosk / persisted app mode win over the install coach.
  const [standaloneApp, setStandaloneApp] = useState(() => isStandaloneApp());
  const [phoneAppShell, setPhoneAppShell] = useState(() => usePhoneAppShell());
  useEffect(() => {
    if (isStandaloneApp()) setStandaloneApp(true);
    setPhoneAppShell(usePhoneAppShell());
    const mq = window.matchMedia('(max-width: 900px), (pointer: coarse)');
    const sync = () => setPhoneAppShell(usePhoneAppShell());
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);
  useEffect(() => {
    if (!session) return;
    void refreshLabelPaper(sb);
  }, [session]);
  useEffect(() => {
    document.documentElement.classList.add('dark');
    if (phoneAppShell) document.documentElement.classList.remove('desk');
    else document.documentElement.classList.add('desk');
    return () => { document.documentElement.classList.remove('dark', 'desk'); };
  }, [phoneAppShell]);

  useEffect(() => {
    void sb.auth.getSession().then(({ data }) => setSession((current) => current ?? data.session));
    const { data } = sb.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'SIGNED_IN') {
        let narrow = false;
        try { narrow = window.matchMedia('(max-width: 900px)').matches; } catch { /* ignore */ }
        if (!narrow) {
          setNavCollapsed(true);
          let peek = true;
          try { peek = !window.matchMedia('(pointer: coarse)').matches; } catch { /* ignore */ }
          setNavHoverPeek(peek);
        } else {
          setNavCollapsed(false);
          setNavHoverPeek(false);
        }
        setNavHoverOpen(false);
        setNavPeekSticky(false);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => { writeNavToLocation(nav); }, [nav]);
  useEffect(() => {
    if (!session?.access_token || !store) return;
    let alive = true;
    const dayKey = today();
    const span = range(dayKey, datePlus(dayKey, 1));
    void loadDeskPulse(sb, session.access_token, span.p_from, span.p_to).then((next) => { if (alive) setPulse(next); });
    return () => { alive = false; };
  }, [session?.access_token, store]);
  useEffect(() => {
    const onPop = () => setNav(desktopLanding(parseNavFromLocation()));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    if (page === 'reports') setNavGroup('reports');
    else if (page === 'inventory') setNavGroup('inventory');
    else if (DESKTOP_OTHER_PAGES.includes(page)) setNavGroup('other');
    if (page === 'register') {
      // Desktop: collapse sidebar for POS. Mobile uses the hamburger drawer — keep labels visible.
      let narrow = false;
      try { narrow = window.matchMedia('(max-width: 900px)').matches; } catch { /* ignore */ }
      if (!narrow) {
        setNavCollapsed(true);
        setNavHoverOpen(false);
      }
    }
  }, [page]);
  useEffect(() => {
    document.body.classList.toggle('menu-lock', menuOpen);
    return () => document.body.classList.remove('menu-lock');
  }, [menuOpen]);
  useEffect(() => {
    // Desktop collapse bit is sticky in localStorage; on phones it blanked the drawer (labels display:none).
    const mq = window.matchMedia('(max-width: 900px)');
    const sync = () => {
      if (mq.matches) {
        setNavCollapsed(false);
        setNavHoverOpen(false);
        setNavHoverPeek(false);
      }
    };
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);
  const closeMenu = () => setMenuOpen(false);
  const goNav = (patch: Partial<NavState>) => {
    go(patch);
    setEditing(null);
    closeMenu();
    if (navPeekSticky) {
      setNavPeekSticky(false);
      if (navCollapsed) setNavHoverOpen(false);
    }
    if (patch.page === 'register') {
      let narrow = false;
      try { narrow = window.matchMedia('(max-width: 900px)').matches; } catch { /* ignore */ }
      if (!narrow) {
        setNavCollapsed(true);
        setNavHoverOpen(false);
      }
    }
  };
  const userId = session?.user.id;
  useEffect(() => {
    setStore(null);
    setDeskAccess('staff');
    setStaffSession(null);
    setAccessReady(false);
    setLive([]); setAllSales([]); setPeople([]); setRules([]); setPayments([]); setReports([]); setExpenses([]); setOnlineCfg(NO_ONLINE); setCommissionOverrides(new Map());
    if (!userId) return;
    let alive = true;
    void (async () => {
      try {
        const [{ data: portal, error: portalErr }, staff] = await Promise.all([
          sb.from('portal_admins').select('store_id').eq('user_id', userId).maybeSingle(),
          loadStaffSession(),
        ]);
        if (!alive) return;
        if (portalErr && portalErr.code !== 'PGRST116') setError(portalErr.message);
        const portalStore = portal?.store_id || null;
        const staffStore = staff?.storeId || null;
        const nextAccess = resolveDeskAccess(staff?.role, Boolean(portalStore));
        const nextStore = portalStore || staffStore;
        if (!nextStore) {
          setStore(null);
          setDeskAccess('staff');
          setStaffSession(null);
          return;
        }
        setStore(nextStore);
        setDeskAccess(nextAccess);
        setStaffSession(staff);
        const ordersOnlyLogin = viewerIsOrdersOnly(session?.user.email);
        const allowed = deskAllowedPages(nextAccess, { safeCash: nextAccess === 'staff' && viewerCanSeeSafeCash(staff?.displayName, session?.user.email), ordersOnly: ordersOnlyLogin });
        if (allowed && !allowed.includes(parseNavFromLocation().page)) {
          setNav(defaultNavState('home'));
        }
      } catch (e) {
        if (alive) setError(errText(e));
      } finally {
        if (alive) setAccessReady(true);
      }
    })();
    return () => { alive = false; };
  }, [userId]);
  useEffect(() => {
    if (!accessReady || (deskAccess === 'admin' && !ordersOnly)) return;
    const allowed = deskAllowedPages(deskAccess, deskOpts);
    if (allowed && !allowed.includes(page)) setNav(defaultNavState('home'));
  }, [accessReady, deskAccess, page, safeCashOnly, ordersOnly]);
  const loadCommon = useCallback(async () => {
    if (!store) return;
    try {
      const [p, r, a, x, c, sp, sr] = await Promise.all([
        sb.rpc('portal_people'), sb.from('portal_payout_rules').select('employee_id,method,rate').eq('store_id', store),
        storedReports(store),
        loadAllPortalExpenses<StoreExpense>(sb, store),
        sb.rpc('portal_payout_config'),
        sb.from('store_payout_people').select('slot,employee_id').eq('store_id', store),
        sb.from('store_payout_sku_rates').select('sku,employee_id,rate').eq('store_id', store),
      ]);
      setPeople(check<Person[]>(p)); setRules(check<Rule[]>(r)); setReports(a); setExpenses(x);
      const cfg = check<{ online_channels: string[]; online_payout_pct: number; online_jacob_pct?: number; online_brooke_pct?: number; online_payout_employee_id: string | null; absorb_fees?: boolean }>(c);
      const slots = Object.fromEntries(((sp.data || []) as { slot: string; employee_id: string }[]).map(x => [x.slot, x.employee_id]));
      const skuRates: Record<string, Record<string, number>> = {};
      for (const x of (sr.data || []) as { sku: string; employee_id: string; rate: number }[]) (skuRates[x.sku] ||= {})[x.employee_id] = Number(x.rate);
      setOnlineCfg({ channels: (cfg.online_channels || []).map(s => String(s).toLowerCase()), pct: Number(cfg.online_payout_pct) || 0, jacobPct: Number(cfg.online_jacob_pct) || 0, brookePct: Number(cfg.online_brooke_pct) || 0, employeeId: cfg.online_payout_employee_id, slots, skuRates, absorbFees: cfg.absorb_fees !== false }); // pragma: allowlist secret
      setError('');
      // Non-fatal: shows "Replacement sent" on the original sale rows.
      void Promise.resolve(sb.rpc('portal_dispositions_list', { p_kind: 'replacement' })).then(({ data, error: e }) => { if (!e && Array.isArray(data)) setReplacementRows(data as Disposition[]); });
    } catch (e) { setError(errText(e)); }
  }, [store]);
  const loadPayments = useCallback(async () => {
    if (!store) return;
    try {
      const [pays, adjs] = await Promise.all([storedPayments(store), storedPayoutAdjustments()]);
      setPayments(pays);
      setPayoutAdjustments(adjs);
    } catch (e) { setError(errText(e)); }
  }, [store]);
  const loadCommissionOverrides = useCallback(async () => {
    if (!store) return;
    try { setCommissionOverrides(await storedCommissionOverrides(store)); } catch (e) { setError(errText(e)); }
  }, [store]);
  const loadSales = useCallback(async () => {
    if (!store) return;
    try {
      const overrides = await storedCommissionOverrides(store);
      setCommissionOverrides(overrides);
      const end = datePlus(selectedDay, 1);
      const [rows, pending] = await Promise.all([
        sales(selectedDay, end, overrides),
        unmatchedOrders(selectedDay, end),
      ]);
      // Always keep the selected calendar day (default: today LA). Do not jump to
      // yesterday when today is empty — that made Live Sales show the prior day.
      setLive([...rows, ...pending].sort((a, b) => b.at.localeCompare(a.at)));
    } catch (e) { setError(errText(e)); }
  }, [store, selectedDay]);
  const loadVoided = useCallback(async () => {
    if (!store) return;
    try {
      setVoided(await voidedSales(selectedDay, datePlus(selectedDay, 1)));
    } catch (e) { setError(errText(e)); }
  }, [store, selectedDay]);
  const loadPayoutSales = useCallback(async () => {
    if (!store) return;
    try {
      const overrides = await storedCommissionOverrides(store);
      setCommissionOverrides(overrides);
      const [salesRows, fees, frozenBundle] = await Promise.all([payoutSales(overrides), ebayInsertionFees(store), frozenCommissions()]);
      setAllSales(salesRows.map(t => {
        const rate = frozenBundle.onlineRates.get(t.key);
        const absorb = frozenBundle.absorbFees.get(t.key);
        return {
          ...t,
          ...(rate ? { frozenOnline: rate } : {}),
          ...(typeof absorb === 'boolean' ? { absorbFees: absorb } : {}),
        };
      }));
      setFrozen(frozenBundle.amounts);
      setFrozenOnlineRates(frozenBundle.onlineRates);
      setEbayFees(fees);
    } catch (e) { setError(errText(e)); }
  }, [store]);
  const setTicketOverride = useCallback((ticketKey: string, next: CommissionOverride | null) => {
    void frozenCommissions().then(b => { setFrozen(b.amounts); setFrozenOnlineRates(b.onlineRates); }).catch(() => undefined);
    setCommissionOverrides(prev => {
      const map = new Map(prev);
      if (next) map.set(ticketKey, next); else map.delete(ticketKey);
      return map;
    });
    setLive(list => list.map(t => t.key === ticketKey ? { ...t, commissionOverride: next } : t));
    setAllSales(list => list.map(t => t.key === ticketKey ? { ...t, commissionOverride: next } : t));
  }, []);
  useEffect(() => { if ((moneyAccess && page === 'reports') || (fullAccess && page === 'settings')) void loadCommon(); }, [page, fullAccess, moneyAccess, loadCommon]);
  useEffect(() => { if (page === 'reports' && nav.reportTab === 'payouts') void loadPayments(); }, [page, nav.reportTab, loadPayments]);
  useEffect(() => { if (page === 'sales' || (page === 'reports' && nav.reportTab === 'profit')) void loadSales(); }, [page, nav.reportTab, loadSales]);
  useEffect(() => { if (page === 'sales' && salesScope === 'voided') void loadVoided(); }, [page, salesScope, loadVoided]);
  useEffect(() => {
    if (page !== 'sales' || !store) return;
    let alive = !!1; // pragma: allowlist secret
    void (async () => {
      try {
        const lines = live.flatMap((t) => t.lines.map((l) => ({
          sku: l.sku,
          channel: t.channel,
          ship_cost_source: l.ship_cost_source ?? t.shipCostSource,
          ship_cost_cents: l.ship_cost_cents,
          baked_ship_cents: l.baked_ship_cents,
        })));
        const skus = skusNeedingShipEstimate(lines);
        const [pkgs, settings] = await Promise.all([
          skus.length ? loadShipPackagesForSkus(sb, skus) : Promise.resolve({} as Record<string, ShipPackage>),
          loadShipEstimateSettings(sb, store),
        ]);
        if (!alive) return;
        setLiveShipPkgs(pkgs);
        setLiveShipSettings(settings);
      } catch {
        if (alive) {
          setLiveShipPkgs({});
          setLiveShipSettings({});
        }
      }
    })();
    return () => { alive = !!0; }; // pragma: allowlist secret
  }, [page, store, live]);
  useEffect(() => { if (page === 'reports' && nav.reportTab === 'payouts') void loadPayoutSales(); }, [page, nav.reportTab, loadPayoutSales]);
  // Phone Money screens load people, expenses, and payout rules when those screens open.
  useEffect(() => {
    if (!phoneAppShell || !moneyAccess) return;
    if (nav.reportTab === 'payouts') { void loadPayments(); void loadPayoutSales(); }
    if (nav.reportTab === 'profit') void loadSales();
  }, [phoneAppShell, moneyAccess, nav.reportTab, loadPayments, loadPayoutSales, loadSales]);

  useEffect(() => { if (page === 'orders' && fullAccess) void loadCommissionOverrides(); }, [page, fullAccess, loadCommissionOverrides]);
  useEffect(() => { if (page === 'orders' && fullAccess) void loadCommon(); }, [page, fullAccess, loadCommon]);
  // Live Sales / Orders also show the commission split card — need frozen amounts so they match Payouts.
  useEffect(() => {
    if (!store || !fullAccess) return;
    if (page !== 'sales' && page !== 'orders') return;
    void frozenCommissions().then(b => { setFrozen(b.amounts); setFrozenOnlineRates(b.onlineRates); }).catch(() => undefined);
  }, [store, fullAccess, page]);
  useEffect(() => {
    if (!store || !['sales', 'reports'].includes(page)) return;
    const refresh = () => {
      if (page === 'sales' || (page === 'reports' && nav.reportTab === 'profit')) void loadSales();
      if (page === 'sales' && salesScope === 'voided') void loadVoided();
      if (page === 'reports' && nav.reportTab === 'payouts') void loadPayoutSales();
    };
    const c = sb.channel(`portal-sales-${store}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales', filter: `store_id=eq.${store}` }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'web_orders', filter: `store_id=eq.${store}` }, refresh)
      .subscribe();
    return () => { void sb.removeChannel(c); };
  }, [store, page, nav.reportTab, salesScope, loadSales, loadVoided, loadPayoutSales]);
  async function matchLiveSku(t: Ticket) {
    if (!t.webOrderId || !t.needsMatch) return;
    const sku = window.prompt(
      `Link this ${(t.channel || 'marketplace').toUpperCase()} sale to a Floor SKU.\n\n${t.lines[0]?.title || 'Sale'}${t.orderNo ? ` · ${t.orderNo}` : ''}`,
      t.lines[0]?.sku === 'UNMATCHED' ? '' : (t.lines[0]?.sku || ''),
    );
    if (sku == null || !sku.trim()) return;
    setBusy(true); setError('');
    try {
      const { error: e } = await sb.rpc('portal_match_web_order', { p_order: t.webOrderId, p_sku: sku.trim() });
      if (e) throw e;
      await loadSales();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }
  const ruleMap = useMemo(() => new Map(rules.map(x => [x.employee_id, x])), [rules]);
  const staff = people.filter(p => p.kind === 'employee');
  const activeRules = (() => {
    const base = rules.filter(r => staff.some(p => p.user_id === r.employee_id));
    // The online payout recipient always gets a card, even without an in-store rule.
    const rid = onlineCfg.employeeId;
    return rid && staff.some(p => p.user_id === rid) && !base.some(r => r.employee_id === rid) ? [...base, { employee_id: rid, method: 'percent_sale' as const, rate: 0 }] : base;
  })();
  const defaultReimbursementId = staff.find(p => p.display_name === 'Paul')?.user_id || staff[0]?.user_id || '';
  const personName = (id: string) => people.find(x => x.user_id === id)?.display_name || 'Unknown';
  const sum = (ts: Ticket[]): Summary => { const cuts = ts.flatMap(t => activeRules.map(r => payout(t, r, onlineCfg))); return { sales_cents: ts.reduce((n, t) => n + t.subtotal, 0), tax_cents: ts.reduce((n, t) => n + t.tax, 0), card_fee_cents: ts.reduce((n, t) => n + t.fee, 0), collected_cents: ts.reduce((n, t) => n + t.total, 0), cash_cents: ts.reduce((n, t) => n + t.cash, 0), card_cents: ts.reduce((n, t) => n + t.card, 0), other_cents: ts.reduce((n, t) => n + t.total - t.cash - t.card, 0), sale_count: ts.length, payout_cents: cuts.reduce<number>((n, x) => n + (x || 0), 0), payout_unset: cuts.filter(x => x === null).length }; };
  async function run(f: () => Promise<void>) { setBusy(true); setError(''); try { await f(); } catch (e) { setError(errText(e)); } finally { setBusy(false); } }
  async function openReport(type: 'daily' | 'weekly') {
    const start = type === 'daily' ? selectedDay : weekStart(selectedDay);
    const overrides = store ? await storedCommissionOverrides(store) : new Map();
    const summary = sum(await sales(start, datePlus(start, type === 'daily' ? 1 : 7), overrides));
    setReportDraft({ start, end: datePlus(start, type === 'daily' ? 1 : 7), summary, expenses: [], notes: '' });
    setReportReadOnly(false); setEditing(type);
  }
  const [draft, setReportDraft] = useState<{ start: string; end: string; summary: Summary; expenses: Expense[]; notes: string } | null>(null);
  function viewReport(r: Report, editable = false) { setEditing(r); setReportReadOnly(!editable); setReportDraft({ start: r.period_start, end: r.period_end, summary: r.summary, expenses: r.expenses, notes: r.notes }); }
  async function saveReport() { if (!store || !session || !editing || !draft) return; if (draft.expenses.some(x => !x.description.trim() || !Number.isFinite(x.amount_cents) || x.amount_cents < 0 || (x.needs_reimbursement && !people.some(p => p.kind === 'employee' && p.user_id === x.employee_id)))) { setError('Every expense needs a description, amount, and valid reimbursement recipient.'); return; } await run(async () => { const payload = { store_id: store, period_type: typeof editing === 'string' ? editing : editing.period_type, period_start: draft.start, period_end: draft.end, summary: draft.summary, expenses: draft.expenses, notes: draft.notes, edited_by: session.user.id, created_by: session.user.id }; if (typeof editing === 'string') check(await sb.from('portal_reports').insert(payload)); else check(await sb.from('portal_reports').update({ expenses: payload.expenses, notes: payload.notes, edited_by: session.user.id }).eq('id', editing.id)); setEditing(null); setReportDraft(null); await loadCommon(); }); }
  async function setRule(id: string, method: Rule['method'], rate: number) { if (!store || !session) return; await run(async () => { check(await sb.from('portal_payout_rules').upsert({ store_id: store, employee_id: id, method, rate, updated_at: new Date().toISOString(), updated_by: session.user.id })); await loadCommon(); }); }
  async function recordPayment(employeeId: string, amountCents: number, paidAt: string, note: string, applyToCommission = false): Promise<string | null> {
    if (!store || !session) return 'Sign in again before recording a payment.';
    setBusy(true); setError('');
    try {
      const paidIso = paidAt.includes('T') ? paidAt : `${paidAt}T12:00:00`;
      const saved = check<Payment>(await sb.from('portal_payout_payments').insert({
        store_id: store, employee_id: employeeId, amount_cents: amountCents,
        paid_at: new Date(paidIso).toISOString(),
        note: withCommissionPaymentTag(note, applyToCommission), paid_by: session.user.id,
      }).select('id,employee_id,amount_cents,paid_at,paid_by,legacy_ticket_key,note').single());
      setPayments(current => [saved, ...current.filter(p => p.id !== saved.id)]);
      return null;
    } catch (e) {
      const message = errText(e);
      setError(message);
      return message;
    } finally { setBusy(false); }
  }
  async function downloadReports(selected: Report[], all: boolean) { await run(async () => { const { downloadReportWorkbook } = await import('./reportExport'); await downloadReportWorkbook(selected, reportLines, personName, all); }); }

  if (showInstallGate && !standaloneApp) {
    return (
      <InstallGate
        onContinue={() => {
          setShowInstallGate(false);
        }}
      />
    );
  }

  if (!session) return <main className="auth"><div className="login"><div className="brand">OPEN BOX <span>INDUSTRIES</span></div><h1>Floor Admin</h1><p>Email for admins, or clock number + PIN for register staff.</p><form onSubmit={e => { e.preventDefault(); void run(async () => { const attempts = staffSignInAttempts(email, password); if (!attempts.length) throw new Error('Enter a valid email, username, or clock number.'); let last: unknown = new Error('Could not sign in.'); for (const attempt of attempts) { const result = await sb.auth.signInWithPassword(attempt); if (!result.error) return; last = result.error; } if (!isNetworkAuthFailure(last)) reportFailedLogin({ identifier: email, signInEmails: attempts.map(attempt => attempt.email), error: last, app: 'admin' }); throw last; }); }}><label>Email or clock number<input type="text" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label><label>Password or PIN<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label><button disabled={busy}>Sign in</button></form>{error && <p className="error">{error}</p>}</div></main>;
  if (!accessReady) return <main className="auth"><div className="login"><h1>Floor Admin</h1><p>Checking access…</p></div></main>;
  if (!store) return <main className="auth"><div className="login"><h1>Access unavailable</h1><p>This account is not attached to the store as Floor staff or an admin. Ask Paul or Steve to add it.</p><button onClick={() => void sb.auth.signOut({ scope: 'local' })}>Sign out</button>{error && <p className="error">{error}</p>}</div></main>;

  const closeouts = <>
    <header style={{ marginTop: 8 }}><div><div className="eyebrow">CLOSEOUTS</div><h2 style={{ fontSize: '1.18rem', margin: 0 }}>Daily &amp; weekly reports</h2><p>Save a day or week with expenses and notes.</p></div><div className="report-actions"><label className="date-control">Report date<input type="date" value={selectedDay} onChange={e => setSelectedDay(e.target.value)} /></label><div className="actions"><button onClick={() => void run(() => openReport('daily'))}>Submit Daily Report</button><button className="secondary" onClick={() => void run(() => openReport('weekly'))}>Submit Weekly Report</button>{reports.length > 0 && <button className="secondary" disabled={busy} onClick={() => void downloadReports(reports, true)}>Download all</button>}</div></div></header>
    {editing && draft ? <section className="panel editor"><div className="section-head"><div><div className="eyebrow">{typeof editing === 'string' ? 'NEW REPORT' : 'SUBMITTED REPORT'}</div><h2>{draft.start} {draft.end !== datePlus(draft.start, 1) && `– ${datePlus(draft.end, -1)}`}</h2></div><div className="actions">{reportReadOnly && <button onClick={() => setReportReadOnly(false)}>Edit report</button>}{typeof editing !== 'string' && <button className="secondary" disabled={busy} onClick={() => void downloadReports([editing], false)}>Download</button>}<button className="text-button" onClick={() => { setEditing(null); setReportDraft(null); }}>Close</button></div></div><div className="stats compact"><Stat name="Sales" value={money(draft.summary.sales_cents)} /><Stat name="Card fees" value={money(draft.summary.card_fee_cents)} /><Stat name="Tax" value={money(draft.summary.tax_cents)} /></div><h3>Expenses</h3>{draft.expenses.map((x, i) => <div className="expense-row" key={i}><input disabled={reportReadOnly} aria-label="Description" placeholder="Description" value={x.description} onChange={e => setReportDraft({ ...draft, expenses: draft.expenses.map((v, j) => j === i ? { ...v, description: e.target.value } : v) })} /><ExpenseAmount disabled={reportReadOnly} cents={x.amount_cents} onCommit={cents => setReportDraft({ ...draft, expenses: draft.expenses.map((v, j) => j === i ? { ...v, amount_cents: cents } : v) })} /><label className="reimburse-check"><input type="checkbox" disabled={reportReadOnly} checked={!!x.needs_reimbursement} onChange={e => setReportDraft({ ...draft, expenses: draft.expenses.map((v, j) => j === i ? { ...v, needs_reimbursement: e.target.checked, employee_id: e.target.checked ? (v.employee_id || defaultReimbursementId) : undefined } : v) })} />Needs Reimbursement</label>{x.needs_reimbursement && <select disabled={reportReadOnly} aria-label="Reimburse employee" value={x.employee_id || defaultReimbursementId} onChange={e => setReportDraft({ ...draft, expenses: draft.expenses.map((v, j) => j === i ? { ...v, employee_id: e.target.value } : v) })}>{staff.map(p => <option value={p.user_id} key={p.user_id}>{p.display_name}</option>)}</select>}{!reportReadOnly && <button className="text-button" onClick={() => setReportDraft({ ...draft, expenses: draft.expenses.filter((_, j) => j !== i) })}>Remove</button>}</div>)}{!reportReadOnly && <button className="secondary" onClick={() => setReportDraft({ ...draft, expenses: [...draft.expenses, { description: '', category: '', amount_cents: 0 }] })}>Add expense</button>}<label className="notes">Notes<textarea disabled={reportReadOnly} rows={4} value={draft.notes} onChange={e => setReportDraft({ ...draft, notes: e.target.value })} placeholder="Anything to remember about this period" /></label><div className="net"><span>Net merchandise after expenses</span><strong>{money(draft.summary.sales_cents - draft.expenses.reduce((n, x) => n + x.amount_cents, 0))}</strong></div>{!reportReadOnly && <button disabled={busy} onClick={() => void saveReport()}>{typeof editing === 'string' ? 'Submit report' : 'Save edits'}</button>}{typeof editing !== 'string' && <p className="hint">Last edited by {personName(editing.edited_by)} · {stamp(editing.edited_at)}</p>}</section> : <section className="panel"><h2>Submitted reports</h2>{reports.length === 0 ? <Empty>No reports submitted yet.</Empty> : reports.map(r => <div className="report-list-row" key={r.id}><button className="report-row" onClick={() => viewReport(r)}><span><strong>{r.period_type === 'daily' ? 'Daily' : 'Weekly'} · {r.period_start}</strong><small>{r.summary.sale_count} sales · Edited {stamp(r.edited_at)} by {personName(r.edited_by)}</small></span><b>{money(r.summary.sales_cents - r.expenses.reduce((n, x) => n + x.amount_cents, 0))}</b></button><button className="secondary" onClick={() => viewReport(r, true)}>Edit</button><button className="secondary" disabled={busy} onClick={() => void downloadReports([r], false)}>Download</button></div>)}</section>}
  </>;

  const chartDays = Array.from({ length: 7 }, (_, i) => datePlus(today(), i - 6));
  const chartSales = chartDays.map(d => allSales.filter(t => day(new Date(t.at)) === d).reduce((n,t) => n + t.subtotal, 0));
  const chartMax = Math.max(1, ...chartSales);
  const todaySales = chartSales[6];
  const weekSales = allSales.filter(t => day(new Date(t.at)) >= weekStart(today())).reduce((n,t) => n + t.subtotal, 0);
  const todayCount = allSales.filter(t => day(new Date(t.at)) === today()).length;
  const nativeCloseouts = <div className="native-report-body native-closeouts">
    {!editing && <><div className="native-report-hero"><small>Today · {today()}</small><strong>{reportsLoading ? <span className="native-skeleton" /> : money(todaySales)}</strong><span>{reportsLoading ? 'Loading sales…' : `${todayCount} sales · ${money(weekSales)} this week`}</span></div><div className="native-week-chart" aria-label="Sales over the last seven days">{chartSales.map((value,i) => <div key={chartDays[i]} title={`${chartDays[i]}: ${money(value)}`} className={i === 6 ? 'today' : ''} style={{height:`${Math.max(7, value / chartMax * 100)}%`}} />)}</div><div className="native-closeout-buttons"><button type="button" disabled={busy} onClick={() => void run(() => openReport('daily'))}>Submit daily</button><button type="button" disabled={busy} onClick={() => void run(() => openReport('weekly'))}>Submit weekly</button></div><label className="native-report-row native-report-date"><span>Report date</span><input type="date" value={selectedDay} onChange={e => setSelectedDay(e.target.value)} /></label><h3 className="native-report-section">Submitted</h3><div className="native-report-group">{reports.length ? reports.map(r => <button type="button" className="native-report-row" key={r.id} onClick={() => viewReport(r)}><span>{r.period_type === 'daily' ? 'Daily' : 'Weekly'} · {r.period_start}{r.period_type === 'weekly' ? ` – ${datePlus(r.period_end,-1)}` : ''}<small>{r.summary.sale_count} sales · edited {stamp(r.edited_at)}</small></span><b>{money(r.summary.sales_cents - r.expenses.reduce((n,x)=>n+x.amount_cents,0))}</b><span className="native-chevron">›</span></button>) : <p className="native-report-empty">{reportsLoading ? 'Loading reports…' : 'No submitted reports yet.'}</p>}</div><p className="native-report-footnote">Tap a report to view, edit, or download it.</p></>}
    {editing && <div className="native-closeout-editor">{closeouts}</div>}
  </div>;


  const registerOnly = !fullAccess;

  const adminReturn = readAdminReturn();
  const adminReturnBanner = adminReturn ? (
    <div className="admin-return-banner" role="status">
      <span>Viewing as {staffSession?.displayName || session.user.email || adminReturn.label}</span>
      <button type="button" onClick={() => {
        void (async () => {
          const saved = readAdminReturn();
          if (!saved) return;
          const { error: restoreError } = await sb.auth.setSession({
            access_token: saved.access_token,
            refresh_token: saved.refresh_token,
          });
          if (restoreError) {
            setError(restoreError.message);
            return;
          }
          clearAdminReturn();
        })();
      }}>Return to admin</button>
    </div>
  ) : null;

  if (phoneAppShell) {
    return <HideClerkGuidesContext.Provider value={deskAccess !== 'staff' || ordersOnly}>
      {adminReturnBanner}
      <ClientErrorReporter token={session.access_token} />
      <AppModeShell
        client={sb}
        session={session}
        storeId={store}
        fullAccess={fullAccess}
        ownerAccess={deskAccess === 'owner'}
        safeCash={safeCashOnly}
        commissionTab={staffPayoutTab}
        ordersOnly={ordersOnly}
        paulUi={paulUi}
        pulse={pulse}
        staffSession={staffSession}
        money={money}
        stamp={stamp}
        rules={activeRules}
        onlineCfg={onlineCfg}
        commissionOverrides={commissionOverrides}
        personName={personName}
        busy={busy}
        onCommissionChanged={setTicketOverride}
        settingsSlot={fullAccess
          ? <SettingsPage accessToken={session.access_token} busy={busy} run={run} staff={staff} rules={rules} saveRule={setRule} reloadPeople={loadCommon} client={sb} />
          : <AssociateSettings client={sb} displayName={staffSession?.displayName || 'Associate'} />}
        reportsSlot={moneyAccess ? (
          <ReportsPage
            client={sb}
            money={money}
            tab={nav.reportTab}
            onTab={(t) => go({ reportTab: t })}
            native
            nativeCloseouts={nativeCloseouts}
            onOrderLinked={() => { void Promise.all([loadPayoutSales(), loadSales()]); }}
            closeouts={closeouts}
            expenses={<ExpensesPage client={sb} money={money} expenses={expenses} staff={staff} ownerId={onlineCfg.employeeId || defaultReimbursementId} onChanged={loadCommon} embedded native />}
            renderSplit={({ start, end, profitCents }) => <ProfitSplit start={start} end={end} profitCents={profitCents} sales={allSales} rules={activeRules} cfg={onlineCfg} frozen={frozen} expenses={expenses} personName={personName} money={money} />}
            payouts={null}
          />
        ) : null}
        payoutsSlot={moneyAccess ? (<PayoutsPage allSales={allSales} ebayFees={ebayFees} staff={staff} rules={activeRules} payments={payments} adjustments={payoutAdjustments} expenses={expenses} frozen={frozen} cfg={onlineCfg} personName={personName} busy={busy} recordPayment={recordPayment} onCommissionChanged={setTicketOverride} native loading={reportsLoading} onReload={() => { void loadPayoutSales(); }} />) : null}
        onReportsOpen={() => { setReportsLoading(true); void Promise.all([loadCommon(), loadPayments(), loadPayoutSales(), loadSales()]).finally(() => setReportsLoading(false)); }}
        onNeedMoneyData={() => { void loadCommon(); }}
        reportsAction={nav.reportTab === 'expenses' ? 'add' : nav.reportTab === 'daily' || nav.reportTab === 'sales-tax' ? 'download' : undefined}
        onReportsAction={() => { if (nav.reportTab === 'daily') { if (reports.length) void downloadReports(reports, true); } else window.dispatchEvent(new Event('floor:reports-action')); }}
      />
    </HideClerkGuidesContext.Provider>;
  }

  const pageLabel = (registerOnly && page === 'inventory' && nav.inventoryTab === 'receive' ? 'Receive' : ({
    home: 'Home',
    register: 'Register',
    sales: 'Live Sales',
    orders: 'Orders',
    'shipping-labels': 'Shipping labels',
    returns: 'Returns',
    claims: 'Claims',
    receipts: 'Receipts',
    inventory: 'Inventory',
    online: 'Online',
    marketplaces: 'Connections & sync',
    ebay: 'eBay',
    amazon: 'Amazon',
    tiktok: 'TikTok',
    depop: 'Depop',
    mercari: 'Online',
    reports: 'Numbers',
    books: 'Reports',
    withdrawals: 'Safe',
    manifests: 'Manifests',
    locations: 'Locations',
    audit: 'Audit',
    tickets: 'Tickets',
    insights: 'Insights',
    dropship: 'Dropship',
    cameras: 'Cameras',
    remote: 'Remote',
    logs: 'Logs',
    settings: 'Settings',
  } as const)[page]);
  return <HideClerkGuidesContext.Provider value={deskAccess !== 'staff' || ordersOnly}><div className={`app${menuOpen ? ' menu-open' : ''}${page === 'register' ? ' register-mode' : ''} dark`}><ClientErrorReporter token={session.access_token} />
  {adminReturnBanner}
  <header className="mobile-top">
    <button type="button" className="hamburger" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls="admin-nav" onClick={() => setMenuOpen(o => !o)}>
      <span /><span /><span />
    </button>
    <div className="brand">OPEN BOX <span>INDUSTRIES</span></div>
    <strong className="mobile-page">{pageLabel}</strong>
  </header>
  <button type="button" className="mobile-scrim" aria-label="Close menu" tabIndex={menuOpen ? 0 : -1} onClick={closeMenu} />
  <aside id="admin-nav">
    <DeskSidebar
      page={page}
      inventoryTab={nav.inventoryTab}
      deskAccess={deskAccess}
      pulse={pulse}
      name={firstName(staffSession?.displayName, session.user.email)}
      role={deskRoleLabel(deskAccess)}
      onOpen={(link) => goNav({ page: link.page, ...(link.inventoryTab ? { inventoryTab: link.inventoryTab } : {}) })}
      safeCash={safeCashOnly}
      ordersOnly={ordersOnly}
      onSignOut={() => { closeMenu(); void sb.auth.signOut({ scope: 'local' }); }}
    />
  </aside>
  <main className="content">{error && <div className="alert" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
  {page === 'home' && ordersOnly && <TraciHome client={sb} displayName={staffSession?.displayName || null} email={session.user.email || null} desktop onOpenOrders={(queue) => { setFocusOrdersView(queue); goNav({ page: 'orders' }); }} />}
  {page === 'home' && !ordersOnly && <HomePage displayName={staffSession?.displayName || null} email={session.user.email || null} deskAccess={deskAccess} pulse={pulse} client={sb} accessToken={session.access_token} storeId={store || ''} money={money} onOpen={goNav} />}
  {page === 'register' && (staffSession
    ? <RegisterPage staffSession={staffSession} onNeedFullReload={() => { void loadSales(); }} />
    : <section className="panel"><Empty>This login can view Floor Admin but is not on the Floor staff list, so it cannot ring sales. Ask an owner to add a staff row for this account.</Empty></section>)}
  {fullAccess && page === 'sales' && (() => {
    const salesFilters = <div className="report-actions">
      <div className="actions">
        <button type="button" className={salesScope === 'all' ? undefined : 'secondary'} onClick={() => setSalesScope('all')}>All sales</button>
        <button type="button" className={salesScope === 'instore' ? undefined : 'secondary'} onClick={() => setSalesScope('instore')}>In store</button>
        <button type="button" className={salesScope === 'online' ? undefined : 'secondary'} onClick={() => setSalesScope('online')}>Online</button>
        <button type="button" className={salesScope === 'voided' ? undefined : 'secondary'} onClick={() => setSalesScope('voided')}>Cancelled/refunded</button>
      </div>
      <label className="date-control">Date<input type="date" value={selectedDay} onChange={e => setSelectedDay(e.target.value)} /></label>
    </div>;

    if (salesScope === 'voided') {
      const refundedCents = voided.reduce((n, r) => n + r.price_cents + (r.shipping_cents || 0), 0);
      const profitReversed = voided.every(r => r.profit_cents != null)
        ? voided.reduce((n, r) => n + (r.profit_cents || 0), 0)
        : null;
      return <><header><div><div className="eyebrow">REGISTER ACTIVITY</div><h1>Cancelled / refunded</h1><p>Sales voided or refunded on this date (by cancel time). eBay cancels can take hours–days to hit Finances; we poll Fulfillment + Finances REFUND every few minutes. Live Sales totals exclude these.</p></div>{salesFilters}</header>
        <div className="stats">
          <Stat name="Cancelled" value={String(voided.length)} />
          <Stat name="Amount refunded" value={money(refundedCents)} />
          <Stat name="Profit reversed" value={profitReversed === null ? '—' : money(profitReversed)} />
        </div>
        <section className="panel">
          <h2>{selectedDay === today() ? 'Today’s cancellations' : `Cancellations · ${selectedDay}`}</h2>
          {voided.length === 0
            ? <Empty>No cancelled or refunded sales for this date. Pick yesterday if the cancel closed overnight — or wait for eBay Finances to post the REFUND.</Empty>
            : <div className="ticket-list">{voided.map(r => <VoidedTicket key={r.id} r={r} money={money} stamp={stamp} />)}</div>}
        </section></>;
    }

    const liveShown = live.filter(t => {
      const instore = isInStoreChannel(t.channel);
      if (salesScope === 'instore') return instore;
      if (salesScope === 'online') return !instore;
      return true;
    });
    const liveSum = sum(liveShown);
    // Gross = merchandise + sales tax (card fees stay separate). Fridge $1,499 + $108.68 tax = $1,607.68.
    const salesDollars = liveShown.reduce((n, t) => n + t.subtotal + t.tax, 0);
    const marketplaceFees = liveShown.reduce((n, t) => n + t.feeCents, 0);
    const cardFees = liveShown.reduce((n, t) => n + t.processingFeeCents, 0);
    const taxCollected = liveShown.reduce((n, t) => n + t.taxCollectedCents, 0);
    const shipSplit = splitLiveSalesShipping(
      liveShown.flatMap((t) => t.lines.map((l) => ({
        sku: l.sku,
        channel: t.channel,
        ship_cost_cents: l.ship_cost_cents,
        baked_ship_cents: l.baked_ship_cents,
        ship_cost_source: l.ship_cost_source ?? t.shipCostSource,
        shipping_cents: l.shipping_cents ?? t.shippingCents,
        ticket_key: t.key,
      }))),
      liveShipPkgs,
      liveShipSettings,
    );
    const shippingCost = shipSplit.actualLabelCents;
    const pendingLabelCredit = shipSplit.pendingLabelCreditCents;
    const estShippingCost = shipSplit.estShippingCents;
    const buyerShip = liveShown.reduce((n, t) => n + t.shippingCents, 0);
    const liveProfit = liveSalesProfitSummary(liveShown);
    const itemCost = liveProfit.itemCostCents;
    const pendingCostN = liveProfit.pendingCost;
    const onlineN = liveShown.filter(t => !isInStoreChannel(t.channel)).length;
    const instoreN = liveShown.filter(t => isInStoreChannel(t.channel)).length;
    const unmatchedN = liveShown.filter(t => t.needsMatch).length;
    return <><header><div><div className="eyebrow">REGISTER ACTIVITY</div><h1>Live Sales</h1><p>Click a sale for profit, fees, cost, and shipping. Online totals use the same ledger math as Reports.{unmatchedN > 0 ? ` ${unmatchedN} marketplace sale${unmatchedN === 1 ? '' : 's'} still need a Floor SKU link.` : ''}</p></div>
      {salesFilters}
    </header>
    <div className="desk-headline live-sales-headline">
      <div><span>Orders</span><strong>{liveShown.length}</strong></div>
      <div><span>Sales</span><strong>{money(salesDollars)}</strong></div>
    </div>
    <div className="desk-groups">
      <section><h2>Costs</h2><ul>
        <li><span>Cost</span><b>{itemCost === null ? (pendingCostN ? `${pendingCostN} pending` : 'Pending') : money(itemCost)}</b></li>
        <li><span>Marketplace fees</span><b>{money(marketplaceFees)}</b></li>
        <li><span>Card fees</span><b>{money(cardFees)}</b></li>
        <li><span>Tax collected</span><b>{money(taxCollected)}</b></li>
        <li><span>Shipping labels</span><b>{formatLabelWithPending(money, shippingCost, pendingLabelCredit)}</b></li>
        <li>
          <span>Est. shipping</span>
          <b>{money(estShippingCost)}{shipSplit.estOrderCount > 0 ? ` · ${shipSplit.estOrderCount} unlabeled` : ''}</b>
        </li>
        <li>
          <span>Estimated profit after labels</span>
          <b>{itemCost === null ? 'Pending cost' : money(salesDollars - itemCost - marketplaceFees - cardFees - taxCollected - shipSplit.freeShipLabelCents)}</b>
        </li>
        <li><span>Buyer shipping</span><b>{money(buyerShip)}</b></li>
        <li><span>Profit on buyer shipping</span><b>{money(buyerShip - shipSplit.buyerShipLabelCents)}</b></li>
        <li>
          <span>Estimated true profit after estimated shipping</span>{/* pragma: allowlist secret */}
          <b>{itemCost === null ? 'Pending cost' : money((salesDollars - itemCost - marketplaceFees - cardFees - taxCollected - shipSplit.freeShipLabelCents) + (buyerShip - shipSplit.buyerShipLabelCents))}</b>
        </li>
      </ul></section>
      <section><h2>Payment</h2><ul>
        {salesScope !== 'online' && <li><span>Cash</span><b>{money(liveSum.cash_cents)}</b></li>}
        {salesScope !== 'online' && <li><span>Card</span><b>{money(liveSum.card_cents)}</b></li>}
        {salesScope === 'online' && <li><span>Online collected</span><b>{money(salesDollars)}</b></li>}
      </ul></section>
      <section><h2>Channel</h2><ul>
        <li><span>Online</span><b>{onlineN}</b></li>
        <li><span>In store</span><b>{instoreN}</b></li>
        {unmatchedN > 0 && <li><span>Need SKU</span><b>{unmatchedN}</b></li>}
      </ul></section>
    </div>
    <section className="panel"><h2>{selectedDay === today() ? 'Today’s transactions' : `Transactions · ${selectedDay}`}{salesScope !== 'all' && <small> · {salesScope === 'instore' ? 'in store' : 'online'}</small>}</h2>
      {liveShown.length === 0 ? <Empty>No {salesScope === 'all' ? '' : salesScope === 'instore' ? 'in-store ' : 'online '}sales for {selectedDay === today() ? 'today' : selectedDay}. Use the date control above to check another day.</Empty> : <div className="ticket-list">{liveShown.map(t => { const rate = frozenOnlineRates.get(t.key); const shown = rate ? { ...t, frozenOnline: rate } : t; return <LiveTicket key={t.key} t={shown} money={money} stamp={stamp} rules={activeRules} cfg={onlineCfg} frozen={frozen} personName={personName} busy={busy} onCommissionChanged={setTicketOverride} onMatchSku={t.needsMatch ? () => void matchLiveSku(t) : undefined} />; })}</div>}
    </section></>;
  })()}
  {(fullAccess || registerOnly) && page === 'orders' && store && <OrdersPage client={sb} accessToken={session.access_token} storeId={store} money={money} stamp={stamp} rules={activeRules} cfg={onlineCfg} commissionOverrides={commissionOverrides} frozen={frozen} frozenOnlineRates={frozenOnlineRates} personName={personName} busy={busy} onCommissionChanged={setTicketOverride} packOnly={registerOnly} ordersOnly={ordersOnly} focusOrderId={focusOrderId} onFocusHandled={() => setFocusOrderId(null)} focusView={focusOrdersView} onFocusViewHandled={() => setFocusOrdersView(null)} />}
  {fullAccess && page === 'returns' && store && <ReturnsPage client={sb} storeId={store} money={money} stamp={stamp} accessToken={session.access_token} />}
  {fullAccess && page === 'claims' && store && <ClaimsPage client={sb} storeId={store} money={money} stamp={stamp} variant="desktop" />}
  {(fullAccess || registerOnly) && page === 'shipping-labels' && store && session && <PackingLabelsPage client={sb} accessToken={session.access_token} money={money} admin={fullAccess} variant="desktop" />}
  {(fullAccess || safeCashOnly) && page === 'receipts' && <ReceiptsPage client={sb} money={money} stamp={stamp} canEdit={fullAccess} />}
  {fullAccess && page === 'online' && <OnlinePage storeId={store} accessToken={session.access_token} client={sb} money={money} tab={nav.onlineTab} onTab={t => go({ onlineTab: t, page: 'online' })} channel={nav.onlineChannel} onChannel={c => go({ onlineChannel: c, onlineTab: 'listed', page: 'online' })} onInventory={() => goNav({ page: 'inventory', inventoryTab: 'in-stock' })} />}
  {fullAccess && page === 'marketplaces' && <ConnectionsPage accessToken={session.access_token} />}
  {fullAccess && page === 'ebay' && <ChannelListingPage client={sb} storeId={store} channel="ebay" accessToken={session.access_token} money={money} />}
  {fullAccess && page === 'amazon' && <AmazonPage storeId={store} client={sb} accessToken={session.access_token} money={money} />}
  {fullAccess && page === 'tiktok' && <ChannelListingPage client={sb} storeId={store} channel="tiktok" accessToken={session.access_token} money={money} />}
  {fullAccess && page === 'depop' && <ChannelListingPage channel="depop" accessToken={session.access_token} money={money} client={sb} />}
  {fullAccess && page === 'logs' && <LogsPage accessToken={session.access_token} stamp={stamp} />}
  {(fullAccess || registerOnly) && page === 'inventory' && <InventoryPage client={sb} storeId={store} accessToken={session.access_token} money={money} stamp={stamp} tab={nav.inventoryTab} onTab={t => go({ inventoryTab: t })} attentionSection={nav.attentionSection} onAttentionSection={s => go({ attentionSection: s, inventoryTab: 'unfinished' })} canDelete={fullAccess} associateBrowseOnly={registerOnly} paulUi={paulUi} onCostChanged={() => { void loadPayoutSales(); void loadSales(); }} />}
  {moneyAccess && page === 'reports' && <ReportsPage client={sb} money={money} tab={nav.reportTab} onTab={t => go({ reportTab: t })} closeouts={closeouts} renderSplit={({ start, end, profitCents }) => <ProfitSplit start={start} end={end} profitCents={profitCents} sales={allSales} rules={activeRules} cfg={onlineCfg} frozen={frozen} expenses={expenses} personName={personName} money={money} />} expenses={<ExpensesPage client={sb} money={money} expenses={expenses} staff={staff} ownerId={onlineCfg.employeeId || defaultReimbursementId} onChanged={loadCommon} embedded />} payouts={<PayoutsPage allSales={allSales} ebayFees={ebayFees} staff={staff} rules={activeRules} payments={payments} adjustments={payoutAdjustments} expenses={expenses} frozen={frozen} cfg={onlineCfg} personName={personName} busy={busy} recordPayment={recordPayment} onCommissionChanged={setTicketOverride} onReload={() => { void loadPayoutSales(); }} />} />}
  {(moneyAccess || safeCashOnly) && page === 'withdrawals' && <MoneyPage client={sb} storeId={store} accessToken={session.access_token} money={money} stamp={stamp} cashOnly={safeCashOnly} />}
  {moneyAccess && page === 'books' && <BooksPage client={sb} money={money} />}
  {moneyAccess && page === 'manifests' && <ManifestsPage client={sb} storeId={store} money={money} layout="desktop" />}
  {(fullAccess || deskAccess === 'owner') && page === 'locations' && (
    <LocationsPage
      client={sb}
      storeId={store}
      canManage={fullAccess}
      canAddBay={fullAccess || deskAccess === 'owner'}
      accessToken={session.access_token}
      money={money}
    />
  )}
  {(fullAccess || deskAccess === 'owner') && page === 'audit' && (
    <AuditPage client={sb} />
  )}
  {(fullAccess || registerOnly) && page === 'tickets' && (
    <TicketsPage client={sb} canManageQueue={fullAccess} storeId={store} onOpenOrder={store ? (id) => { setFocusOrderId(id); goNav({ page: 'orders' }); } : undefined} />
  )}
  {fullAccess && page === 'insights' && <InsightsPage client={sb} money={money} />}
  {fullAccess && page === 'dropship' && (
    <DropshipPage client={sb} session={session} money={money} embed="desktop" />
  )}
  {fullAccess && page === 'settings' && <SettingsPage accessToken={session.access_token} busy={busy} run={run} staff={staff} rules={rules} saveRule={setRule} reloadPeople={loadCommon} client={sb} />}
  {registerOnly && page === 'settings' && <AssociateSettings client={sb} displayName={staffSession?.displayName || (deskAccess === 'owner' ? 'Owner' : 'Associate')} />}
  {moneyAccess && page === 'cameras' && <><header><div><h1>Cameras</h1><p>Store camera feeds.</p></div></header><section className="desk-empty"><h2>No cameras yet</h2><p>Feeds are not connected. Add camera will show up here when a feed is available.</p></section></>}
  </main></div></HideClerkGuidesContext.Provider>;
}
function Stat({ name, value, hint }: { name: string; value: string; hint?: string }) {
  return <div className="stat"><span>{name}{hint ? <small className="stat-hint"> ({hint})</small> : null}</span><strong>{value}</strong></div>;
}
function Empty({children}:{children:React.ReactNode}) { return <div className="empty">{children}</div>; }
function VoidedTicket({ r, money, stamp }: { r: VoidedLine; money: (n: number) => string; stamp: (s: string) => string }) {
  const amount = r.price_cents + (r.shipping_cents || 0);
  const online = !isInStoreChannel(r.channel);
  return <div className="ticket">
    <div className="ticket-top">
      <strong>{money(amount)}<small className="ticket-profit"> · cancelled</small></strong>
      <span>{stamp(r.voided_at)}{online && <b className="badge"> {(r.channel || 'online').toUpperCase()}</b>}</span>
    </div>
    <div className="ticket-items">
      <div>{r.qty > 1 ? `${r.qty}× ` : ''}{r.title} <span>· SKU {r.sku}</span></div>
    </div>
    <div className="ticket-bottom">
      <span>{r.void_reason || 'Refunded / voided'}{r.order_no ? ` · ${r.order_no}` : ''}{r.buyer_name ? ` · ${r.buyer_name}` : ''}</span>
      <span>Sold {stamp(r.sold_at)}{!online && r.actor_name ? ` · ${r.actor_name}` : ''}</span>
    </div>
  </div>;
}
function LiveTicket({ t, money, stamp, rules, cfg, frozen, personName, busy, onCommissionChanged, onMatchSku }: {
  t: Ticket; money: (n: number) => string; stamp: (s: string) => string;
  rules: Rule[]; cfg: OnlineCfg; frozen?: FrozenMap; personName: (id: string) => string; busy: boolean;
  onCommissionChanged: (ticketKey: string, next: CommissionOverride | null) => void;
  onMatchSku?: () => void;
}) {
  const [open, setOpen] = useState(!!t.needsMatch);
  const online = !isInStoreChannel(t.channel);
  const feeEst = t.lines.some(l => l.fee_source === 'estimated' && (l.channel_fee_cents ?? 0) > 0);
  const costEst = t.costEstimated;
  const profit = t.profitCents;
  const frozenCuts = frozenCutsForTicket(frozen, t.key, cfg);
  return <div className={`ticket${open ? ' ticket-open' : ''}${t.commissionOverride ? ' ticket-commission-override' : ''}${t.needsMatch ? ' ticket-unmatched' : ''}`}>
    <button type="button" className="ticket-toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <div className="ticket-top">
        <strong>{money(online ? t.subtotal : t.subtotal + t.tax)}{!online && t.tax > 0 ? <small className="ticket-profit"> · incl. tax</small> : null}{online && profit != null ? <small className="ticket-profit"> · profit {money(profit)}</small> : null}{t.needsMatch ? <small className="ticket-profit"> · needs SKU</small> : null}{t.commissionOverride ? <small className="ticket-profit"> · split overridden</small> : null}</strong>
        <span>{stamp(t.at)}{online && <b className="badge"> {(t.channel || 'online').toUpperCase()}</b>}{t.needsMatch && <b className="badge"> UNMATCHED</b>}{t.commissionOverride && <b className="badge badge-override"> SPLIT</b>}<span className="ticket-chevron" aria-hidden>{open ? '▴' : '▾'}</span></span>
      </div>
      <div className="ticket-items">{t.lines.map(l => <SaleItem key={`${t.key}-${l.id}-${l.sku}`} line={l} />)}
        <CommissionOverrideMark overridden={!!t.commissionOverride} />
      </div>
      <div className="ticket-bottom">
        <span>{t.needsMatch
          ? `${t.channel} · not linked to inventory yet${t.buyerName ? ` · ${t.buyerName}` : ''}${t.orderNo ? ` · ${t.orderNo}` : ''}`
          : online
          ? `${t.channel}${t.feeCents > 0 ? ` · fees ${money(t.feeCents)}${feeEst ? ' est.' : ''}` : ''}${t.shipCostCents > 0 ? ` · label ${formatLabelWithPending(money, t.shipCostCents, t.pendingLabelCreditCents)}` : ''}${t.shippingCents > 0 ? ` · buyer ship ${money(t.shippingCents)}` : ''}`
          : t.method === 'split' ? (t.lines[0].cash_cents === null ? 'Split amounts unavailable' : `Cash ${money(t.cash)} · Card ${money(t.card)}`)
            : t.method === 'card' ? `Card ${money(t.card)}` : t.method === 'cash' ? `Cash ${money(t.cash)}` : t.method}{!online && !t.needsMatch && t.processingFeeCents > 0 && ` · card fees ${money(t.processingFeeCents)}`}</span>
        <span>{online || t.needsMatch ? 'Online' : `Rang up by ${t.actor || 'Unassigned'}`}</span>
      </div>
    </button>
    {open && <div className="ticket-detail">
      {t.needsMatch && onMatchSku && (
        <div className="alert" role="status" style={{ marginBottom: 10 }}>
          This marketplace sale is in Live Sales / Orders but not linked to a Floor unit yet — so it will not hit inventory, profit, or payouts until you link a SKU.
          <button type="button" className="secondary" disabled={busy} onClick={onMatchSku}>Link SKU…</button>
        </div>
      )}
      <div className="ticket-detail-grid">
        <div><span>Item</span><strong>{money(t.subtotal)}</strong></div>
        {t.shippingCents > 0 && <div><span>Buyer shipping (buyer pays)</span><strong>{money(t.shippingCents)}</strong></div>}
        {t.feeCents > 0 && <div><span>Marketplace fees{feeEst ? ' (est.)' : ''}</span><strong>−{money(t.feeCents)}</strong></div>}
        {t.shipCostCents > 0 && <div><span>Shipping label</span><strong>−{formatLabelWithPending(money, t.shipCostCents, t.pendingLabelCreditCents)}</strong></div>}
        {online && t.shippingCents > 0 && (() => {
          const spread = t.shippingCents - t.shipCostCents;
          if (spread === 0) return null;
          return <div><span>Ship spread{t.shipCostCents === 0 ? ' (label pending)' : ''}</span><strong>{spread > 0 ? '+' : '−'}{money(Math.abs(spread))}</strong></div>;
        })()}
        {t.processingFeeCents > 0 && <div><span>Card fees</span><strong>−{money(t.processingFeeCents)}</strong></div>}
        {!online && t.tax > 0 && <div><span>Tax</span><strong>{money(t.tax)}</strong></div>}
        <div><span>Item cost{costEst ? ' (est.)' : ''}</span><strong>{t.cost === null ? 'Missing' : `−${money(t.cost)}`}</strong></div>
        <div><span>Profit</span><strong>{profit == null ? 'Pending' : money(profit)}</strong></div>
      </div>
      {online && !t.needsMatch && <p className="hint" style={{ margin: '8px 0 0' }}>Store profit = item + buyer shipping − every fee − label − card fee − cost (the store really pays the fees). Commissions use the Payouts breakdown. Label totals keep voided eBay labels until the credit posts; pending refund shows in ().</p>}
      {!t.needsMatch && <CommissionOverrideControls
        client={sb}
        ticketKey={t.key}
        ticket={t}
        rules={rules}
        cfg={cfg}
        override={t.commissionOverride}
        frozenCuts={frozenCuts}
        personName={personName}
        stamp={stamp}
        money={money}
        busy={busy}
        onChanged={next => onCommissionChanged(t.key, next)}
      />}
    </div>}
  </div>;
}
function ExpenseAmount({cents,onCommit,disabled}:{cents:number;onCommit:(cents:number)=>void;disabled:boolean}) {
  const [text,setText] = useState((cents/100).toFixed(2));
  useEffect(() => setText((cents/100).toFixed(2)), [cents]);
  return <input disabled={disabled} aria-label="Amount" type="text" inputMode="decimal" value={text}
    onFocus={e => e.currentTarget.select()}
    onChange={e => { if (moneyEntry.test(e.target.value)) setText(e.target.value); }}
    onBlur={() => { const clean = cleanMoney(text); setText(clean); onCommit(Math.round(Number(clean)*100)); }} />;
}
type LedgerEntry = {
  at: string; kind: 'sale' | 'online' | 'reimbursement' | 'bonus' | 'payment' | 'adjustment'; amount: number | null;
  detail: string; note?: string; ticketKey?: string; ticket?: Ticket; overridden?: boolean; hold?: PayoutHold | null;
};
function PayoutsPage({allSales,ebayFees,staff,rules,payments,adjustments,expenses,cfg,personName,busy,recordPayment,onCommissionChanged,native,loading,frozen,onReload}:{allSales:Ticket[];ebayFees:number;staff:Person[];rules:Rule[];payments:Payment[];adjustments:PayoutAdjustment[];expenses:StoreExpense[];cfg:OnlineCfg;personName:(id:string)=>string;busy:boolean;recordPayment:(id:string,amount:number,paidAt:string,note:string,applyToCommission?:boolean)=>Promise<string | null>;onCommissionChanged:(ticketKey:string,next:CommissionOverride|null)=>void;native?:boolean;loading?:boolean;frozen?:FrozenMap;onReload?:()=>void}) {
  type CostFlag = { sale_id: number; ticket_key: string; sku: string; qty: number; unit_cost_cents: number; cost_source: string | null; confirmed_at: string | null };
  const [costFlags, setCostFlags] = useState<CostFlag[]>([]);
  const [costFlagError, setCostFlagError] = useState('');
  const [ownerView, setOwnerView] = useState(false);
  useEffect(() => {
    if (!native) return;
    const open = () => setOwnerView(true);
    window.addEventListener('floor:reports-action', open);
    return () => window.removeEventListener('floor:reports-action', open);
  }, [native]);
  useEffect(() => {
    let current = true;
    void sb.from('sale_payout_cost_flags').select('sale_id,ticket_key,sku,qty,unit_cost_cents,cost_source,confirmed_at')
      .is('confirmed_at', null).order('sale_id', { ascending: true })
      .then(({ data }) => { if (current) setCostFlags((data || []) as CostFlag[]); });
    return () => { current = false; };
  }, []);
  async function confirmCostFlag(saleId: number) {
    const user = await sb.auth.getUser();
    const { error } = await sb.from('sale_payout_cost_flags').update({ confirmed_at: new Date().toISOString(), confirmed_by: user.data.user?.id || null })
      .eq('sale_id', saleId).is('confirmed_at', null);
    if (error) { setCostFlagError(error.message); return; }
    setCostFlags(rows => rows.filter(row => row.sale_id !== saleId));
    setCostFlagError('');
  }
  const active = staff.filter(p => {
    const rule = rules.find(r => r.employee_id === p.user_id);
    const slotPerson = p.user_id === cfg.slots?.paul || p.user_id === cfg.slots?.jacob || p.user_id === cfg.slots?.brooke;
    const brookeByName = /\bbrooke\b/i.test(p.display_name || '');
    return (rule != null && Number(rule.rate) > 0) || p.user_id === cfg.employeeId || slotPerson || brookeByName;
  });
  // Frozen at sale time in the database (sale_commissions); browser math only for sales not yet frozen.
  const frozenTickets = new Set([...(frozen || new Map()).keys()].map(k => k.slice(0, k.lastIndexOf('|'))));
  const cut = (key: string, ticket: Parameters<typeof payout>[0], rule: Rule): number | null => {
    if (!frozen || !frozenTickets.has(key)) return payout(ticket, rule, cfg);
    const k = `${key}|${rule.employee_id}`;
    return frozen.has(k) ? frozen.get(k) ?? null : 0;
  };
  const frozenCut = (key: string, emp: string): number | null => {
    const k = key + '|' + emp;
    if (frozen && frozenTickets.has(key)) return frozen.has(k) ? frozen.get(k) ?? null : 0;
    const r = rules.find(x => x.employee_id === emp);
    const t = allSales.find(x => x.key === key);
    return r && t ? payout(t, r, cfg) : null;
  };
  const pctFor = (t: Ticket, emp: string): string => {
    const split = effectiveCommissionSplit(t, rules, cfg);
    if (emp === cfg.slots?.paul) return split.paulPct + '%';
    if (emp === cfg.slots?.jacob) return split.jacobPct + '%';
    if (emp === cfg.slots?.brooke) {
      const brookePct = t.frozenOnline ? Number(t.frozenOnline.brookePct) || 0 : Number(cfg.brookePct) || 0;
      return brookePct + '%';
    }
    return '';
  };
  const needsCost = allSales.filter(t => t.cost === null).length;
  const needsLabel = allSales.filter(t => t.cost !== null && ebayNeedsShippingLabel(t.channel, t.shipCostSource, t.shipCostCents, t.at)).length;
  const cards = active.map(person => {
    const rule = rules.find(r => r.employee_id === person.user_id);
    const personAdjs = adjustments.filter(a => a.employee_id === person.user_id);
    const saleEntries: LedgerEntry[] = !rule ? [] : allSales.flatMap(t => {
      const online = isOnline(t,cfg);
      const ticket = { ...t, lines: t.lines.map(l => ({ sku: l.sku, price_cents: l.price_cents, cost_cents: l.cost_cents,
        shipping_cents: l.shipping_cents, channel_fee_cents: l.channel_fee_cents, ship_cost_cents: l.ship_cost_cents,
        processing_fee_cents: l.processing_fee_cents, tax_owed_cents: l.tax_owed_cents })), commissionOverride: t.commissionOverride,
        shipCostSource: t.shipCostSource, shipCostCents: t.shipCostCents, absorbFees: t.absorbFees, at: t.at, channel: t.channel };
      const amount = cut(t.key, ticket, rule);
      const hold = amount === null
        ? payoutHoldForTicket(t, ebayNeedsShippingLabel(t.channel, t.shipCostSource, t.shipCostCents, t.at))
        : null;
      if (!payoutCardIncludesSale(amount)) return [];
      if (amount === 0 && Number(rule.rate) === 0 && person.user_id !== cfg.employeeId) return [];
      // Keep the sale commission line even when a refund undo exists. The clawback
      // adjustment is a separate ledger line; skipping the sale here double-counts
      // the undo on non-voided returns (voided sales are already absent from allSales).
      // Default online: only the online recipient. Override: anyone with a non-zero cut.
      // A missing cost stays on the card as Needs cost and is not added to the balance.
      if (online && !t.commissionOverride && person.user_id !== cfg.employeeId) {
        const jacobPct = t.frozenOnline ? t.frozenOnline.jacobPct : (cfg.jacobPct || 0);
        const brookePct = t.frozenOnline ? Number(t.frozenOnline.brookePct) || 0 : (cfg.brookePct || 0);
        const jacobShare = person.user_id === cfg.slots?.jacob && jacobPct > 0;
        const brookeShare = brookePct > 0 && (person.user_id === cfg.slots?.brooke || /\bbrooke\b/i.test(person.display_name));
        if ((!jacobShare && !brookeShare) || amount === 0) return [];
      }
      if (online && t.commissionOverride && person.user_id !== cfg.employeeId) {
        const rate = person.user_id === cfg.slots?.paul ? t.commissionOverride.paulPct
          : person.user_id === cfg.slots?.jacob ? t.commissionOverride.jacobPct
          : 0;
        if (!rate) return [];
      }
      const rp = (() => { const p = profit(ticket); if (p === null) return null; const cuts = rules.map(r => cut(t.key, ticket, r)); return cuts.some(x => x === null) ? null : p - cuts.reduce<number>((n, x) => n + (x || 0), 0); })();
      const overrideSkus = !t.commissionOverride
        ? t.lines.filter(l => inStoreOverrideRate(l.sku, person.user_id, cfg) != null).map(l => l.sku)
        : [];
      const rateLabel = t.commissionOverride
        ? `override Paul ${t.commissionOverride.paulPct}% / Jacob ${t.commissionOverride.jacobPct}% of commission profit`
        : rule.method === 'flat_ticket'
          ? money(Math.round(Number(rule.rate)*100)) + ' flat'
          : overrideSkus.length > 0 && rule.method === 'percent_profit'
            ? `SKU rates on commission profit (${overrideSkus.join(', ')})`
            : rule.rate + '% ' + (rule.method === 'percent_profit' ? 'of commission profit' : 'of sale');
      return [{
        at: t.at, kind: online ? 'online' as const : 'sale' as const, amount, hold,
        detail: t.lines.map(l => l.sku).join(', '),
        ticketKey: t.key, ticket: t, overridden: !!t.commissionOverride,
        note: online
          ? `${t.channel}${t.costEstimated ? ' · cost est.' : ''} · ${t.commissionOverride ? rateLabel : `Paul ${t.frozenOnline ? t.frozenOnline.paulPct : cfg.pct}% / Jacob ${t.frozenOnline ? t.frozenOnline.jacobPct : (cfg.jacobPct || 0)}% / Brooke ${t.frozenOnline ? (t.frozenOnline.brookePct || 0) : (cfg.brookePct || 0)}% of commission profit`}`
          : `${t.channel || 'in-store'} · ${rateLabel} · Owner share ${rp === null ? 'pending' : money(rp)}`
      }];
    });
    // Paid-sale returns: void drops the sale from live commission. Add back the original
    // sale commission so the negative clawback line is the visible net change.
    const clawbackAddbacks: LedgerEntry[] = personAdjs
      .filter(a => a.amount_cents < 0 && a.return_id && (a.sale_commission_cents || 0) > 0)
      .map(a => ({
        at: a.created_at,
        kind: 'adjustment' as const,
        amount: a.sale_commission_cents || 0,
        detail: a.ticket_key || (a.sale_id != null ? `sale:${a.sale_id}` : 'returned sale'),
        note: 'Prior commission on returned sale (see clawback)',
      }));
    // Replacement adjustments are visible ledger lines only: the sale's commission already dropped, so each is paired with the opposite add-back.
    const replacementAddbacks: LedgerEntry[] = personAdjs
      .filter(a => replacementAddback(a) !== 0)
      .map(a => ({ at: a.created_at, kind: 'adjustment' as const, amount: replacementAddback(a), detail: a.ticket_key || (a.sale_id != null ? `sale:${a.sale_id}` : 'replaced sale'), note: 'Commission change already counted on the replaced sale (see adjustment)' }));
    const adjEntries: LedgerEntry[] = personAdjs.map(a => ({
      at: a.created_at,
      kind: 'adjustment' as const,
      amount: a.amount_cents,
      detail: a.reason,
      note: a.return_id ? `Return ${a.return_id.slice(0, 8)}…` : undefined,
      ticketKey: a.ticket_key || undefined,
    }));
    const assignedExpenses = expenses.filter(e => !e.voided_at && e.employee_id === person.user_id);
    const bonusEntries: LedgerEntry[] = assignedExpenses.filter(e => isBonusCategory(e.category)).map(e => ({
      at: `${e.spent_on}T12:00:00`, kind: 'bonus' as const, amount: e.amount_cents,
      detail: e.description, note: 'Added to commission',
    }));
    const reimburseEntries: LedgerEntry[] = assignedExpenses.filter(e =>
      e.needs_reimbursement
      && !isBonusCategory(e.category)
      && e.source !== 'return'
      && e.source !== 'ebay'
    ).map(e => ({
      at: `${e.spent_on}T12:00:00`, kind: 'reimbursement' as const, amount: e.amount_cents,
      detail: e.description, note: e.category || undefined,
    }));
    const paid: LedgerEntry[] = payments.filter(p => p.employee_id === person.user_id).map(p => ({
      at: p.paid_at, kind: 'payment' as const, amount: -p.amount_cents,
      detail: `Recorded by ${personName(p.paid_by)}`,
      note: displayPaymentNote(p.note) || (p.legacy_ticket_key ? 'Previous per-sale payment' : undefined),
    }));
    const entries = [...saleEntries, ...clawbackAddbacks, ...replacementAddbacks, ...adjEntries, ...bonusEntries, ...reimburseEntries, ...paid].sort((a,b)=>b.at.localeCompare(a.at));
    const bonus = bonusEntries.reduce((n,e)=>n+(e.amount || 0),0);
    const commission = saleEntries.reduce((n,e)=>n+(e.amount || 0),0) + bonus;
    const adjTotal = personAdjs.reduce((n, a) => n + a.amount_cents, 0);
    const addbackTotal = [...clawbackAddbacks, ...replacementAddbacks].reduce((n, e) => n + (e.amount || 0), 0);
    const reimburse = reimburseEntries.reduce((n,e)=>n+(e.amount || 0),0);
    const paidTotal = payments.filter(p => p.employee_id === person.user_id).reduce((n,p)=>n+p.amount_cents,0);
    // Unpaid voids: sale drops only. Paid voids: drop + addback + clawback net to −claw (already paid).
    const balance = commission + addbackTotal + adjTotal + reimburse - paidTotal;
    return {person,balance,commission,bonus,reimburse,paidTotal,adjTotal,addbackTotal,entries};
  }).sort((a, b) => {
    const rank = (name: string) => (/\bpaul\b/i.test(name) ? 0 : /\bjacob\b/i.test(name) ? 1 : /\bbrooke\b/i.test(name) ? 2 : 3);
    return rank(a.person.display_name) - rank(b.person.display_name) || a.person.display_name.localeCompare(b.person.display_name);
  });
  const totalCommission = cards.reduce((n,c)=>n+c.commission,0);
  // Each payment covers reimbursements outstanding that day, then commission — unless tagged [commission].
  const owedSplits = cards.map(c => {
    const personPays = payments.filter(p => p.employee_id === c.person.user_id);
    const unpaidReimburse = reimbursementStillOwed(
      c.entries.filter(e => e.kind === 'reimbursement').map(e => ({ at: e.at, amount: e.amount || 0 })),
      personPays.map(p => ({ at: p.paid_at, amount: p.amount_cents, note: p.note })),
    );
    const reimburseOwed = Math.min(unpaidReimburse, Math.max(0, c.balance));
    const commissionOwed = c.balance - reimburseOwed;
    return { ...c, commissionOwed, reimburseOwed };
  });
  const commissionBalanceOwed = owedSplits.reduce((n, c) => n + c.commissionOwed, 0);
  const reimburseBalanceOwed = owedSplits.reduce((n, c) => n + c.reimburseOwed, 0);
  const paidSplit = cards.reduce((n, c) => {
    const personPays = payments.filter(p => p.employee_id === c.person.user_id);
    const part = paymentAllocation(
      c.entries.filter(e => e.kind === 'reimbursement').map(e => ({ at: e.at, amount: e.amount || 0 })),
      personPays.map(p => ({ at: p.paid_at, amount: p.amount_cents, note: p.note })),
    );
    return {
      commissionPaid: n.commissionPaid + part.commissionPaid,
      reimbursePaid: n.reimbursePaid + part.reimbursePaid,
    };
  }, { commissionPaid: 0, reimbursePaid: 0 });
  // Sale rows omit eBay insertion/subscription. Profit tab subtracts them once on the eBay channel.
  const saleProfit = allSales.every(t => t.profitCents != null)
    ? allSales.reduce((n, t) => n + (t.profitCents || 0), 0)
    : (() => {
      const parts = allSales.map(t => profit({ ...t, shippingCents: t.shippingCents, profitCents: t.profitCents }));
      return parts.some(x => x === null) ? null : parts.reduce<number>((n, x) => n + (x || 0), 0);
    })();
  const hasEbaySale = allSales.some(t => (t.channel || '').toLowerCase() === 'ebay');
  const profitAfterCosts = reportProfitCents(saleProfit, hasEbaySale ? ebayFees : 0);
  const ownerShare = profitAfterCosts === null ? null : profitAfterCosts - totalCommission;
  const ownerSales = allSales.map(t => {
    const ticket = { ...t, lines: t.lines.map(l => ({ sku: l.sku, price_cents: l.price_cents, cost_cents: l.cost_cents,
      shipping_cents: l.shipping_cents, channel_fee_cents: l.channel_fee_cents, ship_cost_cents: l.ship_cost_cents,
      processing_fee_cents: l.processing_fee_cents, tax_owed_cents: l.tax_owed_cents })), commissionOverride: t.commissionOverride };
    const p = profit({ ...ticket, shippingCents: t.shippingCents, profitCents: t.profitCents });
    const cuts = rules.map(r => cut(t.key, ticket, r));
    const commissionCents = cuts.some(x => x === null) ? null : cuts.reduce<number>((n, x) => n + (x || 0), 0);
    return { at: t.at, profitCents: p, commissionCents };
  });
  const ownerBonuses = expenses
    .filter(e => !e.voided_at && isBonusCategory(e.category))
    .map(e => ({ at: `${e.spent_on}T12:00:00`, amountCents: e.amount_cents }));
  const ownerSummary = ownerPayoutSummary(ownerSales, ownerBonuses, hasEbaySale ? ebayFees : 0);
  const weekLabel = (start: string, end: string) => {
    const fmt = (d: string) => new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric' }).format(new Date(`${d}T12:00:00Z`));
    const y = end.slice(0, 4);
    return `${fmt(start)} – ${fmt(end)}, ${y}`;
  };
  if (native && ownerView) {
    return <div className="native-report-body">
      <button type="button" className="native-report-period" onClick={() => setOwnerView(false)}>‹ Payouts</button>
      <div className="native-report-hero">
        <small>Owner profit · All time</small>
        <strong>{loading ? <span className="native-skeleton" /> : ownerSummary.allTimeOwnerCents == null ? 'Pending cost' : money(ownerSummary.allTimeOwnerCents)}</strong>
        <span>{loading ? 'Loading…' : `${ownerSummary.weeks.length} week${ownerSummary.weeks.length === 1 ? '' : 's'} since the first sale`}</span>
      </div>
      {hasEbaySale && ebayFees > 0 && <p className="native-report-footnote">All-time total subtracts {money(ebayFees)} eBay insertion/subscription. Weekly rows are sale profit − commissions for that week.</p>}
      <h3 className="native-report-section">By week</h3>
      {loading ? <div className="native-report-group"><div className="native-report-row"><span>Loading weeks…</span></div></div>
        : ownerSummary.weeks.length === 0 ? <div className="native-report-group"><p className="native-report-empty">No sales yet.</p></div>
        : <div className="native-report-group">{ownerSummary.weeks.map(w => <div className="native-report-row" key={w.weekStart}><span>{weekLabel(w.weekStart, w.weekEnd)}<small>{w.saleCount} sale{w.saleCount === 1 ? '' : 's'}{w.pendingCost ? ` · ${w.pendingCost} need cost` : ''}{w.commissionCents ? ` · commissions ${money(w.commissionCents)}` : ''}</small></span><b>{w.ownerCents == null ? 'Pending' : money(w.ownerCents)}</b></div>)}</div>}
    </div>;
  }
  const steveAmountFor = (sale: { at: string; channel: string; key: string; frozenOnline?: { brookePct?: number } | null }) => {
    const t = allSales.find(x => x.key === sale.key);
    if (!t) return null;
    const ticket = {
      ...t,
      lines: t.lines.map(l => ({
        sku: l.sku,
        price_cents: l.price_cents,
        cost_cents: l.cost_cents,
        shipping_cents: l.shipping_cents,
        channel_fee_cents: l.channel_fee_cents,
        ship_cost_cents: l.ship_cost_cents,
        processing_fee_cents: l.processing_fee_cents,
        tax_owed_cents: l.tax_owed_cents,
      })),
      commissionOverride: t.commissionOverride,
      shipCostSource: t.shipCostSource,
      shipCostCents: t.shipCostCents,
      absorbFees: t.absorbFees,
      at: t.at,
      channel: t.channel,
      frozenOnline: t.frozenOnline,
    };
    if (frozen && frozenTickets.has(t.key)) {
      // Same commission-profit base staff cuts use (fee-absorb included), not fee-adjusted report profit.
      const absorb = typeof t.absorbFees === 'boolean' ? t.absorbFees : !!cfg.absorbFees;
      const p = commissionProfit({ ...ticket, shippingCents: t.shippingCents, profitCents: t.profitCents }, absorb);
      if (p === null) return null;
      let commission = 0;
      for (const rule of rules) {
        const k = `${t.key}|${rule.employee_id}`;
        const cut = frozen.has(k) ? frozen.get(k) ?? null : 0;
        if (cut === null) return null;
        commission += cut || 0;
      }
      return p - commission;
    }
    return remainingProfit(ticket, rules, cfg);
  };
  const todayLa = new Date().toLocaleDateString('en-CA', { timeZone: zone });
  const steveWeekFrom = steveTrackingWeekStart(todayLa);
  const steveWeekTo = steveTrackingWeekEnd(steveWeekFrom);
  const jacobSplit = owedSplits.find((c) => c.person.user_id === cfg.slots?.jacob);
  const brookeSplit = owedSplits.find((c) => c.person.user_id === cfg.slots?.brooke)
    || owedSplits.find((c) => /\bbrooke\b/i.test(c.person.display_name));
  const steveMainFrom = (!jacobSplit || !brookeSplit)
    ? steveWeekFrom
    : steveMainCounterFromDay({
      weekStart: steveWeekFrom,
      jacobId: jacobSplit.person.user_id,
      brookeId: brookeSplit.person.user_id,
      jacobCommissionOwed: jacobSplit.commissionOwed,
      brookeCommissionOwed: brookeSplit.commissionOwed,
      payments,
    });
  // All-time / history breakdown: every sale's remainder (not Brooke-era only, not expenses).
  const steveAll = steveBrookeEraEarned(allSales, steveAmountFor, { allTime: true });
  // Owed card counter: this week (or since Jacob & Brooke were paid).
  const steveMain = steveBrookeEraEarned(allSales, steveAmountFor, {
    fromDay: steveMainFrom,
    toDayInclusive: steveWeekTo,
  });
  const mapSteveEntries = (rows: typeof steveAll.entries) => rows.map(e => ({
    at: e.at,
    kind: (e.channel && cfg.channels.includes((e.channel || '').toLowerCase()) ? 'online' : 'sale') as 'sale' | 'online',
    amount: e.amount,
    detail: e.detail,
    note: e.channel || undefined,
    ticketKey: e.ticketKey,
  }));
  const steveCard = {
    rateLabel: steveRemainderRateLabel(rules, cfg),
    earnedCents: steveMain.earnedCents,
    pending: steveMain.pending,
    entries: mapSteveEntries(steveAll.entries),
    mainFromDay: steveMainFrom,
    mainToDay: steveWeekTo,
    windowLabel: (() => {
      const fmt = (d: string) => new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric' }).format(new Date(`${d}T12:00:00Z`));
      const endDay = fmt(steveWeekTo).replace(/^[A-Za-z]+ /, '');
      if (steveMainFrom > steveWeekFrom) return `Since Jacob & Brooke paid · through ${endDay}`;
      return `This week ${fmt(steveWeekFrom)}–${endDay}`;
    })(),
  };
  const paidLine = paidSplit.reimbursePaid
    ? `Paid so far: ${money(paidSplit.commissionPaid)} commission · ${money(paidSplit.reimbursePaid)} reimbursements`
    : `Paid so far: ${money(paidSplit.commissionPaid)} commission`;
  if (native) return <NativePayouts money={money} loading={loading} owedLabel={money(commissionBalanceOwed + reimburseBalanceOwed)} paidLine={paidLine} cards={owedSplits} steve={steveCard} rules={rules} cfg={cfg} personName={personName} frozen={frozen} busy={busy} recordPayment={recordPayment} onCommissionChanged={onCommissionChanged} client={sb} onReload={onReload || (() => {})} />;
  return <>
    <header><div><div className="eyebrow">TEAM EARNINGS</div><h1>Payouts</h1><p>Store profit is sale price + buyer-paid shipping − every fee − shipping label − cost. Commissions are paid on commission profit: {cfg.absorbFees ? 'the store absorbs channel and card fees, so only the shipping label and cost come off' : 'channel fees, card fees, label and cost all come off on new sales (past frozen sales keep the absorb rule they were frozen with)'}. Mercari out-of-pocket labels count on the sale like other shipping costs; reimbursement is separate on Expenses. Commissions are frozen per sale. Each payment covers reimbursements outstanding that day, then commission — check “Apply to commission” to skip reimbursements. Later reimbursements stay unpaid. Refunded commission is already taken out of the balance owed. Payment history is never rewritten. {PAUL_NOV_COMMISSION_TO_STEVE_NOTE}</p></div></header>
    <PayoutRequestQueue client={sb} money={money} personName={personName} onChanged={onReload} />

    <div className="stats payout-stats">
      <Stat name="Owner share" value={ownerShare === null ? 'Pending cost' : money(ownerShare)} />
      <Stat name="Profit after costs" hint={hasEbaySale && ebayFees > 0 ? `includes ${money(ebayFees)} eBay insertion/subscription` : undefined} value={profitAfterCosts === null ? 'Pending cost' : money(profitAfterCosts)} />
      <Stat name="Team commissions earned" value={money(totalCommission)} />
      <Stat name="Commission paid" value={money(paidSplit.commissionPaid)} />
      <Stat name="Reimbursements repaid" value={money(paidSplit.reimbursePaid)} />
      <Stat name="Reimbursements owed" value={money(reimburseBalanceOwed)} />
      <Stat name="Commissions balance owed" value={money(commissionBalanceOwed)} />
      {needsCost > 0 && <Stat name="Sales needing cost" value={String(needsCost)} />}
    </div>
    {needsCost > 0 && <div className="alert" role="status">{needsCost} sale{needsCost === 1 ? '' : 's'} have cost missing. They stay on the payout card as Needs cost and are not added to the balance until you enter a real unit cost or mark the item collectible.</div>}
    {needsLabel > 0 && <div className="alert" role="status">{needsLabel} eBay sale{needsLabel === 1 ? '' : 's'} still need a purchased shipping label. Commission is already owed; buying a label updates the payout for ship cost.</div>}
    {costFlags.length > 0 && <section className="panel"><h2>Old default costs to confirm</h2><p>These sold items have a recorded cost equal to an old default. No cost was changed automatically. Check the real cost in Inventory before confirming it here.</p>{costFlagError && <p className="error" role="alert">{costFlagError}</p>}<div className="ledger-list">{costFlags.map(flag => <div className="ledger-row" key={flag.sale_id}><div><strong>SKU {flag.sku} · {flag.qty} unit{flag.qty === 1 ? '' : 's'}</strong><span>Sale {flag.ticket_key} · {money(flag.unit_cost_cents)} per unit · {flag.cost_source || 'previous default'}</span></div><button type="button" className="secondary" onClick={() => void confirmCostFlag(flag.sale_id)}>Confirm cost</button></div>)}</div></section>}
    {owedSplits.length === 0 && <section className="panel"><Empty>No employee payout rules set.</Empty></section>}
    {owedSplits.map(card => <PayoutCard key={card.person.user_id} {...card} frozen={frozen} frozenCut={frozenCut} pctFor={pctFor} busy={busy} recordPayment={recordPayment} rules={rules} cfg={cfg} personName={personName} onCommissionChanged={onCommissionChanged} />)}
  </>;
}
function PayoutCard({person,balance,entries,commissionOwed,reimburseOwed,busy,recordPayment,rules,cfg,personName,onCommissionChanged,native,frozen,frozenCut,pctFor}:{frozen?:FrozenMap;frozenCut:(key:string,emp:string)=>number|null;pctFor:(t:Ticket,emp:string)=>string;person:Person;balance:number;commission?:number;reimburse?:number;paidTotal?:number;entries:LedgerEntry[];commissionOwed:number;reimburseOwed:number;busy:boolean;recordPayment:(id:string,amount:number,paidAt:string,note:string,applyToCommission?:boolean)=>Promise<string | null>;rules:Rule[];cfg:OnlineCfg;personName:(id:string)=>string;onCommissionChanged:(ticketKey:string,next:CommissionOverride|null)=>void;native?:boolean}) {
  const [amount,setAmount] = useState('');
  const [paidOn,setPaidOn] = useState(today);
  const [note,setNote] = useState('');
  const [toCommission,setToCommission] = useState(false);
  const [paymentError,setPaymentError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPaymentError('');
    const cents = Math.round(Number(amount)*100);
    if (!Number.isFinite(cents) || cents <= 0) { setPaymentError('Enter an amount greater than zero.'); return; }
    if (!paidOn) { setPaymentError('Choose a payment date.'); return; }
    if (cents > balance && !window.confirm(`This payment exceeds ${person.display_name}'s ${money(balance)} balance. Record ${money(cents)} anyway?`)) return;
    const failure = await recordPayment(person.user_id,cents,paidOn,note,toCommission);
    if (failure) setPaymentError(failure);
    else { setAmount(''); setNote(''); setToCommission(false); setPaidOn(today()); }
  }
  const pending = entries.filter(x => (x.kind === 'sale' || x.kind === 'online') && x.amount === null).length;
  const kindLabel = (k: LedgerEntry['kind']) => k === 'sale' ? 'In-store sale' : k === 'online' ? 'Online sale' : k === 'payment' ? 'Payment' : k === 'adjustment' ? 'Adjustment' : k === 'bonus' ? 'Bonus' : 'Reimbursement';
  if (native) {
    const rule = rules.find(r => r.employee_id === person.user_id);
    const isJacob = person.user_id === cfg.slots?.jacob || /\bjacob\b/i.test(person.display_name);
    const isBrooke = person.user_id === cfg.slots?.brooke || /\bbrooke\b/i.test(person.display_name);
    const rate = !rule ? 'Reimbursements'
      : rule.method === 'flat_ticket' ? `${rule.rate} flat per sale`
      : rule.method !== 'percent_profit' ? `${rule.rate}% of sale`
      : isBrooke ? `${rule.rate}% in store · ${cfg.brookePct || 0}% online`
      : isJacob ? `${rule.rate}% in store · ${cfg.jacobPct || 0}% online`
      : cfg.employeeId === person.user_id ? `${rule.rate}% in store · ${cfg.pct}% online`
      : `${rule.rate}% of commission profit`;
    const frozenBaseFor = (e: LedgerEntry) => {
      const cuts = frozenCutsForTicket(frozen, e.ticketKey!, cfg);
      if (!cuts || !e.ticket) return undefined;
      const split = effectiveCommissionSplit(e.ticket, rules, cfg);
      return frozenCommissionBase(cuts, split.paulPct, split.jacobPct);
    };
    const splitPeople = (e: LedgerEntry) => [{ name: personName(cfg.slots?.paul || ''), id: cfg.slots?.paul }, { name: personName(cfg.slots?.jacob || ''), id: cfg.slots?.jacob }, { name: personName(cfg.slots?.brooke || ''), id: cfg.slots?.brooke }].filter(x => x.id).map(x => ({ name: x.name, cents: frozenCut(e.ticketKey!, x.id!), pct: pctFor(e.ticket!, x.id!) }));
    return <section className="native-payout-card"><div className="native-payout-head"><span className="native-payout-avatar">{person.display_name.charAt(0)}</span><span className="native-payout-name"><strong>{person.display_name}</strong><small>{rate}</small></span><span className="native-payout-balance"><strong>{money(balance)}</strong><small>OWED</small></span></div><form className="native-payout-form" onSubmit={e => void submit(e)}><input aria-label={`Payment amount for ${person.display_name}`} placeholder="$ Amount" inputMode="decimal" value={amount} onChange={e => { if (moneyEntry.test(e.target.value)) setAmount(e.target.value); }} required /><input aria-label={`Payment date for ${person.display_name}`} type="date" value={paidOn} onChange={e => setPaidOn(e.target.value)} required /><button disabled={busy || !amount}>Pay</button></form>{paymentError && <p className="error" role="alert">{paymentError}</p>}<details className="native-payout-breakdown"><summary>Balance breakdown · {entries.filter(e => e.kind === 'sale' || e.kind === 'online').length} sales <span>›</span></summary><p className="native-report-footnote">Commission {money(commissionOwed)} · Reimbursements {money(reimburseOwed)}{pending ? ` · ${pending} pending` : ''}</p><label className="native-payout-note">Payment note<input value={note} onChange={e => setNote(e.target.value.slice(0,500))} placeholder="Optional note for next payment" /></label><div className="ledger-list">{entries.map((e,i) => <div className="ledger-row" key={i}><div><strong>{kindLabel(e.kind)} · {stamp(e.at)}</strong><span>{e.detail}</span>{e.note && <small>{e.note}</small>}{e.ticket && (e.kind === 'sale' || e.kind === 'online') && <CommissionMath ticket={e.ticket} absorbFees={typeof e.ticket.absorbFees === 'boolean' ? e.ticket.absorbFees : !!cfg.absorbFees} money={money} frozenBase={frozenBaseFor(e)} people={splitPeople(e)} />}{e.ticketKey && e.ticket && (e.kind === 'sale' || e.kind === 'online') && <CommissionOverrideControls client={sb} ticketKey={e.ticketKey} ticket={e.ticket} rules={rules} cfg={cfg} override={e.ticket.commissionOverride} frozenCuts={frozenCutsForTicket(frozen, e.ticketKey!, cfg)} personName={personName} stamp={stamp} money={money} busy={busy} onChanged={next => onCommissionChanged(e.ticketKey!, next)} />}</div><b>{e.amount === null ? payoutHoldLabel(e.hold) : (e.amount < 0 ? '−' : '+') + money(Math.abs(e.amount))}</b></div>)}</div></details></section>;
  }
  const frozenBaseFor = (e: LedgerEntry) => {
    const cuts = frozenCutsForTicket(frozen, e.ticketKey!, cfg);
    if (!cuts || !e.ticket) return undefined;
    const split = effectiveCommissionSplit(e.ticket, rules, cfg);
    return frozenCommissionBase(cuts, split.paulPct, split.jacobPct);
  };
  const splitPeople = (e: LedgerEntry) => [{ name: personName(cfg.slots?.paul || ''), id: cfg.slots?.paul }, { name: personName(cfg.slots?.jacob || ''), id: cfg.slots?.jacob }, { name: personName(cfg.slots?.brooke || ''), id: cfg.slots?.brooke }].filter(x => x.id).map(x => ({ name: x.name, cents: frozenCut(e.ticketKey!, x.id!), pct: pctFor(e.ticket!, x.id!) }));
  const refundUndo = entries.reduce((n, e) => n + (e.kind === 'adjustment' && String(e.detail || '').startsWith('Refund SKU') ? (e.amount || 0) : 0), 0);
  return <section className="panel payout-card"><div className="payout-card-top"><div><h2>{person.display_name}</h2><strong>{money(balance)} owed</strong><small className="payout-owed-split">Commission {money(commissionOwed - refundUndo)}{refundUndo ? ` · Refunds ${money(refundUndo)}` : ''} · Reimbursements {money(reimburseOwed)}</small>{pending > 0 && <div className="hint">{pending} sale{pending === 1 ? '' : 's'} pending</div>}</div><form className="payment-form" onSubmit={e=>void submit(e)}><label>Amount<input type="text" inputMode="decimal" value={amount} onChange={e=>{ if (moneyEntry.test(e.target.value)) setAmount(e.target.value); }} onBlur={() => { if (amount) setAmount(cleanMoney(amount)); }} required /></label><label>Date<input type="date" value={paidOn} onChange={e=>setPaidOn(e.target.value)} required /></label><label className="payment-note">Note<input type="text" value={note} onChange={e=>setNote(e.target.value.slice(0,500))} placeholder="Optional" /></label><label className="check" style={{display:'flex',gap:6,alignItems:'center'}}><input type="checkbox" checked={toCommission} onChange={e=>setToCommission(e.target.checked)} /><span>Apply to commission</span></label><button disabled={busy || !amount}>Paid</button></form></div>{paymentError && <p className="error" role="alert">{paymentError}</p>}<details><summary>Balance breakdown ({entries.length})</summary><div className="ledger-list">{entries.map((e,i)=><div className={`ledger-row${e.overridden ? ' ledger-override' : ''}${e.kind === 'adjustment' ? ' ledger-adjustment' : ''}`} key={i}><div><strong>{kindLabel(e.kind)} · {stamp(e.at)}{e.overridden ? ' · split overridden' : ''}</strong><span>{e.detail}</span>{e.note && <small>{e.note}</small>}{e.ticket && (e.kind === 'sale' || e.kind === 'online') && <CommissionMath ticket={e.ticket} absorbFees={typeof e.ticket.absorbFees === 'boolean' ? e.ticket.absorbFees : !!cfg.absorbFees} money={money} frozenBase={frozenBaseFor(e)} people={splitPeople(e)} />}{e.ticketKey && e.ticket && (e.kind === 'sale' || e.kind === 'online') && <CommissionOverrideControls client={sb} ticketKey={e.ticketKey} ticket={e.ticket} rules={rules} cfg={cfg} override={e.ticket.commissionOverride} frozenCuts={frozenCutsForTicket(frozen, e.ticketKey!, cfg)} personName={personName} stamp={stamp} money={money} busy={busy} onChanged={next => onCommissionChanged(e.ticketKey!, next)} />}</div><b>{e.amount === null ? payoutHoldLabel(e.hold) : (e.amount < 0 ? '−' : '+') + money(Math.abs(e.amount))}</b></div>)}</div></details></section>;
}
