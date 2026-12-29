import type { MoreId } from './AppMore';

type Props = {
  salesToday: number | null;
  payoutsRequested: number | null;
  ticketsOpen: number | null;
  setPage: (p: MoreId) => void;
  onOpenInventory?: () => void;
};

/** Paul More: grouped ops dashboard, not a flat Settings list. */
export function PaulMoreDash({
  salesToday,
  payoutsRequested,
  ticketsOpen,
  setPage,
  onOpenInventory,
}: Props) {
  const go = (id: MoreId) => () => setPage(id);
  const payoutStrong =
    payoutsRequested == null ? '…' : payoutsRequested > 0 ? 'Requested' : 'None';
  const payoutHint =
    payoutsRequested == null
      ? '…'
      : payoutsRequested > 0
        ? 'payouts requested'
        : 'no payouts requested';

  return (
    <div className="paul-more">
      <header className="paul-more-head">
        <p className="paul-home-brand">Floor</p>
        <h1>More</h1>
        <p className="paul-more-sub">Money, stock, and tools.</p>
      </header>

      <section className="paul-more-section">
        <h2 className="paul-more-section-title">Today</h2>
        <div className="paul-more-hero-row paul-more-hero-row-3">
          <button type="button" className="paul-more-hero" onClick={go('sales')}>
            <span>Live sales</span>
            <strong>{salesToday == null ? '…' : salesToday}</strong>
            <small>sales today</small>
          </button>
          <button type="button" className="paul-more-hero" onClick={go('payouts')}>
            <span>Payouts</span>
            <strong className="paul-more-hero-status">{payoutStrong}</strong>
            <small>{payoutHint}</small>
          </button>
          <button type="button" className="paul-more-hero" onClick={go('tickets')}>
            <span>Tickets</span>
            <strong>{ticketsOpen == null ? '…' : ticketsOpen}</strong>
            <small>open</small>
          </button>
        </div>
      </section>

      <section className="paul-more-section">
        <h2 className="paul-more-section-title">Money</h2>
        <div className="paul-more-list">
          {[
            { id: 'receipts' as const, label: 'Receipts', hint: 'Sold & reprints' },
            { id: 'withdrawals' as const, label: 'Safe', hint: 'Cash & channel balances' },
            { id: 'reports' as const, label: 'Numbers', hint: 'Profit, fees, tax' },
            { id: 'books' as const, label: 'Reports', hint: 'Month close' },
          ].map((row) => (
            <button key={row.id} type="button" className="paul-more-row" onClick={go(row.id)}>
              <span className="paul-more-row-copy">
                <strong>{row.label}</strong>
                <small>{row.hint}</small>
              </span>
              <span className="paul-more-tile-chevron" aria-hidden>›</span>
            </button>
          ))}
        </div>
      </section>

      <section className="paul-more-section">
        <h2 className="paul-more-section-title">Floor</h2>
        <div className="paul-more-list">
          {onOpenInventory ? (
            <button type="button" className="paul-more-row" onClick={onOpenInventory}>
              <span className="paul-more-row-copy">
                <strong>Inventory</strong>
                <small>Units on hand</small>
              </span>
              <span className="paul-more-tile-chevron" aria-hidden>›</span>
            </button>
          ) : null}
          {[
            { id: 'register' as const, label: 'Register', hint: 'Point of sale' },
            { id: 'shipping-labels' as const, label: 'Shipping labels', hint: 'Cheapest Pirate Ship label' },
            { id: 'locations' as const, label: 'Locations', hint: 'Bays & bins' },
            { id: 'audit' as const, label: 'Audit', hint: 'Count the floor' },
            { id: 'returns' as const, label: 'Returns', hint: 'Open & closed' },
          ].map((row) => (
            <button key={row.id} type="button" className="paul-more-row" onClick={go(row.id)}>
              <span className="paul-more-row-copy">
                <strong>{row.label}</strong>
                <small>{row.hint}</small>
              </span>
              <span className="paul-more-tile-chevron" aria-hidden>›</span>
            </button>
          ))}
        </div>
      </section>

      <section className="paul-more-section">
        <h2 className="paul-more-section-title">Support</h2>
        <div className="paul-more-list">
          <button type="button" className="paul-more-row" onClick={go('tickets')}>
            <span className="paul-more-row-copy">
              <strong>Tickets</strong>
              <small>Can’t scan & tech</small>
            </span>
            <span className="paul-more-tile-chevron" aria-hidden>›</span>
          </button>
          <button type="button" className="paul-more-row" onClick={go('claims')}>
            <span className="paul-more-row-copy">
              <strong>Claims</strong>
              <small>USPS lost & damaged</small>
            </span>
            <span className="paul-more-tile-chevron" aria-hidden>›</span>
          </button>
          <button type="button" className="paul-more-row" onClick={go('other')}>
            <span className="paul-more-row-copy">
              <strong>Other</strong>
              <small>Channels, dropship, settings</small>
            </span>
            <span className="paul-more-tile-chevron" aria-hidden>›</span>
          </button>
        </div>
      </section>
    </div>
  );
}
