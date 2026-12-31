import { clerkLabelBuyer, clerkLabelItem, type ClerkLabelOrder, type ClerkLabelShipment } from './clerkLabel';

export function ClerkLabelCard<T extends ClerkLabelOrder>({ shipment, busy, moving, onNext }: {
  shipment: ClerkLabelShipment<T>;
  busy: boolean;
  moving: boolean;
  onNext: () => void;
}) {
  const buyer = clerkLabelBuyer(shipment.items);
  return (
    <div className="clerk-label-card">
      <div className="clerk-label-copy">
        <strong className="clerk-label-buyer">{buyer}</strong>
        {shipment.items.map((o) => <span key={o.id} className="clerk-label-item">{clerkLabelItem(o)}</span>)}
      </div>
      <button type="button" className="clerk-label-next" disabled={busy} aria-label={`Next: move ${buyer} to Pack`} onClick={onNext}>
        {moving ? '…' : 'Next'}
      </button>
    </div>
  );
}
