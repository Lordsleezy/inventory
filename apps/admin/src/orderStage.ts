import { compactTracking } from '../../../shared/tracking-normalize.mjs';
import type { WeightReview } from './weightOrderTicket.ts';

export type OrderStage = 'verifyWeight' | 'needsLabel' | 'toShip' | 'packaged' | 'shipped' | 'delivered' | 'canceled' | 'pickup';

/** Orders tab a row sits in. Held orders keep the verifyWeight stage so admins can still weigh them. */
export type OrderQueue = OrderStage | 'needsReview';

export type StageOrder = {
  status?: string | null;
  fulfillment?: string | null;
  channel?: string | null;
  packaged_at?: string | null;
  shipped_at?: string | null;
  delivered_at?: string | null;
  picked_up_at?: string | null;
  paid_at?: string | null;
  label_url?: string | null;
  label_storage_path?: string | null;
  label_uploaded_at?: string | null;
  label_purchased_at?: string | null;
  label_origin?: string | null;
  label_cost_cents?: number | null;
  tracking_number?: string | null;
  tracking_exception?: string | null;
  tracking_status?: string | null;
  marketplace_tracking_number?: string | null;
  label_tracking_mismatch?: boolean | null;
  ebay_seller_username?: string | null;
  carrier?: string | null;
  item_cents?: number | null;
  title?: string | null;
  sku?: string | null;
  weight_verified_at?: string | null;
  weight_verified_lb?: number | null;
  weight_on_file_lb?: number | null;
  weight_verified_by_name?: string | null;
  weight_reviews?: WeightReview[] | null;
  /** Clock login 2222 got the label outside Floor and tapped Next. */
  clerk_label_done_at?: string | null;
  clerk_label_done_by_name?: string | null;
  package?: {
    length_in?: number | null;
    width_in?: number | null;
    height_in?: number | null;
    weight_lb?: number | null;
    product_weight_lb?: number | null;
  } | null;
};

const TWO_DAYS = 2 * 86400000;
const TEN_DAYS = 10 * 86400000;

export function canBuyLabel(channel?: string | null) {
  const ch = (channel || 'website').toLowerCase();
  return ch === 'website' || ch === 'web' || ch === 'amazon' || ch === 'tiktok';
}

/** A printable label is on the order. A mismatch stays in Needs label. */
export function labelReady(o: StageOrder) {
  if (o.label_tracking_mismatch) return false;
  if (o.label_storage_path || o.label_origin === 'upload') return true;
  if (o.label_origin === 'bought' && (o.label_url || o.label_purchased_at)) return true;
  if (o.label_url && o.label_origin !== 'upload') return Boolean(o.label_purchased_at || o.label_origin === 'bought');
  return false;
}

export function orderNeedsLabel(o: StageOrder) {
  const ch = (o.channel || '').toLowerCase();
  if (ch !== 'ebay' && ch !== 'depop') return false;
  if (o.status && o.status !== 'paid') return false;
  if (o.fulfillment && o.fulfillment !== 'ship') return false;
  if (o.packaged_at || o.shipped_at || o.delivered_at) return false;
  if (String(o.ebay_seller_username || '').toLowerCase() === '[REDACTED]') return false;
  if (o.clerk_label_done_at && !o.label_tracking_mismatch) return !!0;
  return !labelReady(o);
}

/** The label was made outside Floor, so there is no file here to print. */
export function clerkMadeLabel(o: StageOrder) {
  return !!o.clerk_label_done_at && !o.label_storage_path && !o.label_uploaded_at && !o.label_url
    && o.label_origin !== 'upload' && o.label_origin !== 'bought';
}

/** A label or tracking number means the box is already closed. */
export function orderAlreadyLabeled(o: StageOrder) {
  if (o.packaged_at || o.shipped_at || o.delivered_at) return true;
  if (o.label_storage_path || o.label_uploaded_at || o.label_purchased_at) return true;
  if (o.label_origin === 'upload' || o.label_origin === 'bought') return true;
  if (String(o.tracking_number || '').trim() || String(o.marketplace_tracking_number || '').trim()) return true;
  return false;
}

/** Paid ship order still waiting on unpacked item weight. */
export function orderNeedsWeightVerify(o: StageOrder) {
  if (o.status && o.status !== 'paid') return !!0;
  if (o.fulfillment && o.fulfillment !== 'ship') return !!0;
  // Packaged / shipped / delivered are past the weigh step. Marketplace tracking
  // or a bought label must NOT skip verify — attach/buy label still require
  // weight_verified_at, and skipping hid the weight field on Needs label.
  if (o.packaged_at || o.shipped_at || o.delivered_at) return !!0;
  if (o.weight_verified_at) return !!0;
  return !!1;
}

export function weightChanged(o: StageOrder) {
  if (o.weight_on_file_lb == null || o.weight_verified_lb == null) return false;
  return Math.abs(Number(o.weight_on_file_lb) - Number(o.weight_verified_lb)) > 0.01;
}

/**
 * Uploaded / manual label that an admin can clear with step-back.
 * Carrier-bought labels use Void label (refund) instead.
 */
export function orderHasClearableLabel(o: StageOrder) {
  if (o.packaged_at || o.shipped_at || o.delivered_at) return false;
  if (o.label_origin === 'bought') return false;
  if (o.clerk_label_done_at) return !!1;
  return !!(
    o.label_storage_path
    || o.label_uploaded_at
    || o.label_origin === 'upload'
    || o.label_url
    || o.label_purchased_at
    || String(o.tracking_number || '').trim()
    || o.label_tracking_mismatch
  );
}

/** Admin-only undo: fulfillment timestamp, a clearable label, or a saved weight. */
export function orderCanStepBack(o: StageOrder) {
  if (o.status && o.status !== 'paid') return false;
  if (o.delivered_at || o.shipped_at || o.packaged_at || o.picked_up_at) return true;
  if (o.fulfillment === 'ship' && orderHasClearableLabel(o)) return true;
  if (o.fulfillment === 'ship' && o.weight_verified_at) return true; // pragma: allowlist secret
  return false;
}

/** Short action label for the admin step-back control. */
export function orderStepBackActionLabel(o: StageOrder) {
  if (o.delivered_at) return 'Move back to Shipped';
  if (o.shipped_at) return o.packaged_at ? 'Move back to Packaged' : 'Move back to To ship';
  if (o.packaged_at) return 'Move back to To ship';
  if (o.picked_up_at) return 'Move back to Awaiting pickup';
  if (orderHasClearableLabel(o)) {
    const ch = (o.channel || '').toLowerCase();
    if (ch === 'ebay' || ch === 'depop') return 'Move back to Needs label';
    return 'Clear label';
  }
  if (o.weight_verified_at) return 'Move back to Verify weight';
  return 'Step back one step';
}

/** Confirm text for moving an order back one step. Empty when nothing can be undone. */
export function orderStepBackConfirm(o: StageOrder) {
  if (o.delivered_at) return 'Delivered → Shipped';
  if (o.shipped_at) return o.packaged_at ? 'Shipped → Packaged' : 'Shipped → To ship';
  if (o.packaged_at) return 'Packaged → To ship';
  if (o.picked_up_at) return 'Picked up → Awaiting pickup';
  if (orderHasClearableLabel(o)) return 'To ship → Needs label';
  if (o.weight_verified_at) {
    const ch = (o.channel || '').toLowerCase();
    return ch === 'ebay' || ch === 'depop' ? 'Needs label → Verify weight' : 'To ship → Verify weight';
  }
  return '';
}

export function orderStage(o: StageOrder): OrderStage {
  if (o.status === 'canceled' || o.status === 'refunded') return 'canceled';
  if (o.fulfillment === 'pickup') return o.picked_up_at ? 'delivered' : 'pickup';
  if (o.delivered_at) return 'delivered';
  if (o.shipped_at) return 'shipped';
  if (o.packaged_at) return 'packaged';
  // Verify weight before Needs label so eBay/Depop land with Jacob first.
  if (orderNeedsWeightVerify(o)) return 'verifyWeight';
  if (orderNeedsLabel(o)) return 'needsLabel';
  return 'toShip';
}

/** Earliest fulfillment stage across a shipment so a bundle stays one list row. */
const SHIPMENT_STAGE_RANK: Record<OrderStage, number> = {
  verifyWeight: 0,
  needsLabel: 1,
  toShip: 2,
  packaged: 3,
  shipped: 4,
  delivered: 5,
  canceled: 6,
  pickup: 7,
};

export function shipmentListStage(items: StageOrder[]): OrderStage {
  if (!items.length) return 'toShip';
  let worst = orderStage(items[0]);
  for (let i = 1; i < items.length; i += 1) {
    const stage = orderStage(items[i]);
    if (SHIPMENT_STAGE_RANK[stage] < SHIPMENT_STAGE_RANK[worst]) worst = stage;
  }
  return worst;
}

/** Orders tab for a row or bundle. An open ticket holds the whole box while it still needs a weight. */
export function shipmentQueue(items: StageOrder[]): OrderQueue {
  const stage = shipmentListStage(items);
  return stage === 'verifyWeight' && items.some((o) => !!o.weight_reviews?.length) ? 'needsReview' : stage;
}

export function orderQueue(o: StageOrder): OrderQueue {
  return shipmentQueue([o]);
}

export function hasLabel(o: StageOrder) {
  // A cost recorded later stamps label_purchased_at without a file.
  if (clerkMadeLabel(o)) return !!0;
  return !!(o.label_url || o.label_storage_path || o.label_uploaded_at || o.label_purchased_at);
}

/** Phone To ship list: paid ship order not yet packaged (label not required to show the button). */
export function orderCanMarkPackaged(o: StageOrder) {
  if (o.status !== 'paid' || o.fulfillment !== 'ship') return false;
  if (o.packaged_at || o.shipped_at || o.delivered_at) return false;
  if (orderNeedsWeightVerify(o)) return false;
  if (orderNeedsLabel(o)) return false;
  if (orderStage(o) !== 'toShip') return false;
  return true;
}

export function packagedStale(o: StageOrder, now = Date.now()) {
  if (!o.packaged_at || o.shipped_at || o.delivered_at) return false;
  const at = new Date(o.packaged_at).getTime();
  if (!Number.isFinite(at)) return false;
  return now - at > TWO_DAYS;
}

export function shippedStale(o: StageOrder, now = Date.now()) {
  if (!o.shipped_at || o.delivered_at) return false;
  const at = new Date(o.shipped_at).getTime();
  if (!Number.isFinite(at)) return false;
  return now - at > TEN_DAYS;
}

/** Public carrier page. A person opens it. Floor does not call a tracking API. */
export function carrierTrackUrl(tracking?: string | null, carrier?: string | null) {
  const raw = compactTracking(tracking || '') || String(tracking || '').replace(/\s+/g, '');
  if (raw.length < 8) return null;
  const n = encodeURIComponent(raw);
  const t = raw.toUpperCase();
  const named = String(carrier || '').toLowerCase();
  if (named.includes('ups') || /^1Z/.test(t)) return `https://www.ups.com/track?tracknum=${n}`;
  if (named.includes('fedex')) return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
  if (named.includes('usps') || named.includes('postal')) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
  if (/^(94|93|92|91|82|83|84|85|70|61|62|63|64|65|66|67|68|69|420)/.test(t)) {
    return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
  }
  if (/^\d{12,22}$/.test(t)) return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
  return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
}

export function trackingTail(o: StageOrder) {
  const n = compactTracking(o.tracking_number || '') || String(o.tracking_number || '').replace(/\s+/g, '');
  if (n.length < 4) return '';
  const carrier = (o.carrier || 'USPS').split(' ')[0];
  return `${carrier} …${n.slice(-4)}`;
}

function clock(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
}

export function orderChip(o: StageOrder, now = Date.now()): { text: string; tone: 'warn' | 'ok' | 'muted' | 'blue' } {
  const stage = orderStage(o);
  if (o.tracking_exception && stage !== 'canceled' && stage !== 'delivered') {
    return { text: 'Exception', tone: 'warn' };
  }
  if (stage === 'canceled') return { text: 'Canceled', tone: 'muted' };
  if (stage === 'pickup') return { text: 'Ready for pickup', tone: 'ok' };
  if (stage === 'delivered') {
    return { text: o.picked_up_at && !o.delivered_at ? 'Picked up' : 'Delivered', tone: 'muted' };
  }
  if (stage === 'shipped') {
    if (shippedStale(o, now)) return { text: 'Not delivered · 10+ days', tone: 'warn' };
    return { text: 'Shipped', tone: 'ok' };
  }
  if (stage === 'verifyWeight') return { text: o.weight_reviews?.length ? 'Needs review' : 'Verify weight', tone: 'warn' };
  if (stage === 'needsLabel') {
    if (o.label_tracking_mismatch) return { text: "Wrong label · doesn't match eBay", tone: 'warn' };
    const ch = (o.channel || '').toLowerCase();
    if (ch === 'ebay' && o.marketplace_tracking_number) return { text: 'Label bought in eBay — upload PDF', tone: 'warn' };
    return { text: 'Upload label', tone: 'warn' };
  }
  if (stage === 'packaged') {
    if (packagedStale(o, now)) return { text: 'Not marked shipped · 2+ days', tone: 'warn' };
    const t = o.packaged_at ? clock(o.packaged_at) : '';
    return { text: t ? `Packaged ${t}` : 'Packaged', tone: 'blue' };
  }
  if (hasLabel(o)) return { text: 'Label ready · Print', tone: 'ok' };
  if (clerkMadeLabel(o)) return { text: 'Label done', tone: 'ok' };
  if (canBuyLabel(o.channel)) return { text: 'Buy label', tone: 'warn' };
  return { text: 'Add label', tone: 'warn' };
}

export type TimelineRow = { title: string; detail: string; at: string | null; tone?: 'ok' | 'warn' | 'muted' };

export function orderTimeline(o: StageOrder & {
  label_file_name?: string | null;
  packaged_by_name?: string | null;
  shipped_by_name?: string | null;
  delivered_by_name?: string | null;
  service?: string | null;
}, events: { status?: string; status_detail?: string | null; location?: string | null; occurred_at?: string | null }[] = []): TimelineRow[] {
  const rows: TimelineRow[] = [];
  if (o.weight_verified_at) {
    const lb = o.weight_verified_lb != null ? `${o.weight_verified_lb} lb` : '';
    rows.push({
      title: 'Weight verified',
      detail: [lb, o.weight_verified_by_name ? `by ${o.weight_verified_by_name}` : ''].filter(Boolean).join(' · '),
      at: o.weight_verified_at,
    });
  }
  if (o.clerk_label_done_at) {
    rows.push({
      title: 'Label done',
      detail: ['Made outside Floor', o.clerk_label_done_by_name ? `by ${o.clerk_label_done_by_name}` : ''].filter(Boolean).join(' · '),
      at: o.clerk_label_done_at,
    });
  }
  if (o.label_purchased_at && o.label_origin !== 'upload') {
    const cost = o.label_cost_cents != null ? `$${(o.label_cost_cents / 100).toFixed(2)}` : '';
    rows.push({
      title: 'Label bought',
      detail: [o.carrier, o.service, cost].filter(Boolean).join(' · '),
      at: o.label_purchased_at,
    });
  }
  if (o.label_uploaded_at || o.label_origin === 'upload') {
    rows.push({
      title: 'Label uploaded',
      detail: o.label_file_name || 'Depop label',
      at: o.label_uploaded_at || null,
    });
  }
  if (o.packaged_at) {
    rows.push({
      title: 'Packaged',
      detail: o.packaged_by_name ? `by ${o.packaged_by_name}` : '',
      at: o.packaged_at,
    });
  }
  const scannedOut = (o as { scanned_out_at?: string | null; scanned_out_by_name?: string | null }).scanned_out_at;
  if (scannedOut) {
    rows.push({
      title: 'Scanned out',
      detail: (o as { scanned_out_by_name?: string | null }).scanned_out_by_name
        ? `by ${(o as { scanned_out_by_name?: string | null }).scanned_out_by_name}`
        : '',
      at: scannedOut,
    });
  }
  if (o.shipped_at) {
    rows.push({
      title: 'Shipped',
      detail: o.shipped_by_name ? `by ${o.shipped_by_name}` : 'Marked shipped',
      at: o.shipped_at,
    });
  }
  for (const ev of events) {
    const status = String(ev.status || '').toUpperCase();
    const title = status === 'DELIVERED' ? 'Delivered'
      : status === 'TRANSIT' ? (ev.status_detail || 'In transit')
        : status === 'PRE_TRANSIT' ? (ev.status_detail || 'Label created')
          : status === 'RETURNED' || status === 'FAILURE' ? (ev.status_detail || 'Exception')
            : (ev.status_detail || status || 'Update');
    rows.push({
      title,
      detail: ev.location || '',
      at: ev.occurred_at || null,
      tone: status === 'RETURNED' || status === 'FAILURE' ? 'warn' : status === 'DELIVERED' ? 'ok' : undefined,
    });
  }
  if (o.delivered_at && !rows.some((r) => r.title === 'Delivered')) {
    rows.push({
      title: 'Delivered',
      detail: o.delivered_by_name ? `by ${o.delivered_by_name}` : 'Marked delivered',
      at: o.delivered_at,
      tone: 'ok',
    });
  }
  return rows.sort((a, b) => {
    const ta = a.at ? new Date(a.at).getTime() : 0;
    const tb = b.at ? new Date(b.at).getTime() : 0;
    return tb - ta;
  });
}

export const STAGE_INDEX: Record<OrderStage, number> = {
  verifyWeight: -1, needsLabel: -1, toShip: 0, packaged: 1, shipped: 2, delivered: 3, canceled: -1, pickup: -1,
};
