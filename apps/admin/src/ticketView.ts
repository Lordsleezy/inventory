/** Reads a stored ticket body into the parts a person needs to see. */

export type TicketView = {
  /** What went wrong. */
  headline: string;
  /** Where it was reported, e.g. "Verify weight". */
  source: string;
  note: string;
  itemTitle: string;
  sku: string;
  orderId: string;
  /** True when the body came from the Verify weight ticket form. */
  fromWeight: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REASON_HEADLINE: Record<string, string> = {
  'not in the condition it says': 'Condition doesn’t match the listing',
  "can't find it": 'Can’t find the item',
};

const CHANNEL: Record<string, string> = {
  website: 'Website', ebay: 'eBay', amazon: 'Amazon', tiktok: 'TikTok', whatnot: 'Whatnot', depop: 'Depop',
  mercari: 'Mercari', vendoo: 'Vendoo', facebook: 'Facebook', poshmark: 'Poshmark', etsy: 'Etsy', other: 'Other',
};

export function ticketChannel(channel?: string | null) {
  const key = String(channel || '').trim().toLowerCase();
  if (!key) return 'Website';
  return CHANNEL[key] || String(channel).trim();
}

/** Order number people recognize. Internal ids never show. */
export function ticketOrderNumber(orderNo: string | null | undefined, orderId: string) {
  const no = String(orderNo || '').trim();
  if (no) return no;
  return UUID.test(orderId) ? '' : orderId;
}

function cleanSku(sku?: string | null) {
  const value = String(sku || '').trim();
  return value === 'UNMATCHED' ? '' : value;
}

export function ticketView(body: string, sku?: string | null, knownTitle?: string | null): TicketView {
  const text = String(body || '').replace(/\r\n/g, '\n').trim();
  const lines = text.split('\n').map((line) => line.trim());
  const head = /^Need weight · (.+)$/.exec(lines[0] || '');
  const order = /^Order (\S+)$/.exec(lines[1] || '');
  if (!head || !order) {
    return { headline: '', source: '', note: text, itemTitle: '', sku: cleanSku(sku), orderId: '', fromWeight: !!0 };
  }
  const reason = head[1].trim();
  let rest = lines.slice(2);
  let bodySku = '';
  const skuLine = /^SKU (.+)$/.exec(rest[0] || '');
  if (skuLine) {
    bodySku = skuLine[1].trim();
    rest = rest.slice(1);
  }
  const known = String(knownTitle || '').trim();
  let itemTitle = '';
  const knownLines = known ? known.split(/\r?\n/).map((line) => line.trim()) : [];
  if (knownLines.length && knownLines.every((line, i) => rest[i] === line)) {
    itemTitle = known;
    rest = rest.slice(knownLines.length);
  } else if (rest.length) {
    // Nearly every order has a title, so the first line stays the title even if the order was renamed since.
    itemTitle = rest[0];
    rest = rest.slice(1);
  } else {
    itemTitle = known;
  }
  return {
    headline: REASON_HEADLINE[reason.toLowerCase()] || reason,
    source: 'Verify weight',
    note: rest.join('\n').trim(),
    itemTitle,
    sku: cleanSku(sku) || cleanSku(bodySku),
    orderId: order[1],
    fromWeight: !!1,
  };
}

const ZONE = 'America/Los_Angeles';

function dayKey(date: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** "Today, 11:44 PM", "Yesterday, 9:05 AM", or "Dec 20, 9:05 AM" in store time. */
export function ticketWhen(iso: string, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const time = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' }).format(date);
  const day = dayKey(date);
  if (day === dayKey(now)) return `Today, ${time}`;
  if (day === dayKey(new Date(now.getTime() - 86400000))) return `Yesterday, ${time}`;
  const label = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'short', day: 'numeric' }).format(date);
  return `${label}, ${time}`;
}
