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
