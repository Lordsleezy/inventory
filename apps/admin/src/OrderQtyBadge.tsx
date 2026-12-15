import { orderLineQty } from './orderDisplay';

type Props = {
  qty: number | null | undefined;
  /** Default "Ship N" — use "Pack N" on packaged / ship-verify when clearer. */
  verb?: 'Ship' | 'Pack' | 'Pick';
  className?: string;
};

/** Loud multi-qty marker so ×2 cannot hide in title fine print. */
export function OrderQtyBadge({ qty, verb = 'Ship', className = '' }: Props) {
  const n = orderLineQty(qty);
  if (n == null) return null;
  return (
    <span className={`app-order-qty-badge ${className}`.trim()} role="status" aria-label={`${verb} ${n} of this item`}>
      <strong className="app-order-qty-badge-x">×{n}</strong>
      <span className="app-order-qty-badge-words">{verb} {n}</span>
    </span>
  );
}
