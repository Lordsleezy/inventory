import { orderPackPick, type PackPickOrder } from './orderDisplay';

/** Loud pack callout. The count has to be the first thing on the order. */
export function PackGrabBadge({ order, className = '' }: { order: PackPickOrder; className?: string }) {
  const pick = orderPackPick(order);
  if (!pick) return null;
  return (
    <span
      className={`pack-grab-badge ${className}`.trim()}
      role="status"
      aria-label={`Grab ${pick.pull} of SKU ${pick.parentSku}`}
    >
      <span className="pack-grab-badge-verb">Grab</span>
      <strong className="pack-grab-badge-n">{pick.pull}</strong>
      <span className="pack-grab-badge-sku">SKU {pick.parentSku}</span>
    </span>
  );
}
