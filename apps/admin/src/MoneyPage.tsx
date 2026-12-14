import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { floorFunctionUrl } from './floorApi';

// Money tab (admin only; every RPC is admin-checked on the server). Data model: supabase/migrations/20261107100000_money_tab.sql.
type Account = 'safe' | 'square' | 'ebay' | 'ebay_pgg124_5' | 'depop' | 'mercari' | 'amazon' | 'tiktok';
type Dir = 'in' | 'out';
type Sync = { status: 'ok' | 'reconnect' | 'not_connected' | 'error'; message: string; synced_at: string; detail: Record<string, number> } | null;
type Overview = { account: Account; sales_cents: number; in_cents: number; out_cents: number; floor_cents: number; balance_cents: number; synced: boolean; sync: Sync };
type Row = {
  kind: 'entry' | 'marker' | 'sales'; id: string; direction: Dir | 'none'; amount_cents: number; reason: string; note: string;
  person_id: string | null; by_user: string | null; at: string; auto: boolean; transfer_id: string | null; label: string | null; week: string | null; n: number | null;
};
type SaleLine = { receipt_no: string | null; at: string; cents: number; sku: string | null };
type Audit = { id: number; action: string; at: string; actor_id: string | null; old_row: { amount_cents?: number; note?: string } | null };
type Person = { id: string; label: string };
type Props = { client: SupabaseClient; storeId: string; accessToken: string; money: (cents: number) => string; stamp: (value: string) => string; cashOnly?: boolean };

const NAMES: Record<string, string> = { safe: 'Safe cash', square: 'Square', ebay: 'eBay', ebay_pgg124_5: 'eBay · pgg124-5', depop: 'Depop', mercari: 'Mercari', amazon: 'Amazon', tiktok: 'TikTok', other: 'Other' }; // pragma: allowlist secret
const MANUAL_SOURCES = ['depop', 'tiktok', 'amazon', 'other'] as const;
const REASON: Record<string, string> = {
  starting_cash: 'Starting cash', change_for_drawer: 'Change for drawer', moved_from_square: 'Moved from Square', moved_from_safe: 'Moved from Safe',
  owner_put_in: 'Owner put in', count_correction: 'Count correction', owner_draw: 'Owner draw', person_payout: 'Payout', bank_deposit: 'Bank deposit',
  supplies: 'Bought supplies', gave_change: 'Gave change', move_to_square: 'Move to Square', move_to_safe: 'Move to Safe', other: 'Other', counted: 'Counted',
};
/** Reason chips per account and direction. Payout chips are added from the Paul / Jacob people settings. */
function chips(account: Account, dir: Dir): string[] {
  if (dir === 'in') {
    if (account === 'safe') return ['starting_cash', 'change_for_drawer', 'moved_from_square', 'owner_put_in', 'count_correction'];
    if (account === 'square') return ['moved_from_safe', 'owner_put_in', 'count_correction'];
    return account === 'depop' || account === 'mercari' ? ['starting_cash', 'owner_put_in', 'count_correction'] : ['owner_put_in', 'count_correction'];
  }
  if (account === 'safe') return ['PAYOUTS', 'supplies', 'gave_change', 'bank_deposit', 'other'];
  const base = ['owner_draw', 'PAYOUTS', 'bank_deposit', 'supplies', 'other'];
  const move = account === 'square' ? ['move_to_safe'] : [];
  return [...base, ...move, 'count_correction'];
}
const localInput = (d = new Date()) => { const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const weekLabel = (week: string) => {
  const start = new Date(`${week}T12:00:00`); const now = new Date(); const monday = new Date(now); monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  return start.toDateString() === new Date(monday.setHours(12, 0, 0, 0)).toDateString() ? 'this week' : `week of ${shortDate(week + 'T12:00:00')}`;
};

async function startConnect(accessToken: string, account: 'ebay' | 'square') {
  const response = account === 'ebay'
    ? await fetch(floorFunctionUrl('ebay-connection'), { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'connect_selling' }) })
    : await fetch(`${floorFunctionUrl('oauth-start')}?provider=square`, { headers: { Authorization: `Bearer ${accessToken}` } });
  const body = await response.json();
  if (!response.ok || body.ok === false || !body.url) throw new Error(body.message || body.error || 'Could not open the login page.');
  window.location.assign(body.url);
}

export function MoneyPage({ client, storeId, accessToken, money, stamp, cashOnly = false }: Props) {
  const [cashCents, setCashCents] = useState<number | null>(null);
  const [stevePays, setStevePays] = useState<{ amount_cents: number; paid_at: string; note: string }[]>([]);
  const [steveAmount, setSteveAmount] = useState('');
  const [steveNote, setSteveNote] = useState('');
  const [steveBusy, setSteveBusy] = useState(false);
  const [overview, setOverview] = useState<Overview[]>([]);
  const [recent, setRecent] = useState<Record<string, Row[]>>({});
  const [people, setPeople] = useState<Person[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [me, setMe] = useState<{ id: string; name: string }>({ id: '', name: 'Me' });
  const [sheet, setSheet] = useState<{ account: Account; dir: Dir; row?: Row } | null>(null);
  const [all, setAll] = useState<{ account: Account; rows: Row[]; total: number } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [connecting, setConnecting] = useState('');
  const [syncing, setSyncing] = useState(false);
  type OpenAcc = Account | 'withdrawals' | null;
  const OPEN_KEY = 'floor_safe_open';
  const [openAcc, setOpenAcc] = useState<OpenAcc>(() => {
    try {
      const v = sessionStorage.getItem(OPEN_KEY);
      if (v === 'withdrawals') return 'withdrawals';
      if (v && v in NAMES) return v as Account;
    } catch { /* ignore */ }
    return null;
  });
  const toggleAcc = (id: OpenAcc) => {
    setOpenAcc((cur) => {
      const next = cur === id ? null : id;
      try {
        if (next) sessionStorage.setItem(OPEN_KEY, next);
        else sessionStorage.removeItem(OPEN_KEY);
      } catch { /* ignore */ }
      return next;
    });
  };

  const load = useCallback(async () => {
    if (cashOnly) {
      const [cash, pays] = await Promise.all([
        client.rpc('portal_safe_cash_cents'),
        client.rpc('portal_safe_steve_payments'),
      ]);
      if (cash.error) throw cash.error;
      if (pays.error) throw pays.error;
      setCashCents(Number(cash.data ?? 0));
      setStevePays((pays.data || []) as { amount_cents: number; paid_at: string; note: string }[]);
      setLoaded(true);
      return;
    }
    const over = await client.rpc('portal_money_overview');
    if (over.error) throw over.error;
    const accounts = ((over.data || []) as Overview[]).filter((a) => a.account !== 'ebay_pgg124_5');
    const [people_, staff, user, ...activity] = await Promise.all([
      client.from('store_payout_people').select('slot,employee_id').eq('store_id', storeId),
      client.from('staff').select('user_id,display_name').eq('store_id', storeId),
      client.auth.getUser(),
      ...accounts.map((a) => client.rpc('portal_money_activity', { p_account: a.account, p_limit: 4, p_offset: 0 })),
    ]);
    const nameMap = Object.fromEntries(((staff.data || []) as { user_id: string; display_name: string }[]).map((s) => [s.user_id, s.display_name]));
    setNames(nameMap);
    setPeople(((people_.data || []) as { slot: string; employee_id: string | null }[]).filter((p) => p.employee_id)
      .map((p) => ({ id: p.employee_id as string, label: p.slot === 'paul' ? 'Paul' : p.slot === 'jacob' ? 'Jacob' : nameMap[p.employee_id as string] || p.slot })).sort((a, b) => a.label.localeCompare(b.label)));
    const uid = user.data.user?.id || '';
    setMe({ id: uid, name: nameMap[uid] || 'Me' });
    const next: Record<string, Row[]> = {};
    accounts.forEach((a, i) => { const r = activity[i] as { data: { rows: Row[] } | null; error: { message: string } | null }; if (r.error) throw r.error; next[a.account] = r.data?.rows || []; });
    setOverview(accounts); setRecent(next); setLoaded(true);
  }, [cashOnly, client, storeId]);

  useEffect(() => { void load().catch((e) => setError(String(e.message || e))); }, [load]);

  const total = overview.reduce((sum, a) => sum + a.balance_cents, 0);
  const payeeName = (id: string | null) => people.find((p) => p.id === id)?.label || 'a person';
  const rowTitle = (r: Row) => r.reason === 'person_payout' ? `Payout to ${payeeName(r.person_id)}` : r.auto ? 'Bank payout' : REASON[r.reason] || r.reason;

  async function openAll(account: Account) {
    const { data, error: e } = await client.rpc('portal_money_activity', { p_account: account, p_limit: 50, p_offset: 0 });
    if (e) { setError(e.message); return; }
    setAll({ account, rows: (data as { rows: Row[] }).rows, total: (data as { total: number }).total });
  }
  async function moreAll() {
    if (!all) return;
    const { data, error: e } = await client.rpc('portal_money_activity', { p_account: all.account, p_limit: 50, p_offset: all.rows.length });
    if (e) { setError(e.message); return; }
    setAll({ ...all, rows: [...all.rows, ...(data as { rows: Row[] }).rows] });
  }
  async function reconnect(account: 'ebay' | 'square') {
    setConnecting(account); setError('');
    try { await startConnect(accessToken, account); } catch (e) { setError(String((e as Error).message || e)); setConnecting(''); }
  }
  async function reconnectPersonalEbay() {
    setConnecting('ebay_pgg124_5'); setError('');
    try {
      const response = await fetch(floorFunctionUrl('ebay-connection'), { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'connect_orders_only' }) });
      const body = await response.json();
      if (!response.ok || body.ok === false || !body.url) throw new Error(body.message || body.error || 'Could not open the eBay authorization page.');
      window.location.assign(body.url);
    } catch (e) { setError(String((e as Error).message || e)); setConnecting(''); }
  }
  const done = async (message: string) => { setSheet(null); setNotice(message); await load(); if (all) await openAll(all.account); };
  const lastSynced = overview.map((a) => a.sync?.synced_at).filter((v): v is string => Boolean(v)).sort().at(-1) || '';
    async function syncNow() {
    setSyncing(!!1); setError('');
    try {
      const response = await fetch(floorFunctionUrl('money-sync-now'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: '{}',
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.error || body.message || `Sync failed (HTTP ${response.status}).`);
      }
      setNotice('Synced eBay and Square balances.');
      await load();
    } catch (e) { setError(String((e as Error).message || e)); }
    finally { setSyncing(!!0); }
  }

  const rowsView = (account: Account, rows: Row[]) => rows.map((r) => <ActivityLine key={r.id} row={r} account={account} title={rowTitle(r)} money={money} stamp={stamp}
    who={r.by_user ? names[r.by_user] || '' : ''} client={client} onOpen={() => setSheet({ account, dir: r.direction === 'in' ? 'in' : 'out', row: r })} setError={setError} />);

  const accSubline = (a: Overview): { line: ReactNode; danger?: boolean } => {
    const personalEbay = a.account === 'ebay_pgg124_5';
    if (a.synced && a.sync?.synced_at) return { line: <>Synced · {stamp(a.sync.synced_at)}</> };
    if (a.sync?.status === 'reconnect' || a.sync?.status === 'error') {
      return {
        line: <>{a.sync.message || 'Sync problem'} · <button type="button" className="money-link" disabled={connecting === a.account}
          onClick={(e) => { e.stopPropagation(); void (personalEbay ? reconnectPersonalEbay() : reconnect(a.account as 'ebay' | 'square')); }}>Reconnect</button></>,
        danger: true,
      };
    }
    if (a.account === 'safe') return { line: 'Manual count' };
    // Depop/TikTok/Amazon have no live balance API in Floor — ledger from sales − withdrawals.
    if (a.account === 'depop' || a.account === 'tiktok' || a.account === 'amazon' || a.account === 'mercari') {
      return { line: 'Manual ledger · not live from the app' };
    }
    if (a.sync?.status === 'not_connected' || !a.sync) {
      return { line: <>Not synced · <button type="button" className="money-link" disabled={connecting === a.account}
        onClick={(e) => { e.stopPropagation(); void (a.account === 'ebay' || a.account === 'square' ? reconnect(a.account) : undefined); }}>Connect</button></> };
    }
    return { line: 'Manual' };
  };

  async function paySteve(event: FormEvent) {
    event.preventDefault();
    const raw = steveAmount.trim();
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
    const cents = match ? Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0')) : 0;
    if (!match || cents <= 0) {
      setError('Enter an amount with no more than two decimals.');
      return;
    }
    setSteveBusy(true); setError(''); setNotice('');
    try {
      const { error: saveError } = await client.rpc('portal_safe_pay_steve', {
        p_amount_cents: cents,
        p_note: steveNote.trim(),
        p_at: new Date().toISOString(),
      });
      if (saveError) throw saveError;
      setSteveAmount('');
      setSteveNote('');
      setNotice('Recorded. Cash paid to Steve.');
      await load();
    } catch (err) {
      setError(String((err as Error).message || err));
    } finally {
      setSteveBusy(false);
    }
  }

  if (cashOnly) {
    return <div className="money-page safe-v2">
      <header className="money-head"><h1>Safe</h1><div className="money-total-label">Cash</div>
        <div className="money-total">{loaded && cashCents != null ? money(cashCents) : '—'}</div>
      </header>
      {error && <div className="alert" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
      {notice && <div className="notice" role="status">{notice}</div>}
      {!loaded && !error && <p role="status">Loading…</p>}
      {loaded && (
        <form className="safe-pay-steve" onSubmit={(e) => void paySteve(e)}>
          <h2>Paid Steve</h2>
          <label className="money-amount-label">Amount
            <div className="money-amount"><span>$</span>
              <input inputMode="decimal" type="number" min="0.01" step="0.01" placeholder="0.00" value={steveAmount} disabled={steveBusy} onChange={(e) => setSteveAmount(e.target.value)} />
            </div>
          </label>
          <label>Note (optional)<input value={steveNote} maxLength={500} disabled={steveBusy} placeholder="What was it for?" onChange={(e) => setSteveNote(e.target.value)} /></label>
          <button className="money-go" disabled={steveBusy}>{steveBusy ? 'Saving…' : 'Record cash to Steve'}</button>
        </form>
      )}
      {loaded && stevePays.length > 0 && (
        <div className="money-activity">
          {stevePays.map((pay, i) => (
            <div className="money-line" key={`${pay.paid_at}-${i}`}>
              <div><span className="money-line-title">Paid Steve</span><small>{stamp(pay.paid_at)}{pay.note ? ` · ${pay.note}` : ''}</small></div>
              <b className="money-out">−{money(pay.amount_cents)}</b>
            </div>
          ))}
        </div>
      )}
    </div>;
  }

  return <div className="money-page safe-v2">
    <header className="money-head"><h1>Safe</h1><div className="money-total-label">All accounts</div>
      <div className="money-total">{loaded ? money(total) : '—'}</div>
      <div className="money-buttons">
        <button type="button" className="secondary" disabled={syncing || !loaded} onClick={() => void syncNow()}>{syncing ? 'Syncing…' : 'Sync now'}</button>
        {lastSynced ? <span className="hint">Last synced {stamp(lastSynced)}</span> : null}
      </div>
    </header>
    {error && <div className="alert" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
    {notice && <div className="notice" role="status">{notice}</div>}
    {!loaded && !error && <p role="status">Loading…</p>}
    {loaded && <div className="money-accord" role="list">
      {overview.filter((a) => a.account !== 'mercari').map((a) => {
        const open = openAcc === a.account;
        const detail = a.sync?.detail || {};
        const sub = accSubline(a);
        const personalEbay = a.account === 'ebay_pgg124_5';
        return <div className="money-acc-group" key={a.account} role="listitem">
          <button type="button" className="money-acc-row" aria-expanded={open} onClick={() => toggleAcc(a.account)}>
            <span className="money-acc-name">{NAMES[a.account]}</span>
            <span className="money-acc-balance">{money(a.balance_cents)}</span>
            <span className="money-acc-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
            <span className={`money-acc-sub${sub.danger ? ' danger' : ''}`}>{sub.line}</span>
          </button>
          {open && !personalEbay && <div className="money-acc-body">
            {(a.account === 'ebay' || a.account === 'square') && detail.available_cents != null && (
              <div className="money-breakdown">
                <div><span>Available</span><strong>{money(detail.available_cents)}</strong></div>
                <div><span>Processing</span><strong>{money(detail.processing_cents || 0)}</strong></div>
                <div><span>On hold</span><strong>{money(detail.on_hold_cents || 0)}</strong></div>
              </div>
            )}
            <div className="money-page-actions">
              <button type="button" className="secondary" onClick={() => setSheet({ account: a.account, dir: 'in' })}>+ Add money</button>
              <button type="button" className="secondary" onClick={() => setSheet({ account: a.account, dir: 'out' })}>− Take out</button>
            </div>
            <div className="money-activity">{(recent[a.account] || []).length ? rowsView(a.account, recent[a.account]) : <p className="empty">No activity yet.</p>}</div>
            <button type="button" className="money-link money-all" onClick={() => void openAll(a.account)}>See all activity</button>
          </div>}
          {open && personalEbay && <div className="money-acc-body">
            <p className="hint">Orders-only eBay connection for personal account.</p>
            <button type="button" className="secondary" disabled={connecting === a.account} onClick={() => void reconnectPersonalEbay()}>Reconnect pgg124-5</button>
          </div>}
        </div>;
      })}
      <WithdrawalsLog client={client} money={money} stamp={stamp} onChanged={load} open={openAcc === 'withdrawals'} onToggle={() => toggleAcc('withdrawals')} />
    </div>}
    {all && <div className="money-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setAll(null); }}>
      <section className="money-sheet" role="dialog" aria-modal="true" aria-label={`${NAMES[all.account]} activity`}>
        <div className="money-sheet-head"><h2>{NAMES[all.account]} activity</h2><button type="button" className="money-x" aria-label="Close" onClick={() => setAll(null)}>×</button></div>
        <div className="money-activity money-activity-all">{rowsView(all.account, all.rows)}</div>
        {all.rows.length < all.total && <button type="button" className="secondary" onClick={() => void moreAll()}>Show more</button>}
      </section></div>}
    {sheet && <MoneySheet key={`${sheet.account}${sheet.dir}${sheet.row?.id || 'new'}`} client={client} sheet={sheet} overview={overview.find((o) => o.account === sheet.account)!}
      people={people} meName={me.name} meId={me.id} money={money} stamp={stamp} names={names} onClose={() => setSheet(null)} onDone={done} />}
  </div>;
}

type Wd = { id: string; account: string; amount_cents: number; at: string; on_date?: string; reason: string; note: string; auto: boolean; reference: string | null; bank_last4?: string | null; duplicate: boolean };

function WithdrawalsLog({ client, money, stamp, onChanged, open, onToggle }: { client: SupabaseClient; money: (c: number) => string; stamp: (v: string) => string; onChanged: () => Promise<void>; open: boolean; onToggle: () => void }) {
  const [source, setSource] = useState('');
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [rows, setRows] = useState<Wd[]>([]);
  const [error, setError] = useState('');
  const [form, setForm] = useState(false);
  const [account, setAccount] = useState<string>('depop');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [openRef, setOpenRef] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [y, m] = month.split('-').map(Number);
    const from = `${month}-01`;
    const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const { data, error: e } = await client.rpc('portal_money_withdrawals', { p_from: from, p_to: to });
    if (e) { setError(e.message); return; }
    setRows((data || []) as Wd[]);
    setError('');
  }, [client, month]);

  useEffect(() => { void load(); }, [load]);

  const shown = rows.filter((r) => !source || r.account === source);
  const bySource = new Map<string, number>();
  for (const r of shown) bySource.set(r.account, (bySource.get(r.account) || 0) + r.amount_cents);
  const sources = [...new Set(rows.map((r) => r.account))].sort();

  async function add(event: FormEvent) {
    event.preventDefault();
    const cents = Math.round(Number(amount) * 100);
    if (!Number.isFinite(cents) || cents <= 0) { setError('Enter an amount.'); return; }
    setBusy(true);
    const { error: e } = await client.rpc('portal_money_save', {
      p_id: null, p_account: account, p_direction: 'out', p_amount_cents: cents, p_reason: 'other',
      p_note: note.trim(), p_at: new Date(`${day}T12:00:00`).toISOString(), p_person: null, p_performer: null,
    });
    setBusy(false);
    if (e) { setError(e.message); return; }
    setForm(false); setAmount(''); setNote('');
    await load(); await onChanged();
  }
  async function resolve(id: string, keep: boolean) {
    const { error: e } = await client.rpc('portal_money_resolve_duplicate', { p_id: id, p_keep: keep });
    if (e) { setError(e.message); return; }
    await load(); await onChanged();
  }
  async function remove(id: string) {
    if (!window.confirm('Delete this withdrawal? The history stays.')) return;
    const { error: e } = await client.rpc('portal_money_delete', { p_id: id });
    if (e) { setError(e.message); return; }
    await load(); await onChanged();
  }

  const monthLabel = new Date(`${month}-01T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const monthTotal = shown.reduce((n, r) => n + r.amount_cents, 0);
  const payoutCount = shown.length;

  return <div className="money-acc-group" role="listitem">
    <button type="button" className="money-acc-row" aria-expanded={open} onClick={onToggle}>
      <span className="money-acc-name">Withdrawals · {monthLabel} · {payoutCount} payout{payoutCount === 1 ? '' : 's'}</span>
      <span className="money-acc-balance">−{money(monthTotal)}</span>
      <span className="money-acc-chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
      <span className="money-acc-sub">Every dollar that left a source</span>
    </button>
    {open && <div className="money-acc-body">
    <div className="money-wd-filters">
      <select aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
        <option value="">All sources</option>
        {sources.map((s) => <option key={s} value={s}>{NAMES[s] || s}</option>)}
      </select>
      <input aria-label="Month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
    </div>
    <button type="button" className="secondary" style={{ width: '100%', marginBottom: 12 }} onClick={() => setForm(true)}>+ Add withdrawal</button>
    {sources.length > 0 && (
      <p className="money-wd-totals">
        {[...bySource.entries()].map(([acct, cents]) => <span key={acct}>{NAMES[acct] || acct} <strong>{money(cents)}</strong></span>)}
      </p>
    )}
    {error && <p className="alert" role="alert">{error}</p>}
    {form && <form onSubmit={(e) => void add(e)} className="money-sheet" style={{ position: 'static', margin: '8px 0' }}>
      <label>Source
        <select value={account} onChange={(e) => setAccount(e.target.value)}>
          {MANUAL_SOURCES.map((s) => <option key={s} value={s}>{NAMES[s]}</option>)}
        </select>
      </label>
      <label>Date<input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></label>
      <label>Amount<input inputMode="decimal" type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      <label>Note<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Reference, optional" /></label>
      <button className="money-go out" disabled={busy}>{busy ? 'Saving…' : 'Save withdrawal'}</button>
      <button type="button" className="secondary" onClick={() => setForm(false)}>Cancel</button>
    </form>}
    {!shown.length && <p className="empty">No withdrawals this month.</p>}
    {shown.map((r) => {
      const importNote = /imported from (square api|ebay finances api)/i.test(r.note || '');
      const note = importNote ? '' : r.note;
      const ref = r.reference || '';
      const shortRef = ref.length > 6 ? `…${ref.slice(-6)}` : ref;
      const when = r.on_date && /^\d{4}-\d{2}-\d{2}$/.test(r.on_date)
        ? new Date(Number(r.on_date.slice(0, 4)), Number(r.on_date.slice(5, 7)) - 1, Number(r.on_date.slice(8, 10))).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : shortDate(r.at);
      return <div className="money-line" key={r.id}>
      <div>
        <span className="money-line-title">{NAMES[r.account] || r.account} · {when}{r.auto ? <em className="money-auto">Auto</em> : null}{r.duplicate ? ' · Possible duplicate' : ''}</span>
        <small>
          {ref ? <button type="button" className="money-link" onClick={() => setOpenRef(openRef === r.id ? null : r.id)}>{openRef === r.id ? ref : shortRef}</button> : null}
          {r.bank_last4 ? ` · bank ·${r.bank_last4}` : ''}
          {note ? ` · ${note}` : ''}
          {!r.auto && r.reason && r.reason !== 'other' ? ` · ${REASON[r.reason] || r.reason}` : ''}
        </small>
        {r.duplicate && !r.auto && <span>
          <button type="button" className="money-link" onClick={() => void resolve(r.id, true)}>Keep both</button>
          <button type="button" className="money-link" onClick={() => void resolve(r.id, false)}>Remove duplicate</button>
        </span>}
        {!r.auto && <button type="button" className="money-link" onClick={() => void remove(r.id)}>Delete</button>}
      </div>
      <b className="money-out">−{money(r.amount_cents)}</b>
    </div>; })}
    </div>}
  </div>;
}

function ActivityLine({ row, account, title, who, money, stamp, client, onOpen, setError }: { row: Row; account: Account; title: string; who: string; money: (c: number) => string;
  stamp: (v: string) => string; client: SupabaseClient; onOpen: () => void; setError: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<SaleLine[] | null>(null);
  if (row.kind === 'marker') return <div className="money-line money-marker"><div><span className="money-line-title">Counted {money(row.amount_cents)}</span>
    <small>{shortDate(row.at)}{row.note ? ` · ${row.note}` : ''} · note only, balance unchanged</small></div></div>;
  if (row.kind === 'sales') {
    const toggle = async () => {
      setOpen(!open);
      if (!lines && row.week) {
        const { data, error: e } = await client.rpc('portal_money_sales', { p_account: account, p_week: row.week });
        if (e) setError(e.message); else setLines((data || []) as SaleLine[]);
      }
    };
    return <div className="money-line-wrap"><button type="button" className="money-line money-sales" onClick={() => void toggle()} aria-expanded={open}>
      <div><span className="money-line-title">{row.label} · {weekLabel(row.week || row.at)}</span><small>{row.n ? `${row.n} sale${row.n === 1 ? '' : 's'}` : 'adjustment'}</small></div>
      <b className="money-in">{row.amount_cents >= 0 ? '+' : '−'}{money(Math.abs(row.amount_cents))}</b></button>
      {open && <div className="money-sale-lines">{lines === null ? <small>Loading…</small> : lines.length === 0 ? <small>No individual sales.</small> : lines.map((l, i) => <div key={i}><span>{shortDate(l.at)} · {l.receipt_no || l.sku || 'sale'}</span><span>{money(l.cents)}</span></div>)}</div>}
    </div>;
  }
  return <button type="button" className="money-line" onClick={onOpen}>
    <div><span className="money-line-title">{title}{row.auto && <em className="money-auto">Auto</em>}</span>
      <small>{shortDate(row.at)}{who ? ` · ${who}` : ''}{row.note && !/imported from (square api|ebay finances api)/i.test(row.note) ? ` · “${row.note}”` : ''}{row.transfer_id ? ' · transfer' : ''}</small></div>
    <b className={row.direction === 'in' ? 'money-in' : 'money-out'}>{row.direction === 'in' ? '+' : '−'}{money(row.amount_cents)}</b></button>;
}

function MoneySheet({ client, sheet, overview, people, meName, meId, money, stamp, names, onClose, onDone }: { client: SupabaseClient; sheet: { account: Account; dir: Dir; row?: Row };
  overview: Overview; people: Person[]; meName: string; meId: string; money: (c: number) => string; stamp: (v: string) => string; names: Record<string, string>;
  onClose: () => void; onDone: (message: string) => Promise<void> }) {
  const editing = sheet.row;
  const [dir, setDir] = useState<Dir>(sheet.dir);
  const [amount, setAmount] = useState(editing ? (editing.amount_cents / 100).toFixed(2) : '');
  const [reason, setReason] = useState(editing ? (editing.reason === 'other' ? '' : editing.reason) : '');
  const [payee, setPayee] = useState(editing?.reason === 'person_payout' ? editing.person_id || '' : '');
  const [note, setNote] = useState(editing?.note || '');
  const [at, setAt] = useState(localInput(editing ? new Date(editing.at) : new Date()));
  const [performer, setPerformer] = useState(editing?.by_user || meId || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<Audit[] | null>(null);
  const submitting = useRef(false);
  const auto = Boolean(editing?.auto);
  const cents = Math.round(Number(amount) * 100);
  const valid = Number.isFinite(cents) && cents > 0 && Math.abs(Number(amount) * 100 - cents) < 0.001;
  const key = reason === 'person_payout' ? `payout:${payee}` : reason;
  const delta = valid ? (dir === 'in' ? cents : -cents) - (editing ? (editing.direction === 'in' ? editing.amount_cents : -editing.amount_cents) : 0) : 0;
  const after = overview.balance_cents + delta;
  const available = chips(sheet.account, dir).flatMap((c) => c === 'PAYOUTS' ? people.map((p) => ({ key: `payout:${p.id}`, label: `Paid ${p.label}` })) : [{ key: c, label: REASON[c] }]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    if (!valid) { setError('Enter an amount with no more than two decimals.'); return; }
    if (!reason) { setError('Choose a reason.'); return; }
    if (reason === 'person_payout' && !payee) { setError('Choose who the payout was to.'); return; }
    if (!performer) { setError('Pick who took it.'); return; }
    submitting.current = true; setBusy(true); setError('');
    try {
      const { error: e } = await client.rpc('portal_money_save', { p_id: editing?.id ?? null, p_account: sheet.account, p_direction: dir, p_amount_cents: cents, p_reason: reason,
        p_note: note.trim(), p_at: new Date(at).toISOString(), p_person: reason === 'person_payout' ? payee : null, p_performer: performer || null });
      if (e) throw e;
      await onDone(reason === 'person_payout' ? 'Saved. The payout was also recorded in Payouts.' : editing ? 'Saved.' : dir === 'in' ? 'Money added.' : 'Taken out.');
    } catch (err) { setError(String((err as Error).message || err)); submitting.current = false; setBusy(false); }
  }
  async function remove() {
    if (!editing || submitting.current) return;
    if (!window.confirm(`Delete this ${money(editing.amount_cents)} entry?${editing.reason === 'person_payout' ? ' Its payment in Payouts is removed too.' : ''}${editing.transfer_id ? ' The other side of the transfer is removed too.' : ''} Its history is kept.`)) return;
    submitting.current = true; setBusy(true); setError('');
    try { const { error: e } = await client.rpc('portal_money_delete', { p_id: editing.id }); if (e) throw e; await onDone('Deleted.'); }
    catch (err) { setError(String((err as Error).message || err)); submitting.current = false; setBusy(false); }
  }
  async function showHistory() {
    if (!editing) return;
    if (history) { setHistory(null); return; }
    const { data, error: e } = await client.rpc('portal_money_history', { p_id: editing.id });
    if (e) setError(e.message); else setHistory((data || []) as Audit[]);
  }

  const takeOut = sheet.account === 'safe' && dir === 'out';
  const choices = takeOut
    ? [{ key: 'person_payout', label: 'Paid someone' }, { key: 'supplies', label: 'Bought supplies' }, { key: 'gave_change', label: 'Gave change' }, { key: 'bank_deposit', label: 'Bank deposit' }, { key: 'other', label: 'Other' }]
    : available;
  const takenByMissing = !performer;
  return <div className="money-backdrop money-backdrop-full" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <form className="money-sheet money-move money-sheet-full" role="dialog" aria-modal="true" aria-label={`${NAMES[sheet.account]} ${dir === 'in' ? 'add money' : 'take out'}`} onSubmit={(e) => void save(e)}>
      <div className="money-sheet-head"><button type="button" className="app-title-link" onClick={onClose}>‹ Back</button><h2>{dir === 'in' ? 'Add money' : 'Take out'}</h2></div>
      <div className="money-toggle" role="group" aria-label="Direction">
        <button type="button" className={dir === 'out' ? 'on' : ''} disabled={Boolean(editing) || busy} onClick={() => { setDir('out'); setReason(''); setPayee(''); }}>Take out</button>
        <button type="button" className={dir === 'in' ? 'on' : ''} disabled={Boolean(editing) || busy} onClick={() => { setDir('in'); setReason(''); setPayee(''); }}>Add money</button>
      </div>
      <label className="money-amount-label">Amount <span className="req">*</span>
        <div className="money-amount"><span>$</span><input inputMode="decimal" type="number" min="0.01" step="0.01" placeholder="0.00" autoFocus disabled={busy || auto} value={amount} onChange={(e) => setAmount(e.target.value)} /></div></label>
      <div className="money-reason-label">Reason <span className="req">*</span></div>
      <div className="money-chips" role="radiogroup" aria-label="Reason">
        {choices.map((c) => <button type="button" role="radio" aria-checked={takeOut ? reason === c.key : key === c.key} key={c.key} className={(takeOut ? reason === c.key : key === c.key) ? 'on' : ''} disabled={busy || auto}
          onClick={() => { if (c.key.startsWith('payout:')) { setReason('person_payout'); setPayee(c.key.slice(7)); } else if (c.key === 'person_payout') { setReason('person_payout'); } else { setReason(c.key); setPayee(''); } }}>{c.label}</button>)}
      </div>
      {reason === 'person_payout' && <label>Paid to <span className="req">*</span>
        <select value={payee} disabled={busy || auto} onChange={(e) => setPayee(e.target.value)}>
          <option value="">Select</option>
          {people.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>}
      <label className={takenByMissing ? 'money-missing' : ''}>Taken by <span className="req">*</span>
        <select value={performer} disabled={busy || auto} onChange={(e) => setPerformer(e.target.value)}>
          <option value="">Select</option>
          {meId && <option value={meId}>{meName || 'Me'}</option>}
          {people.filter(p => p.id !== meId).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        {takenByMissing && <small>Pick who took it</small>}
      </label>
      <label>Note (optional)<input value={note} maxLength={500} disabled={busy} placeholder="What was it for?" onChange={(e) => setNote(e.target.value)} /></label>
      <label className="money-when">When<input type="datetime-local" value={at} disabled={busy || auto} onChange={(e) => setAt(e.target.value)} /></label>
      <p className="hint">{NAMES[sheet.account]} after: {valid ? money(after) : money(overview.balance_cents)}</p>
      {error && <p className="alert" role="alert">{error}</p>}
      {auto ? <p className="hint">This is an Auto bank payout from {NAMES[sheet.account]}. You can delete it; it will not come back.</p>
        : <button className="money-go" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>}
      {editing && <div className="money-edit-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void remove()}>Delete</button>
        <button type="button" className="secondary" onClick={() => void showHistory()}>History</button></div>}
      {history && <div className="money-history">{history.length === 0 ? <small>No history.</small> : history.map((h) => <div key={h.id}><strong>{h.action}</strong> · {stamp(h.at)}{h.actor_id && h.actor_id !== meId ? ` · ${names[h.actor_id] || ''}` : ''}{h.old_row?.amount_cents != null ? <small> was {money(h.old_row.amount_cents)}</small> : null}</div>)}</div>}
    </form></div>;
}
