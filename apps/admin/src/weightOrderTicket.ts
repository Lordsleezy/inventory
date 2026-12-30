export type WeightTicketReason = 'condition' | 'missing';

export const WEIGHT_TICKET_REASONS: { id: WeightTicketReason; label: string }[] = [
  { id: 'condition', label: 'Not in the condition it says' },
  { id: 'missing', label: "Can't find it" },
];

export function weightTicketBody(opts: {
  reason: WeightTicketReason;
  orderId: string;
  sku: string;
  title?: string | null;
  note?: string;
}) {
  const reason = WEIGHT_TICKET_REASONS.find((row) => row.id === opts.reason)?.label || opts.reason;
  const lines = [
    `Need weight · ${reason}`,
    `Order ${opts.orderId}`,
    opts.sku ? `SKU ${opts.sku}` : '',
    opts.title ? opts.title : '',
    (opts.note || '').trim(),
  ].filter(Boolean);
  return lines.join('\n');
}

/** One open need-weight ticket. Clerks only receive order_id. */
export type WeightReview = {
  order_id: string;
  ticket_id?: string;
  body?: string;
  created_by_name?: string | null;
  created_at?: string | null;
  followups?: { id?: string; body: string; created_by_name?: string | null; created_at?: string | null }[];
};

/** Split a need-weight ticket back into the reason and the clerk's note. */
export function parseWeightTicket(body: string | null | undefined, titles: (string | null | undefined)[] = []) {
  const lines = String(body || '').split('\n');
  const reason = (lines[0] || '').replace(/^Need weight · /, '').trim() || 'Ticket submitted';
  let rest = lines.slice(2);
  if (rest[0]?.startsWith('SKU ')) rest = rest.slice(1);
  const known = titles.map((t) => String(t || '')).filter(Boolean);
  if (rest.length && known.length) {
    const text = rest.join('\n');
    const hit = known.find((t) => text === t || text.startsWith(`${t}\n`));
    // The form always writes the title line when the order has one, even if it changed since.
    rest = hit ? text.slice(hit.length).split('\n').slice(1) : rest.slice(1);
  }
  return { reason, note: rest.join('\n').trim() };
}

/** Attach open need-weight tickets to their orders. */
export function withWeightReviews<T>(orders: T, reviews: WeightReview[]): T {
  if (!Array.isArray(orders) || !reviews.length) return orders;
  const byOrder = new Map<string, WeightReview[]>();
  for (const review of reviews) {
    const id = String(review?.order_id || '');
    if (!id) continue;
    byOrder.set(id, [...(byOrder.get(id) || []), review]);
  }
  return orders.map((order: { id?: string }) => {
    const held = byOrder.get(String(order?.id || ''));
    return held ? { ...order, weight_reviews: held } : order;
  }) as T;
}
