import { useCallback, useEffect, useMemo, useState } from 'react';
import { useHideClerkGuides } from './clerkGuideVisibility';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { ClerkGuideGate } from './ClerkGuideGate';
import { isClerkGuideSkippedToday, TICKETS_GUIDE } from './clerkGuides';
import { loadLocationChoices, loadOrderLocations, orderLocationLine } from './locationOrder';
import type { LocationChoice } from './locationPlace';
import { SEG_SHORT, displayOrderTitle } from './orderDisplay';
import { orderQueue, type StageOrder } from './orderStage';
import { ticketChannel, ticketOrderNumber, ticketView, ticketWhen } from './ticketView';
import { loadOrderConditions, loadPortalWebOrders } from './webOrders';

export type DeskTicketKind =
  | 'cant_scan'
  | 'technical'
  | 'order_issue'
  | 'receive_issue'
  | 'inventory_issue'
  | 'location_issue'
  | 'audit_issue'
  | 'register_issue'
  | 'other';
export type DeskTicketStatus = 'open' | 'in_progress' | 'done';
export type DeskTicketFilter = 'active' | 'open' | 'in_progress' | 'done' | 'all';

export type DeskTicketFollowup = {
  id: string;
  body: string;
  created_by: string;
  created_by_name: string;
  created_at: string;
};

export type DeskTicket = {
  id: string;
  kind: DeskTicketKind;
  status: DeskTicketStatus;
  body: string;
  sku: string | null;
  upc: string | null;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolved_by_name: string | null;
  admin_note: string | null;
  followups?: DeskTicketFollowup[];
};

type Props = {
  client: SupabaseClient;
  variant?: 'app' | 'desktop';
  onBack?: () => void;
  backLabel?: string;
  refreshKey?: number;
  onPullReady?: () => void;
  /** When set (phone), show job guide once before the queue. */
  requireGuide?: boolean;
  /** Store-wide Queue + triage. Clerks get My tickets only. */
  canManageQueue?: boolean;
  storeId?: string | null;
  onOpenOrder?: (orderId: string) => void;
};

/** Types clerks can file now. Older kinds still display in the queue. */
const KINDS: { id: DeskTicketKind; label: string; hint: string }[] = [
  { id: 'cant_scan', label: "Can't scan", hint: 'Trouble inventorying an item, or a barcode that won’t scan' },
  { id: 'technical', label: 'Technical', hint: 'The app has a glitch or shows an error' },
  { id: 'order_issue', label: 'Order issue', hint: 'Problem with an order' },
  { id: 'other', label: 'Other', hint: 'Any other issue' },
];

const KIND_LABELS: Record<string, string> = {
  cant_scan: "Can't scan",
  technical: 'Technical',
  order_issue: 'Order issue',
  receive_issue: 'Receive issue',
  inventory_issue: 'Inventory issue',
  location_issue: 'Location issue',
  audit_issue: 'Audit issue',
  register_issue: 'Register issue',
  other: 'Other',
};

const ADMIN_FILTERS: { id: DeskTicketFilter; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'done', label: 'Done' },
  { id: 'all', label: 'All' },
];

const CLERK_FILTERS: { id: DeskTicketFilter; label: string }[] = [
  { id: 'active', label: 'Waiting' },
  { id: 'done', label: 'Resolved' },
  { id: 'all', label: 'All' },
];

function kindLabel(kind: string) {
  return KIND_LABELS[kind] || kind;
}

function statusLabel(status: DeskTicketStatus, clerkView: boolean) {
  if (status === 'in_progress') return 'In progress';
  if (status === 'done') return clerkView ? 'Resolved' : 'Done';
  return clerkView ? 'Waiting' : 'Open';
}

function friendly(err: unknown) {
  const raw = errText(err);
  if (raw.includes('desk_ticket_body_required')) return 'Add a short note.';
  if (raw.includes('desk_ticket_body_too_long')) return 'Note is too long (2000 characters max).';
  if (raw.includes('desk_ticket_bad_kind')) return 'Pick a ticket type.';
  if (raw.includes('desk_ticket_bad_status')) return 'That status is not valid.';
  if (raw.includes('desk_ticket_not_found')) return 'That ticket was not found.';
  if (raw.includes('portal_access_denied')) return 'You do not have access to tickets.';
  return raw;
}

function normalizeTicket(row: DeskTicket): DeskTicket {
  return {
    ...row,
    followups: Array.isArray(row.followups) ? row.followups : [],
  };
}

type TicketOrder = StageOrder & { id: string; order_no?: string | null; marketplace_title?: string | null; payment_env?: string | null; condition?: string | null };

/** Clerks only work these order queues. */
const CLERK_STAGES = ['verifyWeight', 'toShip', 'packaged'];

type TicketContext = {
  orders: Record<string, TicketOrder>;
  conditions: Record<string, string>;
  locations: Record<string, string>;
};

const EMPTY_CONTEXT: TicketContext = { orders: {}, conditions: {}, locations: {} };

function matchesFilter(row: DeskTicket, filter: DeskTicketFilter) {
  if (filter === 'all') return !!1;
  if (filter === 'active') return row.status !== 'done';
  return row.status === filter;
}

function emptyText(filter: DeskTicketFilter, clerkView: boolean) {
  if (filter === 'active') return clerkView ? 'You have no tickets waiting.' : 'All caught up. No tickets need attention.';
  if (filter === 'in_progress') return 'No tickets in progress.';
  if (filter === 'done') return clerkView ? 'No resolved tickets yet.' : 'No finished tickets yet.';
  return clerkView ? 'No tickets submitted yet.' : 'No tickets yet.';
}

export function TicketsPage({
  client,
  variant = 'desktop',
  onBack,
  backLabel = 'More',
  refreshKey = 0,
  onPullReady,
  requireGuide = !!0,
  canManageQueue = !!0,
  storeId,
  onOpenOrder,
}: Props) {
  const phone = variant === 'app';
  const clerkView = !canManageQueue;
  const filters = canManageQueue ? ADMIN_FILTERS : CLERK_FILTERS;
  const hideGuides = useHideClerkGuides();
  const [showGuide, setShowGuide] = useState(() => requireGuide && !isClerkGuideSkippedToday('tickets'));
  const [filter, setFilter] = useState<DeskTicketFilter>(canManageQueue ? 'active' : 'all');
  const [rows, setRows] = useState<DeskTicket[]>([]);
  const [loaded, setLoaded] = useState(!!0);
  const [loading, setLoading] = useState(!!1);
  const [busy, setBusy] = useState(!!0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [composing, setComposing] = useState(!!0);
  const [composeTouched, setComposeTouched] = useState(!!0);
  const [kind, setKind] = useState<DeskTicketKind>('cant_scan');
  const [body, setBody] = useState('');
  const [sku, setSku] = useState('');
  const [upc, setUpc] = useState('');
  const [followDrafts, setFollowDrafts] = useState<Record<string, string>>({});
  const [followOpen, setFollowOpen] = useState('');
  const [context, setContext] = useState<TicketContext>(EMPTY_CONTEXT);
  const [contextTick, setContextTick] = useState(0);

  const load = useCallback(async () => {
    setError('');
    setLoading(!!1);
    try {
      const rpc = canManageQueue ? 'portal_desk_ticket_list' : 'portal_desk_ticket_list_mine';
      const [active, all] = await Promise.all([
        client.rpc(rpc, { p_status: 'active', p_limit: 200 }),
        client.rpc(rpc, { p_status: 'all', p_limit: 100 }),
      ]);
      if (active.error) throw active.error;
      if (all.error) throw all.error;
      const byId = new Map<string, DeskTicket>();
      for (const data of [active.data, all.data]) {
        for (const row of Array.isArray(data) ? (data as DeskTicket[]) : []) byId.set(row.id, normalizeTicket(row));
      }
      const list = [...byId.values()].sort((a, b) =>
        Date.parse(b.updated_at || b.created_at) - Date.parse(a.updated_at || a.created_at));
      setRows(list);
      setLoaded(!!1);
    } catch (err) {
      setError(friendly(err));
    } finally {
      setLoading(!!0);
      onPullReady?.();
    }
  }, [canManageQueue, client, onPullReady]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // A clerk with nothing filed yet came here to file one.
  useEffect(() => {
    if (loaded && clerkView && !composeTouched && rows.length === 0) setComposing(!!1);
  }, [loaded, clerkView, composeTouched, rows.length]);

  const linkKey = useMemo(() => {
    const ids = new Set<string>();
    const skus = new Set<string>();
    // Closing or reopening a ticket moves its order in or out of Needs review.
    const held: string[] = [];
    for (const row of rows) {
      const view = ticketView(row.body, row.sku);
      if (view.orderId) ids.add(view.orderId);
      if (view.orderId && row.status !== 'done') held.push(row.id);
      if (view.sku) skus.add(view.sku);
    }
    return ids.size || skus.size ? JSON.stringify([[...ids].sort(), [...skus].sort(), held.sort()]) : '';
  }, [rows]);

  useEffect(() => {
    if (!linkKey) return;
    const [ids, skus] = JSON.parse(linkKey) as [string[], string[]];
    let alive = !!1;
    void (async () => {
      const orders: Record<string, TicketOrder> = {};
      if (ids.length) {
        const res = await loadPortalWebOrders(client).catch(() => null);
        const wanted = new Set(ids);
        for (const order of Array.isArray(res?.data) ? (res.data as TicketOrder[]) : []) {
          const sandbox = order.payment_env === 'sandbox' || (order.order_no || '').toLowerCase().startsWith('sandbox');
          if (wanted.has(order.id) && !sandbox) orders[order.id] = order;
        }
        if (alive) setContext((prev) => ({ ...prev, orders }));
      }
      const allSkus = [...new Set([...skus, ...Object.values(orders).map((o) => o.sku || '')].filter(Boolean))];
      if (!storeId || !allSkus.length) return;
      const [conditions, codes, choices] = await Promise.all([
        loadOrderConditions(client, storeId, allSkus, clerkView).catch(() => ({} as Record<string, string>)),
        loadOrderLocations(client, storeId, allSkus).catch(() => ({} as Record<string, string[]>)),
        loadLocationChoices(client, storeId).catch(() => [] as LocationChoice[]),
      ]);
      const locations: Record<string, string> = {};
      // Without bay names a raw code would show the wrong bay number.
      if (choices.some((c) => String(c.bay_name || '').trim())) {
        for (const [key, list] of Object.entries(codes)) {
          const line = orderLocationLine(list[0], choices);
          if (line) locations[key] = line;
        }
      }
      if (alive) setContext({ orders, conditions, locations });
    })();
    return () => { alive = !!0; };
  }, [client, storeId, clerkView, linkKey, contextTick]);

  if (showGuide && !hideGuides) {
    return (
      <ClerkGuideGate
        guide={TICKETS_GUIDE}
        onContinue={() => setShowGuide(!!0)}
        onBack={onBack}
        backLabel={backLabel}
      />
    );
  }

  function toggleCompose(next: boolean) {
    setComposeTouched(!!1);
    setComposing(next);
    setError('');
    setNotice('');
  }

  async function createTicket() {
    if (busy) return;
    setBusy(!!1);
    setError('');
    try {
      const { error: rpcError } = await client.rpc('portal_desk_ticket_create', {
        p_kind: kind,
        p_body: body,
        p_sku: sku || null,
        p_upc: upc || null,
      });
      if (rpcError) throw rpcError;
      setBody('');
      setSku('');
      setUpc('');
      setComposeTouched(!!1);
      setComposing(!!0);
      setFilter(canManageQueue ? 'active' : 'all');
      setNotice('Ticket submitted.');
      await load();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(!!0);
    }
  }

  async function setStatus(id: string, status: DeskTicketStatus) {
    if (busy || !canManageQueue) return;
    setBusy(!!1);
    setError('');
    setNotice('');
    try {
      const { error: rpcError } = await client.rpc('portal_desk_ticket_set_status', {
        p_id: id,
        p_status: status,
      });
      if (rpcError) throw rpcError;
      setNotice(status === 'done' ? 'Ticket marked done.' : status === 'in_progress' ? 'Ticket moved to In progress.' : 'Ticket is open again.');
      await load();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(!!0);
    }
  }

  async function sendFollowup(id: string) {
    if (busy) return;
    const note = (followDrafts[id] || '').trim();
    if (!note) return;
    setBusy(!!1);
    setError('');
    setNotice('');
    try {
      const { error: rpcError } = await client.rpc('portal_desk_ticket_followup', {
        p_id: id,
        p_body: note,
      });
      if (rpcError) throw rpcError;
      setFollowDrafts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setFollowOpen('');
      setFilter(canManageQueue ? 'active' : 'all');
      setNotice('Follow-up sent. The ticket is open again.');
      await load();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(!!0);
    }
  }

  const shown = rows.filter((row) => matchesFilter(row, filter));
  const waiting = rows.filter((row) => row.status !== 'done').length;
  const summary = !loaded
    ? (loading ? 'Loading tickets…' : 'Tickets didn’t load')
    : clerkView
      ? (waiting ? `${waiting} waiting on an admin` : 'Report a problem and track it here.')
      : (waiting ? `${waiting} ${waiting === 1 ? 'ticket needs' : 'tickets need'} attention` : 'Nothing needs attention');

  return (
    <div id="floor-tickets" className={`tk-page${phone ? ' tk-phone' : ''}`}>
      {clerkView ? (
        phone && onBack ? (
          <button type="button" className="tk-back" onClick={onBack}>‹ {backLabel}</button>
        ) : null
      ) : (
        <div className="tk-header">
          {phone && onBack ? (
            <button type="button" className="tk-back" onClick={onBack}>‹ {backLabel}</button>
          ) : null}
          <div className="tk-header-row">
            <div>
              <h1>Tickets</h1>
              <p className="tk-muted">{summary}</p>
            </div>
            {!composing ? (
              <button type="button" className="tk-btn" onClick={() => toggleCompose(!!1)}>+ New ticket</button>
            ) : null}
          </div>
        </div>
      )}

      {clerkView && !composing ? (
        <button type="button" className="tk-btn tk-btn-main tk-submit-open" onClick={() => toggleCompose(!!1)}>Submit ticket</button>
      ) : null}

      {composing ? (
        <section className="tk-card tk-compose" aria-label="New ticket">
          <h2>New ticket</h2>
          <div className="tk-field">
            <span className="tk-label">What’s the problem?</span>
            <div className="tk-kinds" role="group" aria-label="Ticket type">
              {KINDS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  className={`tk-kind${kind === k.id ? ' is-on' : ''}`}
                  onClick={() => setKind(k.id)}
                  aria-pressed={kind === k.id}
                >
                  {k.label}
                </button>
              ))}
            </div>
            <p className="tk-muted">{KINDS.find((k) => k.id === kind)?.hint}</p>
          </div>
          <label className="tk-field">
            <span className="tk-label">What happened?</span>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={2000}
              placeholder={kind === 'order_issue' ? 'Include the order number and what went wrong' : 'Describe the problem'}
            />
          </label>
          <div className="tk-row-2">
            <label className="tk-field">
              <span className="tk-label">SKU (optional)</span>
              <input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="e.g. 11123" autoCapitalize="characters" />
            </label>
            <label className="tk-field">
              <span className="tk-label">UPC (optional)</span>
              <input value={upc} onChange={(e) => setUpc(e.target.value)} placeholder="Barcode" inputMode="numeric" />
            </label>
          </div>
          {error ? <p className="tk-error" role="alert">{error}</p> : null}
          <div className="tk-actions">
            <button type="button" className="tk-btn" disabled={busy} onClick={() => toggleCompose(!!0)}>Cancel</button>
            <button type="button" className="tk-btn tk-btn-main" disabled={busy || !body.trim()} onClick={() => void createTicket()}>
              {busy ? 'Submitting…' : 'Submit ticket'}
            </button>
          </div>
        </section>
      ) : null}

      <section className="tk-queue" aria-label={canManageQueue ? 'Ticket queue' : 'My tickets'}>
        <div className="tk-queue-head">
          {clerkView ? <h1>My tickets</h1> : <h2>Queue</h2>}
          <button
            type="button"
            className="tk-link"
            disabled={loading || busy}
            onClick={() => { setNotice(''); setContextTick((n) => n + 1); void load(); }}
          >
            {loading && loaded ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        <div className="tk-tabs" role="tablist" aria-label="Filter tickets">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              className={filter === f.id ? 'is-on' : undefined}
              onClick={() => { setFilter(f.id); setNotice(''); }}
            >
              <span>{f.label}</span>
              {loaded ? <span className="tk-count">{rows.filter((row) => matchesFilter(row, f.id)).length}</span> : null}
            </button>
          ))}
        </div>
        {error && !composing ? <p className="tk-error" role="alert">{error}</p> : null}
        {notice ? <p className="tk-notice" role="status">{notice}</p> : null}
        {!loaded && loading ? <p className="tk-empty">Loading…</p> : null}
        {loaded && shown.length === 0 ? <p className="tk-empty">{emptyText(filter, clerkView)}</p> : null}
        {shown.length > 0 ? (
          <ul className="tk-list">
            {shown.map((row) => {
              const first = ticketView(row.body, row.sku);
              const order = first.orderId ? context.orders[first.orderId] : undefined;
              const view = order ? ticketView(row.body, row.sku, order.title || order.marketplace_title) : first;
              const itemSku = view.sku || (order?.sku && order.sku !== 'UNMATCHED' ? order.sku : '');
              const title = view.itemTitle ? displayOrderTitle(view.itemTitle) : '';
              const orderNo = view.orderId ? ticketOrderNumber(order?.order_no, view.orderId) : '';
              const stage = order ? orderQueue(order) : null;
              const facts: [string, string][] = [];
              if (itemSku) facts.push(['SKU', itemSku]);
              if (row.upc) facts.push(['UPC', row.upc]);
              const condition = (itemSku && context.conditions[itemSku]) || String(order?.condition || '').trim();
              if (condition) facts.push(['Listed condition', condition]);
              if (itemSku && context.locations[itemSku]) facts.push(['Location', context.locations[itemSku]]);
              if (order) facts.push(['Sold on', ticketChannel(order.channel)]);
              if (stage) facts.push(['Order stage', SEG_SHORT[stage] || 'Pickup']);
              if (orderNo) facts.push(['Order #', orderNo]);
              const who = canManageQueue ? row.created_by_name || 'Staff' : 'You';
              const followups = row.followups || [];
              return (
                <li key={row.id} className="tk-card tk-item">
                  <div className="tk-item-top">
                    <span className={`tk-status tk-${row.status}`}>{statusLabel(row.status, clerkView)}</span>
                    <span className="tk-type">{view.fromWeight ? `From ${view.source}` : kindLabel(row.kind)}</span>
                  </div>

                  {view.headline ? <h3 className="tk-headline">{view.headline}</h3> : <p className="tk-body tk-lead">{view.note}</p>}

                  {view.fromWeight && view.note ? (
                    <div className="tk-note">
                      <span className="tk-label">{canManageQueue ? `Note from ${who}` : 'Your note'}</span>
                      <p className="tk-body">{view.note}</p>
                    </div>
                  ) : null}

                  {title || facts.length ? (
                    <div className="tk-item-box">
                      {title ? <p className="tk-item-title">{title}</p> : null}
                      {facts.length ? (
                        <dl className="tk-facts">
                          {facts.map(([label, value]) => (
                            <div key={label} className={label === 'Order #' ? 'tk-fact-wide' : undefined}>
                              <dt>{label}</dt>
                              <dd>{value}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : null}
                      {order && onOpenOrder && stage && stage !== 'pickup' && (canManageQueue || CLERK_STAGES.includes(stage)) ? (
                        <button type="button" className="tk-link tk-open-order" onClick={() => onOpenOrder(order.id)}>View order ›</button>
                      ) : null}
                    </div>
                  ) : null}

                  <p className="tk-muted tk-meta">
                    {canManageQueue ? `Reported by ${who}` : 'Submitted'} · {ticketWhen(row.created_at)}
                    {row.status === 'done' ? (
                      <>
                        <br />
                        {row.resolved_by_name ? `Resolved by ${row.resolved_by_name}` : 'Resolved'}
                        {row.resolved_at ? ` · ${ticketWhen(row.resolved_at)}` : ''}
                      </>
                    ) : null}
                  </p>

                  {row.admin_note ? (
                    <div className="tk-note">
                      <span className="tk-label">Admin note</span>
                      <p className="tk-body">{row.admin_note}</p>
                    </div>
                  ) : null}

                  {followups.length > 0 ? (
                    <ul className="tk-followups">
                      {followups.map((fu) => (
                        <li key={fu.id} className="tk-note">
                          <span className="tk-label">Follow-up from {fu.created_by_name} · {ticketWhen(fu.created_at)}</span>
                          <p className="tk-body">{fu.body}</p>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {canManageQueue ? (
                    <div className="tk-actions">
                      {row.status === 'open' ? (
                        <button type="button" className="tk-btn" disabled={busy} onClick={() => void setStatus(row.id, 'in_progress')}>Start working</button>
                      ) : null}
                      {row.status === 'in_progress' ? (
                        <button type="button" className="tk-btn" disabled={busy} onClick={() => void setStatus(row.id, 'open')}>Back to open</button>
                      ) : null}
                      {row.status !== 'done' ? (
                        <button type="button" className="tk-btn tk-btn-main" disabled={busy} onClick={() => void setStatus(row.id, 'done')}>Mark done</button>
                      ) : (
                        <button type="button" className="tk-btn" disabled={busy} onClick={() => void setStatus(row.id, 'open')}>Reopen</button>
                      )}
                    </div>
                  ) : row.status === 'done' ? (
                    followOpen === row.id ? (
                      <div className="tk-followup-compose">
                        <label className="tk-field">
                          <span className="tk-label">What still needs fixing?</span>
                          <textarea
                            value={followDrafts[row.id] || ''}
                            onChange={(e) => setFollowDrafts((prev) => ({ ...prev, [row.id]: e.target.value }))}
                            maxLength={2000}
                            placeholder="Sending this reopens the ticket"
                          />
                        </label>
                        <div className="tk-actions">
                          <button type="button" className="tk-btn" disabled={busy} onClick={() => setFollowOpen('')}>Cancel</button>
                          <button
                            type="button"
                            className="tk-btn tk-btn-main"
                            disabled={busy || !(followDrafts[row.id] || '').trim()}
                            onClick={() => void sendFollowup(row.id)}
                          >
                            Send follow-up
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="tk-actions">
                        <button type="button" className="tk-btn" onClick={() => setFollowOpen(row.id)}>Still need help?</button>
                      </div>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
