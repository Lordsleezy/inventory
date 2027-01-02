import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { floorFunctionUrl } from './floorApi';
import { CommissionOverrideControls, CommissionOverrideMark } from './CommissionOverride';
import { frozenCutsForTicket, type CommissionOverride, type OnlineCfg, type Rule } from './payouts';
import { LabelDialog } from './LabelDialog';
import { OrderStepper, OrderTimelineList } from './OrderFulfillment';
import { OrderFacts, OrderFindRow, OrderPhotoCarousel, OrderTitle } from './OrderPhotos';
import { UnitListThumb } from './UnitListThumb';
import { hydratePhotoUrlCache, listThumbOriginalPaths, listThumbPhoto, loadUnitPhotos, persistPhotoUrlCache, signListThumbs, signPhotoUrls, type UnitPhoto } from './unitPhotos';
import { errText } from './errText';
import { fileToBase64, labelFileUrl, orderAdmin } from './orderLabel';
import { openShippingLabel } from './labelPrint';
import {
  canBuyLabel, clerkMadeLabel, hasLabel, orderCanStepBack, orderChip, orderHasClearableLabel,
  orderNeedsLabel, orderQueue, orderStage, orderStepBackActionLabel, orderStepBackConfirm, orderTimeline, packagedStale, shipmentQueue, shippedStale,
  weightChanged,
} from './orderStage';
import { loadLocationChoices, loadOrderLocations, orderLocationCompare } from './locationOrder';
import { sortLocationChoices, type LocationChoice } from './locationPlace';
import { useVisibleInterval } from './useVisibleInterval';
import { dropInflightWebOrders, loadPortalWebOrders } from './webOrders';
import { ScanOutPanel } from './ScanOutPanel';
import { PackLabelScan } from './PackLabelScan';
import { labelUploadUi, type LabelUploadResponse, type LabelUploadUi } from './labelUploadFeedback';
import { LabelCostModal } from './LabelCostModal';
import { LabelTrackingPicker, LabelTrackingResult } from './LabelTrackingResult';
import { LabelTrackingProblem } from './LabelTrackingProblem';
import { BundleShipToForm, emptyShipTo, shipToReady, type ShipToDraft } from './BundleShipToForm';
import { canManualBundle, canUnbundle, dedupeOrders, listShipments } from './orderShipments';
import { CaptureFileButton } from './ReceivePanel';
import { durableOrderPhotoFiles, durableOrderVideoFiles, PackOrderPhotos, saveOrderPhotos, saveOrderVideos } from './packOrderPhotos';
import { packagedInitialsError } from './packagedInitials';
import { PackagedInitialsModal } from './packagedInitialsModal';
import { orderSegShowsSearch, shipmentMatchesQuery } from './orderSearch';
import { orderLineQty, orderPackSkuLine, orderSkuLine } from './orderDisplay';
import { orderBuyerLabel } from './orderBuyer';
import { resyncOrders } from './orderResync';
import { OrderQtyBadge } from './OrderQtyBadge';
import { PackGrabBadge } from './PackGrabBadge';
import { WeightOrderTicket } from './WeightOrderTicket';
import { OrderReviewCard } from './OrderReviewCard';
import type { WeightReview } from './weightOrderTicket';
import { clerkLabelIds, clerkLabelShipments, markClerkLabelDone } from './clerkLabel';
import { ClerkLabelCard } from './ClerkLabelCard';
import { bulkShipSelected, bulkShippable, markRowsShipped, toggleBulkShip } from './bulkShip';
import { BulkShipBar } from './BulkShipBar';

const CHANNEL_LABEL: Record<string, string> = {
  website: 'Website',
  ebay: 'eBay',
  amazon: 'Amazon',
  whatnot: 'Whatnot',
  depop: 'Depop',
  mercari: 'Mercari',
  vendoo: 'Vendoo',
  facebook: 'Facebook',
  poshmark: 'Poshmark',
  etsy: 'Etsy',
  other: 'Other',
};

export type WebOrder = {
  id: string; order_no: string | null; sku: string; line_qty?: number | null; pack_parent_sku?: string | null; pack_of?: number | null; title: string; status: string; fulfillment: 'ship' | 'pickup'; channel?: string;
  buyer_name: string | null; buyer_username?: string | null; buyer_email: string | null; buyer_phone: string | null;
  ship_line1: string | null; ship_line2: string | null; ship_city: string | null; ship_region: string | null; ship_postal: string | null;
  item_cents: number; shipping_cents: number; tax_cents: number; total_cents: number; payment_env: string | null;
  created_at: string; paid_at: string | null; pickup_deadline: string | null; picked_up_at: string | null; picked_up_by: string | null;
  shipped_at: string | null; delivered_at: string | null;
  packaged_at?: string | null; packaged_by?: string | null; packaged_by_name?: string | null; packaged_initials?: string | null;
  shipped_by_name?: string | null; delivered_by_name?: string | null;
  scanned_out_at?: string | null; scanned_out_by_name?: string | null;
  tracking_number: string | null; tracking_url: string | null; carrier: string | null; service: string | null;
  label_url: string | null; label_purchased_at: string | null; label_cost_cents: number | null;
  label_storage_path?: string | null; label_file_name?: string | null; label_mime?: string | null;
  label_uploaded_at?: string | null; label_origin?: 'bought' | 'upload' | null;
  tracking_status?: string | null; tracking_exception?: string | null; tracking_needs_entry?: boolean | null;
  marketplace_tracking_number?: string | null; label_tracking_mismatch?: boolean | null; ebay_seller_username?: string | null;
  pack_condition?: 'ok' | 'not_as_listed' | null;
  /** Floor unit grade the item was sold as, loaded for phone queues. */
  condition?: string | null;
  pack_proof_photo_path?: string | null;
  pack_proof_serial?: string | null;
  pack_proof_at?: string | null;
  refund_requested_at: string | null; cancel_source: string | null; cancel_reason: string | null; canceled_at: string | null;
  shipping_rate: { source?: string; days?: number | null } | null;
  package: {
    length_in: number | null; width_in: number | null; height_in: number | null; weight_lb: number | null;
    product_weight_lb?: number | null;
  };
  weight_verified_at?: string | null;
  weight_reviews?: WeightReview[] | null;
  clerk_label_done_at?: string | null;
  clerk_label_done_by_name?: string | null;
  weight_verified_by?: string | null;
  weight_verified_by_name?: string | null;
  weight_on_file_lb?: number | null;
  weight_verified_lb?: number | null;
  ebay_weight_synced_at?: string | null;
  ebay_weight_sync_ok?: boolean | null;
  ebay_weight_sync_error?: string | null;
  ebay_weight_sync_via?: string | null;
  match_status?: string | null;
  marketplace_title?: string | null;
  marketplace_fee_cents?: number | null;
  fee_cents?: number | null;
  marketplace_url?: string | null;
  listed_on?: string[] | null;
  sale_id?: number | null;
  ticket_key?: string | null;
  cost_cents?: number | null;
  profit_cents?: number | null;
};
type Props = {
  client: SupabaseClient; accessToken: string; storeId: string; money: (n: number) => string; stamp: (s: string) => string;
  rules: Rule[]; cfg: OnlineCfg; commissionOverrides: Map<string, CommissionOverride>;
  /** `${ticket_key}|${employee_id}` → frozen commission cents from sale_commissions. */
  frozen?: Map<string, number | null>;
  /** Online rates frozen on the ticket. Fee/label refreeze keeps these instead of the live 30/5. */
  frozenOnlineRates?: Map<string, { paulPct: number; jacobPct: number }>;
  personName: (id: string) => string; busy: boolean;
  onCommissionChanged: (ticketKey: string, next: CommissionOverride | null) => void;
  /** Staff desk: Verify weight, To ship, Packaged. Mark packaged, print a label, scan out. */
  packOnly?: boolean;
  /** Clock login 2222 packs with a photo only and gets her own Label tab. */
  ordersOnly?: boolean;
  /** Open this order once the list loads (from a ticket). */
  focusOrderId?: string | null;
  onFocusHandled?: () => void;
  /** Home row opens this tab. */
  focusView?: 'verifyWeight' | 'needsLabel' | 'toShip' | 'packaged' | null;
  onFocusViewHandled?: () => void;
};

function timeLeft(deadline: string | null, now: number) {
  if (!deadline) return '';
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0) return 'Deadline passed — auto-cancel pending';
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h left` : `${h}h ${m}m left`;
}

function channelLabel(channel?: string | null) {
  if (!channel) return 'Website';
  return CHANNEL_LABEL[channel.toLowerCase()] || channel;
}

function otherStores(o: WebOrder) {
  const listed = (o.listed_on || []).map((x) => x.toLowerCase()).filter(Boolean);
  const self = (o.channel || '').toLowerCase();
  return listed.filter((c) => c !== self && c !== 'website' && c !== 'ebay');
}

type OrderView = 'all' | 'verifyWeight' | 'needsReview' | 'needsLabel' | 'toShip' | 'packaged' | 'shipped' | 'delivered' | 'canceled';
type StatusFilter = 'all' | 'paid' | 'canceled' | 'refunded';

const VIEW_LABEL: Record<OrderView, string> = {
  all: 'All orders',
  verifyWeight: 'Weigh',
  needsReview: 'Needs review',
  needsLabel: 'Label',
  toShip: 'Pack',
  packaged: 'Ship',
  shipped: 'Shipped',
  delivered: 'Delivered',
  canceled: 'Cancelled / refunded',
};

function orderFee(o: WebOrder) {
  return o.fee_cents ?? o.marketplace_fee_cents ?? 0;
}

function breakdown(rows: WebOrder[]) {
  const byChannel = new Map<string, { count: number; item: number; fees: number; ship: number; tax: number; total: number }>();
  let item = 0, fees = 0, ship = 0, tax = 0, total = 0;
  for (const o of rows) {
    const ch = (o.channel || 'website').toLowerCase();
    const cur = byChannel.get(ch) || { count: 0, item: 0, fees: 0, ship: 0, tax: 0, total: 0 };
    const f = orderFee(o);
    cur.count += 1;
    cur.item += o.item_cents;
    cur.fees += f;
    cur.ship += o.shipping_cents;
    cur.tax += o.tax_cents;
    cur.total += o.total_cents;
    byChannel.set(ch, cur);
    item += o.item_cents; fees += f; ship += o.shipping_cents; tax += o.tax_cents; total += o.total_cents;
  }
  return {
    channels: [...byChannel.entries()].map(([channel, v]) => ({ channel, ...v })).sort((a, b) => b.total - a.total),
    totals: { count: rows.length, item, fees, ship, tax, total },
  };
}

export function OrdersPage({ focusOrderId, onFocusHandled, focusView = null, onFocusViewHandled, client, accessToken, storeId, money, stamp, rules, cfg, commissionOverrides, frozen, frozenOnlineRates, personName, busy: parentBusy, onCommissionChanged, packOnly = false, ordersOnly = false }: Props) {
  const [orders, setOrders] = useState<WebOrder[] | null>(null);
  const [resyncing, setResyncing] = useState(!!0);
  const [resyncNote, setResyncNote] = useState('');
  const [photoMap, setPhotoMap] = useState<Record<string, UnitPhoto[]>>({});
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>(() => {
    hydratePhotoUrlCache(`${storeId}:orders`);
    return {};
  });
  const mergePhotoUrls = (extra: Record<string, string>) => {
    if (!Object.keys(extra).length) return;
    setPhotoUrls((prev) => {
      const next = { ...prev, ...extra };
      persistPhotoUrlCache(`${storeId}:orders`, next);
      return next;
    });
  };
  const [locations, setLocations] = useState<Record<string, string[]>>({});
  const [locationOptions, setLocationOptions] = useState<LocationChoice[]>([]);
  const [error, setError] = useState('');
  const [labelHit, setLabelHit] = useState<{ orderId: string; number: string; carrier?: string | null } | null>(null);
  const [trackingPick, setTrackingPick] = useState<{ orderId: string; candidates: NonNullable<LabelUploadResponse['tracking_candidates']> } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [photoTick, setPhotoTick] = useState<Record<string, number>>({});
  const [now, setNow] = useState(Date.now());
  const [view, setView] = useState<OrderView>(packOnly ? 'verifyWeight' : 'all');
  const [weightDrafts, setWeightDrafts] = useState<Record<string, string>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [ticketSent, setTicketSent] = useState(!!0);
  const [labelMoved, setLabelMoved] = useState(!!0);
  const [shipIds, setShipIds] = useState<string[]>([]);
  const [shipNote, setShipNote] = useState('');
  const clerkLabels = packOnly && ordersOnly;
  const [deskLineId, setDeskLineId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [orderQuery, setOrderQuery] = useState('');
  const [labelOrder, setLabelOrder] = useState<WebOrder | null>(null);
  const [trackEvents, setTrackEvents] = useState<Record<string, { status?: string; status_detail?: string | null; location?: string | null; occurred_at?: string | null }[]>>({});
  const [scanOut, setScanOut] = useState(false);
  const [bundleLinks, setBundleLinks] = useState<{ order_id: string; peer_id: string }[]>([]);
  const [bundleSplits, setBundleSplits] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [shipToDraft, setShipToDraft] = useState<ShipToDraft>(() => emptyShipTo());
  const [packagedConfirm, setPackagedConfirm] = useState<WebOrder | null>(null);
  const [packagedConfirmError, setPackagedConfirmError] = useState('');
  const [labelCostAsk, setLabelCostAsk] = useState<{ order: WebOrder; ui: LabelUploadUi } | null>(null);
  const [labelCostError, setLabelCostError] = useState('');
  const [labelCostBusy, setLabelCostBusy] = useState(!!0); // pragma: allowlist secret

  const load = useCallback(async () => {
    // No practical date hide: cover store day-one history (portal still clamps to p_days).
    const bundleJob = Promise.resolve(client.rpc('portal_bundle_state'));
    const { data, error: e } = await loadPortalWebOrders(client);
    if (e) { setError(e.message); return; }
    const list = dedupeOrders(Array.isArray(data) ? data as WebOrder[] : []) as WebOrder[];
    // Bundles land with the orders so a held bundle's other lines never flash in Weigh.
    const bundleRes = await bundleJob;
    const state = (bundleRes.data || {}) as { links?: { order_id: string; peer_id: string }[]; splits?: string[] };
    setBundleLinks(Array.isArray(state.links) ? state.links : []);
    setBundleSplits((state.splits || []).map(String));
    setOrders(list);
    const skus = [...new Set(list.map(o => o.sku).filter(Boolean))];
    const photosJob = skus.length
      ? loadUnitPhotos(client, storeId, skus).then(async (photos) => ({
        photos,
        signed: await signListThumbs(client, listThumbOriginalPaths(photos)),
      })).catch(() => ({ photos: {} as Record<string, UnitPhoto[]>, signed: {} as Record<string, string> }))
      : Promise.resolve({ photos: {} as Record<string, UnitPhoto[]>, signed: {} as Record<string, string> });
    const [locations, locationChoices, photoPack] = await Promise.all([
      loadOrderLocations(client, storeId, skus),
      loadLocationChoices(client, storeId),
      photosJob,
    ]);
    setLocations(locations);
    setLocationOptions(sortLocationChoices(locationChoices));
    setPhotoMap(photoPack.photos);
    mergePhotoUrls(photoPack.signed);
  }, [client, storeId]);
  const sign = useCallback((paths: string[]) => signPhotoUrls(client, paths), [client]);
  useEffect(() => {
    if (clerkLabels && view === 'needsLabel') return;
    if (packOnly && view !== 'verifyWeight' && view !== 'toShip' && view !== 'packaged') setView('verifyWeight');
  }, [packOnly, clerkLabels, view]);
  useEffect(() => {
    if (!focusView) return;
    setView(focusView);
    onFocusViewHandled?.();
  }, [focusView, onFocusViewHandled]);
  useVisibleInterval(load, 60_000);
  useEffect(() => {
    if (!focusOrderId || !orders) return;
    const hit = orders.find((o) => o.id === focusOrderId);
    if (hit) {
      const stage = orderQueue(hit);
      if (packOnly) {
        if (stage === 'verifyWeight' || stage === 'toShip' || stage === 'packaged') { setView(stage); setOpenId(hit.id); }
        if (clerkLabels && stage === 'needsLabel') setView(stage);
      } else {
        setView(stage === 'verifyWeight' || stage === 'needsReview' || stage === 'needsLabel' || stage === 'toShip' || stage === 'packaged' ? stage : 'all');
        setOpenId(hit.id);
      }
    }
    onFocusHandled?.();
  }, [focusOrderId, onFocusHandled, orders, packOnly, clerkLabels]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);

  async function verifyWeight(o: WebOrder, confirmed = false, overrideLb?: number) {
    const lb = overrideLb != null
      ? Number(overrideLb)
      : Number(String(weightDrafts[o.id] ?? '').trim());
    if (!Number.isFinite(lb) || lb <= 0 || lb >= 200) {
      setError('Enter the unpacked item weight in pounds (greater than 0, under 200).');
      return;
    }
    setBusy(o.id + 'weight'); setError('');
    const peerIds = new Set<string>([String(o.id)]);
    for (const link of bundleLinks) {
      if (String(link.order_id) === String(o.id)) peerIds.add(String(link.peer_id));
      if (String(link.peer_id) === String(o.id)) peerIds.add(String(link.order_id));
    }
    const openPeers = (orders || []).filter((row) => peerIds.has(String(row.id))
      && row.status === 'paid'
      && row.fulfillment === 'ship'
      && !row.canceled_at
      && !row.packaged_at
      && !row.shipped_at
      && !row.delivered_at);
    if (openPeers.length > 1) {
      const { error: shipErr } = await client.rpc('portal_verify_shipment_weight', {
        p_ids: openPeers.map((row) => row.id),
        p_weight_lb: lb,
      });
      if (shipErr) setError(shipErr.message);
      else {
        setWeightDrafts((prev) => {
          const next = { ...prev };
          for (const row of openPeers) delete next[row.id];
          return next;
        });
        await load();
      }
      setBusy(null);
      return;
    }
    const { error: e } = await client.rpc('portal_verify_order_weight', {
      p_order: o.id, p_weight_lb: lb, p_confirmed: confirmed,
    });
    if (e) setError(e.message);
    else {
      setWeightDrafts((prev) => {
        const next = { ...prev };
        delete next[o.id];
        return next;
      });
      const seller = String(o.ebay_seller_username || '').toLowerCase();
      if ((o.channel || '').toLowerCase() === 'ebay' && seller === 'ikonikdeals2026') {
        try {
          await orderAdmin(accessToken, { action: 'sync_ebay_weight', id: o.id });
        } catch (syncErr) {
          setError(syncErr instanceof Error ? syncErr.message : String(syncErr));
        }
      }
      await load();
    }
    setBusy(null);
  }

  async function moveClerkLabel(ship: { id: string; items: WebOrder[] }) {
    if (busy) return;
    const ids = clerkLabelIds(ship.items);
    setBusy(`clerk-label:${ship.id}`); setError(''); setLabelMoved(!!0);
    try {
      const at = await markClerkLabelDone(client, ids);
      setOrders((prev) => (prev || []).map((o) => (ids.includes(o.id) ? { ...o, clerk_label_done_at: at } : o)));
      setLabelMoved(!!1);
    } catch (e) {
      setError(errText(e));
    }
    setBusy(null);
    dropInflightWebOrders();
    await load();
  }

  function requestMarkPackaged(o: WebOrder) {
    const ch = (o.channel || '').toLowerCase();
    if ((ch === 'amazon' || ch === 'tiktok') && !o.pack_proof_photo_path) {
      setError('Amazon/TikTok orders need a pack photo before Packaged.');
      return;
    }
    setError('');
    setPackagedConfirmError('');
    setPackagedConfirm(o);
  }

  async function markPackaged(o: WebOrder, initials: string) {
    setBusy(o.id + 'packaged'); setError(''); setPackagedConfirmError('');
    const { error: e } = await client.rpc('portal_mark_order_packaged', { p_order: o.id, p_initials: initials });
    if (e) {
      const message = packagedInitialsError(e.message);
      setPackagedConfirmError(message);
      setError(message);
      setBusy(null);
      return;
    }
    setPackagedConfirm(null);
    await load(); setBusy(null);
  }

  async function markShipped(o: WebOrder) {
    setBusy(o.id + 'shipped'); setError('');
    const { error: e } = await client.rpc('portal_mark_order_shipped', { p_order: o.id });
    if (e) setError(e.message === 'order_not_packaged' ? 'Tap Packaged before marking it shipped.' : e.message);
    await load(); setBusy(null);
  }

  async function markSelectedShipped() {
    const rows = bulkShipSelected(activeShipments, shipIds);
    if (busy || !rows.length) return;
    setBusy('bulk-ship'); setError(''); setShipNote('');
    const res = await markRowsShipped(client, rows);
    setShipIds(res.failedIds); setShipNote(res.note); setError(res.error);
    dropInflightWebOrders();
    await load(); setBusy(null);
  }

  async function markDelivered(o: WebOrder) {
    setBusy(o.id + 'delivered'); setError('');
    const { error: e } = await client.rpc('portal_mark_order_delivered', { p_order: o.id });
    if (e) setError(e.message === 'portal_access_denied' ? 'Only an admin can mark an order delivered.' : e.message);
    await load(); setBusy(null);
  }

  async function printOrderLabel(o: WebOrder) {
    setBusy(o.id + 'print');
    setError('');
    try {
      const url = await labelFileUrl(client, o);
      if (!url) { setError('No label file on this order yet.'); return; }
      await openShippingLabel(url, false, client);
    } catch (e) { setError(errText(e)); }
    finally { setBusy(''); }
  }

  async function uploadOrderLabel(o: WebOrder, file: File) {
    setBusy(o.id + 'upload'); setError('');
    try {
      const data = await orderAdmin(accessToken, {
        action: 'attach_label', id: o.id,
        file_base64: await fileToBase64(file), file_name: file.name,
        mime: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
      }) as LabelUploadResponse;
      const ui = labelUploadUi(data);
      setLabelHit(null);
      setTrackingPick(null);
      setError('');
      setLabelCostError('');
      if ((o.channel || '').toLowerCase() === 'depop') {
        const { error: costErr } = await client.rpc('portal_set_order_label_cost', { p_order: o.id, p_label_cents: 0 });
        if (costErr) throw costErr;
        applyUploadedLabelUi(o, ui);
        await load();
        return;
      }
      setLabelCostAsk({ order: o, ui });
      await load();
    } catch (e) {
      const msg = errText(e);
      setError(/verify the item weight/i.test(msg)
        ? 'Save the item weight on Verify weight first, then upload the label.'
        : msg);
    }
    setBusy(null);
  }

  function applyUploadedLabelUi(o: WebOrder, ui: LabelUploadUi) {
    if (ui.kind === 'manual' || ui.kind === 'mismatch' || ui.kind === 'picker') {
      setOpenId(o.id);
      if (ui.kind === 'picker') setTrackingPick({ orderId: o.id, candidates: ui.candidates });
    } else if (ui.kind === 'hit') setLabelHit({ orderId: o.id, number: ui.number, carrier: ui.carrier });
  }

  async function saveUploadedLabelCost(cents: number) {
    if (!labelCostAsk) return;
    setLabelCostBusy(!!1); // pragma: allowlist secret
    setLabelCostError('');
    const { error: e } = await client.rpc('portal_set_order_label_cost', {
      p_order: labelCostAsk.order.id,
      p_label_cents: cents,
    });
    if (e) {
      setLabelCostError(e.message);
      setLabelCostBusy(!!0); // pragma: allowlist secret
      return;
    }
    const pending = labelCostAsk;
    setOrders((prev) => prev ? prev.map((row) => row.id === pending.order.id ? { ...row, label_cost_cents: cents } : row) : prev);
    setLabelCostAsk(null);
    applyUploadedLabelUi(pending.order, pending.ui);
    await load();
    setLabelCostBusy(!!0); // pragma: allowlist secret
  }

  async function setPickLocation(o: WebOrder, code: string) {
    if (!code) return;
    setBusy(`${o.id}location`); setError('');
    const { error: e } = await client.rpc('portal_set_unit_pick_location', { p_sku: o.sku, p_location: code });
    if (e) setError(e.message);
    await load(); setBusy(null);
  }

  async function uploadOrderPhotos(o: WebOrder, files: FileList | null) {
    setBusy(o.id + 'photos'); setError('');
    try {
      const list = await durableOrderPhotoFiles(files);
      if (!list.length) throw new Error('No photo came through. Try Take photos again.');
      await saveOrderPhotos(client, storeId, o, list);
      setPhotoTick((prev) => ({ ...prev, [o.id]: (prev[o.id] || 0) + 1 }));
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  }

  async function uploadOrderVideos(o: WebOrder, files: FileList | null) {
    setBusy(o.id + 'videos'); setError('');
    try {
      const list = await durableOrderVideoFiles(files);
      if (!list.length) throw new Error('No video came through. Try Working video again.');
      await saveOrderVideos(client, storeId, o, list);
      setPhotoTick((prev) => ({ ...prev, [o.id]: (prev[o.id] || 0) + 1 }));
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  }

  async function uploadPackProof(o: WebOrder, file: File) {
    if (!file.type.startsWith('image/')) {
      setError('Choose an image for pack proof.');
      return;
    }
    setBusy(o.id + 'proof'); setError('');
    try {
      const serial = window.prompt('Serial number (optional — leave blank if none):', o.pack_proof_serial || '') ?? '';
      const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '_') || 'pack.jpg';
      const path = `${storeId}/${o.sku}/pack-proof/${Date.now()}-${crypto.randomUUID()}-${safe}`;
      const upload = await client.storage.from('unit-photos').upload(path, file, {
        contentType: file.type || 'image/jpeg',
        upsert: false,
      });
      if (upload.error) throw upload.error;
      const { error: e } = await client.rpc('portal_set_pack_proof', {
        p_order: o.id,
        p_photo_path: path,
        p_serial: serial.trim() || null,
      });
      if (e) throw e;
      await load();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(null);
    }
  }
  async function stepBack(o: WebOrder) {
    const step = orderStepBackConfirm(o);
    if (!step) { setError('There is no completed fulfillment step to undo.'); return; }
    if (!window.confirm(`Are you sure? Move this order back one step (${step}). The sale and money stay unchanged.`)) return;
    setBusy(o.id + 'step-back'); setError('');
    // Undo Next for every line in the box.
    const undoIds = o.clerk_label_done_at && orderStage(o) === 'toShip'
      ? (activeShipments.find((ship) => ship.items.some((row) => row.id === o.id))?.items || [o]).filter((row) => row.clerk_label_done_at).map((row) => row.id)
      : [o.id];
    let e: { message: string } | null = null;
    for (const id of undoIds) {
      ({ error: e } = await client.rpc('portal_order_step_back', { p_order: id }));
      if (e) break;
    }
    if (e) {
      setError(e.message === 'void_label_first'
        ? 'Void the bought label first, then this order returns to Needs label.'
        : e.message);
    }
    await load(); setBusy(null);
  }
  async function pickedUp(o: WebOrder) {
    if (!window.confirm(`Hand over ${o.title} (SKU ${o.sku})?\n\nCheck the customer's name (${o.buyer_name}) and order number ${o.order_no}.`)) return;
    setBusy(o.id + 'pickup'); setError('');
    const { error: e } = await client.rpc('mark_pickup_complete', { p_order: o.id });
    if (e) setError(e.message);
    await load(); setBusy(null);
  }
  async function cancel(o: WebOrder) {
    const reason = window.prompt(`Cancel order ${o.order_no} and refund ${money(o.total_cents)} in full?\n\nThe sale is reversed and the unit goes back on sale everywhere.\n\nReason (optional):`, '');
    if (reason === null) return;
    setBusy(o.id + 'cancel'); setError('');
    try {
      const res = await fetch(floorFunctionUrl('web-order-admin'), {
        method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel_refund', id: o.id, reason }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) throw new Error(body.error || `Request failed (${res.status})`);
      await load();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(null); }
  }
  async function deleteOrder(o: WebOrder) {
    const live = o.status === 'paid';
    const ok = window.confirm(
      `Delete ${channelLabel(o.channel)} order ${o.order_no || o.id} (SKU ${o.sku}) from Orders?\n\n` +
      (live
        ? 'This removes it from Orders and reverses the Floor sale (unit goes available again).\nIt does NOT refund the buyer on eBay / Amazon / Depop / TikTok / Square.'
        : 'This only removes the row from Orders. It does not refund anyone.') +
      '\n\nThis cannot be undone from the UI.',
    );
    if (!ok) return;
    setBusy(o.id + 'delete'); setError('');
    try {
      const res = await fetch(floorFunctionUrl('web-order-admin'), {
        method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_order', id: o.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) throw new Error(body.error || `Request failed (${res.status})`);
      await load();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(null); }
  }
  async function matchSku(o: WebOrder) {
    setBusy(o.id + 'match'); setError('');
    let hint = '';
    try {
      const { data: suggestions } = await client.rpc('portal_suggest_order_skus', { p_order: o.id, p_limit: 5 });
      const list = Array.isArray(suggestions) ? suggestions : [];
      if (list.length) {
        hint =
          '\n\nSuggested (listed on this channel · title/price):\n' +
          list
            .map(
              (s: { sku?: string; title?: string; ask_cents?: number; score?: number }) =>
                `  ${s.sku} · ${s.title || 'untitled'} · ${money(Number(s.ask_cents || 0))} (score ${s.score ?? '?'})`,
            )
            .join('\n');
      }
    } catch {
      /* suggestions optional */
    }
    if (!(Number(o.item_cents) > 0)) {
      setError('This order has no sale price, so it cannot be linked to a Floor SKU. It is probably a promo/reminder email — ignore it or wait for the real sale confirmation.');
      setBusy(null);
      return;
    }
    const sku = window.prompt(
      `Needs SKU match — link this ${channelLabel(o.channel)} order to a Floor SKU.\n\n` +
        `${o.marketplace_title || o.title || 'Sale'} · ${money(o.item_cents)}\n` +
        `Buyer: ${o.buyer_name || '—'}\n` +
        `Order ${o.order_no || o.id}` +
        hint +
        '\n\nEnter SKU:',
      o.sku === 'UNMATCHED' ? '' : o.sku,
    );
    if (sku == null || !sku.trim()) {
      setBusy(null);
      return;
    }
    const { error: e } = await client.rpc('portal_match_web_order', { p_order: o.id, p_sku: sku.trim() });
    if (e) setError(e.message === 'sale_price_required' ? 'Cannot link a $0 order. Use a real sale confirmation with a price.' : e.message);
    else await load();
    setBusy(null);
  }
  async function setPackCondition(o: WebOrder, status: 'ok' | 'not_as_listed') {
    setBusy(o.id + 'pack'); setError('');
    try {
      const res = await fetch(floorFunctionUrl('web-order-admin'), {
        method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pack_condition', id: o.id, status }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) {
        const { error: rpcErr } = await client.rpc('portal_set_pack_condition', { p_order: o.id, p_status: status });
        if (rpcErr) throw new Error(body.error || rpcErr.message);
      }
      if (status === 'not_as_listed') setError(`SKU ${o.sku} marked not as listed. The owner is alerted. Do not buy a label.`);
      await load();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(null); }
  }
  async function recordLabelCost(o: WebOrder) {
    if (o.pack_condition !== 'ok' && o.label_origin !== 'upload' && !o.label_uploaded_at && !o.clerk_label_done_at) {
      setError('Confirm the item matches the listing before recording a label cost.');
      return;
    }
    const current = o.label_cost_cents != null ? (o.label_cost_cents / 100).toFixed(2) : '';
    const raw = window.prompt(
      (o.channel || '').toLowerCase() === 'mercari'
        ? `Label cost for Mercari order ${o.order_no || o.id} (USD).\n\nThis is reimbursed to you. It is not deducted from the sale or from payouts.`
        : `Label cost for ${channelLabel(o.channel)} order ${o.order_no || o.id} (USD).\n\nUse this for Pirate Ship, USPS, eBay labels, Amazon, TikTok — whatever you paid to ship.`,
      current,
    );
    if (raw == null) return;
    const cents = Math.round(Number(String(raw).replace(/[$,\s]/g, '')) * 100);
    if (!Number.isFinite(cents) || cents < 0 || cents > 50000) {
      setError('Enter a valid label cost between $0 and $500.');
      return;
    }
    setBusy(o.id + 'label'); setError('');
    const { error: e } = await client.rpc('portal_set_order_label_cost', { p_order: o.id, p_label_cents: cents });
    if (e) setError(e.message);
    else await load();
    setBusy(null);
  }

  const { groups, rawCount, shipmentCounts } = useMemo(() => {
    // Sandbox / test rows are not real customer orders — keep them out of the counts.
    const list = (orders || []).filter(o => o.payment_env !== 'sandbox' && !(o.order_no || '').toLowerCase().startsWith('sandbox'));
    const byStatus = statusFilter === 'all'
      ? list
      : list.filter(o => o.status === statusFilter);
    const opts = { links: bundleLinks, splitIds: bundleSplits };
    // An open ticket holds every line in its bundle.
    const held = new Set<string>();
    if (byStatus.some(o => o.weight_reviews?.length)) {
      const open = byStatus.filter(o => ['verifyWeight', 'needsLabel', 'toShip'].includes(orderStage(o)));
      for (const ship of listShipments(open, opts) as { items: WebOrder[] }[]) {
        if (shipmentQueue(ship.items) === 'needsReview') ship.items.forEach(o => held.add(o.id));
      }
    }
    const next = {
      all: byStatus,
      verifyWeight: byStatus.filter(o => orderStage(o) === 'verifyWeight' && !held.has(o.id)),
      needsReview: packOnly ? [] : byStatus.filter(o => held.has(o.id)),
      needsLabel: clerkLabels
        ? clerkLabelShipments(byStatus, opts).flatMap(ship => ship.items)
        : byStatus.filter(o => orderStage(o) === 'needsLabel' && !held.has(o.id)),
      toShip: byStatus.filter(o => orderStage(o) === 'toShip' && !held.has(o.id)),
      packaged: byStatus.filter(o => orderStage(o) === 'packaged'),
      shipped: byStatus.filter(o => orderStage(o) === 'shipped'),
      delivered: byStatus.filter(o => orderStage(o) === 'delivered'),
      canceled: byStatus.filter(o => orderStage(o) === 'canceled'),
    } as Record<OrderView, WebOrder[]>;
    return {
      rawCount: list.length,
      groups: next,
      shipmentCounts: {
        all: next.all.length,
        verifyWeight: listShipments(next.verifyWeight, opts).length,
        needsReview: listShipments(next.needsReview, opts).length,
        needsLabel: listShipments(next.needsLabel, opts).length,
        toShip: listShipments(next.toShip, opts).length,
        packaged: listShipments(next.packaged, opts).length,
        shipped: next.shipped.length,
        delivered: next.delivered.length,
        canceled: next.canceled.length,
      } as Record<OrderView, number>,
    };
  }, [orders, statusFilter, bundleLinks, bundleSplits, packOnly, clerkLabels]);

  type DeskShipment = { id: string; bundled: boolean; itemCount: number; items: WebOrder[]; lead: WebOrder };
  const activeShipments = useMemo((): DeskShipment[] => {
    let ships: DeskShipment[];
    if (view !== 'verifyWeight' && view !== 'needsReview' && view !== 'needsLabel' && view !== 'toShip' && view !== 'packaged') {
      ships = groups[view].map((o) => ({ id: o.id, bundled: false, itemCount: 1, items: [o], lead: o }));
    } else {
      ships = (listShipments(groups[view], { links: bundleLinks, splitIds: bundleSplits }) as DeskShipment[])
        .slice()
        .sort((a: DeskShipment, b: DeskShipment) => orderLocationCompare(
          locations[a.lead.sku]?.[0] || '99999',
          locations[b.lead.sku]?.[0] || '99999',
          locationOptions,
        ));
    }
    const searchable = view === 'all' || orderSegShowsSearch(view);
    if (!searchable) return ships;
    return ships.filter((ship) => shipmentMatchesQuery(ship, orderQuery));
  }, [groups, view, bundleLinks, bundleSplits, locations, locationOptions, orderQuery]);

  const active = activeShipments.flatMap((ship: DeskShipment) => ship.items);
  const summary = useMemo(() => breakdown(groups[view]), [groups, view]);
  const showClerkLabels = clerkLabels && view === 'needsLabel';
  const shipSelect = view === 'packaged';
  const selectMode = !showClerkLabels && (view === 'needsLabel' || view === 'toShip');
  const selectedOrders = useMemo(() => {
    const ids = new Set(selectedIds);
    return (orders || []).filter((o) => ids.has(o.id));
  }, [orders, selectedIds]);
  const bundleReady = canManualBundle(selectedOrders);
  useEffect(() => {
    if (selectedOrders.length < 2) return;
    setShipToDraft((prev) => {
      if (prev.ship_line1 || prev.ship_city || prev.ship_postal) return prev;
      const buyer = selectedOrders.find((o) => o.buyer_name && !/^depop buyer$/i.test(o.buyer_name))?.buyer_name
        || selectedOrders[0]?.buyer_name
        || '';
      return emptyShipTo(buyer);
    });
  }, [selectedIds.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps -- reset draft when selection set changes

  useEffect(() => {
    const ids = active.filter((o) => o.packaged_at || o.shipped_at || o.delivered_at).slice(0, 25).map((o) => o.id);
    if (!ids.length) return;
    let alive = true;
    void (async () => {
      const next: typeof trackEvents = {};
      await Promise.all(ids.map(async (id) => {
        const { data } = await client.rpc('portal_order_timeline', { p_order: id });
        next[id] = (data || []) as typeof trackEvents[string];
      }));
      if (alive) setTrackEvents(next);
    })();
    return () => { alive = false; };
  }, [client, view, orders]);

  const head = (o: WebOrder) => {
    const ov = o.ticket_key ? commissionOverrides.get(o.ticket_key) : null;
    const needsSku = o.match_status && o.match_status !== 'matched';
    return <div className="ticket-top"><strong>{channelLabel(o.channel)} {o.marketplace_url && o.order_no ? <a href={o.marketplace_url} target="_blank" rel="noreferrer">{o.order_no}</a> : (o.order_no || 'Order')} · {money(o.total_cents)}{ov ? <small className="ticket-profit"> · split overridden</small> : null}</strong><span>{o.paid_at ? stamp(o.paid_at) : stamp(o.created_at)}<b className="badge"> {channelLabel(o.channel).toUpperCase()}</b>{ov && <b className="badge badge-override"> SPLIT</b>}{needsSku && <b className="badge"> Needs SKU match</b>}</span></div>;
  };
  const item = (o: WebOrder) => {
    const ov = o.ticket_key ? commissionOverrides.get(o.ticket_key) || null : null;
    const ticketLike = {
      subtotal: o.item_cents,
      cost: o.cost_cents ?? null,
      channel: (o.channel || 'website').toLowerCase(),
      shippingCents: o.shipping_cents || 0,
      commissionOverride: ov,
      frozenOnline: o.ticket_key ? frozenOnlineRates?.get(o.ticket_key) : undefined,
      lines: [{ sku: o.sku, price_cents: o.item_cents, cost_cents: o.cost_cents ?? null }],
    };
    const canOverride = !!o.ticket_key && (o.status === 'paid' || !!o.paid_at);
    // Matched: Floor unit title. Unmatched: email/listing title until Link SKU.
    const linked = o.match_status === 'matched' || (!!o.sku && o.sku !== 'UNMATCHED' && !!o.sale_id);
    const skuLabel = linked ? orderSkuLine(o) : 'Needs SKU match';
    const packSkuLabel = linked ? orderPackSkuLine(o) : '';
    const multiQty = orderLineQty(o.line_qty);
    return <div className="ticket-items">
    {multiQty ? <OrderQtyBadge qty={o.line_qty} /> : null}
    <PackGrabBadge order={o} />
    {packSkuLabel ? <small>{packSkuLabel}</small> : <small>{skuLabel}</small>}
    <small>{orderBuyerLabel(o) || 'Buyer'}</small>
    {(o.buyer_email || o.buyer_phone) && (revealed.has(o.id)
      ? <small>{[o.buyer_email, o.buyer_phone].filter(Boolean).join(' · ')}</small>
      : <button type="button" className="text-button" onClick={() => setRevealed((prev) => new Set(prev).add(o.id))}>Reveal</button>)}
    <small>Item {money(o.item_cents)}{orderFee(o) ? ` · Fees ${money(orderFee(o))}` : ''} · {o.fulfillment === 'ship' ? `Buyer ship ${money(o.shipping_cents)}` : 'Store pickup'}{o.fulfillment === 'ship' ? ` · Label ${o.label_cost_cents != null ? money(o.label_cost_cents) : '—'}` : ''} · Tax {money(o.tax_cents)}</small>
    <CommissionOverrideMark overridden={!!ov} />
    {!packOnly && canOverride && o.ticket_key && (
      <details>
        <summary>Commission split</summary>
        <CommissionOverrideControls
          client={client}
          ticketKey={o.ticket_key}
          ticket={ticketLike}
          rules={rules}
          cfg={cfg}
          override={ov}
          frozenCuts={frozenCutsForTicket(frozen, o.ticket_key, cfg)}
          personName={personName}
          stamp={stamp}
          money={money}
          busy={!!busy || parentBusy}
          onChanged={next => onCommissionChanged(o.ticket_key!, next)}
        />
      </details>
    )}
    {otherStores(o).length > 0 && <div className="alert" role="status">Pull from other stores: still marked live on {otherStores(o).map(channelLabel).join(', ')}. End those listings in each marketplace app (eBay / Depop / Amazon / TikTok).</div>}
    {(o.match_status === 'unmatched' || o.match_status === 'already_sold') && <div className="alert" role="status">Needs SKU match — sale is in Orders but not linked to a Floor unit yet. <button className="secondary" disabled={!!busy} onClick={() => void matchSku(o)}>Link SKU…</button></div>}
  </div>;
  };

  function selectView(next: OrderView) {
    setView(next);
    setTicketSent(!!0);
    setLabelMoved(!!0);
    setShipIds([]);
    setShipNote('');
    // A weighed order's closed sheet must not reopen later in Pack.
    if (clerkLabels) { setOpenId(null); setDeskLineId(null); }
  }

  const renderTicket = (o: WebOrder) => {
    const bundleShip = activeShipments.find((ship) => ship.bundled && ship.items.some((row) => row.id === o.id));
    const inReview = !packOnly && shipmentQueue(bundleShip ? bundleShip.items : [o]) === 'needsReview';
    const stage = inReview ? 'verifyWeight' : orderStage(o);
    const chip = orderChip(o);
    const isCanceled = stage === 'canceled';
    const isVerify = stage === 'verifyWeight';
    const isNeeds = stage === 'needsLabel';
    const isToShip = stage === 'toShip';
    const isPackaged = stage === 'packaged';
    const isShipped = stage === 'shipped';
    const isPickup = stage === 'pickup';
    const isDone = stage === 'delivered';
    const labeled = hasLabel(o);
    const madeOutside = clerkMadeLabel(o);
    const skipPrint = packOnly && madeOutside;
    const buy = canBuyLabel(o.channel);
    const cardStatus = inReview ? 'Needs review' : chip.text;
    const weightValue = weightDrafts[o.id] ?? '';
    const changed = weightChanged(o);
    const displayTitle = bundleShip
      ? `${bundleShip.itemCount} items · ${orderBuyerLabel(o) || 'Buyer'}`
      : o.match_status === 'matched' || (!!o.sku && o.sku !== 'UNMATCHED' && !!o.sale_id)
        ? (o.title || o.marketplace_title || 'Item') : (o.marketplace_title || o.title || 'Marketplace sale');
    const thumbPhoto = listThumbPhoto(photoMap[o.sku] || []);
    const labelText = madeOutside
      ? `Made outside Floor${o.label_cost_cents != null ? ` · ${money(o.label_cost_cents)}` : ''}`
      : o.label_origin === 'upload'
      ? `Uploaded · ${channelLabel(o.channel)}`
      : o.label_origin === 'bought' || o.label_purchased_at
        ? `Bought${o.label_cost_cents != null ? ` · ${money(o.label_cost_cents)}` : ''}`
        : orderNeedsLabel(o) ? 'Needed' : buy ? 'Buy label' : '—';
    const paidAt = o.paid_at || o.created_at;
    const paidDay = paidAt ? new Date(paidAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '—';
    const place = locations[o.sku]?.[0] || 'In store';
    const skuText = o.sku && o.sku !== 'UNMATCHED' ? o.sku : 'Needs match';
    const priceText = Number.isFinite(Number(o.item_cents)) ? money(Number(o.item_cents)) : '';
    const sheetLines = bundleShip ? bundleShip.items : [o];
    const weighedCount = sheetLines.filter((row) => !!row.weight_verified_at).length;
    const openLineId = deskLineId && sheetLines.some((row) => row.id === deskLineId) ? deskLineId : (sheetLines.find((row) => !row.weight_verified_at)?.id || sheetLines[0]?.id);
    return (
      <div className={`ticket order desk-order-sheet${isNeeds || isToShip ? ' is-label' : ''}${isToShip ? ' is-ship' : ''}${bundleShip ? ' is-bundle' : ''}`} key={o.id}>
        <header className="desk-order-head">
          <div>
            <p className="desk-order-kicker">{bundleShip ? `${channelLabel(o.channel)} order` : (o.order_no || channelLabel(o.channel))}</p>
            {bundleShip ? <p className="desk-order-count">{bundleShip.itemCount} items</p> : null}
            {!bundleShip && !isNeeds && !isToShip ? <span className="desk-order-status">{cardStatus}</span> : null}
          </div>
          <button type="button" className="desk-order-close" onClick={() => { setOpenId(null); setDeskLineId(null); }}>Close</button>
        </header>
        {inReview && <OrderReviewCard client={client} orders={sheetLines} onReleased={load} />}
        {bundleShip ? (
          <>
            <p className="desk-order-stage">{cardStatus}</p>
            <div className="desk-bundle-lines">
            {sheetLines.map((row) => {
              const rowPhoto = listThumbPhoto(photoMap[row.sku] || []);
              const where = locations[row.sku]?.[0] || 'In store';
              const expanded = row.id === openLineId;
              const rowWeight = weightDrafts[row.id] ?? '';
              const ready = !!row.weight_verified_at;
              return (
                <div key={row.id} className={`desk-bundle-line${expanded ? ' is-open' : ''}`}>
                  <button type="button" className="desk-bundle-toggle" aria-expanded={expanded} onClick={() => setDeskLineId(row.id)}>
                  <UnitListThumb
                    client={client}
                    photoPath={rowPhoto?.path}
                    urls={photoUrls}
                    onUrl={(path, url) => mergePhotoUrls({ [path]: url })}
                    className="desk-order-thumb"
                    placeholder={<span className="desk-order-thumb empty" aria-hidden="true" />}
                  />
                  <span className="desk-bundle-copy">
                    <OrderQtyBadge qty={row.line_qty} className="compact" />
                    <strong>{row.title || row.marketplace_title || 'Item'}</strong>
                    <small>SKU {row.sku && row.sku !== 'UNMATCHED' ? row.sku : 'Needs match'}</small>
                    <b className="desk-loc-pill">{where}</b>
                  </span>
                  <span className={`desk-ready${ready ? ' is-ready' : ''}`}>{ready ? 'Ready' : 'Pending'}</span>
                  </button>
                  {expanded ? (
                    <div className="desk-bundle-body">
                      <OrderFindRow
                        picker="button"
                        sku={row.sku}
                        code={locations[row.sku]?.[0] || ''}
                        options={locationOptions}
                        disabled={!!busy || packOnly}
                        onChange={(code) => void setPickLocation(row, code)}
                      />
                      {isVerify && !ready ? (
                        <label className="desk-weight-field">
                          Weight
                          <input
                            type="number"
                            min={0.01}
                            max={199.99}
                            step={0.01}
                            value={rowWeight}
                            disabled={!!busy}
                            onChange={(e) => setWeightDrafts((prev) => ({ ...prev, [row.id]: e.target.value }))}
                          />
                        </label>
                      ) : null}
                      {ready && row.weight_verified_lb != null ? <p className="hint">Weight: {row.weight_verified_lb} lbs (saved)</p> : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          </>
        ) : isNeeds || (isToShip && !bundleShip) ? (
          <>
            <div className="desk-order-title-row">
              <OrderTitle title={displayTitle} />
              <span className="desk-order-status">{isToShip ? 'To ship' : cardStatus}</span>
            </div>
            <div className="desk-order-hero is-stack">
              <OrderPhotoCarousel photos={photoMap[o.sku] || []} urls={photoUrls} sign={sign} />
            </div>
            <div className="desk-fact-grid">
              <div><span>SKU</span><strong>{skuText}</strong></div>
              <div><span>location</span><strong>{place}</strong></div>
              {!packOnly && priceText ? <div><span>price</span><strong>{priceText}</strong></div> : null}
              {isToShip && !packOnly ? <div><span>buyer</span><strong>{orderBuyerLabel(o) || '—'}</strong></div> : null}
              {!isToShip ? <div><span>date</span><strong>{paidDay}</strong></div> : null}
            </div>
            <OrderFindRow picker="button" sku={o.sku} code={locations[o.sku]?.[0] || ''} options={locationOptions} disabled={!!busy || packOnly} onChange={(code) => void setPickLocation(o, code)} />
          </>
        ) : (
          <>
            <div className="desk-order-hero">
              <OrderPhotoCarousel photos={photoMap[o.sku] || []} urls={photoUrls} sign={sign} />
              <div className="order-detail-copy">
                <OrderQtyBadge qty={o.line_qty} className="hero" />
                <OrderTitle title={displayTitle} />
              </div>
            </div>
            <div className="desk-id-card">
              <p><span>SKU</span> {skuText}</p>
              {!packOnly ? <p>{channelLabel(o.channel)}</p> : null}
              {!packOnly && priceText ? <p className="desk-id-price">{priceText}</p> : null}
              {!packOnly ? <p className="desk-id-buyer">buyer {orderBuyerLabel(o) || '—'}</p> : null}
            </div>
            <OrderFindRow picker="button" sku={o.sku} code={locations[o.sku]?.[0] || ''} options={locationOptions} disabled={!!busy || packOnly} onChange={(code) => void setPickLocation(o, code)} />
          </>
        )}
        <section className="desk-order-task">
        {isVerify && !bundleShip && (
          <>
            <h3 className="desk-task-title">Weigh the unpacked item</h3>
            <p className="hint">Confirm the unpacked item weight. Saving updates the unit for remaining qty.</p>
            <label className="desk-weight-field">
              Weight (lb)
              <input
                type="number"
                min={0.01}
                max={199.99}
                step={0.01}
                value={weightValue}
                disabled={!!busy}
                onChange={(e) => setWeightDrafts((prev) => ({ ...prev, [o.id]: e.target.value }))}
              />
            </label>
            <div className="actions">
              <button type="button" className="primary desk-wide" disabled={!!busy || !(Number(String(weightValue || '').trim()) > 0)} onClick={() => void verifyWeight(o, false)}>
                {busy === o.id + 'weight' ? 'Saving…' : 'Save weight'}
              </button>
            </div>
          </>
        )}
        {packOnly && isVerify && (
          <WeightOrderTicket
            client={client}
            orderId={o.id}
            sku={o.sku}
            title={o.title || o.marketplace_title}
            onSubmitted={() => {
              setOrders((prev) => (prev || []).map((row) => (row.id === o.id ? { ...row, weight_reviews: [{ order_id: o.id }] } : row)));
              setOpenId(null);
              setDeskLineId(null);
              setTicketSent(!!1);
              dropInflightWebOrders();
              void load();
            }}
          />
        )}
        {isVerify && bundleShip && (
          <div className="desk-bundle-save">
            <span>{weighedCount} of {sheetLines.length} weighed</span>
            <button
              type="button"
              className="primary"
              disabled={!!busy || !openLineId || !(Number(String(weightDrafts[openLineId] || '').trim()) > 0)}
              onClick={() => {
                const row = sheetLines.find((item) => item.id === openLineId);
                if (row) void verifyWeight(row, false);
              }}
            >
              {busy && String(busy).endsWith('weight') ? 'Saving…' : 'Save weight'}
            </button>
          </div>
        )}
        {isNeeds && o.weight_verified_lb != null && (
          <p className="hint">
            Verified weight {o.weight_verified_lb} lb
            {changed && o.weight_on_file_lb != null && (
              <> · was <span className="bad-text">{o.weight_on_file_lb} lb</span></>
            )}
            {(o.channel || '').toLowerCase() === 'ebay' && o.ebay_weight_synced_at && o.ebay_weight_sync_ok && (
              <> · <span className="ok-text">Weight sent to eBay ✓</span></>
            )}
            {(o.channel || '').toLowerCase() === 'ebay' && o.ebay_weight_synced_at && o.ebay_weight_sync_ok === false && (
              <> · <span className="bad-text">eBay weight was not updated</span></>
            )}
          </p>
        )}
        {isToShip && (
          <>
            <h3 className="desk-task-title">Pack the order</h3>
            <p className="desk-ship-to">{[packOnly ? null : o.buyer_name, o.ship_line1, o.ship_line2, [o.ship_city, o.ship_region, o.ship_postal].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</p>
            {o.weight_verified_lb != null ? <p className="hint">Weight {o.weight_verified_lb} lb{changed && o.weight_on_file_lb != null ? ` · was ${o.weight_on_file_lb} lb` : ''}</p> : null}
            {(o.channel || '').toLowerCase() === 'ebay' && o.ebay_weight_synced_at && o.ebay_weight_sync_ok === false ? <p className="hint">eBay weight was not updated.</p> : null}
            {o.refund_requested_at && !packOnly ? <p className="hint">Cancel & refund in progress…</p> : <>
            {!skipPrint && <div className="desk-pack-step">
              <h4>{madeOutside ? '1. Label' : '1. Print the label'}</h4>
              {madeOutside && <p className="hint">Made outside Floor{o.clerk_label_done_by_name ? ` by ${o.clerk_label_done_by_name}` : ''}.</p>}
              <div className="actions">
                {!madeOutside && <button type="button" className="primary desk-wide" disabled={!!busy || !labeled} onClick={() => void printOrderLabel(o)}>Print label</button>}
                {!packOnly && !labeled && buy && <button type="button" disabled={!!busy || o.pack_condition === 'not_as_listed'} onClick={() => setLabelOrder(o)}>Buy label</button>}
                {!packOnly && !labeled && !buy && <button type="button" className="secondary" disabled={!!busy} onClick={() => document.getElementById(`order-label-${o.id}`)?.click()}>{busy === o.id + 'upload' ? 'Uploading…' : 'Add label'}</button>}
                {!packOnly && !labeled && !buy && <input id={`order-label-${o.id}`} type="file" accept="application/pdf,image/*" hidden disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadOrderLabel(o, f); }} />}
              </div>
            </div>}
            {!packOnly && (
              <div className="desk-pack-step">
                <h4>2. Check the item</h4>
                <div className="actions">
                  <button className={o.pack_condition === 'ok' ? 'primary' : 'secondary'} disabled={!!busy} onClick={() => void setPackCondition(o, 'ok')}>{busy === o.id + 'pack' ? 'Saving…' : 'OK'}</button>
                  <button className="secondary" disabled={!!busy} onClick={() => void setPackCondition(o, 'not_as_listed')}>Not as listed</button>
                </div>
                {o.pack_condition === 'not_as_listed' && <div className="alert" role="alert">Not as listed. The owner is alerted. Do not buy a label.</div>}
                {o.pack_condition !== 'ok' && o.pack_condition !== 'not_as_listed' && <p className="hint">Check the item against the listing before packing.</p>}
              </div>
            )}
            <div className="desk-pack-step">
              <h4>{skipPrint ? (ordersOnly ? '1. Photo' : '1. Photos and video') : ordersOnly ? (packOnly ? '2. Photo' : '3. Photo') : packOnly ? '2. Photos and video' : '3. Photos and video'}</h4>
              {((o.channel || '').toLowerCase() === 'amazon' || (o.channel || '').toLowerCase() === 'tiktok') && (
                <div className="actions">
                  <button type="button" className="secondary" disabled={!!busy} onClick={() => document.getElementById(`order-proof-${o.id}`)?.click()}>
                    {busy === o.id + 'proof' ? 'Uploading…' : o.pack_proof_photo_path ? 'Replace unit photo' : 'Photo of unit'}
                  </button>
                  <input id={`order-proof-${o.id}`} type="file" accept="image/*" capture="environment" hidden disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadPackProof(o, f); e.target.value = ''; }} />
                  {o.pack_proof_at && <small className="ok-text">Proof saved {stamp(o.pack_proof_at)}{o.pack_proof_serial ? ` · S/N ${o.pack_proof_serial}` : ''}</small>}
                </div>
              )}
              <div className="actions">
                <CaptureFileButton
                  label={busy === o.id + 'photos' ? 'Saving…' : ordersOnly ? 'Take photo' : 'Take photos'}
                  className="secondary"
                  capture
                  multiple
                  disabled={!!busy}
                  onFiles={(files) => { void uploadOrderPhotos(o, files); }}
                />
                {!ordersOnly && (
                <CaptureFileButton
                  label={busy === o.id + 'videos' ? 'Saving…' : 'Working video'}
                  className="secondary"
                  accept="video/*"
                  capture
                  disabled={!!busy}
                  onFiles={(files) => { void uploadOrderVideos(o, files); }}
                />
                )}
              </div>
            </div>
            <div className="desk-pack-step">
              <h4>{skipPrint ? '2. Mark packaged' : packOnly ? '3. Mark packaged' : '4. Scan and mark packaged'}</h4>
              {!packOnly && labeled && <PackLabelScan client={client} disabled={!!busy} onDone={() => void load()} />}
              <div className="actions">
                <button className="primary desk-wide" disabled={!!busy} onClick={() => requestMarkPackaged(o)}>{busy === o.id + 'packaged' ? 'Saving…' : 'Packaged'}</button>
              </div>
            </div>
            {!packOnly && (
              <div className="desk-pack-more">
                {orderCanStepBack(o) && (
                  <button type="button" className="secondary" disabled={!!busy} onClick={() => void stepBack(o)}>
                    {busy === o.id + 'step-back' ? 'Saving…' : orderStepBackActionLabel(o)}
                  </button>
                )}
                {(o.channel || '').toLowerCase() !== 'depop' && <button className="secondary" disabled={!!busy || (o.label_cost_cents == null && o.pack_condition !== 'ok' && o.label_origin !== 'upload' && !o.label_uploaded_at && !o.clerk_label_done_at)} onClick={() => void recordLabelCost(o)}>{busy === o.id + 'label' ? 'Saving…' : o.label_cost_cents != null ? 'Edit label cost' : 'Record label cost'}</button>}
                {(!o.channel || o.channel === 'website') && <button className="text-button danger" disabled={!!busy} onClick={() => void cancel(o)}>Cancel & refund</button>}
                <button className="text-button danger" disabled={!!busy} onClick={() => void deleteOrder(o)}>{busy === o.id + 'delete' ? 'Deleting…' : 'Delete'}</button>
              </div>
            )}
            </>}
          </>
        )}
        {isPackaged && packOnly && (
          <>
            <small>Packaged {o.packaged_at ? stamp(o.packaged_at) : ''}{o.packaged_by_name ? ` · ${o.packaged_by_name}` : ''}{o.packaged_initials ? ` · ${o.packaged_initials}` : ''}</small>
            <div className="actions">
              {!madeOutside && <button type="button" disabled={!!busy || !labeled} onClick={() => void printOrderLabel(o)}>Print label</button>}
              <CaptureFileButton
                label={busy === o.id + 'photos' ? 'Saving…' : ordersOnly ? 'Take photo' : 'Take photos'}
                className="secondary"
                capture
                multiple
                disabled={!!busy}
                onFiles={(files) => { void uploadOrderPhotos(o, files); }}
              />
              {!ordersOnly && (
              <CaptureFileButton
                label={busy === o.id + 'videos' ? 'Saving…' : 'Working video'}
                className="secondary"
                accept="video/*"
                capture
                disabled={!!busy}
                onFiles={(files) => { void uploadOrderVideos(o, files); }}
              />
              )}
            </div>
            <p className="hint">Use Scan out pickup when someone picks the packages up.</p>
          </>
        )}
        {isPackaged && !packOnly && (
          <>
            <small>Packaged {o.packaged_at ? stamp(o.packaged_at) : ''}{o.packaged_by_name ? ` · ${o.packaged_by_name}` : ''}{o.packaged_initials ? ` · ${o.packaged_initials}` : ''}{packagedStale(o) ? ' · not marked shipped for 2 days' : ''}</small>
            <div className="actions">
              {!madeOutside && <button type="button" disabled={!!busy || !labeled} onClick={() => void printOrderLabel(o)}>Print label</button>}
              <button type="button" className="primary" disabled={!!busy} onClick={() => void markShipped(o)}>{busy === o.id + 'shipped' ? 'Saving…' : 'Mark shipped'}</button>
              {o.clerk_label_done_at && <button type="button" className="secondary" disabled={!!busy} onClick={() => void recordLabelCost(o)}>{busy === o.id + 'label' ? 'Saving…' : o.label_cost_cents != null ? 'Edit label cost' : 'Record label cost'}</button>}
              <CaptureFileButton
                label={busy === o.id + 'photos' ? 'Saving…' : 'Take photos'}
                className="secondary"
                capture
                multiple
                disabled={!!busy}
                onFiles={(files) => { void uploadOrderPhotos(o, files); }}
              />
              <CaptureFileButton
                label={busy === o.id + 'videos' ? 'Saving…' : 'Working video'}
                className="secondary"
                accept="video/*"
                capture
                disabled={!!busy}
                onFiles={(files) => { void uploadOrderVideos(o, files); }}
              />
              <button type="button" className="secondary" disabled={!!busy} onClick={() => void stepBack(o)}>Move back one step</button>
            </div>
            <p className="hint">Mark shipped when it leaves the building. That records who tapped it.</p>
          </>
        )}
        {!packOnly && isNeeds && (
          <div className="actions desk-label-actions">
            <h3 className="desk-task-title">Print or upload the label</h3>
            <button type="button" className="primary" disabled={!!busy} onClick={() => document.getElementById(`order-label-${o.id}`)?.click()}>
              {busy === o.id + 'upload' ? 'Uploading…' : o.label_storage_path ? 'Replace label' : 'Upload label'}
            </button>
            <input id={`order-label-${o.id}`} type="file" accept="application/pdf,image/*" hidden disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadOrderLabel(o, f); }} />
            <button type="button" className="primary" disabled={!!busy || !labeled} onClick={() => void printOrderLabel(o)}>Print label</button>
            {o.label_tracking_mismatch && <span className="hint">This PDF does not match the tracking number on eBay.</span>}
            {o.marketplace_tracking_number && !o.label_storage_path && <span className="hint">eBay already has tracking {o.marketplace_tracking_number}. Upload the PDF.</span>}
            {orderCanStepBack(o) && (
              <button type="button" className="secondary" disabled={!!busy} onClick={() => void stepBack(o)}>
                {busy === o.id + 'step-back' ? 'Saving…' : 'Move back one step'}
              </button>
            )}
          </div>
        )}
        </section>
        {!packOnly ? <OrderFacts label={labelText} labeled={labeled} order={o} /> : null}
        {isNeeds && o.weight_verified_lb != null ? <p className="desk-weight-saved">Weight: {o.weight_verified_lb} lbs (saved)</p> : null}
        {!packOnly ? <details className="desk-order-more">
          <summary>Order details</summary>
          {head(o)}{item(o)}
          <div className="order-card-summary">{thumbPhoto && <UnitListThumb client={client} photoPath={thumbPhoto.path} urls={photoUrls} onUrl={(path, url) => mergePhotoUrls({ [path]: url })} className="app-order-thumb" placeholder={null} />}<div className="order-card-info"><small>{channelLabel(o.channel)} · {money(bundleShip ? bundleShip.items.reduce((n, row) => n + Number(row.total_cents || 0), 0) : o.item_cents)} · {bundleShip ? `${bundleShip.itemCount} items` : orderSkuLine(o)}</small>{!bundleShip ? <OrderQtyBadge qty={o.line_qty} className="compact" /> : null}{!bundleShip ? <PackGrabBadge order={o} /> : null}<div className="order-card-tags"><b className={chip.tone === 'warn' ? 'badge-warn' : ''}>{cardStatus}</b></div></div></div>
          {o.fulfillment === 'ship' && !isCanceled && <OrderStepper stage={stage} />}
        </details> : null}
        {!packOnly && labelHit?.orderId === o.id && <LabelTrackingResult hit={labelHit} onDismiss={() => setLabelHit(null)} />}
        {!packOnly && trackingPick?.orderId === o.id && (
          <LabelTrackingPicker
            candidates={trackingPick.candidates}
            busy={!!busy}
            onPick={async (number, carrier) => {
              setBusy(o.id + 'tracking');
              try {
                await orderAdmin(accessToken, { action: 'set_tracking', id: o.id, tracking: number, carrier: carrier || o.carrier || 'USPS' });
                setTrackingPick(null);
                setLabelHit({ orderId: o.id, number, carrier });
                setError('');
                await load();
              } catch (e) { setError(errText(e)); } finally { setBusy(null); }
            }}
            onManual={() => setTrackingPick(null)}
          />
        )}
        {!packOnly && (o.label_tracking_mismatch || o.tracking_exception || (o.tracking_needs_entry && !o.tracking_number)) && (
          <LabelTrackingProblem
            order={o}
            busy={!!busy}
            onUseMarketplace={async () => {
              setBusy(o.id + 'ebay-track');
              try {
                await orderAdmin(accessToken, { action: 'accept_marketplace_tracking', id: o.id });
                setError('');
                await load();
              } catch (e) { setError(errText(e)); } finally { setBusy(null); }
            }}
            onUseLabel={async (number, carrier) => {
              setBusy(o.id + 'label-track');
              try {
                await orderAdmin(accessToken, { action: 'accept_label_tracking', id: o.id, tracking: number, carrier });
                setError('');
                await load();
              } catch (e) { setError(errText(e)); } finally { setBusy(null); }
            }}
            onManual={async (number, carrier) => {
              setBusy(o.id + 'tracking');
              try {
                await orderAdmin(accessToken, { action: 'set_tracking', id: o.id, tracking: number, carrier });
                setError('');
                await load();
              } catch (e) { setError(errText(e)); } finally { setBusy(null); }
            }}
            onRetry={async () => {
              setBusy(o.id + 'retry');
              try {
                await orderAdmin(accessToken, { action: 'retry_label_extract', id: o.id });
                setError('');
                await load();
              } catch (e) { setError(errText(e)); } finally { setBusy(null); }
            }}
            onReplace={() => {
              const input = document.getElementById(`order-label-${o.id}`) as HTMLInputElement | null;
              input?.click();
            }}
          />
        )}
        {(isPackaged || isShipped || isDone) && <OrderTimelineList rows={orderTimeline(o, trackEvents[o.id])} stamp={stamp} />}
        {!packOnly && isShipped && (
          <>
            <small>Shipped {stamp(o.shipped_at!)}{o.shipped_by_name ? ` · ${o.shipped_by_name}` : ''}{shippedStale(o) ? ' · not marked delivered for 10 days' : ''}</small>
            {o.scanned_out_at && <small>Scanned out {stamp(o.scanned_out_at)}{o.scanned_out_by_name ? ` by ${o.scanned_out_by_name}` : ''}</small>}
            {o.refund_requested_at ? <p className="hint">Cancel & refund in progress…</p> : <div className="actions">
              <button type="button" className="primary" disabled={!!busy} onClick={() => void markDelivered(o)}>{busy === o.id + 'delivered' ? 'Saving…' : 'Mark delivered'}</button>
              <button type="button" className="secondary" disabled={!!busy} onClick={() => void stepBack(o)}>{busy === o.id + 'step-back' ? 'Saving…' : 'Move back one step'}</button>
              {!madeOutside && <button type="button" disabled={!!busy || !labeled} onClick={() => void printOrderLabel(o)}>Print label</button>}
              {o.clerk_label_done_at && <button type="button" className="secondary" disabled={!!busy} onClick={() => void recordLabelCost(o)}>{busy === o.id + 'label' ? 'Saving…' : o.label_cost_cents != null ? 'Edit label cost' : 'Record label cost'}</button>}
              {(!o.channel || o.channel === 'website') && <button className="text-button danger" disabled={!!busy} onClick={() => void cancel(o)}>Cancel & refund</button>}
              <button className="text-button danger" disabled={!!busy} onClick={() => void deleteOrder(o)}>{busy === o.id + 'delete' ? 'Deleting…' : 'Delete'}</button>
            </div>}
          </>
        )}
        {!packOnly && isPickup && (
          <>
            <div className={`countdown${o.pickup_deadline && new Date(o.pickup_deadline).getTime() - now < 86400000 ? ' urgent' : ''}`}>Pick up by {o.pickup_deadline ? stamp(o.pickup_deadline) : '—'} · {timeLeft(o.pickup_deadline, now)}</div>
            {o.refund_requested_at ? <p className="hint">Cancel & refund in progress…</p> : <div className="actions">
              <button disabled={!!busy} onClick={() => void pickedUp(o)}>Picked up</button>
              <button className="text-button danger" disabled={!!busy} onClick={() => void cancel(o)}>Cancel & refund</button>
              <button className="text-button danger" disabled={!!busy} onClick={() => void deleteOrder(o)}>{busy === o.id + 'delete' ? 'Deleting…' : 'Delete'}</button>
            </div>}
          </>
        )}
        {!packOnly && isDone && (
          <>
            <small>{o.picked_up_at ? `Picked up ${stamp(o.picked_up_at)} · ${o.picked_up_by || ''}` : `Delivered ${stamp(o.delivered_at!)}${o.delivered_by_name ? ` · ${o.delivered_by_name}` : ''}${o.shipped_at ? ` · shipped ${stamp(o.shipped_at)}` : ''}`}</small>
            <div className="actions">
              <button type="button" className="secondary" disabled={!!busy} onClick={() => void stepBack(o)}>{busy === o.id + 'step-back' ? 'Saving…' : 'Move back one step'}</button>
              {o.clerk_label_done_at && <button type="button" className="secondary" disabled={!!busy} onClick={() => void recordLabelCost(o)}>{busy === o.id + 'label' ? 'Saving…' : o.label_cost_cents != null ? 'Edit label cost' : 'Record label cost'}</button>}
              <button className="text-button danger" disabled={!!busy} onClick={() => void deleteOrder(o)}>{busy === o.id + 'delete' ? 'Deleting…' : 'Delete'}</button>
            </div>
          </>
        )}
        {!packOnly && isCanceled && (
          <>
            <small>{o.cancel_source === 'pickup_expired' ? 'Not picked up by the deadline' : o.cancel_source === 'admin' ? `Canceled in admin${o.cancel_reason ? `: ${o.cancel_reason}` : ''}` : o.cancel_source === 'ebay_api' ? `Canceled on eBay${o.cancel_reason ? `: ${o.cancel_reason}` : ''}` : o.status === 'refunded' ? 'Refunded' : o.status === 'canceled' ? `Canceled${o.cancel_reason ? `: ${o.cancel_reason}` : ''}` : 'Could not complete; refunded automatically'}{o.canceled_at ? ` · ${stamp(o.canceled_at)}` : ''}</small>
            <div className="actions">
              <button className="text-button danger" disabled={!!busy} onClick={() => void deleteOrder(o)}>{busy === o.id + 'delete' ? 'Deleting…' : 'Delete'}</button>
            </div>
          </>
        )}
        {!packOnly && !isVerify && !isNeeds && !isToShip && !isPackaged && !isShipped && !isPickup && !isDone && !isCanceled && (
          <div className="actions">
            <button className="text-button danger" disabled={!!busy} onClick={() => void deleteOrder(o)}>{busy === o.id + 'delete' ? 'Deleting…' : 'Delete'}</button>
          </div>
        )}
        <PackOrderPhotos client={client} storeId={storeId} order={o} refreshKey={photoTick[o.id] || 0} showButton={false} photoOnly={ordersOnly} />
      </div>
    );
  };

  if (scanOut) {
    return <ScanOutPanel client={client} storeId={storeId} stamp={stamp} onClose={() => setScanOut(false)} />;
  }

  return <>
    <header><div><h1>Orders</h1><p>{clerkLabels ? 'Weigh, label, pack, and ship.' : packOnly ? 'Weigh, pack, and ship.' : 'Weigh, pack, and ship. Returns stay on the Returns tab.'}</p></div>
      <div className="actions">
        <button className="secondary" onClick={() => void load()}>Refresh</button>
        {!packOnly && <button className="secondary" disabled={resyncing} onClick={() => {
          setResyncing(!!1);
          setResyncNote('');
          void resyncOrders(accessToken).then(async (note) => {
            setResyncNote(note);
            await load();
          }).catch((e) => setError(errText(e))).finally(() => setResyncing(!!0));
        }}>{resyncing ? 'Resyncing…' : 'Resync orders'}</button>}
      </div></header>
    {resyncNote && <p className="hint">{resyncNote}</p>}
    {ticketSent && <p className="order-ticket-sent" role="status">Ticket submitted</p>}
    {labelMoved && showClerkLabels && <p className="order-ticket-sent" role="status">Moved to Pack</p>}
    {error && <div className="alert" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    <div className="inventory-tabs" role="tablist" aria-label="Order status">
      {(clerkLabels ? [
        ['verifyWeight', shipmentCounts.verifyWeight],
        ['needsLabel', shipmentCounts.needsLabel],
        ['toShip', shipmentCounts.toShip],
        ['packaged', shipmentCounts.packaged],
      ] as const : packOnly ? [
        ['verifyWeight', shipmentCounts.verifyWeight],
        ['toShip', shipmentCounts.toShip],
        ['packaged', shipmentCounts.packaged],
      ] as const : [
        ['all', shipmentCounts.all],
        ['verifyWeight', shipmentCounts.verifyWeight],
        ['needsReview', shipmentCounts.needsReview],
        ['needsLabel', shipmentCounts.needsLabel],
        ['toShip', shipmentCounts.toShip],
        ['packaged', shipmentCounts.packaged],
        ['shipped', shipmentCounts.shipped],
        ['delivered', shipmentCounts.delivered],
        ['canceled', shipmentCounts.canceled],
      ] as const).map(([key, count]) => (
        <button key={key} type="button" role="tab" aria-selected={view === key} className={view === key ? 'active' : ''} onClick={() => { selectView(key); setSelectedIds([]); }}>
          {VIEW_LABEL[key]} {count}
        </button>
      ))}
    </div>
    {!packOnly && <div className="actions" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
      <label>Status{' '}
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} aria-label="Order status filter">
          <option value="all">All statuses</option>
          <option value="paid">Paid</option>
          <option value="canceled">Canceled</option>
          <option value="refunded">Refunded</option>
        </select>
      </label>
      <span className="hint">{rawCount} loaded (no cancelled hide; 400-day window)</span>
    </div>}
    {(view === 'all' || orderSegShowsSearch(view)) && (
      <div className="actions" style={{ marginBottom: 12 }}>
        <input
          type="search"
          value={orderQuery}
          onChange={(e) => setOrderQuery(e.target.value)}
          placeholder="Search SKU, buyer, order #, tracking"
          aria-label="Search orders"
          style={{ minWidth: 260, flex: 1 }}
        />
      </div>
    )}
    {orders === null && <p className="hint">Loading orders…</p>}

    {view === 'packaged' && (
      <div className="actions" style={{ marginBottom: 12 }}>
        <button type="button" className="secondary" onClick={() => setScanOut(true)}>Scan out pickup</button>
      </div>
    )}
    {shipSelect && <BulkShipBar rows={activeShipments} ids={shipIds} busy={busy === 'bulk-ship'} onChange={setShipIds} onShip={() => void markSelectedShipped()} />}
    {shipSelect && shipNote && <p className="order-ticket-sent" role="status">{shipNote}</p>}
    {view==='toShip' && <button type="button" className="desktop-pick-list" disabled={!active.length} onClick={()=>document.querySelector('.ticket.order')?.scrollIntoView({behavior:'smooth',block:'start'})}>
      <span><strong>Pick list</strong><small>sorted by bay · row · bin</small></span><b>Start ›</b>
    </button>}

    <section className="panel drilldown" aria-live="polite">
      <div className="section-head">
        <div>
          <div className="eyebrow">BREAKDOWN</div>
          <h2>{VIEW_LABEL[view]} · {summary.totals.count} order{summary.totals.count === 1 ? '' : 's'}{packOnly ? '' : ` · ${money(summary.totals.total)}`}</h2>
        </div>
      </div>
      {!packOnly && summary.totals.count > 0 && (
        <p className="hint">{summary.channels.map((row) => `${channelLabel(row.channel)} ${row.count}`).join(' · ')} · {money(summary.totals.total)}</p>
      )}

      {activeShipments.length === 0
        ? <div className="empty">{view === 'all' ? 'No orders match this filter.' : view === 'verifyWeight' ? 'No orders are waiting on a weight check.' : view === 'needsReview' ? 'No orders need review.' : view === 'needsLabel' ? 'No orders are waiting on a label.' : view === 'toShip' ? 'Nothing to ship.' : view === 'packaged' ? 'Nothing is waiting on a carrier scan.' : view === 'shipped' ? 'None in transit.' : view === 'delivered' ? 'No delivered orders yet.' : 'None.'}</div>
        : showClerkLabels ? (
          <div className="clerk-label-list">
            {activeShipments.map((ship) => <ClerkLabelCard key={ship.id} shipment={ship} busy={!!busy} moving={busy === `clerk-label:${ship.id}`} onNext={() => void moveClerkLabel(ship)} />)}
          </div>
        )
        : <table className="desk-table">
            <thead><tr>{shipSelect ? <th className="bulk-ship-cell" aria-label="Select" /> : null}{selectMode ? <th aria-label="Select" /> : null}<th>SKU</th><th>Item</th>{packOnly ? null : <th>Channel</th>}<th>Status</th>{packOnly ? null : <th>Total</th>}</tr></thead>
            <tbody>
              {activeShipments.map((ship) => {
                const o = ship.lead;
                const linked = o.match_status === 'matched' || (!!o.sku && o.sku !== 'UNMATCHED' && !!o.sale_id);
                const title = ship.bundled
                  ? `${ship.itemCount} items · ${orderBuyerLabel(o) || 'Buyer'}`
                  : linked ? (o.title || o.marketplace_title || 'Item') : (o.marketplace_title || o.title || 'Marketplace sale');
                const selected = ship.items.every((row) => selectedIds.includes(row.id));
                const unbundleOk = ship.bundled && canUnbundle(ship.items).ok;
                return <tr key={ship.id}>
                  {shipSelect ? (
                    <td className="bulk-ship-cell">
                      <input type="checkbox" className="bulk-ship-check" aria-label={`Select SKU ${o.sku}`} disabled={busy === 'bulk-ship' || !bulkShippable(ship)} checked={ship.items.every((row) => shipIds.includes(row.id))} onChange={() => setShipIds((prev) => toggleBulkShip(prev, ship))} />
                    </td>
                  ) : null}
                  {selectMode ? (
                    <td>
                      <input
                        type="checkbox"
                        checked={selected}
                        aria-label={`Select ${ship.itemCount} item shipment`}
                        onChange={() => {
                          const ids = ship.items.map((row) => row.id);
                          setSelectedIds((prev) => {
                            const allOn = ids.every((id) => prev.includes(id));
                            if (allOn) return prev.filter((id) => !ids.includes(id));
                            return [...new Set([...prev, ...ids])];
                          });
                        }}
                      />
                    </td>
                  ) : null}
                  <td>
                    <button type="button" className="linkish" onClick={() => setOpenId(o.id)}>{ship.bundled ? ship.items.map((row) => row.sku && row.sku !== 'UNMATCHED' ? row.sku : 'Needs SKU').join(', ') : (o.sku && o.sku !== 'UNMATCHED' ? o.sku : 'Needs SKU')}</button>
                    {unbundleOk ? (
                      <div><button type="button" className="text-button" onClick={() => void (async () => {
                        if (!window.confirm(`Split these ${ship.itemCount} items back into separate rows?`)) return;
                        setBusy('unbundle'); setError('');
                        const { error: e } = await client.rpc('portal_unbundle_orders', { p_ids: ship.items.map((row) => row.id) });
                        if (e) setError(e.message === 'label_exists' ? 'Void the label first, then unbundle.' : e.message);
                        await load(); setBusy(null);
                      })()}>Unbundle</button></div>
                    ) : null}
                  </td>
                  <td>
                    <div className="desk-order-lines">
                      {ship.items.map((row) => {
                        const linePhoto = listThumbPhoto(photoMap[row.sku] || []);
                        const lineWhere = locations[row.sku]?.[0] || 'In store';
                        const lineTitle = ship.bundled
                          ? (row.title || row.marketplace_title || 'Item')
                          : title;
                        return (
                          <div key={row.id} className="desk-order-item">
                            <UnitListThumb
                              client={client}
                              photoPath={linePhoto?.path}
                              urls={photoUrls}
                              onUrl={(path, url) => mergePhotoUrls({ [path]: url })}
                              className="desk-order-thumb"
                              placeholder={<span className="desk-order-thumb empty" aria-hidden="true" />}
                            />
                            <div>
                              <OrderQtyBadge qty={row.line_qty} className="compact" />
                              <PackGrabBadge order={row} />
                              {lineTitle}
                              <br />
                              <small>{ship.bundled ? `${orderSkuLine(row)} · ` : ''}{orderPackSkuLine(row) ? `${orderPackSkuLine(row)} · ` : ''}{lineWhere}</small>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </td>
                  {packOnly ? null : <td>{channelLabel(o.channel)}</td>}
                  <td>{view === 'needsReview' ? 'Needs review' : orderChip(o).text}</td>
                  {packOnly ? null : <td className="desk-num">{money(ship.items.reduce((n, row) => n + Number(row.total_cents || 0), 0))}</td>}
                </tr>;
              })}
            </tbody>
          </table>}
      {selectMode && selectedIds.length >= 2 && (
        <div className="orders-bundle-bar desk-bundle-bar">
          {bundleReady.reason === 'missing_address' && (
            <BundleShipToForm
              draft={shipToDraft}
              onChange={setShipToDraft}
              hint={bundleReady.message}
            />
          )}
          <button
            type="button"
            className="orders-bundle-btn"
            disabled={
              !!busy
              || (!bundleReady.ok && bundleReady.reason !== 'missing_address')
              || (bundleReady.reason === 'missing_address' && !shipToReady(shipToDraft))
            }
            onClick={() => void (async () => {
              const needsShipTo = !bundleReady.ok && bundleReady.reason === 'missing_address';
              if (!bundleReady.ok && !needsShipTo) { setError(bundleReady.message || 'Cannot bundle.'); return; }
              if (needsShipTo && !shipToReady(shipToDraft)) {
                setError('Enter street, city, state, and ZIP, then Bundle.');
                return;
              }
              const buyerLabel = (needsShipTo ? shipToDraft.buyer_name : selectedOrders[0].buyer_name) || 'this buyer';
              const clearNote = bundleReady.clearsLabels
                ? '\n\nAny existing labels/tracking on these lines will be cleared so you can upload ONE shared label for the box.'
                : '\n\nNext: upload one shipping label for the whole box.';
              if (!window.confirm(`Bundle ${selectedOrders.length} items for ${buyerLabel} into one shipment?${clearNote}`)) return;
              setBusy('bundle'); setError('');
              const ids = selectedOrders.map((row) => row.id);
              if (needsShipTo) {
                const { error: shipErr } = await client.rpc('portal_set_order_ship_to', {
                  p_ids: ids,
                  p_buyer_name: shipToDraft.buyer_name.trim() || null,
                  p_line1: shipToDraft.ship_line1.trim(),
                  p_line2: shipToDraft.ship_line2.trim() || null,
                  p_city: shipToDraft.ship_city.trim(),
                  p_region: shipToDraft.ship_region.trim(),
                  p_postal: shipToDraft.ship_postal.trim(),
                  p_country: 'US',
                });
                if (shipErr) {
                  setError(shipErr.message === 'missing_address' ? 'Enter street, city, state, and ZIP.' : shipErr.message);
                  setBusy(null);
                  return;
                }
              }
              const { error: e } = await client.rpc('portal_bundle_orders', { p_ids: ids });
              if (e) {
                setError(e.message === 'different_buyer' ? 'Different buyers — cannot bundle.'
                  : e.message === 'different_address' ? 'Ship-to addresses do not match — cannot bundle.'
                    : e.message === 'not_open' ? 'One of those is already packaged or shipped.'
                      : e.message);
              } else {
                setSelectedIds([]);
                setShipToDraft(emptyShipTo());
              }
              await load(); setBusy(null);
            })}
          >
            {busy === 'bundle'
              ? 'Bundling…'
              : bundleReady.reason === 'missing_address'
                ? `Save address & Bundle ${selectedIds.length}`
                : `Bundle ${selectedIds.length}`}
          </button>
          {bundleReady.message && bundleReady.reason !== 'missing_address'
            ? <p className="orders-bundle-hint">{bundleReady.message}</p>
            : null}
        </div>
      )}
      {openId && !showClerkLabels && active.some((o) => o.id === openId) && createPortal(
        <>
          <button type="button" className="desk-drawer-scrim" aria-label="Close order" onClick={() => setOpenId(null)} />
          <div className="desk-drawer" role="dialog" aria-modal="true" aria-label="Order details">
            {renderTicket(active.find((o) => o.id === openId)!)}
          </div>
        </>,
        document.body,
      )}
    </section>
    {labelOrder && (
      <LabelDialog
        order={labelOrder}
        accessToken={accessToken}
        money={money}
        onClose={() => setLabelOrder(null)}
        onPurchased={() => { void load(); }}
        onDone={() => { setLabelOrder(null); void load(); }}
      />
    )}
    {packagedConfirm && (
      <PackagedInitialsModal
        subtitle={`${orderLineQty(packagedConfirm.line_qty) ? `Ship ${orderLineQty(packagedConfirm.line_qty)} · ` : ''}${orderSkuLine(packagedConfirm)} · type your initials to verify the product works and is good to ship.`}
        busy={busy === packagedConfirm.id + 'packaged'}
        error={packagedConfirmError}
        onCancel={() => { if (busy !== packagedConfirm.id + 'packaged') { setPackagedConfirm(null); setPackagedConfirmError(''); } }}
        onConfirm={(initials) => void markPackaged(packagedConfirm, initials)}
      />
    )}
    {labelCostAsk && (
      <LabelCostModal
        orderLabel={`${channelLabel(labelCostAsk.order.channel)} ${labelCostAsk.order.order_no || ''}`.trim()}
        currentCents={labelCostAsk.order.label_cost_cents}
        busy={labelCostBusy}
        error={labelCostError}
        onSave={(cents) => saveUploadedLabelCost(cents)}
      />
    )}
  </>;
}
