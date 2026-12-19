import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CommissionOverrideControls } from './CommissionOverride';
import {
  effectiveCommissionSplit,
  filterPayoutEntriesByDay,
  frozenCutsForTicket,
  isOnline,
  PAUL_NOV_COMMISSION_TO_STEVE_NOTE,
  payoutDay,
  payoutHoldForTicket,
  payoutHoldLabel,
  payoutMonthEnd,
  payoutMonthStart,
  pendingPayoutFilterLabel,
  pendingPayoutLinkLabel,
  remainingProfit,
  steveTrackingWeekEnd,
  steveTrackingWeekStart,
  type OnlineCfg,
  type PayoutHold,
  type Rule,
  type TicketLike,
} from './payouts';
import { ebayNeedsShippingLabel } from './shipCostSource';
import { PayoutRequestQueue } from './PayoutRequestQueue';
import { viewerCanSeeSafeCash } from './books/personMerge';

const moneyEntry = /^\d*(?:\.\d{0,2})?$/;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

type Entry = {
  at: string;
  kind: 'sale' | 'online' | 'reimbursement' | 'bonus' | 'payment' | 'adjustment';
  amount: number | null;
  detail: string;
  note?: string;
  ticketKey?: string;
  ticket?: TicketLike;
  hold?: PayoutHold | null;
};

function entryHold(entry: Entry): PayoutHold | null {
  if (entry.amount !== null) return null;
  if (entry.hold === 'cost' || entry.hold === 'label') return entry.hold;
  if (entry.ticket) {
    return payoutHoldForTicket(
      entry.ticket,
      ebayNeedsShippingLabel(
        entry.ticket.channel,
        entry.ticket.shipCostSource,
        entry.ticket.shipCostCents,
        entry.ticket.at || entry.at,
      ),
    );
  }
  return 'cost';
}

function pendingHolds(entries: Entry[]): Array<PayoutHold | null> {
  return entries
    .filter(entry => (entry.kind === 'sale' || entry.kind === 'online') && entry.amount === null)
    .map(entryHold);
}

type Card = {
  person: { user_id: string; display_name: string };
  balance: number;
  commissionOwed: number;
  reimburseOwed: number;
  entries: Entry[];
};

export type SteveCard = {
  rateLabel: string;
  /** Known remainder; missing-cost sales stay in pending (same as staff owed). */
  earnedCents: number;
  pending: number;
  entries: Entry[];
  /** Quiet label under the counter (e.g. This week). */
  windowLabel?: string;
  /** Owed-tab window (may start after Jacob+Brooke paid). */
  mainFromDay?: string;
  mainToDay?: string;
};

export type PayoutScope = 'owed' | 'day' | 'week' | 'month' | 'all';

function kindLabel(kind: Entry['kind']) {
  if (kind === 'sale') return 'In-store sale';
  if (kind === 'online') return 'Online sale';
  if (kind === 'payment') return 'Payment';
  if (kind === 'adjustment') return 'Adjustment';
  if (kind === 'bonus') return 'Bonus';
  return 'Reimbursement';
}

function personCutPct(ticket: TicketLike, personId: string, rules: Rule[], cfg: OnlineCfg) {
  const split = effectiveCommissionSplit(ticket, rules, cfg);
  if (cfg.slots?.paul && personId === cfg.slots.paul) return split.paulPct;
  if (cfg.slots?.jacob && personId === cfg.slots.jacob) return split.jacobPct;
  if (cfg.slots?.brooke && personId === cfg.slots.brooke) {
    if (isOnline(ticket, cfg)) return ticket.frozenOnline ? Number(ticket.frozenOnline.brookePct) || 0 : Number(cfg.brookePct) || 0;
    const rule = rules.find(r => r.employee_id === personId);
    return rule ? Number(rule.rate) || 0 : 0;
  }
  const rule = rules.find(r => r.employee_id === personId);
  return rule ? Number(rule.rate) || 0 : 0;
}

function personRate(personId: string, displayName: string, rules: Rule[], cfg: OnlineCfg) {
  const rule = rules.find(r => r.employee_id === personId);
  const brooke = (cfg.slots?.brooke && personId === cfg.slots.brooke) || /\bbrooke\b/i.test(displayName);
  const jacob = (cfg.slots?.jacob && personId === cfg.slots.jacob) || /\bjacob\b/i.test(displayName);
  if (brooke) return `${rule?.rate ?? 0}% in store · ${cfg.brookePct || 0}% online`;
  if (jacob && rule && rule.method === 'percent_profit') {
    return `${rule.rate}% in store · ${cfg.jacobPct || 0}% online`;
  }
  if (rule && rule.method === 'percent_profit' && cfg.employeeId === personId) {
    return `${rule.rate}% in store · ${cfg.pct}% online`;
  }
  if (rule && rule.method === 'percent_profit') return `${rule.rate}% of commission profit`;
  if (rule) return `${rule.rate}${rule.method === 'flat_ticket' ? ' flat per sale' : '% of sale'}`;
  return 'Reimbursements';
}

function saleSubtitleParts(entry: Entry, personId: string, rules: Rule[], cfg: OnlineCfg, personName: (id: string) => string) {
  const sku = entry.ticket?.lines?.find(line => line.sku)?.sku || entry.detail.split(',')[0]?.trim() || '';
  const pct = entry.ticket ? personCutPct(entry.ticket, personId, rules, cfg) : 0;
  const overridden = !!entry.ticket?.commissionOverride;
  return {
    line: `SKU ${sku} · ${personName(personId)} ${pct}%`,
    overridden,
  };
}

function owedBits(commission: number, reimburse: number, sales: number, money: (n: number) => string) {
  const bits: string[] = [];
  if (commission) bits.push(`Commission ${money(commission)}`);
  if (reimburse) bits.push(`Reimbursements ${money(reimburse)}`);
  bits.push(`${sales} sale${sales === 1 ? '' : 's'}`);
  return bits.join(' · ');
}

function PayForm({ person, balance, busy, recordPayment, money, showNote }: {
  person: Card['person'];
  balance: number;
  busy: boolean;
  money: (n: number) => string;
  recordPayment: (id: string, amount: number, paidAt: string, note: string, applyToCommission?: boolean) => Promise<string | null>;
  showNote?: boolean;
}) {
  const [amount, setAmount] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    const cents = Math.round(Number(amount) * 100);
    if (!Number.isFinite(cents) || cents <= 0) { setError('Enter an amount greater than zero.'); return; }
    if (cents > balance && !window.confirm(`This payment exceeds ${person.display_name}'s ${money(balance)} balance. Record ${money(cents)} anyway?`)) return;
    const failure = await recordPayment(person.user_id, cents, paidOn, note);
    if (failure) setError(failure);
    else { setAmount(''); setNote(''); setPaidOn(today()); }
  }
  return (
    <>
      <form className="rpt-pay" onSubmit={e => void submit(e)}>
        <input aria-label={`Payment amount for ${person.display_name}`} placeholder="$ Amount" inputMode="decimal" value={amount} onChange={e => { if (moneyEntry.test(e.target.value)) setAmount(e.target.value); }} required />
        <input aria-label={`Payment date for ${person.display_name}`} type="date" value={paidOn} onChange={e => setPaidOn(e.target.value)} required />
        <button type="submit" disabled={busy || !amount}>Pay</button>
      </form>
      {showNote && (
        <input className="rpt-note-field" aria-label="Note for this payment" placeholder="Note (optional)" value={note} onChange={e => setNote(e.target.value.slice(0, 500))} />
      )}
      {error && <p className="rpt-note" role="alert">{error}</p>}
    </>
  );
}

function rowTitle(entry: Entry, when: string) {
  return `${kindLabel(entry.kind)} · ${when}`;
}

function rowSubtitle(entry: Entry, personId: string, rules: Rule[], cfg: OnlineCfg, personName: (id: string) => string) {
  if (entry.kind === 'bonus') return { text: 'Added to commission', overridden: false };
  if (entry.kind === 'payment') return { text: entry.detail, overridden: false };
  if (entry.kind === 'sale' || entry.kind === 'online') {
    const parts = saleSubtitleParts(entry, personId, rules, cfg, personName);
    return { text: parts.line, overridden: parts.overridden };
  }
  if (entry.note) return { text: `${entry.detail} · ${entry.note}`, overridden: false };
  return { text: entry.detail, overridden: false };
}


function todayLa(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

function fmtDay(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles',
  });
}

function fmtMonth(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', {
    month: 'long', year: 'numeric', timeZone: 'America/Los_Angeles',
  });
}

/** Bounds for history scopes. All time is unfiltered for staff and Steve (remainder only — no expenses). */
export function scopeBounds(
  scope: PayoutScope,
  anchorDay: string,
): { fromDay: string | null; toDayInclusive: string | null; label: string } {
  if (scope === 'day') {
    return { fromDay: anchorDay, toDayInclusive: anchorDay, label: fmtDay(anchorDay) };
  }
  if (scope === 'week') {
    const fromDay = steveTrackingWeekStart(anchorDay);
    const toDay = steveTrackingWeekEnd(fromDay);
    const endLabel = fmtDay(toDay).replace(/^[A-Za-z]+ /, '');
    const current = steveTrackingWeekStart(todayLa()) === fromDay;
    return {
      fromDay,
      toDayInclusive: toDay,
      label: current ? `This week ${fmtDay(fromDay)}–${endLabel}` : `Week ${fmtDay(fromDay)}–${endLabel}`,
    };
  }
  if (scope === 'month') {
    const fromDay = payoutMonthStart(anchorDay);
    const toDay = payoutMonthEnd(anchorDay);
    const current = payoutMonthStart(todayLa()) === fromDay;
    return {
      fromDay,
      toDayInclusive: toDay,
      label: current ? `This month · ${fmtMonth(fromDay)}` : fmtMonth(fromDay),
    };
  }
  if (scope === 'all') {
    return { fromDay: null, toDayInclusive: null, label: 'All time' };
  }
  return { fromDay: null, toDayInclusive: null, label: 'Owed' };
}

function sumSaleAmounts(entries: Entry[]): { earned: number; pending: number; sales: number } {
  let earned = 0;
  let pending = 0;
  let sales = 0;
  for (const entry of entries) {
    if (entry.kind !== 'sale' && entry.kind !== 'online') continue;
    sales += 1;
    if (entry.amount == null) {
      pending += 1;
      continue;
    }
    earned += entry.amount;
  }
  return { earned, pending, sales };
}

const STEVE_CARD_ID = 'steve-brooke-era';

export function NativePayouts({
  money, loading, owedLabel, paidLine, cards, steve, rules, cfg, personName, frozen, busy, recordPayment, onCommissionChanged, client, onReload,
}: {
  money: (n: number) => string;
  loading?: boolean;
  owedLabel: string;
  paidLine: string;
  cards: Card[];
  steve?: SteveCard | null;
  rules: Rule[];
  cfg: OnlineCfg;
  personName: (id: string) => string;
  frozen?: Map<string, number | null> | null;
  busy: boolean;
  recordPayment: (id: string, amount: number, paidAt: string, note: string, applyToCommission?: boolean) => Promise<string | null>;
  onCommissionChanged: (ticketKey: string, next: { paulPct: number; jacobPct: number } | null) => void;
  client: SupabaseClient;
  onReload: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'needs' | 'sales' | 'payments'>('all');
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [costError, setCostError] = useState('');
  const [showEarlier, setShowEarlier] = useState(!!0); // pragma: allowlist secret
  const [scope, setScope] = useState<PayoutScope>('owed');
  const [anchorDay, setAnchorDay] = useState(todayLa);
  const [calendarOpen, setCalendarOpen] = useState(!!0); // pragma: allowlist secret
  const [calendarMode, setCalendarMode] = useState<'day' | 'week' | 'month'>('month');
  const [calendarDraft, setCalendarDraft] = useState(todayLa);
  const open = cards.find(card => card.person.user_id === openId);
  const steveOpen = openId === STEVE_CARD_ID && steve ? steve : null;
  const bounds = scopeBounds(scope, anchorDay);

  useEffect(() => {
    const openCal = () => {
      setCalendarDraft(anchorDay);
      setCalendarMode(scope === 'day' || scope === 'week' || scope === 'month' ? scope : 'month');
      setCalendarOpen(!!1); // pragma: allowlist secret
    };
    window.addEventListener('floor:payouts-calendar', openCal);
    return () => window.removeEventListener('floor:payouts-calendar', openCal);
  }, [anchorDay, scope]);

  function pickScope(next: PayoutScope) {
    setOpenId(null);
    setOpenRow(null);
    setShowEarlier(!!0); // pragma: allowlist secret
    setCalendarOpen(!!0); // pragma: allowlist secret
    if (next === 'week' || next === 'month' || next === 'day') setAnchorDay(todayLa());
    setScope(next);
  }

  function applyCalendar() {
    const day = calendarDraft || todayLa();
    setAnchorDay(day);
    setScope(calendarMode);
    setCalendarOpen(!!0); // pragma: allowlist secret
    setOpenId(null);
    setOpenRow(null);
  }

  const calendarPanel = calendarOpen ? (
    <div className="native-report-dates" style={{ flexDirection: 'column', gap: 10, marginBottom: 8 }}>
      <div className="app-segment" role="tablist" aria-label="Calendar range">
        {([['day', 'Day'], ['week', 'Week'], ['month', 'Month']] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={calendarMode === id}
            className={calendarMode === id ? 'active' : ''}
            onClick={() => setCalendarMode(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <label>
        {calendarMode === 'month' ? 'Month' : calendarMode === 'week' ? 'Any day in the week' : 'Day'}
        <input
          type={calendarMode === 'month' ? 'month' : 'date'}
          value={calendarMode === 'month' ? calendarDraft.slice(0, 7) : calendarDraft}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            setCalendarDraft(calendarMode === 'month' ? `${v}-01` : v);
          }}
        />
      </label>
      <button type="button" className="rpt-more" onClick={applyCalendar}>Show this {calendarMode}</button>
    </div>
  ) : null;

  const scopeTabs = (
    <div className="app-segment" role="tablist" aria-label="Payout period">
      {([['owed', 'Owed'], ['week', 'Week'], ['month', 'Month'], ['all', 'All']] as const).map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={scope === id}
          className={scope === id ? 'active' : ''}
          onClick={() => pickScope(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );

  async function addCost(sku: string) {
    const raw = window.prompt(`Cost for SKU ${sku} (dollars)`);
    if (raw == null || !raw.trim()) return;
    const cents = Math.round(Number(raw) * 100);
    if (!Number.isFinite(cents) || cents < 0) { setCostError('Enter a cost like 9.00.'); return; }
    const { error } = await client.rpc('portal_set_unit_cost', { p_sku: sku, p_cost_cents: cents });
    if (error) { setCostError(error.message); return; }
    setCostError('');
    onReload();
  }

  if (steveOpen) {
    const owedFrom = steveOpen.mainFromDay || steveTrackingWeekStart(todayLa());
    const owedTo = steveOpen.mainToDay || steveTrackingWeekEnd(steveTrackingWeekStart(todayLa()));
    const steveEntries = scope === 'owed'
      ? filterPayoutEntriesByDay(steveOpen.entries, owedFrom, owedTo)
      : filterPayoutEntriesByDay(steveOpen.entries, bounds.fromDay, bounds.toDayInclusive);
    const sales = steveEntries.filter(entry => entry.kind === 'sale' || entry.kind === 'online');
    const ordered = [...sales].sort((a, b) => b.at.localeCompare(a.at));
    const visible = showEarlier ? ordered : ordered.slice(0, 40);
    const groups = new Map<string, Entry[]>();
    for (const entry of visible) {
      const day = payoutDay(entry.at) || entry.at.slice(0, 10);
      groups.set(day, [...(groups.get(day) || []), entry]);
    }
    const sheetBits = sumSaleAmounts(sales);
    const sheetLabel = scope === 'owed'
      ? (steveOpen.windowLabel || scopeBounds('week', todayLa()).label)
      : bounds.label;
    return (
      <div className="rpt-sheet" role="dialog" aria-label="Steve commission breakdown">
        <div className="app-nav">
          <button type="button" onClick={() => { setOpenId(null); setOpenRow(null); setShowEarlier(!!0); /* pragma: allowlist secret */ }}>‹ Payouts</button>
          <div className="app-nav-title">Steve</div>
          <button type="button" style={{ visibility: 'hidden' }}>·</button>
        </div>
        <p className="rpt-note" style={{ marginTop: 0 }}>Earned · {steveOpen.rateLabel}</p>
        <div className="native-report-hero">
          <strong>{money(sheetBits.earned)}</strong>
          <span>
            {sheetLabel}
            {sheetBits.pending ? ` · ${sheetBits.pending} need cost` : ''}
            {` · ${sales.length} sale${sales.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <p className="rpt-note">Owner remainder after Paul / Jacob / Brooke. Tracking only — not a payable balance.</p>
        {[...groups.entries()].map(([day, rows]) => (
          <div key={day}>
            <div className="rpt-day">{new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' })}</div>
            {rows.map((entry, index) => {
              const id = `steve-${day}-${index}-${entry.ticketKey || entry.detail}`;
              const when = new Date(entry.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
              return (
                <div key={id} className="rpt-row" style={{ cursor: 'default' }}>
                  <span>
                    {rowTitle(entry, when)}
                    <small>{entry.detail}{entry.note ? ` · ${entry.note}` : ''}</small>
                  </span>
                  {entry.amount === null
                    ? <b className="rpt-need">Needs cost</b>
                    : <b className="deduct">{money(entry.amount)}</b>}
                </div>
              );
            })}
          </div>
        ))}
        {!showEarlier && ordered.length > visible.length && (
          <button type="button" className="rpt-more" onClick={() => setShowEarlier(!!1 /* pragma: allowlist secret */)}>Show earlier</button>
        )}
      </div>
    );
  }

  if (open) {
    const openEntries = scope === 'owed'
      ? open.entries
      : filterPayoutEntriesByDay(open.entries, bounds.fromDay, bounds.toDayInclusive);
    const sales = openEntries.filter(entry => entry.kind === 'sale' || entry.kind === 'online');
    const holds = pendingHolds(openEntries);
    const needs = holds.length;
    const needsTab = pendingPayoutFilterLabel(holds);
    const shown = openEntries.filter(entry => {
      if (filter === 'needs') return (entry.kind === 'sale' || entry.kind === 'online') && entry.amount === null;
      if (filter === 'sales') return entry.kind === 'sale' || entry.kind === 'online';
      if (filter === 'payments') return entry.kind === 'payment';
      return true;
    });
    const ordered = [...shown].sort((a, b) => b.at.localeCompare(a.at));
    const visible = showEarlier ? ordered : ordered.slice(0, 40);
    const groups = new Map<string, Entry[]>();
    for (const entry of visible) {
      const day = payoutDay(entry.at) || entry.at.slice(0, 10);
      groups.set(day, [...(groups.get(day) || []), entry]);
    }
    const rate = personRate(open.person.user_id, open.person.display_name, rules, cfg).replace(' flat per sale', ' flat');
    const openSalesBits = sumSaleAmounts(sales);
    return (
      <div className="rpt-sheet" role="dialog" aria-label={`${open.person.display_name} payout breakdown`}>
        <div className="app-nav">
          <button type="button" onClick={() => { setOpenId(null); setOpenRow(null); setShowEarlier(false); }}>‹ Payouts</button>
          <div className="app-nav-title">{open.person.display_name}</div>
          <button type="button" style={{ visibility: 'hidden' }}>·</button>
        </div>
        <p className="rpt-note" style={{ marginTop: 0 }}>{scope === 'owed' ? 'Owed' : 'Earned'} · {rate}</p>
        <div className="native-report-hero">
          <strong>{scope === 'owed' ? money(open.balance) : money(openSalesBits.earned)}</strong>
          <span>{scope === 'owed' ? owedBits(open.commissionOwed, open.reimburseOwed, sales.length, money) : `${bounds.label} · ${sales.length} sale${sales.length === 1 ? '' : 's'}`}</span>
        </div>
        {scope === 'owed' && (
          <PayForm person={open.person} balance={open.balance} busy={busy} recordPayment={recordPayment} money={money} showNote />
        )}
        <div className="rpt-filters" role="tablist" aria-label="Breakdown filters">
          {([['all', `All ${sales.length}`], ['needs', needsTab], ['sales', 'Sales'], ['payments', 'Payments']] as const).map(([id, label]) => (
            <button
              type="button"
              key={id}
              role="tab"
              aria-selected={filter === id}
              className={`${filter === id ? 'on' : ''}${id === 'needs' && needs > 0 ? ' rpt-need' : ''}`}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {costError && <p className="rpt-note" role="alert">{costError}</p>}
        {[...groups.entries()].map(([day, rows]) => (
          <div key={day}>
            <div className="rpt-day">{new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' })}</div>
            {rows.map((entry, index) => {
              const id = `${day}-${index}-${entry.ticketKey || entry.detail}`;
              const expanded = openRow === id;
              const when = new Date(entry.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
              const split = entry.ticket ? effectiveCommissionSplit(entry.ticket, rules, cfg) : null;
              const frozenCuts = entry.ticketKey ? frozenCutsForTicket(frozen, entry.ticketKey, cfg) : null;
              const sku = entry.ticket?.lines?.find(line => line.sku)?.sku || entry.detail.split(',')[0]?.trim();
              const sub = rowSubtitle(entry, open.person.user_id, rules, cfg, personName);
              const ownerShare = entry.ticket ? remainingProfit(entry.ticket, rules, cfg) : null;
              const isSale = entry.kind === 'sale' || entry.kind === 'online';
              return (
                <div key={id}>
                  <button type="button" className="rpt-row" onClick={() => setOpenRow(expanded ? null : id)}>
                    <span>
                      {rowTitle(entry, when)}
                      <small>
                        {sub.text}
                        {sub.overridden ? <> · <span className="rpt-override">Override</span></> : null}
                      </small>
                    </span>
                    {entry.amount === null
                      ? <b className="rpt-need">{payoutHoldLabel(entryHold(entry))}</b>
                      : <b className="deduct">{entry.amount < 0 ? '−' : ''}{money(Math.abs(entry.amount))}</b>}
                  </button>
                  {expanded && isSale && entry.ticket && entry.ticketKey && (
                    <div className="rpt-open">
                      <p>
                        Paul {split?.paulPct ?? 0}% · Jacob {split?.jacobPct ?? 0}%{entry.ticket && isOnline(entry.ticket, cfg) ? ` · Brooke ${entry.ticket.frozenOnline ? Number(entry.ticket.frozenOnline.brookePct) || 0 : Number(cfg.brookePct) || 0}%` : ''}
                        {ownerShare == null ? '' : ` · owner share ${money(ownerShare)}`}
                      </p>
                      <div className="rpt-links">
                        {entryHold(entry) === 'cost' && (
                          <button type="button" disabled={!sku} onClick={() => sku && void addCost(sku)}>Add cost</button>
                        )}
                        <CommissionOverrideControls
                          appearance="links"
                          client={client}
                          ticketKey={entry.ticketKey}
                          ticket={entry.ticket}
                          rules={rules}
                          cfg={cfg}
                          override={entry.ticket.commissionOverride || null}
                          frozenCuts={frozenCuts}
                          personName={personName}
                          stamp={iso => iso}
                          money={money}
                          busy={busy}
                          onChanged={next => onCommissionChanged(entry.ticketKey!, next)}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {!showEarlier && ordered.length > visible.length && (
          <button type="button" className="rpt-more" onClick={() => setShowEarlier(true)}>Show earlier</button>
        )}
      </div>
    );
  }

  const historyCards = cards.map((card) => {
    const entries = filterPayoutEntriesByDay(card.entries, bounds.fromDay, bounds.toDayInclusive);
    const salesEntries = entries.filter((e) => e.kind === 'sale' || e.kind === 'online');
    const payments = entries.filter((e) => e.kind === 'payment');
    const bits = sumSaleAmounts(salesEntries);
    const paid = payments.reduce((n, e) => n + Math.abs(e.amount || 0), 0);
    return { card, salesEntries, payments, bits, paid, entries };
  });
  const historySteveEntries = steve
    ? filterPayoutEntriesByDay(steve.entries, bounds.fromDay, bounds.toDayInclusive)
    : [];
  const historySteve = sumSaleAmounts(historySteveEntries);
  const historyStaffEarned = historyCards.reduce((n, row) => n + row.bits.earned, 0);
  // Headline = everyone (Paul/Jacob/Brooke + Steve). Staff-only looked like “overall profit”
  // cut in half because Steve’s remainder sat only in the subtitle.
  const historyOverallEarned = historyStaffEarned + historySteve.earned;
  const historyPending = historyCards.reduce((n, row) => n + row.bits.pending, 0) + historySteve.pending;

  if (scope !== 'owed') {
    return (
      <div className="native-report-body">
        {scopeTabs}
        {calendarPanel}
        <div className="native-report-hero">
          <small>{bounds.label} · overall earned</small>
          <strong>{loading ? <span className="native-skeleton" /> : money(historyOverallEarned)}</strong>
          <span>{loading ? 'Loading…' : `${historyPending ? `${historyPending} need cost · ` : ''}Staff ${money(historyStaffEarned)} · Steve ${money(historySteve.earned)}`}</span>
        </div>
        {loading && <p className="rpt-note">Loading balances…</p>}
        {!loading && historyCards.map(({ card, salesEntries, payments, bits, paid }) => (
          <section className="rpt-person" key={card.person.user_id}>
            <div className="rpt-person-top">
              <span>
                <strong>{card.person.display_name}</strong>
                <small>{personRate(card.person.user_id, card.person.display_name, rules, cfg)}</small>
              </span>
              <span>
                <b>{money(bits.earned)}</b>
                <small className="rpt-owed">EARNED</small>
              </span>
            </div>
            <p className="rpt-note">
              {bits.sales} sale{bits.sales === 1 ? '' : 's'}
              {paid ? ` · paid ${money(paid)}` : ''}
              {bits.pending ? ` · ${bits.pending} need cost` : ''}
            </p>
            <button
              type="button"
              className="rpt-break-link"
              onClick={() => { setOpenId(card.person.user_id); setFilter('all'); setOpenRow(null); setShowEarlier(!!0); /* pragma: allowlist secret */ }}
            >
              <span>Breakdown · {salesEntries.length + payments.length}</span>
              <span className="native-chevron">›</span>
            </button>
          </section>
        ))}
        {!loading && steve && (
          <section className="rpt-person" key={`${STEVE_CARD_ID}-hist`}>
            <div className="rpt-person-top">
              <span>
                <strong>Steve</strong>
                <small>{steve.rateLabel}</small>
              </span>
              <span>
                <b>{money(historySteve.earned)}</b>
                <small className="rpt-owed">EARNED</small>
              </span>
            </div>
            <p className="rpt-note">{bounds.label}{historySteve.pending ? ` · ${historySteve.pending} need cost` : ''}</p>
            <button
              type="button"
              className="rpt-break-link"
              onClick={() => { setOpenId(STEVE_CARD_ID); setFilter('all'); setOpenRow(null); setShowEarlier(!!0); /* pragma: allowlist secret */ }}
            >
              <span>Breakdown · {historySteveEntries.length} sale{historySteveEntries.length === 1 ? '' : 's'}</span>
              <span className="native-chevron">›</span>
            </button>
          </section>
        )}
      </div>
    );
  }

  return (
    <div className="native-report-body">
      {scopeTabs}
      {calendarPanel}
      <div className="native-report-hero">
        <small>Owed right now</small>
        <strong>{loading ? <span className="native-skeleton" /> : owedLabel}</strong>
        <span>{loading ? 'Loading payouts…' : paidLine}</span>
      </div>
      {client && (
        <PayoutRequestQueue
          client={client}
          money={money}
          personName={personName}
          onChanged={onReload}
        />
      )}
      <p className="rpt-note">{PAUL_NOV_COMMISSION_TO_STEVE_NOTE}</p>
      {loading && <p className="rpt-note">Loading balances…</p>}
      {!loading && cards.map(card => {
        const sales = card.entries.filter(entry => entry.kind === 'sale' || entry.kind === 'online');
        const holdBits = pendingHolds(card.entries);
        const pendingLink = pendingPayoutLinkLabel(holdBits);
        const rate = personRate(card.person.user_id, card.person.display_name, rules, cfg);
        const splitBits: string[] = [];
        if (card.commissionOwed) splitBits.push(`Commission ${money(card.commissionOwed)}`);
        if (card.reimburseOwed) splitBits.push(`Reimbursements ${money(card.reimburseOwed)}`);
        return (
          <section className="rpt-person" key={card.person.user_id}>
            <div className="rpt-person-top">
              <span>
                <strong>{card.person.display_name}</strong>
                <small>{rate}</small>
              </span>
              <span>
                <b>{money(card.balance)}</b>
                <small className="rpt-owed">OWED</small>
              </span>
            </div>
            {splitBits.length > 0 && card.reimburseOwed > 0 && (
              <p className="rpt-note">{splitBits.join(' · ')}</p>
            )}
            {viewerCanSeeSafeCash(card.person.display_name, null) ? (
              <p className="rpt-note">Pay {card.person.display_name.split(' ')[0]} from the request at the top, after they confirm they got paid.</p>
            ) : (
              <>
                {/\bpaul\b/i.test(card.person.display_name) && (
                  <p className="rpt-note">Your commission. This records that you were paid — it is not Brooke or Jacob confirming.</p>
                )}
                <PayForm person={card.person} balance={card.balance} busy={busy} recordPayment={recordPayment} money={money} />
              </>
            )}
            <button type="button" className="rpt-break-link" onClick={() => { setOpenId(card.person.user_id); setFilter('all'); setOpenRow(null); setShowEarlier(!!0); /* pragma: allowlist secret */ }}>
              <span>Breakdown · {sales.length} sale{sales.length === 1 ? '' : 's'}</span>
              <span>
                {pendingLink && <b className="rpt-need">{pendingLink}</b>}
                <span className="native-chevron">›</span>
              </span>
            </button>
          </section>
        );
      })}
      {!loading && steve && (
        <section className="rpt-person" key={STEVE_CARD_ID}>
          <div className="rpt-person-top">
            <span>
              <strong>Steve</strong>
              <small>{steve.rateLabel}</small>
            </span>
            <span>
              <b>{money(steve.earnedCents)}</b>
              <small className="rpt-owed">EARNED</small>
            </span>
          </div>
          <p className="rpt-note">
            {steve.windowLabel || 'This week'}
            {steve.pending ? ` · ${steve.pending} need cost` : ''}
          </p>
          <button
            type="button"
            className="rpt-break-link"
            onClick={() => { setOpenId(STEVE_CARD_ID); setFilter('all'); setOpenRow(null); setShowEarlier(!!0); /* pragma: allowlist secret */ }}
          >
            <span>Breakdown</span>
            <span className="native-chevron">›</span>
          </button>
        </section>
      )}
      {!loading && (
        <button type="button" className="rpt-owner-link" onClick={() => window.dispatchEvent(new Event('floor:reports-action'))}>
          Owner payout
        </button>
      )}
    </div>
  );
}
