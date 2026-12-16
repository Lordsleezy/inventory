import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { errText } from './errText';
import { ClerkGuideGate } from './ClerkGuideGate';
import { TICKETS_GUIDE } from './clerkGuides';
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
};

const KINDS: { id: DeskTicketKind; label: string; hint: string }[] = [
  { id: 'cant_scan', label: "Can't scan", hint: 'Barcode or label will not scan' },
  { id: 'technical', label: 'Technical', hint: 'App, printer, register, or network' },
  { id: 'order_issue', label: 'Order issue', hint: 'Fulfillment, pack, label, or shipping' },
  { id: 'receive_issue', label: 'Receive issue', hint: 'Receiving or identify problems' },
  { id: 'inventory_issue', label: 'Inventory issue', hint: 'Wrong stock, missing unit, bad data' },
  { id: 'location_issue', label: 'Location issue', hint: 'Bay, bin, or put-away problem' },
  { id: 'audit_issue', label: 'Audit issue', hint: 'Count walk stuck or wrong' },
  { id: 'register_issue', label: 'Register issue', hint: 'Sale, payment, or drawer problem' },
  { id: 'other', label: 'Other', hint: 'Use when nothing else fits' },
];

const FILTERS: { id: DeskTicketFilter; label: string }[] = [
  { id: 'active', label: 'Open' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'done', label: 'Done' },
  { id: 'all', label: 'All' },
];

function kindLabel(kind: DeskTicketKind) {
  return KINDS.find((k) => k.id === kind)?.label || kind;
}

function statusLabel(status: DeskTicketStatus) {
  if (status === 'in_progress') return 'In progress';
  if (status === 'done') return 'Done';
  return 'Open';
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

export function TicketsPage({
  client,
  variant = 'desktop',
  onBack,
  backLabel = 'More',
  refreshKey = 0,
  onPullReady,
  requireGuide = false,
}: Props) {
  const phone = variant === 'app';
  const [showGuide, setShowGuide] = useState(requireGuide);
  const [filter, setFilter] = useState<DeskTicketFilter>('active');
  const [rows, setRows] = useState<DeskTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [kind, setKind] = useState<DeskTicketKind>('order_issue');
  const [body, setBody] = useState('');
  const [sku, setSku] = useState('');
  const [upc, setUpc] = useState('');

  const load = useCallback(async () => {
    setError('');
    setLoading(true);
    try {
      const { data, error: rpcError } = await client.rpc('portal_desk_ticket_list', {
        p_status: filter,
        p_limit: 100,
      });
      if (rpcError) throw rpcError;
      setRows(Array.isArray(data) ? (data as DeskTicket[]) : []);
    } catch (err) {
      setError(friendly(err));
      setRows([]);
    } finally {
      setLoading(false);
      onPullReady?.();
    }
  }, [client, filter, onPullReady]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (showGuide) {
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
      setFilter('active');
      await load();
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(id: string, status: DeskTicketStatus) {
    if (busy) return;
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

  return (
    <div className={`tickets-page${phone ? ' tickets-phone' : ''}`}>
      <header className="tickets-header">
        {phone && onBack ? (
          <button type="button" className="tickets-back" onClick={onBack}>{backLabel}</button>
        ) : null}
        {!phone && <div className="eyebrow">FLOOR</div>}
        <h1>Tickets</h1>
        <p>File the right issue type so the floor can clear it fast. Everyone on the store sees the open queue.</p>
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

      <section className="tickets-list-card" aria-label="Ticket queue">
        <div className="tickets-item-top">
          <h2 className="tickets-section-title">Queue</h2>
          <button type="button" className="secondary" disabled={loading || busy} onClick={() => void load()}>
            Refresh
          </button>
        </div>
        <div className="tickets-filters" role="tablist" aria-label="Filter tickets">
          {FILTERS.map((f) => (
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
        {!loading && rows.length === 0 ? <p className="tickets-empty">No tickets in this view.</p> : null}
        {!loading && rows.length > 0 ? (
          <ul className="tickets-list">
            {rows.map((row) => (
              <li key={row.id} className="tickets-item">
                <div className="tickets-item-top">
                  <div className="tickets-badges">
                    <span className="tickets-badge">{kindLabel(row.kind)}</span>
                    <span className={`tickets-badge status-${row.status}`}>{statusLabel(row.status)}</span>
                  </div>
                  <small className="tickets-meta">{stamp(row.created_at)}</small>
                </div>
                <p className="tickets-body">{row.body}</p>
                <p className="tickets-meta">
                  {row.created_by_name}
                  {row.sku ? ` · SKU ${row.sku}` : ''}
                  {row.upc ? ` · UPC ${row.upc}` : ''}
                  {row.status === 'done' && row.resolved_by_name ? ` · Done by ${row.resolved_by_name}` : ''}
                </p>
                {row.admin_note ? <p className="tickets-meta">Note: {row.admin_note}</p> : null}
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
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
