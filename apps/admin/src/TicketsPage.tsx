import { useCallback, useEffect, useState } from 'react';
import { useHideClerkGuides } from './clerkGuideVisibility';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { ClerkGuideGate } from './ClerkGuideGate';
import { isClerkGuideSkippedToday, TICKETS_GUIDE } from './clerkGuides';
import './tickets.css';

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
};

/** Types clerks can file now. Older kinds still display in the queue. */
const KINDS: { id: DeskTicketKind; label: string; hint: string }[] = [
  { id: 'cant_scan', label: "Can't scan", hint: 'Trouble inventorying an item / barcode will not scan' },
  { id: 'technical', label: 'Technical', hint: 'Software glitch or error' },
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
  { id: 'active', label: 'Open' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'done', label: 'Done' },
  { id: 'all', label: 'All' },
];

const CLERK_FILTERS: { id: DeskTicketFilter; label: string }[] = [
  { id: 'active', label: 'Submitted' },
  { id: 'done', label: 'Resolved' },
  { id: 'all', label: 'All' },
];

function kindLabel(kind: string) {
  return KIND_LABELS[kind] || kind;
}

function statusLabel(status: DeskTicketStatus, clerkView: boolean) {
  if (status === 'in_progress') return 'In progress';
  if (status === 'done') return clerkView ? 'Resolved' : 'Done';
  return clerkView ? 'Submitted' : 'Open';
}

function stamp(iso: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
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

export function TicketsPage({
  client,
  variant = 'desktop',
  onBack,
  backLabel = 'More',
  refreshKey = 0,
  onPullReady,
  requireGuide = false,
  canManageQueue = false,
}: Props) {
  const phone = variant === 'app';
  const clerkView = !canManageQueue;
  const filters = canManageQueue ? ADMIN_FILTERS : CLERK_FILTERS;
  const hideGuides = useHideClerkGuides();
  const [showGuide, setShowGuide] = useState(() => requireGuide && !isClerkGuideSkippedToday('tickets'));
  const [filter, setFilter] = useState<DeskTicketFilter>(canManageQueue ? 'active' : 'all');
  const [rows, setRows] = useState<DeskTicket[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [kind, setKind] = useState<DeskTicketKind>('cant_scan');
  const [body, setBody] = useState('');
  const [sku, setSku] = useState('');
  const [upc, setUpc] = useState('');
  const [followDrafts, setFollowDrafts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setError('');
    setLoading(true);
    try {
      const { data, error: rpcError } = await client.rpc(
        canManageQueue ? 'portal_desk_ticket_list' : 'portal_desk_ticket_list_mine',
        {
          p_status: filter,
          p_limit: 100,
        },
      );
      if (rpcError) throw rpcError;
      const list = Array.isArray(data) ? (data as DeskTicket[]) : [];
      setRows(list.map(normalizeTicket));
    } catch (err) {
      setError(friendly(err));
      setRows([]);
    } finally {
      setLoading(false);
      onPullReady?.();
    }
  }, [canManageQueue, client, filter, onPullReady]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (showGuide && !hideGuides) {
    return (
      <ClerkGuideGate
        guide={TICKETS_GUIDE}
        onContinue={() => setShowGuide(false)}
        onBack={onBack}
        backLabel={backLabel}
      />
    );
  }

  async function createTicket() {
    if (busy) return;
    setBusy(true);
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
      setFilter(canManageQueue ? 'active' : 'all');
      await load();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(id: string, status: DeskTicketStatus) {
    if (busy || !canManageQueue) return;
    setBusy(true);
    setError('');
    try {
      const { error: rpcError } = await client.rpc('portal_desk_ticket_set_status', {
        p_id: id,
        p_status: status,
      });
      if (rpcError) throw rpcError;
      await load();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(false);
    }
  }

  async function sendFollowup(id: string) {
    if (busy) return;
    const note = (followDrafts[id] || '').trim();
    if (!note) return;
    setBusy(true);
    setError('');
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
      setFilter(canManageQueue ? 'active' : 'all');
      await load();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`tickets-page${phone ? ' tickets-phone' : ''}`}>
      <header className="tickets-header">
        {phone && onBack ? (
          <button type="button" className="tickets-back" onClick={onBack}>{backLabel}</button>
        ) : null}
        {!phone && <div className="eyebrow">FLOOR</div>}
        <h1>Tickets</h1>
        <p>
          {canManageQueue
            ? 'Triage the store queue. Clerks file tickets and follow up on their own submissions.'
            : 'Submit a ticket, track whether it was resolved, and follow up if you still need help.'}
        </p>
      </header>

      <section className="tickets-compose" aria-label="New ticket">
        <h2>New ticket</h2>
        <div className="tickets-kinds tickets-kinds-wrap" role="group" aria-label="Ticket type">
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              className={`tickets-kind${kind === k.id ? ' active' : ''}`}
              onClick={() => setKind(k.id)}
              aria-pressed={kind === k.id}
            >
              {k.label}
            </button>
          ))}
        </div>
        <p className="tickets-hint">{KINDS.find((k) => k.id === kind)?.hint}</p>
        <label>
          What happened
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={2000}
            placeholder={kind === 'order_issue' ? 'Include order # and SKU when you can' : 'Short, specific note for whoever picks this up'}
          />
        </label>
        <div className="tickets-row-2">
          <label>
            SKU (optional)
            <input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="Floor SKU" autoCapitalize="characters" />
          </label>
          <label>
            UPC (optional)
            <input value={upc} onChange={(e) => setUpc(e.target.value)} placeholder="Barcode if you have it" inputMode="numeric" />
          </label>
        </div>
        <div className="tickets-actions">
          <button type="button" disabled={busy || !body.trim()} onClick={() => void createTicket()}>
            Submit ticket
          </button>
        </div>
      </section>

      <section className="tickets-list-card" aria-label={canManageQueue ? 'Ticket queue' : 'My tickets'}>
        <div className="tickets-item-top">
          <h2 className="tickets-section-title">{canManageQueue ? 'Queue' : 'My tickets'}</h2>
          <button type="button" className="secondary" disabled={loading || busy} onClick={() => void load()}>
            Refresh
          </button>
        </div>
        <div className="tickets-filters" role="tablist" aria-label="Filter tickets">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              className={filter === f.id ? 'active' : undefined}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        {error ? <p className="tickets-error" role="alert">{error}</p> : null}
        {loading ? <p className="tickets-empty">Loading…</p> : null}
        {!loading && rows.length === 0 ? (
          <p className="tickets-empty">{clerkView ? 'No tickets submitted yet.' : 'No tickets in this view.'}</p>
        ) : null}
        {!loading && rows.length > 0 ? (
          <ul className="tickets-list">
            {rows.map((row) => (
              <li key={row.id} className="tickets-item">
                <div className="tickets-item-top">
                  <div className="tickets-badges">
                    <span className="tickets-badge">{kindLabel(row.kind)}</span>
                    <span className={`tickets-badge status-${row.status}`}>{statusLabel(row.status, clerkView)}</span>
                  </div>
                  <small className="tickets-meta">{stamp(row.created_at)}</small>
                </div>
                <p className="tickets-body">{row.body}</p>
                <p className="tickets-meta">
                  {canManageQueue ? row.created_by_name : 'You'}
                  {row.sku ? ` · SKU ${row.sku}` : ''}
                  {row.upc ? ` · UPC ${row.upc}` : ''}
                  {row.status === 'done' && row.resolved_by_name
                    ? ` · Resolved by ${row.resolved_by_name}${row.resolved_at ? ` · ${stamp(row.resolved_at)}` : ''}`
                    : ''}
                  {row.status === 'done' && !row.resolved_by_name ? ' · Resolved' : ''}
                </p>
                {row.admin_note ? <p className="tickets-meta">Note: {row.admin_note}</p> : null}
                {(row.followups?.length ?? 0) > 0 ? (
                  <ul className="tickets-followups">
                    {row.followups!.map((fu) => (
                      <li key={fu.id}>
                        <strong>Follow-up</strong>
                        <span className="tickets-meta"> · {fu.created_by_name} · {stamp(fu.created_at)}</span>
                        <p className="tickets-body">{fu.body}</p>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {canManageQueue ? (
                  <div className="tickets-actions">
                    {row.status === 'open' ? (
                      <button type="button" className="primary" disabled={busy} onClick={() => void setStatus(row.id, 'in_progress')}>
                        Start
                      </button>
                    ) : null}
                    {row.status !== 'done' ? (
                      <button type="button" className="primary" disabled={busy} onClick={() => void setStatus(row.id, 'done')}>
                        Done
                      </button>
                    ) : null}
                    {row.status === 'done' ? (
                      <button type="button" disabled={busy} onClick={() => void setStatus(row.id, 'open')}>
                        Reopen
                      </button>
                    ) : null}
                    {row.status === 'in_progress' ? (
                      <button type="button" disabled={busy} onClick={() => void setStatus(row.id, 'open')}>
                        Back to open
                      </button>
                    ) : null}
                  </div>
                ) : row.status === 'done' ? (
                  <div className="tickets-followup-compose">
                    <label>
                      Follow up
                      <textarea
                        value={followDrafts[row.id] || ''}
                        onChange={(e) => setFollowDrafts((prev) => ({ ...prev, [row.id]: e.target.value }))}
                        maxLength={2000}
                        placeholder="Still need help? Add a follow-up — this reopens the ticket."
                      />
                    </label>
                    <div className="tickets-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={busy || !(followDrafts[row.id] || '').trim()}
                        onClick={() => void sendFollowup(row.id)}
                      >
                        Send follow-up
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
