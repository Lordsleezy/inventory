/** Ops brick payloads from portal_active_ops_brick / schedule helpers. */

export type OpsBrick = {
  key: string;
  title: string;
  body: string;
  due_at: string;
  renew_days: number;
};

export function parseOpsBrick(raw: unknown): OpsBrick | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const key = String(row.key || '').trim();
  if (!key) return null;
  const due = String(row.due_at || '').trim();
  if (!due) return null;
  return {
    key,
    title: String(row.title || 'Floor reminder').trim() || 'Floor reminder',
    body: String(row.body || 'Acknowledge to continue using Floor.').trim(),
    due_at: due,
    renew_days: Math.max(1, Math.round(Number(row.renew_days) || 45)),
  };
}

/** eBay markdown sales max out at 45 days — default renew window. */
export const EBAY_MARKDOWN_RENEW_DAYS = 45;

export const EBAY_MARKDOWN_BRICK_KEY = 'ebay_markdown_renewal';

export function ebayMarkdownBrickCopy(endsAtIso: string): { title: string; body: string } {
  const when = (() => {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(endsAtIso));
    } catch {
      return endsAtIso;
    }
  })();
  return {
    title: 'Renew eBay MSRP markdown sale',
    body:
      `The eBay “list at MSRP / sale at your price” markdown window ended (or is due) around ${when} Pacific. ` +
      `eBay only allows ~${EBAY_MARKDOWN_RENEW_DAYS}-day markdowns, so Floor is locked until you renew the sale ` +
      `in Seller Hub / Discounts Manager (or re-run the Floor apply), then tap OK. ` +
      `Acknowledging schedules the next reminder ${EBAY_MARKDOWN_RENEW_DAYS} days out.`,
  };
}
