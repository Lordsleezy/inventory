import { bulkShipIds, bulkShipSelected, bulkShippable, type BulkShipRow } from './bulkShip';

export function BulkShipBar({ rows, ids, busy, onChange, onShip }: {
  rows: BulkShipRow[];
  ids: string[];
  busy: boolean;
  onChange: (ids: string[]) => void;
  onShip: () => void;
}) {
  const total = rows.filter(bulkShippable).length;
  if (!total) return null;
  const count = bulkShipSelected(rows, ids).length;
  return (
    <div className="bulk-ship-bar">
      <label className="bulk-ship-all">
        <input type="checkbox" checked={count === total} disabled={busy} onChange={() => onChange(count === total ? [] : bulkShipIds(rows))} />
        <span>{count ? `${count} selected` : 'Select all'}</span>
      </label>
      <button type="button" className="bulk-ship-go" disabled={busy || !count} onClick={onShip}>
        {busy ? 'Saving…' : count ? `Shipped (${count})` : 'Shipped'}
      </button>
    </div>
  );
}
