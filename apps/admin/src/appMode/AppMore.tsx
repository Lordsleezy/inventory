import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import type { StaffSession } from '@floor/cloud';
import { floorFunctionUrl } from '../floorApi';
import { ListingManagerPanel } from '../ListingManagerPanel';
import { DepopSalePanel } from '../DepopSalePanel';
import { DepopLiveListingsPanel } from '../DepopLiveListingsPanel';
import { MercariSalePanel } from '../MercariSalePanel';
import { MercariLiveListingsPanel } from '../MercariLiveListingsPanel';
import { ConnectionsPage } from '../ConnectionsPage';
import { isInStoreChannel } from '../channels';
import { errText } from '../errText';
import { shortError } from './shortError';
import { BuildStamp } from '../BuildStamp';
import { loadOwnerHome } from '../ownerHome';
import { formatLabelWithPending } from '../shipCostSource';
import { liveSalesBreakdown, type LiveSalesBreakdownLine } from '../liveSalesBreakdown';
import type { ShipEstimateSettings, ShipPackage } from '../cheapestShipEstimate';
import { loadShipEstimateSettings, loadShipPackagesForSkus, skusNeedingShipEstimate } from '../liveSalesShipPackages';
import { dayPart, firstName } from '../homeGreeting';
import { liveSalesWindow } from './liveSalesRange';
import { PaulMoreDash } from './PaulMoreDash';
import { loadOpenPayoutRequests } from '../payoutRequests';

/** Needs attention moved to Inventory → Unfinished; it is not a More page. */
export type MoreId =
  | 'register'
  | 'sales'
  | 'receipts'
  | 'other'
  | 'ebay'
  | 'amazon'
  | 'tiktok'
  | 'depop'
  | 'mercari'
  | 'connections'
  | 'reports'
  | 'payouts'
  | 'withdrawals'
  | 'books'
  | 'manifests'
  | 'locations'
  | 'audit'
  | 'tickets'
  | 'insights'
  | 'dropship'
  | 'cameras'
  | 'settings'
  | 'returns'
  | 'claims'
  | 'shipping-labels';

type Props = {
  client: SupabaseClient;
  session: Session;
  storeId: string;
  fullAccess: boolean;
  ownerAccess?: boolean;
  staffSession: StaffSession | null;
  money: (n: number) => string;
  stamp: (s: string) => string;
  page: MoreId | null;
  setPage: (p: MoreId | null) => void;
  onOpenChannel: (ch: 'ebay' | 'amazon' | 'tiktok') => void;
  channelContent?: React.ReactNode;
};

function Icon(_props: { tone: string }) {
  return null;
}

function laMidnight(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  let time = Date.UTC(year, month - 1, day, 8);
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(time)).map(part => [part.type, Number(part.value)]));
    time += Date.UTC(year, month - 1, day) - Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  }
  return new Date(time).toISOString();
}
function addDays(date: string, amount: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
}

function OwnerMoreHome({
  client, session, storeId, staffSession, money, setPage, onOpenInventory,
}: {
  client: SupabaseClient;
  session: Session;
  storeId: string;
  staffSession: StaffSession | null;
  money: (n: number) => string;
  setPage: (p: MoreId) => void;
  onOpenInventory?: () => void;
}) {
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof loadOwnerHome>> | null>(null);
  const name = firstName(staffSession?.displayName, session.user.email);
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  const hello = dayPart(hour) === 'morning' ? 'Good morning' : dayPart(hour) === 'afternoon' ? 'Good afternoon' : 'Good evening';

  useEffect(() => {
    if (!storeId) return;
    let alive = true;
    void loadOwnerHome(client, session.access_token, storeId).then((next) => {
      if (alive) setSummary(next);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [client, session.access_token, storeId]);

  const links: { id: MoreId; label: string }[] = [
    { id: 'shipping-labels', label: 'Shipping labels' },
    { id: 'manifests', label: 'Manifests' },
    { id: 'locations', label: 'Locations' },
    { id: 'audit', label: 'Audit' },
    { id: 'tickets', label: 'Tickets' },
    { id: 'reports', label: 'Numbers' },
    { id: 'payouts', label: 'Payouts' },
    { id: 'books', label: 'Reports' },
    { id: 'withdrawals', label: 'Safe' },
    { id: 'cameras', label: 'Cameras' },
    { id: 'settings', label: 'Settings' },
  ];

  return (
    <>
      <p className="app-owner-hello">{hello}, {name}.</p>
      <div className="app-owner-stats">
        <div><span>Sales today</span><strong>{summary ? money(summary.salesTodayCents) : '…'}</strong></div>
        <div><span>In the safe</span><strong>{summary?.safeCents == null ? '…' : money(summary.safeCents)}</strong></div>
      </div>
      <div className="app-group">
        {onOpenInventory ? (
          <button type="button" className="app-more-link" onClick={onOpenInventory}>
            <span className="app-more-left"><Icon tone="#30d158" />Inventory</span>
            <span className="app-chevron">›</span>
          </button>
        ) : null}
        {links.map((link) => (
          <button key={link.id} type="button" className="app-more-link" onClick={() => setPage(link.id)}>
            <span className="app-more-left"><Icon tone="#fff" />{link.label}</span>
            <span className="app-chevron">›</span>
          </button>
        ))}
      </div>
    </>
  );
}

export function AppMoreHome({
  client, fullAccess, ownerAccess = false, staffSession, session, storeId, money, setPage, onOpenChannel, safeCash = false, paulUi = false, onOpenInventory,
}: Pick<Props, 'client' | 'fullAccess' | 'ownerAccess' | 'staffSession' | 'session' | 'storeId' | 'money' | 'setPage' | 'onOpenChannel'> & { safeCash?: boolean; paulUi?: boolean; onOpenInventory?: () => void }) {
  void onOpenChannel;
  void money;
  const [salesToday, setSalesToday] = useState<number | null>(null);
  const [payoutsRequested, setPayoutsRequested] = useState<number | null>(null);
  const [ticketsOpen, setTicketsOpen] = useState<number | null>(null);

  useEffect(() => {
    if (!fullAccess) return;
    let alive = true;
    void (async () => {
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
      const salesP = Promise.resolve(
        client.rpc('portal_sales', { p_from: laMidnight(day), p_to: laMidnight(addDays(day, 1)) }),
      ).then(({ data, error }) => {
        if (error) throw error;
        return Array.isArray(data)
          ? new Set((data as { ticket_key?: string }[]).map((r) => r.ticket_key).filter(Boolean)).size
          : 0;
      }).catch(() => 0);
      const payoutsP = Promise.resolve(loadOpenPayoutRequests(client))
        .then((rows) => rows.length)
        .catch(() => 0);
      const ticketsP = Promise.resolve(
        client.rpc('portal_desk_ticket_list', { p_status: 'active', p_limit: 100 }),
      ).then(({ data, error }) => {
        if (error) throw error;
        return Array.isArray(data) ? data.length : 0;
      }).catch(() => 0);
      const [sales, payouts, tickets] = await Promise.all([salesP, payoutsP, ticketsP]);
      if (!alive) return;
      setSalesToday(sales);
      setPayoutsRequested(payouts);
      setTicketsOpen(tickets);
    })();
    return () => { alive = false; };
  }, [client, fullAccess]);

  return (
    <>
      {!paulUi && (
      <div className="app-nav app-more-nav">
        <span style={{ width: 48 }} aria-hidden />
        <div className="app-nav-title">More</div>
        <span style={{ width: 48 }} aria-hidden />
      </div>
      )}

      {fullAccess ? (
        paulUi ? (
          <PaulMoreDash
            salesToday={salesToday}
            payoutsRequested={payoutsRequested}
            ticketsOpen={ticketsOpen}
            setPage={setPage}
            onOpenInventory={onOpenInventory}
          />
        ) : (
        <>
          <div className="app-group">
            <button type="button" className="app-more-link" onClick={() => setPage('sales')}>
              <span className="app-more-left"><Icon tone="#30d158" />Live sales</span>
              <span className="app-more-right">{salesToday ?? '…'}<span className="app-chevron">›</span></span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('receipts')}>
              <span className="app-more-left"><Icon tone="#ffd60a" />Receipts</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('register')}>
              <span className="app-more-left"><Icon tone="#0a84ff" />Register</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('withdrawals')}>
              <span className="app-more-left"><Icon tone="#8e8e93" />Safe</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('reports')}>
              <span className="app-more-left"><Icon tone="#30d158" />Numbers</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('payouts')}>
              <span className="app-more-left"><Icon tone="#bf5af2" />Payouts</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('books')}>
              <span className="app-more-left"><Icon tone="#ff9f0a" />Reports</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('locations')}>
              <span className="app-more-left"><Icon tone="#30d158" />Locations</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('audit')}>
              <span className="app-more-left"><Icon tone="#ffd60a" />Audit</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('tickets')}>
              <span className="app-more-left"><Icon tone="#64d2ff" />Tickets</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('shipping-labels')}>
              <span className="app-more-left"><Icon tone="#8e8e93" />Shipping labels</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('returns')}>
              <span className="app-more-left"><Icon tone="#8e8e93" />Returns</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('claims')}>
              <span className="app-more-left"><Icon tone="#8e8e93" />Claims</span>
              <span className="app-chevron">›</span>
            </button>
            <button type="button" className="app-more-link" onClick={() => setPage('other')}>
              <span className="app-more-left"><Icon tone="#8e8e93" />Other</span>
              <span className="app-chevron">›</span>
            </button>
          </div>
        </>
        )
      ) : ownerAccess ? (
        <OwnerMoreHome
          client={client}
          session={session}
          storeId={storeId}
          staffSession={staffSession}
          money={money}
          setPage={setPage}
          onOpenInventory={onOpenInventory}
        />
      ) : staffSession ? (
        <div className="app-group">
          {onOpenInventory ? (
            <button type="button" className="app-more-link" onClick={onOpenInventory}>
              <span className="app-more-left"><Icon tone="#30d158" />Inventory</span>
              <span className="app-chevron">›</span>
            </button>
          ) : null}
          <button type="button" className="app-more-link" onClick={() => setPage('shipping-labels')}>
            <span className="app-more-left"><Icon tone="#8e8e93" />Shipping labels</span>
            <span className="app-chevron">›</span>
          </button>
          <button type="button" className="app-more-link" onClick={() => setPage('audit')}>
            <span className="app-more-left"><Icon tone="#ffd60a" />Audit</span>
            <span className="app-chevron">›</span>
          </button>
          <button type="button" className="app-more-link" onClick={() => setPage('tickets')}>
            <span className="app-more-left"><Icon tone="#64d2ff" />Tickets</span>
            <span className="app-chevron">›</span>
          </button>
          {safeCash ? (
            <>
              <button type="button" className="app-more-link" onClick={() => setPage('withdrawals')}>
                <span className="app-more-left"><Icon tone="#8e8e93" />Safe</span>
                <span className="app-chevron">›</span>
              </button>
              <button type="button" className="app-more-link" onClick={() => setPage('receipts')}>
                <span className="app-more-left"><Icon tone="#ffd60a" />Receipts</span>
                <span className="app-chevron">›</span>
              </button>
            </>
          ) : null}
          <button type="button" className="app-more-link" onClick={() => setPage('settings')}>
            <span className="app-more-left"><Icon tone="#8e8e93" />Settings</span>
            <span className="app-chevron">›</span>
          </button>
        </div>
      ) : null}

      <p className="app-footer-count">{staffSession?.displayName || session.user.email}</p>
      <BuildStamp />
    </>
  );
}

/** Everything that used to sit on More home, now one tap behind Other. */
export function AppMoreOther({
  client, session, setPage, onOpenChannel, onBack,
}: {
  client: SupabaseClient;
  session: Session;
  setPage: (p: MoreId) => void;
  onOpenChannel: (ch: 'ebay' | 'amazon' | 'tiktok') => void;
  onBack: () => void;
}) {
  const [ebayN, setEbayN] = useState('…');
  const [amazonN, setAmazonN] = useState('…');
  const [tiktokN, setTiktokN] = useState('Connect');
  const [depopN, setDepopN] = useState('…');
  const [sync, setSync] = useState('…');

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const token = session.access_token;
        const headers = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };
        const post = (body: Record<string, unknown>) =>
          fetch(floorFunctionUrl('listing-manager'), {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          }).then((r) => r.json().catch(() => ({})));
        const [ebay, amazon, tiktok, meta] = await Promise.all([
          post({ action: 'board_catalog', channel: 'ebay' }),
          post({ action: 'board_catalog', channel: 'amazon' }),
          post({ action: 'board_catalog', channel: 'tiktok' }),
          post({ action: 'sync_meta' }),
        ]);
        if (!alive) return;
        if (ebay?.listed) setEbayN(String(ebay.listed.length));
        const syncedAt = ebay?.last_synced?.at || meta?.last_synced?.ebay?.at;
        if (syncedAt) {
          const mins = Math.max(0, Math.round((Date.now() - new Date(syncedAt).getTime()) / 60000));
          setSync(mins < 1 ? 'Just now' : `${mins} min ago`);
        }
        if (amazon?.connected === false) setAmazonN('Connect');
        else if (amazon?.listed) setAmazonN(String(amazon.listed.length));
        setTiktokN(tiktok?.connected === false ? 'Connect' : String(tiktok?.listed?.length ?? 0));
      } catch { /* ignore */ }
      try {
        const depopLive = await client.rpc('portal_depop_live_listings');
        if (!alive) return;
        if (!depopLive.error) setDepopN(String(((depopLive.data || []) as unknown[]).length));
        else setDepopN('Live');
      } catch {
        if (alive) setDepopN('Live');
      }
    })();
    return () => { alive = false; };
  }, [client, session.access_token]);

  return (
    <div className="app-stack">
      <div className="app-nav">
        <button type="button" onClick={onBack}>‹ More</button>
        <div className="app-nav-title">Other</div>
        <button type="button" style={{ visibility: 'hidden' }}>·</button>
      </div>

      <p className="app-section-label">Sell online</p>
      <div className="app-group">
        <button type="button" className="app-more-link" onClick={() => onOpenChannel('ebay')}>
          <span className="app-more-left"><Icon tone="#0a84ff" />eBay</span>
          <span className="app-more-right">{ebayN}<span className="app-chevron">›</span></span>
        </button>
        <button type="button" className="app-more-link" onClick={() => onOpenChannel('amazon')}>
          <span className="app-more-left"><Icon tone="#ff9f0a" />Amazon</span>
          <span className="app-more-right">{amazonN}<span className="app-chevron">›</span></span>
        </button>
        <button type="button" className="app-more-link" onClick={() => onOpenChannel('tiktok')}>
          <span className="app-more-left"><Icon tone="#64d2ff" />TikTok</span>
          <span className="app-more-right">{tiktokN}<span className="app-chevron">›</span></span>
        </button>
        <button type="button" className="app-more-link" onClick={() => setPage('depop')}>
          <span className="app-more-left"><Icon tone="#bf5af2" />Depop</span>
          <span className="app-more-right">{depopN}<span className="app-chevron">›</span></span>
        </button>
        <button type="button" className="app-more-link" onClick={() => setPage('connections')}>
          <span className="app-more-left"><Icon tone="#8e8e93" />Connections & sync</span>
          <span className="app-more-right">{sync}<span className="app-chevron">›</span></span>
        </button>
      </div>

      <p className="app-section-label">Other tools</p>
      <div className="app-group">
        <button type="button" className="app-more-link" onClick={() => setPage('dropship')}>
          <span className="app-more-left"><Icon tone="#8e8e93" />Dropship</span>
          <span className="app-chevron">›</span>
        </button>
        <button type="button" className="app-more-link" onClick={() => setPage('insights')}>
          <span className="app-more-left"><Icon tone="#5e5ce6" />Insights</span>
          <span className="app-chevron">›</span>
        </button>
      </div>

      <p className="app-section-label">Inventory records</p>
      <div className="app-group">
        <button type="button" className="app-more-link" onClick={() => setPage('manifests')}>
          <span className="app-more-left"><Icon tone="#ff9f0a" />Manifests</span>
          <span className="app-chevron">›</span>
        </button>
      </div>

      <div className="app-group">
        <button type="button" className="app-more-link" onClick={() => setPage('settings')}>
          <span className="app-more-left"><Icon tone="#636366" />Settings</span>
          <span className="app-chevron">›</span>
        </button>
      </div>
    </div>
  );
}

function liveChannelLabel(channel: string | null | undefined) {
  return isInStoreChannel(channel) ? 'In store' : (channel || 'online');
}

export function AppLiveSales({ client, storeId, money, stamp, onBack }: {
  client: SupabaseClient; storeId: string; money: (n: number) => string; stamp: (s: string) => string; onBack: () => void;
}) {
  const [range, setRange] = useState<'today' | 'week' | 'month'>('today');
  const [rows, setRows] = useState<LiveSalesBreakdownLine[]>([]);
  const [shipPkgs, setShipPkgs] = useState<Record<string, ShipPackage>>({});
  const [shipSettings, setShipSettings] = useState<ShipEstimateSettings>({});
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = !!1; // pragma: allowlist secret
    void (async () => {
      try {
        const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
        const { start, endExclusive } = liveSalesWindow(range, today);
        const { data, error: e } = await client.rpc('portal_sales', {
          p_from: laMidnight(start),
          p_to: laMidnight(endExclusive),
        });
        if (e) throw e;
        if (!alive) return;
        const nextRows = (data || []) as LiveSalesBreakdownLine[];
        setRows(nextRows);
        const skus = skusNeedingShipEstimate(nextRows);
        const [pkgs, settings] = await Promise.all([
          skus.length ? loadShipPackagesForSkus(client, skus) : Promise.resolve({} as Record<string, ShipPackage>),
          storeId ? loadShipEstimateSettings(client, storeId) : Promise.resolve({} as ShipEstimateSettings),
        ]);
        if (!alive) return;
        setShipPkgs(pkgs);
        setShipSettings(settings);
      } catch (e) {
        if (alive) setError(shortError(errText(e)));
      }
    })();
    return () => { alive = !!0; }; // pragma: allowlist secret
  }, [client, range, storeId]);

  const summary = useMemo(() => liveSalesBreakdown(rows, shipPkgs, shipSettings), [rows, shipPkgs, shipSettings]);
  const cardFees = summary.processingFees || summary.cardFees;
  const costLabel = summary.itemCost == null
    ? (summary.pendingCost ? `${summary.pendingCost} pending` : '—')
    : money(summary.itemCost);

  return (
    <div className="app-stack live-sales-screen">
      <div className="app-nav">
        <button type="button" onClick={onBack}>‹ More</button>
        <div className="app-nav-title">Live sales</div>
        <button type="button" style={{ visibility: 'hidden' }}>·</button>
      </div>
      <div className="app-segment">
        {([['today', 'Today'], ['week', 'This week'], ['month', 'This month']] as const).map(([id, label]) => (
          <button key={id} type="button" className={range === id ? 'active' : ''} onClick={() => setRange(id)}>{label}</button>
        ))}
      </div>
      <div className="app-stat-grid cols-2">
        <div><span>Orders</span><strong>{summary.orders}</strong></div>
        <div><span>Sales</span><strong>{money(summary.sales)}</strong></div>
      </div>
      <div className="app-group live-sales-breakdown">
        <div className="app-kv"><span>Cost</span><strong>{costLabel}</strong></div>
        <div className="app-kv"><span>Marketplace fees</span><strong>{money(summary.marketplaceFees)}</strong></div>
        <div className="app-kv"><span>Card fees</span><strong>{money(cardFees)}</strong></div>
        <div className="app-kv"><span>Tax collected</span><strong>{money(summary.taxCollected)}</strong></div>
        <div className="app-kv">
          <span>Shipping labels</span>
          <strong>{formatLabelWithPending(money, summary.shippingCost, summary.pendingLabelCredit)}</strong>
        </div>
        <div className="app-kv">
          <span>Est. shipping</span>
          <strong>
            {money(summary.estShippingCost)}
            {summary.estShippingOrders > 0 ? ` · ${summary.estShippingOrders} unlabeled` : ''}
          </strong>
        </div>
        <div className="app-kv">
          <span>Estimated profit after labels</span>
          <strong>{summary.estProfitAfterLabels == null ? 'Pending cost' : money(summary.estProfitAfterLabels)}</strong>
        </div>
        <div className="app-kv"><span>Buyer shipping</span><strong>{money(summary.buyerShipping)}</strong></div>
        <div className="app-kv"><span>Profit on buyer shipping</span><strong>{money(summary.buyerShipProfit)}</strong></div>
        <div className="app-kv">
          <span>Estimated true profit after estimated shipping</span>{/* pragma: allowlist secret */}
          <strong>{summary.estCombinedProfitAfterShipping == null ? 'Pending cost' : money(summary.estCombinedProfitAfterShipping)}</strong>
        </div>
      </div>
      {error && <p className="app-inline-error">{error}</p>}
      <div className="app-group">
        {summary.list.length === 0 && <div className="app-empty-row">No sales in this range</div>}
        {summary.list.map((t) => (
          <div key={t.key} className="app-row" style={{ cursor: 'default' }}>
            <span className="app-row-text">
              <strong>{money(t.total)} · {liveChannelLabel(t.channel)}</strong>
              <small>{stamp(t.at)}{t.who ? ` · ${t.who}` : ''}</small>
              <small className="live">Pulled everywhere</small>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AppConnections({ accessToken, onBack, backLabel = 'More' }: {
  client: SupabaseClient; accessToken: string; money: (n: number) => string; stamp: (s: string) => string; onBack: () => void; backLabel?: string;
}) {
  return (
    <div className="app-stack">
      <div className="app-nav">
        <button type="button" onClick={onBack}>‹ {backLabel}</button>
        <div className="app-nav-title">Connections & sync</div>
        <button type="button" style={{ visibility: 'hidden' }}>·</button>
      </div>
      <ConnectionsPage accessToken={accessToken} standalone />
    </div>
  );
}

export function AppReportsNative({ onBack, children, title = 'Reports', backLabel = 'More', action, onAction }: {
  onBack: () => void;
  children: ReactNode;
  title?: string;
  backLabel?: string;
  action?: 'add' | 'download' | 'owner' | 'calendar';
  onAction?: () => void;
}) {
  const actionLabel = action === 'add' ? '+' : action === 'download' ? '↓' : action === 'owner' ? 'Owner payout' : action === 'calendar' ? 'cal' : null;
  const actionAria = action === 'add' ? 'Add expense' : action === 'download' ? 'Download report' : action === 'owner' ? 'Owner payout' : action === 'calendar' ? 'Pick a day, week, or month' : undefined;
  return (
    <div className="app-stack">
      <div className="app-nav">
        <button type="button" onClick={onBack}>‹ {backLabel}</button>
        <div className="app-nav-title">{title}</div>
        {actionLabel
          ? <button type="button" className={action === 'owner' ? 'app-nav-text-action' : undefined} aria-label={actionAria} onClick={onAction}>{action === 'calendar' ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden={!!1 /* pragma: allowlist secret */}><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 2v6m10-6v6M3 11h18"/></svg>
          ) : actionLabel}</button>
          : <button type="button" style={{ visibility: 'hidden' }}>·</button>}
      </div>
      <div className="app-embed-soft app-reports">
        {children}
      </div>
    </div>
  );
}

export function AppDepopNative({ client, accessToken, money, onBack, backLabel = 'More' }: {
  client: SupabaseClient; accessToken: string; money: (n: number) => string; onBack: () => void; backLabel?: string;
}) {
  const [tab, setTab] = useState<'listed'|'sales'|'manage'>('listed');
  return (
    <div className="app-stack">
      <div className="app-nav">
        <button type="button" onClick={onBack}>‹ {backLabel}</button>
        <div className="app-nav-title">Depop</div>
        <button type="button" style={{ visibility: 'hidden' }}>+</button>
      </div>
      <div className="app-embed-soft">
        <nav className="depop-tabs" aria-label="Depop sections">
          <button type="button" aria-current={tab==='listed'?'page':undefined} onClick={()=>setTab('listed')}>Listed</button>
          <button type="button" aria-current={tab==='sales'?'page':undefined} onClick={()=>setTab('sales')}>Sales</button>
          <button type="button" aria-current={tab==='manage'?'page':undefined} onClick={()=>setTab('manage')}>Manage</button>
        </nav>
        {tab==='listed'&&<DepopLiveListingsPanel client={client} money={money} variant="app" />}
        {tab==='sales'&&<DepopSalePanel client={client} money={money} variant="app" />}
        {tab==='manage'&&<ListingManagerPanel accessToken={accessToken} money={money} channel="depop" channelLocked />}
      </div>
    </div>
  );
}

export function AppMercariNative({ client, accessToken, money, onBack, backLabel = 'More' }: {
  client: SupabaseClient; accessToken: string; money: (n: number) => string; onBack: () => void; backLabel?: string;
}) {
  const [tab, setTab] = useState<'listed'|'sales'|'manage'>('listed');
  return (
    <div className="app-stack">
      <div className="app-nav">
        <button type="button" onClick={onBack}>‹ {backLabel}</button>
        <div className="app-nav-title">Mercari</div>
        <button type="button" style={{ visibility: 'hidden' }}>+</button>
      </div>
      <div className="app-embed-soft">
        <nav className="depop-tabs" aria-label="Mercari sections">
          <button type="button" aria-current={tab==='listed'?'page':undefined} onClick={()=>setTab('listed')}>Listed</button>
          <button type="button" aria-current={tab==='sales'?'page':undefined} onClick={()=>setTab('sales')}>Sales</button>
          <button type="button" aria-current={tab==='manage'?'page':undefined} onClick={()=>setTab('manage')}>Manage</button>
        </nav>
        {tab==='listed'&&<MercariLiveListingsPanel client={client} money={money} variant="app" />}
        {tab==='sales'&&<MercariSalePanel client={client} money={money} variant="app" />}
        {tab==='manage'&&<ListingManagerPanel accessToken={accessToken} money={money} channel="mercari" channelLocked />}
      </div>
    </div>
  );
}

export function AppSettingsNative({
  client, fullAccess, staffSession, session, settingsSlot, onBack, backLabel = 'More', deskLabel,
}: {
  client: SupabaseClient;
  fullAccess: boolean;
  staffSession: StaffSession | null;
  session: Session;
  settingsSlot: React.ReactNode;
  /** Omit when Settings is a root tab (associates). */
  onBack?: () => void;
  backLabel?: string;
  deskLabel?: string;
}) {
  void fullAccess;
  return (
    <div className="app-stack">
      <div className="app-nav">
        {onBack
          ? <button type="button" onClick={onBack}>‹ {backLabel}</button>
          : <button type="button" style={{ visibility: 'hidden' }}>·</button>}
        <div className="app-nav-title">Settings</div>
        <button type="button" style={{ visibility: 'hidden' }}>·</button>
      </div>
      <div className="app-embed-soft">{settingsSlot}</div>
      <button type="button" className="app-primary" onClick={() => {
        if (window.confirm('Restart Floor? Unsaved form edits will be lost. Preserved interrupted saves remain recoverable.')) window.location.reload();
      }}>Restart app</button>
      <button
        type="button"
        className="app-primary"
        style={{ background: '#1c1c1e', color: '#ff453a' }}
        onClick={() => void client.auth.signOut({ scope: 'local' })}
      >
        Sign out
      </button>
      <p className="app-footer-count">{staffSession?.displayName || session.user.email}{deskLabel ? ` · ${deskLabel}` : ''}</p>
      <BuildStamp />
    </div>
  );
}
