import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useHideClerkGuides } from '../clerkGuideVisibility';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type WebOrder } from '../OrdersPage';
import { hydratePhotoUrlCache, listThumbOriginalPaths, listThumbPhoto, loadUnitPhotos, persistPhotoUrlCache, signListThumbs, signPhotoUrls, type UnitPhoto } from '../unitPhotos';
import { errText } from '../errText';
import { shortError } from './shortError';
import { loadLocationChoices, loadOrderLocations, orderLocationCompare } from '../locationOrder';
import { sortLocationChoices, type LocationChoice } from '../locationPlace';
import { fileToBase64, labelFileUrl, orderAdmin } from '../orderLabel';
import { PRINT_PAPER, canShareLabelFile, currentLabelPrintKind, loadPrintableLabel, openShippingLabel, phoneLabelPrint, shareWasCancelled, shareWarmedLabel, showPhoneLabel } from '../labelPrint';
import { hasLabel, orderCanMarkPackaged, orderHasClearableLabel, orderNeedsLabel, orderNeedsWeightVerify, orderStage, packagedStale, shipmentListStage, shipmentQueue, shippedStale, trackingTail, type OrderStage } from '../orderStage';
import { useVisibleInterval } from '../useVisibleInterval';
import { dropInflightWebOrders, loadOrderConditions, loadPortalWebOrders } from '../webOrders';
import { SEG_SHORT, STORE_PHONE_SEG, orderSoldConditionLabel, shipmentSoldConditionLabel } from '../orderDisplay';
import { AppOrderDetail } from './AppOrderDetail';
import { AppOrderRow } from './AppOrderRow';
import { AppShipmentCard, type ShipmentView } from './AppShipmentCard';
import { AppShipmentDetail } from './AppShipmentDetail';
import { floorFunctionUrl } from '../floorApi';
import { shipBundleRest } from '../bundleShip';
import { labelUploadUi, type LabelUploadResponse, type LabelUploadUi } from '../labelUploadFeedback';
import { LabelCostModal } from '../LabelCostModal';
import { LabelTrackingPicker, LabelTrackingResult } from '../LabelTrackingResult';
import {
  BundleShipToForm,
  emptyShipTo,
  shipToReady,
  type ShipToDraft,
} from '../BundleShipToForm';
import {
  canManualBundle,
  canUnbundle,
  dedupeOrders,
  listShipments,
  suggestBundleGroups,
} from '../orderShipments';
import { AppOrdersReplacement } from './AppOrdersReplacement';
import { durableOrderPhotoFiles, durableOrderVideoFiles, saveOrderPhotos, saveOrderVideos } from '../packOrderPhotos';
import { packagedInitialsError } from '../packagedInitials';
import { PackagedInitialsModal } from '../packagedInitialsModal';
import { orderSegShowsSearch, shipmentMatchesQuery } from '../orderSearch';
import { ClerkGuideGate } from '../ClerkGuideGate';
import { isClerkGuideSkippedToday, ORDERS_GUIDE } from '../clerkGuides';
import { OrderPackPrepGate, orderPackPrepDone } from '../OrderPackPrepGate';
import { resyncOrders } from '../orderResync';
import { clerkLabelIds, clerkLabelShipment, markClerkLabelDone } from '../clerkLabel';
import { ClerkLabelCard } from '../ClerkLabelCard';
import { bulkShipSelected, bulkShippable, markRowsShipped, toggleBulkShip } from '../bulkShip';
import { BulkShipBar } from '../BulkShipBar';

type Seg = 'verifyWeight' | 'needsReview' | 'needsLabel' | 'toShip' | 'packaged' | 'shipped' | 'delivered' | 'canceled';

const CHANNEL: Record<string, string> = {
  website: 'Website', ebay: 'eBay', amazon: 'Amazon', tiktok: 'TikTok', depop: 'Depop', mercari: 'Mercari',
};

type Props = {
  client: SupabaseClient;
  storeId: string;
  accessToken: string;
  money: (n: number) => string;
  stamp: (s: string) => string;
  isAdmin?: boolean;
  /** Admin and owner see tracking digits. Staff do not. */
  seeTracking?: boolean;
  refreshKey?: number;
  onPullReady?: () => void;
  /** Paul pack-queue chrome. */
  paulUi?: boolean;
  /** Phone app uses the Weigh / Pack / Ship retail queues. */
  storePhone?: boolean;
  /** Clock login 2222 skips the orders guideline and gets her own Label tab. */
  ordersOnly?: boolean;
  /** Home row opens this queue. */
  focusQueue?: 'verifyWeight' | 'needsLabel' | 'toShip' | 'packaged' | null;
  onFocusQueueHandled?: () => void;
  /** Open this order once the list loads (from a ticket). */
  focusOrderId?: string | null;
  onFocusHandled?: () => void;
};

type TrackEvent = { status?: string; status_detail?: string | null; location?: string | null; occurred_at?: string | null };

export function AppOrders({ focusOrderId, onFocusHandled, client, storeId, accessToken, money, stamp, isAdmin = false, seeTracking = false, refreshKey = 0, onPullReady, paulUi = !!0, storePhone = false , ordersOnly = false , focusQueue = null, onFocusQueueHandled }: Props) { // pragma: allowlist secret
  const [seg, setSeg] = useState<Seg>(() => {
    const tab = new URLSearchParams(location.search).get('ordersTab');
    let fromPrint = '';
    try { fromPrint = sessionStorage.getItem('floor-print-return') || ''; } catch { /* private mode */ }
    if (tab === 'toShip' || fromPrint === 'toShip') {
      try { sessionStorage.removeItem('floor-print-return'); } catch { /* private mode */ }
      return 'toShip';
    }
    return 'verifyWeight';
  });
  useEffect(() => {
    if (!focusQueue) return;
    setSeg(focusQueue);
    onFocusQueueHandled?.();
  }, [focusQueue, onFocusQueueHandled]);
  const [bundlesLoaded, setBundlesLoaded] = useState(!!0);
  const focusOpened = useRef<string | null>(null);
  const hideGuides = useHideClerkGuides();
  const [showGuide, setShowGuide] = useState(() => !isClerkGuideSkippedToday('orders'));
  const [packPrepReady, setPackPrepReady] = useState(false);
  const [orders, setOrders] = useState<WebOrder[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<WebOrder | null>(null);
  const [openShipmentId, setOpenShipmentId] = useState<string | null>(null);
  const [events, setEvents] = useState<TrackEvent[]>([]);
  const [locations, setLocations] = useState<Record<string, string[]>>({});
  const [bundleNote, setBundleNote] = useState('');
  const [photoMap, setPhotoMap] = useState<Record<string, UnitPhoto[]>>({});
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>(() => {
    hydratePhotoUrlCache(`${storeId}:orders`);
    return {};
  });
  const mergePhotoUrls = useCallback((extra: Record<string, string>) => {
    if (!Object.keys(extra).length) return;
    setPhotoUrls((prev) => {
      const next = { ...prev, ...extra };
      persistPhotoUrlCache(`${storeId}:orders`, next);
      return next;
    });
  }, [storeId]);
  const [locationOptions, setLocationOptions] = useState<LocationChoice[]>([]);
  const [busy, setBusy] = useState('');
  const [labelOpen, setLabelOpen] = useState(false);
  const [trackingDraft, setTrackingDraft] = useState('');
  const [labelHit, setLabelHit] = useState<{ number: string; carrier?: string | null; layer?: string | null } | null>(null);
  const [trackingPick, setTrackingPick] = useState<LabelUploadResponse['tracking_candidates']>();
  const [labelCostAsk, setLabelCostAsk] = useState<{ order: WebOrder; ui: LabelUploadUi } | null>(null);
  const [labelCostError, setLabelCostError] = useState('');
  const [labelCostBusy, setLabelCostBusy] = useState(!!0); // pragma: allowlist secret
  const [bundleLinks, setBundleLinks] = useState<{ order_id: string; peer_id: string }[]>([]);
  const [bundleSplits, setBundleSplits] = useState<string[]>([]);
  const [bundleRates, setBundleRates] = useState<unknown[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bundlePickMode, setBundlePickMode] = useState(false);
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [shipToDraft, setShipToDraft] = useState<ShipToDraft>(() => emptyShipTo());
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [replacementOpen, setReplacementOpen] = useState(false);
  const [packagedConfirm, setPackagedConfirm] = useState<{ kind: 'order'; order: WebOrder } | { kind: 'shipment'; shipment: ShipmentView } | null>(null);
  const [packagedConfirmError, setPackagedConfirmError] = useState('');
  const [orderQuery, setOrderQuery] = useState('');
  const [resyncing, setResyncing] = useState(!!0);
  const [resyncNote, setResyncNote] = useState('');
  const [ticketSent, setTicketSent] = useState(!!0);
  const [labelMoved, setLabelMoved] = useState(!!0);
  const [shipIds, setShipIds] = useState<string[]>([]);
  const [shipNote, setShipNote] = useState('');
  const clerkLabels = ordersOnly && !isAdmin;
  const packProofInput = useRef<HTMLInputElement>(null);
  const [photoTick, setPhotoTick] = useState(0);
  const labelInput = useRef<HTMLInputElement>(null);
  const tabRowRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!addMenuOpen) return;
    function onDoc(e: MouseEvent) {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) setAddMenuOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [addMenuOpen]);

  const load = useCallback(async () => {
    try {
      const bundleJob = Promise.resolve(client.rpc('portal_bundle_state'));
      const { data, error: e } = await loadPortalWebOrders(client);
      if (e) throw e;
      const raw = Array.isArray(data) ? (data as WebOrder[]) : [];
      const list = dedupeOrders(raw.filter((o) => o.payment_env !== 'sandbox' && !(o.order_no || '').toLowerCase().startsWith('sandbox'))) as WebOrder[];
      // Keep shipment detail open across reload when the bundle still exists.
      const skus = [...new Set(list.map((o) => o.sku).filter(Boolean))];
      const conditions = await loadOrderConditions(client, storeId, skus, !isAdmin).catch(() => ({} as Record<string, string>));
      const withCondition = list.map((order) => ({
        ...order,
        condition: conditions[order.sku] || order.condition || null,
      }));
      // Bundles land with the orders so a held bundle's other lines never flash in Weigh.
      const bundleRes = await bundleJob;
      const state = (bundleRes.data || {}) as { links?: { order_id: string; peer_id: string }[]; splits?: string[]; rates?: unknown[] };
      setBundleLinks(Array.isArray(state.links) ? state.links : []);
      setBundleSplits((state.splits || []).map(String));
      setBundleRates(Array.isArray(state.rates) ? state.rates : []);
      setBundlesLoaded(!!1);
      setOrders(withCondition);
      setOpen((prev) => (prev ? withCondition.find((order) => order.id === prev.id) || prev : null));
      const photosJob = loadUnitPhotos(client, storeId, skus).then(async (photos) => ({
        photos,
        signed: await signListThumbs(client, listThumbOriginalPaths(photos)),
      })).catch(() => ({ photos: {} as Record<string, UnitPhoto[]>, signed: {} as Record<string, string> }));
      const [locations, locationChoices, photoPack] = await Promise.all([
        loadOrderLocations(client, storeId, skus),
        loadLocationChoices(client, storeId),
        photosJob,
      ]);
      setLocations(locations);
      setPhotoMap(photoPack.photos);
      mergePhotoUrls(photoPack.signed);
      setLocationOptions(sortLocationChoices(locationChoices));
    } catch (e) {
      setBundlesLoaded(!!1);
      setError(shortError(errText(e)));
    }
  }, [client, isAdmin, mergePhotoUrls, storeId]);

  useVisibleInterval(load, 60_000);

  useEffect(() => {
    if (!refreshKey) return;
    void load().finally(() => onPullReady?.());
  }, [refreshKey, load, onPullReady]);

  const sign = useCallback((paths: string[]) => signPhotoUrls(client, paths), [client]);

  const loadEvents = useCallback(async (id: string) => {
    const { data, error: e } = await client.rpc('portal_order_timeline', { p_order: id });
    if (e) { setEvents([]); return; }
    setEvents((data || []) as TrackEvent[]);
  }, [client]);

  useEffect(() => {
    if (!open) { setEvents([]); return; }
    setTrackingDraft(open.tracking_number || '');
    void loadEvents(open.id);
  }, [open?.id, loadEvents]);

  useEffect(() => {
    const root = tabRowRef.current;
    if (!root) return;
    const active = root.querySelector('button.active');
    if (active instanceof HTMLElement) active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [seg]);

  const buckets = useMemo(() => {
    const list = orders || [];
    const put = (stage: OrderStage) => list.filter((o) => orderStage(o) === stage);
    return {
      verifyWeight: put('verifyWeight'),
      needsLabel: put('needsLabel'),
      toShip: put('toShip'),
      packaged: put('packaged'),
      shipped: put('shipped'),
      delivered: put('delivered'),
      canceled: put('canceled'),
    };
  }, [orders]);

  const bundleOpts = useMemo(() => ({
    links: bundleLinks,
    splitIds: bundleSplits,
    rates: bundleRates,
  }), [bundleLinks, bundleSplits, bundleRates]);

  const shipmentBuckets = useMemo(() => {
    const groupSegs: Exclude<Seg, 'needsReview'>[] = ['verifyWeight', 'needsLabel', 'toShip', 'packaged'];
    const out: Record<Seg, ShipmentView[]> = {
      verifyWeight: [], needsReview: [], needsLabel: [], toShip: [], packaged: [], shipped: [], delivered: [], canceled: [],
    };
    const openLines = groupSegs.flatMap((key) => buckets[key] || []);
    const ships = listShipments(openLines, bundleOpts) as ShipmentView[];
    for (const ship of ships) {
      const key = shipmentQueue(ship.items) as Seg;
      if (key === 'needsReview') {
        if (isAdmin) out.needsReview.push(ship);
        continue;
      }
      if (!groupSegs.includes(key)) continue;
      if (clerkLabels && key === 'needsLabel' && !clerkLabelShipment(ship.items)) continue;
      out[key].push(ship);
    }
    for (const key of [...groupSegs, 'needsReview' as Seg]) {
      out[key].sort((a, b) => {
        if (isAdmin) {
          const at = a.items.some((o) => o.order_no === 'TEST-SHIP-FLOW') ? -1 : 0;
          const bt = b.items.some((o) => o.order_no === 'TEST-SHIP-FLOW') ? -1 : 0;
          if (at !== bt) return at - bt;
        }
        return orderLocationCompare(
          locations[a.lead.sku]?.[0] || '99999',
          locations[b.lead.sku]?.[0] || '99999',
          locationOptions,
        );
      });
    }
    for (const key of ['shipped', 'delivered', 'canceled'] as const) {
      out[key] = (buckets[key] || []).map((o) => ({
        id: o.id, bundled: false, itemCount: 1, items: [o], lead: o, package: null,
      }));
    }
    return out;
  }, [buckets, bundleOpts, isAdmin, clerkLabels, locations, locationOptions]);

  const shipments = useMemo(() => {
    const list = shipmentBuckets[seg] || [];
    if (!orderSegShowsSearch(seg)) return list;
    return list.filter((ship) => shipmentMatchesQuery(ship, orderQuery));
  }, [shipmentBuckets, seg, orderQuery]);
  /** A clerk's ticket takes the order off their queue right away. */
  function onTicketSubmitted(orderId: string) {
    setOrders((prev) => (prev || []).map((o) => (o.id === orderId ? { ...o, weight_reviews: [{ order_id: orderId }] } : o)));
    setOpen(null);
    setOpenShipmentId(null);
    setTicketSent(!!1);
    dropInflightWebOrders();
    void load();
  }

  const openShipment = useMemo(() => {
    if (!openShipmentId) return null;
    for (const key of Object.keys(shipmentBuckets) as Seg[]) {
      const hit = shipmentBuckets[key].find((row) => row.id === openShipmentId);
      if (hit) return hit;
    }
    return null;
  }, [openShipmentId, shipmentBuckets]);
  // Open a ticket's order right away, then switch to its bundle once bundle links arrive.
  useEffect(() => {
    if (!focusOrderId || !orders) return;
    const alreadyOpen = focusOpened.current === focusOrderId;
    if (alreadyOpen && (!bundlesLoaded || open?.id !== focusOrderId)) {
      if (open?.id !== focusOrderId) onFocusHandled?.();
      return;
    }
    for (const key of Object.keys(shipmentBuckets) as Seg[]) {
      const ship = shipmentBuckets[key].find((row) => row.items.some((item) => item.id === focusOrderId));
      if (!ship) continue;
      if (clerkLabels && key === 'needsLabel') { setSeg(key); break; }
      if (!isAdmin && key !== 'verifyWeight' && key !== 'toShip' && key !== 'packaged') break;
      setSeg(key);
      if (ship.bundled) {
        setOpen(null);
        setOpenShipmentId(ship.id);
      } else if (!alreadyOpen) {
        setOpen(ship.lead);
      }
      break;
    }
    focusOpened.current = focusOrderId;
    if (bundlesLoaded) onFocusHandled?.();
  }, [focusOrderId, onFocusHandled, orders, bundlesLoaded, shipmentBuckets, isAdmin, clerkLabels, open?.id]);
  // Once weighed, 2222's eBay orders show only on the Label tab.
  const openAwaitsClerkLabel = clerkLabels && !!open && shipmentBuckets.needsLabel.some((row) => row.items.some((item) => item.id === open.id));
  useEffect(() => {
    if (openAwaitsClerkLabel) setOpen(null);
  }, [openAwaitsClerkLabel]);
  useEffect(() => {
    if (openShipmentId && !openShipment) setOpenShipmentId(null);
  }, [openShipmentId, openShipment]);

  useEffect(() => {
    if (!open) {
      setPackPrepReady(false);
      return;
    }
    setPackPrepReady(orderPackPrepDone(open.id) || isClerkGuideSkippedToday('order_pack'));
  }, [open?.id]);

  useEffect(() => {
    if (!openShipment) return;
    setPackPrepReady(orderPackPrepDone(openShipment.lead.id) || isClerkGuideSkippedToday('order_pack'));
  }, [openShipment?.lead.id]);

  useEffect(() => {
    if (!phoneLabelPrint() || !orders) return;
    for (const order of orders) {
      if (!hasLabel(order)) continue;
      const stage = orderStage(order);
      if (stage !== 'toShip' && stage !== 'packaged') continue;
      void warmLabel(order).catch(() => undefined);
    }
  }, [orders]);

  useEffect(() => {
    if (!phoneLabelPrint()) return;
    const target = open || openShipment?.lead || null;
    if (!target || !hasLabel(target)) return;
    void warmLabel(target).catch(() => undefined);
  }, [open?.id, openShipment?.lead.id]);

  const selectMode = isAdmin && bundlePickMode && (seg === 'verifyWeight' || seg === 'needsLabel' || seg === 'toShip');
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
  const suggestions = useMemo(() => {
    if (!selectMode) return [] as { id: string; buyer: string; itemCount: number; ids: string[] }[];
    const lines = (
      seg === 'verifyWeight' ? buckets.verifyWeight
        : seg === 'needsLabel' ? buckets.needsLabel
          : buckets.toShip
    ) || [];
    return suggestBundleGroups(lines, bundleOpts) as { id: string; buyer: string; itemCount: number; ids: string[] }[];
  }, [selectMode, seg, buckets, bundleOpts]);
  const suggestById = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of suggestions) {
      const hint = `Same buyer: Bundle? (${group.itemCount})`;
      for (const id of group.ids) map.set(id, hint);
    }
    return map;
  }, [suggestions]);

  async function runAction(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError('');
    try {
      await fn();
      await load();
    } catch (e) {
      const msg = errText(e);
      setError(shortError(
        /verify the item weight/i.test(msg)
          ? 'Save the item weight on Verify weight first, then upload the label.'
          : msg,
      ));
    } finally {
      setBusy('');
    }
  }

  async function setPickLocation(order: WebOrder, code: string) {
    if (!code) return;
    await runAction('location', async () => {
      const { error: e } = await client.rpc('portal_set_unit_pick_location', { p_sku: order.sku, p_location: code });
      if (e) throw e;
    });
  }

  async function markShipped(o: WebOrder) {
    let ok = false;
    const barcode = String(o.tracking_number || o.marketplace_tracking_number || '').trim();
    await runAction('shipped', async () => {
      const { error: e } = await client.rpc('portal_mark_order_shipped', {
        p_order: o.id,
        p_barcode: barcode || null,
        p_override_reason: null,
      });
      if (e) {
        const msg = e.message === 'order_not_packaged'
          ? 'Tap Packaged before marking it shipped.'
          : e.message === 'tracking_mismatch'
            ? "Doesn't match this order — check the package"
            : e.message === 'tracking_required'
              ? 'Scan or type the tracking number on the label.'
              : e.message === 'override_reason_required'
                ? 'An admin note is required when there is no tracking on file.'
                : e.message === 'portal_access_denied'
                  ? 'Only an admin can override a missing tracking number.'
                  : e.message;
        throw new Error(msg);
      }
      ok = true;
      const extra = await shipBundleRest(client, o.id, barcode);
      if (extra) setBundleNote(extra);
    });
    return ok;
  }

  async function markSelectedShipped() {
    const rows = bulkShipSelected(shipments, shipIds);
    if (busy || !rows.length) return;
    setBusy('bulk-ship');
    setError('');
    setShipNote('');
    const res = await markRowsShipped(client, rows);
    setShipIds(res.failedIds);
    setShipNote(res.note);
    setError(res.error);
    dropInflightWebOrders();
    await load();
    setBusy('');
  }

  async function markDelivered(o: WebOrder) {
    await runAction('delivered', async () => {
      const { error: e } = await client.rpc('portal_mark_order_delivered', { p_order: o.id });
      if (e) throw new Error(e.message === 'portal_access_denied' ? 'Only an admin can mark an order delivered.' : e.message);
    });
  }

  async function markShipmentDelivered(shipment: ShipmentView) {
    await runAction('delivered', async () => {
      for (const order of shipment.items) {
        if (order.delivered_at) continue;
        const { error: e } = await client.rpc('portal_mark_order_delivered', { p_order: order.id });
        if (e) throw new Error(e.message === 'portal_access_denied' ? 'Only an admin can mark an order delivered.' : e.message);
      }
    });
  }

  function requestMarkPackaged(o: WebOrder) {
    const ch = (o.channel || '').toLowerCase();
    if ((ch === 'amazon' || ch === 'tiktok') && !o.pack_proof_photo_path) {
      setError('Amazon/TikTok orders need a pack photo before Packaged.');
      return;
    }
    setError('');
    setPackagedConfirmError('');
    setPackagedConfirm({ kind: 'order', order: o });
  }

  async function markPackaged(o: WebOrder, initials: string) {
    setBusy('packaged');
    setError('');
    setPackagedConfirmError('');
    try {
      const { error: e } = await client.rpc('portal_mark_order_packaged', { p_order: o.id, p_initials: initials });
      if (e) throw new Error(packagedInitialsError(e.message));
      setPackagedConfirm(null);
    } catch (err) {
      const message = shortError(errText(err));
      setPackagedConfirmError(message);
      setError(message);
      return;
    } finally {
      setBusy('');
      await load();
    }
  }

  async function moveClerkLabel(shipment: ShipmentView) {
    if (busy) return;
    const ids = clerkLabelIds(shipment.items);
    setBusy(`clerk-label:${shipment.id}`);
    setError('');
    setLabelMoved(!!0);
    try {
      const at = await markClerkLabelDone(client, ids);
      setOrders((prev) => (prev || []).map((o) => (ids.includes(o.id) ? { ...o, clerk_label_done_at: at } : o)));
      setLabelMoved(!!1);
    } catch (e) {
      setError(shortError(errText(e)));
    } finally {
      setBusy('');
      dropInflightWebOrders();
      void load();
    }
  }

  async function verifyOrderWeight(o: WebOrder, weightLb: number, confirmed = Boolean()) {
    // Linked open lines share one box: solo verify left peers on Needs label and
    // staff phones dropped those peers from Verify weight.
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
      const shipment = listShipments(openPeers, {
        links: bundleLinks,
        splitIds: bundleSplits,
        rates: bundleRates as never[],
      }).find((s: ShipmentView) => s.items.some((item) => String(item.id) === String(o.id)));
      if (shipment && shipment.items.length > 1) {
        await verifyShipmentWeight(shipment, weightLb);
        return;
      }
    }
    setBusy('weight');
    setError('');
    try {
      const { error: e } = await client.rpc('portal_verify_order_weight', {
        p_order: o.id, p_weight_lb: weightLb, p_confirmed: confirmed,
      });
      if (e) {
        throw new Error(e.message === 'invalid_weight'
          ? 'Enter a weight greater than 0 and under 200 lb.'
          : e.message);
      }
      const seller = String(o.ebay_seller_username || '').toLowerCase();
      if ((o.channel || '').toLowerCase() === 'ebay' && seller === 'ikonikdeals2026') {
        try {
          await orderAdmin(accessToken, { action: 'sync_ebay_weight', id: o.id });
        } catch (syncErr) {
          // Weight is saved in Floor; keep the eBay error visible before print.
          setError(syncErr instanceof Error ? syncErr.message : String(syncErr));
        }
      }
    } catch (e) {
      setError(shortError(errText(e)));
    } finally {
      setBusy('');
      await load();
    }
  }

  async function verifyShipmentWeight(shipment: ShipmentView, weightLb: number) {
    setBusy('weight');
    setError('');
    try {
      const ids = shipment.items.map((o) => o.id);
      const { error: e } = await client.rpc('portal_verify_shipment_weight', {
        p_ids: ids, p_weight_lb: weightLb,
      });
      if (e) {
        throw new Error(e.message === 'invalid_weight'
          ? 'Enter a weight greater than 0 and under 200 lb.'
          : e.message);
      }
      const lead = shipment.lead;
      const seller = String(lead.ebay_seller_username || '').toLowerCase();
      if ((lead.channel || '').toLowerCase() === 'ebay' && seller === 'ikonikdeals2026') {
        try {
          await orderAdmin(accessToken, { action: 'sync_ebay_weight', id: lead.id });
        } catch (syncErr) {
          setError(syncErr instanceof Error ? syncErr.message : String(syncErr));
        }
      }
    } catch (e) {
      setError(shortError(errText(e)));
    } finally {
      setBusy('');
      await load();
    }
  }


  function requestMarkShipmentPackaged(shipment: ShipmentView) {
    setError('');
    setPackagedConfirmError('');
    setPackagedConfirm({ kind: 'shipment', shipment });
  }

  async function markShipmentPackaged(shipment: ShipmentView, initials: string) {
    setBusy('packaged');
    setError('');
    setPackagedConfirmError('');
    try {
      for (const order of shipment.items) {
        if (!orderCanMarkPackaged(order) && order.packaged_at) continue;
        const { error: e } = await client.rpc('portal_mark_order_packaged', { p_order: order.id, p_initials: initials });
        if (e) {
          throw new Error(e.message === 'pack_proof_required'
            ? `Upload a pack photo for SKU ${order.sku} before marking the box packaged.`
            : packagedInitialsError(e.message));
        }
      }
      setPackagedConfirm(null);
    } catch (err) {
      const message = shortError(errText(err));
      setPackagedConfirmError(message);
      setError(message);
      return;
    } finally {
      setBusy('');
      await load();
    }
  }

  async function bundleSelected() {
    let check = canManualBundle(selectedOrders);
    const needsShipTo = !check.ok && check.reason === 'missing_address';
    if (!check.ok && !needsShipTo) {
      setError(check.message || 'Cannot bundle those orders.');
      return;
    }
    if (needsShipTo && !shipToReady(shipToDraft)) {
      setError(check.message || 'Enter the ship-to address, then Bundle.');
      return;
    }
    const buyerLabel = (needsShipTo ? shipToDraft.buyer_name : selectedOrders[0].buyer_name) || 'this buyer';
    const clearNote = check.clearsLabels || (needsShipTo && selectedOrders.some((o) => o.tracking_number || o.label_uploaded_at))
      ? '\n\nAny existing labels/tracking on these lines will be cleared so you can upload ONE shared label for the box.'
      : '\n\nNext: one box weight (if needed), then one shipping label for the whole box.';
    if (!window.confirm(
      `Bundle ${selectedOrders.length} items for ${buyerLabel} into one shipment?${clearNote}`,
    )) return;
    await runAction('bundle', async () => {
      const ids = selectedOrders.map((o) => o.id);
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
          throw new Error(shipErr.message === 'missing_address'
            ? 'Enter street, city, state, and ZIP.'
            : shipErr.message);
        }
      }
      const { error: e } = await client.rpc('portal_bundle_orders', { p_ids: ids });
      if (e) {
        const msg = e.message === 'different_buyer' ? 'Different buyers — cannot bundle.'
          : e.message === 'different_address' ? 'Ship-to addresses do not match — cannot bundle.'
            : e.message === 'not_open' ? 'One of those is already packaged or shipped.'
              : e.message === 'different_channel' ? 'Those orders are on different channels.'
                : e.message;
        throw new Error(msg);
      }
      setSelectedIds([]);
      setShipToDraft(emptyShipTo());
      setBundlePickMode(false);
    });
  }

  async function unbundleShipment(shipment: ShipmentView) {
    const check = canUnbundle(shipment.items);
    if (!check.ok) {
      setError(check.message || 'Cannot unbundle.');
      return;
    }
    if (!window.confirm(`Split these ${shipment.itemCount} items back into separate rows?`)) return;
    await runAction('unbundle', async () => {
      const { error: e } = await client.rpc('portal_unbundle_orders', { p_ids: shipment.items.map((o) => o.id) });
      if (e) {
        throw new Error(e.message === 'label_exists'
          ? 'Unbundle is blocked while a label is on the shipment. Void the label first.'
          : e.message);
      }
    });
  }

  function toggleSelectOrder(order: WebOrder) {
    setSelectedIds((prev) => (
      prev.includes(order.id) ? prev.filter((id) => id !== order.id) : [...prev, order.id]
    ));
  }

  async function stepBack(o: WebOrder) {
    if (!isAdmin) return;
    const step = o.delivered_at ? 'Delivered → Shipped'
      : o.shipped_at ? (o.packaged_at ? 'Shipped → Packaged' : 'Shipped → To ship')
        : o.packaged_at ? 'Packaged → To ship'
          : o.picked_up_at ? 'Picked up → Awaiting pickup'
            : orderHasClearableLabel(o) ? 'To ship → Needs label' : '';
    if (!step) { setError('There is no completed fulfillment step to undo.'); return; }
    if (!window.confirm(`Are you sure? Move this order back one step (${step}). The sale and money stay unchanged.`)) return;
    await runAction('step-back', async () => {
      const { error: e } = await client.rpc('portal_order_step_back', { p_order: o.id });
      if (e) {
        if (e.message === 'portal_access_denied') throw new Error('Only an owner or manager can move an order back.');
        if (e.message === 'void_label_first') throw new Error('Void the bought label first, then this order returns to Needs label.');
        throw new Error(e.message);
      }
    });
  }

  async function stepBackShipment(shipment: ShipmentView) {
    if (!isAdmin) return;
    const lead = shipment.lead;
    const step = lead.delivered_at ? 'Delivered → Shipped'
      : lead.shipped_at ? (lead.packaged_at ? 'Shipped → Packaged' : 'Shipped → To ship')
        : lead.packaged_at ? 'Packaged → To ship'
          : orderHasClearableLabel(lead) ? 'To ship → Needs label' : '';
    if (!step) { setError('There is no completed fulfillment step to undo.'); return; }
    if (!window.confirm(`Are you sure? Move this whole shipment back one step (${step}). The sale and money stay unchanged.`)) return;
    await runAction('step-back', async () => {
      for (const order of shipment.items) {
        const { error: e } = await client.rpc('portal_order_step_back', { p_order: order.id });
        if (e) {
          if (e.message === 'portal_access_denied') throw new Error('Only an owner or manager can move an order back.');
          if (e.message === 'void_label_first') throw new Error('Void the bought label first, then this order returns to Needs label.');
          throw new Error(e.message);
        }
      }
    });
  }

  async function floorCancel(o: WebOrder) {
    const ok = window.confirm(
      `Cancel ${CHANNEL[(o.channel || 'website').toLowerCase()] || o.channel} order ${o.order_no || o.id.slice(0, 8)} in Floor?\n\n`
      + 'This voids the Floor sale and puts the unit back available.\n'
      + 'It does NOT cancel or refund on eBay / Amazon / TikTok / Depop / Square.\n'
      + 'Marketplace cancel stays manual for the owner.',
    );
    if (!ok) return;
    const reason = window.prompt('Reason (optional):', '');
    if (reason === null) return;
    await runAction('cancel', async () => {
      const { error: e } = await client.rpc('portal_floor_cancel_order', {
        p_order: o.id,
        p_reason: reason.trim() || null,
      });
      if (e) throw e;
    });
  }

  async function onOrderPhotoFiles(o: WebOrder, list: FileList | null) {
    const files = await durableOrderPhotoFiles(list);
    if (!files.length) {
      setError('No photo came through. Try Take photos again.');
      return;
    }
    await runAction('photos', async () => {
      const result = await saveOrderPhotos(client, storeId, o, files);
      setPhotoTick((n) => n + 1);
      if (!result.saved) throw new Error('Photo did not save.');
    });
  }

  async function onOrderVideoFiles(o: WebOrder, list: FileList | null) {
    const files = await durableOrderVideoFiles(list);
    if (!files.length) {
      setError('No video came through. Try Working video again.');
      return;
    }
    await onOrderVideoFile(o, files[0]);
  }

  async function onOrderVideoFile(o: WebOrder, file: File) {
    await runAction('videos', async () => {
      const result = await saveOrderVideos(client, storeId, o, [file]);
      setPhotoTick((n) => n + 1);
      if (!result.saved) throw new Error('Video did not save.');
    });
  }

  async function uploadPackProof(o: WebOrder, file: File) {
    if (!file.type.startsWith('image/') && file.type !== '') {
      setError('Choose an image for pack proof.');
      return;
    }
    await runAction('proof', async () => {
      const serial = window.prompt('Serial number (optional):', o.pack_proof_serial || '') ?? '';
      const safe = (file.name || 'pack.jpg').replace(/[^a-zA-Z0-9._-]/g, '_') || 'pack.jpg';
      const path = `${storeId}/${o.sku}/pack-proof/${Date.now()}-${crypto.randomUUID()}-${safe}`;
      const buf = await file.arrayBuffer();
      const body = new Blob([buf], { type: file.type || 'image/jpeg' });
      const upload = await client.storage.from('unit-photos').upload(path, body, {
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
    });
  }

  const warmedLabels = useRef(new Map<string, File>());

  async function warmLabel(o: WebOrder) {
    const cached = warmedLabels.current.get(o.id);
    if (cached) return cached;
    const url = await labelFileUrl(client, o);
    if (!url) return null;
    const blob = await loadPrintableLabel(url, PRINT_PAPER);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const file = new File([bytes.slice()], 'label-letter.pdf', { type: 'application/pdf' });
    warmedLabels.current.set(o.id, file);
    return file;
  }

  async function printLabel(o: WebOrder, download = false) {
    const cached = !download && currentLabelPrintKind() === 'ios' ? warmedLabels.current.get(o.id) : undefined;
    if (cached && canShareLabelFile(cached)) {
      setError('');
      setBusy('print');
      try {
        await shareWarmedLabel(cached);
        return;
      } catch (e) {
        if (shareWasCancelled(e)) return;
      } finally {
        setBusy('');
      }
    }
    setError('');
    setBusy(download ? 'save-label' : 'print');
    try {
      const url = await labelFileUrl(client, o);
      if (!url) {
        setError('No label file on this order yet.');
        return;
      }
      if (!download && phoneLabelPrint()) {
        const file = await warmLabel(o);
        if (!file) {
          setError('No label file on this order yet.');
          return;
        }
        await showPhoneLabel(new Uint8Array(await file.arrayBuffer()));
        return;
      }
      await openShippingLabel(url, download, client);
    } catch (e) {
      setError(shortError(errText(e)));
    } finally {
      setBusy('');
    }
  }

  function openOrderOrShipment(o: WebOrder) {
    const ship = listShipments(orders || [], { links: bundleLinks, splitIds: bundleSplits, rates: bundleRates as never[] })
      .find((row) => row.items.some((item: WebOrder) => item.id === o.id));
    if (ship?.bundled) {
      setOpen(null);
      setOpenShipmentId(ship.id);
    } else {
      setOpenShipmentId(null);
      setOpen(o);
    }
  }

  async function uploadLabel(o: WebOrder, file: File) {
    const okType = file.type === 'application/pdf' || file.type.startsWith('image/') || /\.(pdf|png|jpe?g|webp)$/i.test(file.name);
    if (!okType) { setError('Use a PDF or a screenshot.'); return; }
    await runAction('upload-label', async () => {
      const data = await orderAdmin(accessToken, {
        action: 'attach_label',
        id: o.id,
        file_base64: await fileToBase64(file),
        file_name: file.name,
        mime: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
      }) as LabelUploadResponse;
      const ui = labelUploadUi(data);
      setLabelHit(null);
      setTrackingPick(undefined);
      setError('');
      setLabelCostError('');
      if ((o.channel || '').toLowerCase() === 'depop') {
        const { error: costErr } = await client.rpc('portal_set_order_label_cost', { p_order: o.id, p_label_cents: 0 });
        if (costErr) throw costErr;
        applyUploadedLabelUi(o, ui);
        return;
      }
      setLabelCostAsk({ order: o, ui });
    });
  }

  function applyUploadedLabelUi(o: WebOrder, ui: LabelUploadUi) {
    if (ui.kind === 'manual' || ui.kind === 'mismatch') {
      // Open the detail page so the tracking field is actually on screen.
      openOrderOrShipment(o);
      setError('');
    } else if (ui.kind === 'picker') {
      openOrderOrShipment(o);
      setTrackingPick(ui.candidates);
    } else if (ui.kind === 'hit') {
      setLabelHit({ number: ui.number, carrier: ui.carrier, layer: ui.layer });
      setTrackingDraft(ui.number);
    }
  }

  async function saveUploadedLabelCost(cents: number) {
    if (!labelCostAsk) return;
    setLabelCostBusy(!!1); // pragma: allowlist secret
    setLabelCostError('');
    try {
      const { error: e } = await client.rpc('portal_set_order_label_cost', {
        p_order: labelCostAsk.order.id,
        p_label_cents: cents,
      });
      if (e) throw e;
      const pending = labelCostAsk;
      setOrders((prev) => prev ? prev.map((row) => row.id === pending.order.id ? { ...row, label_cost_cents: cents } : row) : prev);
      setLabelCostAsk(null);
      applyUploadedLabelUi(pending.order, pending.ui);
      await load();
    } catch (e) {
      setLabelCostError(shortError(errText(e)));
    } finally {
      setLabelCostBusy(!!0); // pragma: allowlist secret
    }
  }

  async function confirmPickedTracking(o: WebOrder, number: string, carrier?: string | null) {
    await runAction('tracking', async () => {
      await orderAdmin(accessToken, { action: 'set_tracking', id: o.id, tracking: number, carrier: carrier || o.carrier || 'USPS' });
      setTrackingPick(undefined);
      setLabelHit({ number, carrier: carrier || o.carrier });
      setTrackingDraft(number);
      setError('');
    });
  }

  async function saveTracking(o: WebOrder) {
    await runAction('tracking', async () => {
      await orderAdmin(accessToken, { action: 'set_tracking', id: o.id, tracking: trackingDraft, carrier: o.carrier || '' });
    });
  }

  async function useMarketplaceTracking(o: WebOrder) {
    await runAction('ebay-track', async () => {
      const data = await orderAdmin(accessToken, { action: 'accept_marketplace_tracking', id: o.id });
      const ord = data.order as WebOrder | undefined;
      if (ord?.tracking_number) {
        setTrackingDraft(ord.tracking_number);
        setLabelHit({ number: ord.tracking_number, carrier: ord.carrier });
      }
      setError('');
    });
  }

  async function useLabelTracking(o: WebOrder, number: string, carrier: string) {
    await runAction('label-track', async () => {
      const data = await orderAdmin(accessToken, { action: 'accept_label_tracking', id: o.id, tracking: number, carrier });
      const ord = data.order as WebOrder | undefined;
      if (ord?.tracking_number) setTrackingDraft(ord.tracking_number);
      setError('');
    });
  }

  async function retryLabelExtract(o: WebOrder) {
    await runAction('retry-extract', async () => {
      const data = await orderAdmin(accessToken, { action: 'retry_label_extract', id: o.id });
      if (data.tracking_number) {
        setLabelHit({ number: String(data.tracking_number), carrier: data.carrier as string, layer: data.layer as string });
        setTrackingDraft(String(data.tracking_number));
      }
      if (data.mismatch) setError('');
      else setError('');
    });
  }

  async function manualTracking(o: WebOrder, number: string, carrier: string) {
    await runAction('tracking', async () => {
      await orderAdmin(accessToken, { action: 'set_tracking', id: o.id, tracking: number, carrier });
      setTrackingDraft(number);
      setError('');
    });
  }

  async function voidLabel(o: WebOrder) {
    if (!window.confirm('Void this label with the carrier and reverse the Floor shipping expense?')) return;
    await runAction('void', async () => {
      await orderAdmin(accessToken, { action: 'void_label', id: o.id, force: true });
    });
  }

  async function setPackCondition(o: WebOrder, status: 'ok' | 'not_as_listed') {
    await runAction('pack', async () => {
      const res = await fetch(floorFunctionUrl('web-order-admin'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pack_condition', id: o.id, status }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) {
        const { error: rpcErr } = await client.rpc('portal_set_pack_condition', { p_order: o.id, p_status: status });
        if (rpcErr) throw new Error(body.error || rpcErr.message);
      }
      if (status === 'not_as_listed') setError(`SKU ${o.sku} marked not as listed. The owner is alerted. Do not buy a label.`);
    });
  }

  async function recordLabelCost(o: WebOrder) {
    if (o.pack_condition !== 'ok' && o.label_origin !== 'upload' && !o.label_uploaded_at && !o.clerk_label_done_at) {
      setError('Confirm the item matches the listing before recording a label cost.');
      return;
    }
    const current = o.label_cost_cents != null ? (o.label_cost_cents / 100).toFixed(2) : '';
    const raw = window.prompt(
      `Label cost for ${CHANNEL[(o.channel || 'website').toLowerCase()] || o.channel} order ${o.order_no || o.id} (USD).`,
      current,
    );
    if (raw == null) return;
    const cents = Math.round(Number(String(raw).replace(/[$,\s]/g, '')) * 100);
    if (!Number.isFinite(cents) || cents < 0 || cents > 50000) {
      setError('Enter a valid label cost between $0 and $500.');
      return;
    }
    await runAction('label-cost', async () => {
      const { error: e } = await client.rpc('portal_set_order_label_cost', { p_order: o.id, p_label_cents: cents });
      if (e) throw e;
    });
  }

  // Must render on detail early-returns too — otherwise Mark packaged sets
  // packagedConfirm but the initials sheet never mounts (looks stuck).
  const labelCostModal = labelCostAsk ? (
    <LabelCostModal
      orderLabel={`${CHANNEL[(labelCostAsk.order.channel || 'website').toLowerCase()] || labelCostAsk.order.channel || 'Order'} ${labelCostAsk.order.order_no || ''}`.trim()}
      currentCents={labelCostAsk.order.label_cost_cents}
      busy={labelCostBusy}
      error={labelCostError}
      onSave={(cents) => saveUploadedLabelCost(cents)}
    />
  ) : null;

  const packagedInitialsModal = packagedConfirm ? (
    <PackagedInitialsModal
      subtitle={
        packagedConfirm.kind === 'shipment'
          ? `Box of ${packagedConfirm.shipment.items.length} · type your initials to verify everything works and is good to ship.`
          : `SKU ${packagedConfirm.order.sku} · type your initials to verify the product works and is good to ship.`
      }
      busy={busy === 'packaged'}
      error={packagedConfirmError}
      onCancel={() => { if (busy !== 'packaged') { setPackagedConfirm(null); setPackagedConfirmError(''); } }}
      onConfirm={(initials) => {
        if (packagedConfirm.kind === 'shipment') void markShipmentPackaged(packagedConfirm.shipment, initials);
        else void markPackaged(packagedConfirm.order, initials);
      }}
    />
  ) : null;

  if (showGuide && !hideGuides && !ordersOnly) {
    return (
      <>
        <ClerkGuideGate guide={ORDERS_GUIDE} onContinue={() => setShowGuide(false)} />
        {labelCostModal}
      </>
    );
  }

  if (openShipment) {
    const shipStage = shipmentListStage(openShipment.items);
    if (!labelCostAsk && shipStage === 'toShip' && !packPrepReady && !hideGuides) {
      return (
        <>
        <OrderPackPrepGate
          orderKey={openShipment.lead.id}
          onReady={() => setPackPrepReady(true)}
          onCancel={() => setOpenShipmentId(null)}
        />
        {labelCostModal}
        </>
      );
    }
    const lead = openShipment.lead;
    const unbundleOk = canUnbundle(openShipment.items).ok;
    return (
      <>
      <AppShipmentDetail
        client={client}
        storeId={storeId}
        photoRefreshKey={photoTick}
        shipment={openShipment}
        money={money}
        isAdmin={isAdmin}
        showTracking={seeTracking}
        busy={busy}
        error={error}
        locations={locations}
        locationOptions={locationOptions}
        photoMap={photoMap}
        photoUrls={photoUrls}
        trackingDraft={trackingDraft}
        onTrackingDraft={setTrackingDraft}
        onBack={() => setOpenShipmentId(null)}
        onSetLocation={(order, code) => void setPickLocation(order, code)}
        onPrintLabel={(dl) => void printLabel(lead, dl)}
        onMarkPackaged={() => requestMarkShipmentPackaged(openShipment)}
        onMarkShipped={() => markShipped(lead)}
        onMarkDelivered={() => void markShipmentDelivered(openShipment)}
        onStepBack={() => void stepBackShipment(openShipment)}
        onRecordLabelCost={isAdmin && lead.clerk_label_done_at ? () => void recordLabelCost(lead) : undefined}
        onSaveTracking={() => void saveTracking(lead)}
        onUploadLabel={() => labelInput.current?.click()}
        onVoidLabel={() => void voidLabel(lead)}
        labelInputRef={labelInput}
        onUrl={(p, u) => mergePhotoUrls({ [p]: u })}
        onLabelFile={(f) => void uploadLabel(lead, f)}
        labelHit={labelHit}
        trackingPick={trackingPick}
        onConfirmTrackingPick={(n, c) => void confirmPickedTracking(lead, n, c)}
        onDismissLabelHit={() => setLabelHit(null)}
        onUseMarketplaceTracking={() => void useMarketplaceTracking(lead)}
        onUseLabelTracking={(n, c) => void useLabelTracking(lead, n, c)}
        onRetryLabelExtract={() => void retryLabelExtract(lead)}
        onManualTracking={(n, c) => void manualTracking(lead, n, c)}
        showUnbundle={isAdmin && unbundleOk}
        onUnbundle={() => void unbundleShipment(openShipment).then(() => setOpenShipmentId(null))}
        unbundleBusy={busy === 'unbundle'}
        onVerifyWeight={(lb) => void verifyShipmentWeight(openShipment, lb)}
        onTicketSubmitted={() => onTicketSubmitted(lead.id)}
        onReload={load}
        storePhone={storePhone}
        ordersOnly={ordersOnly}
      />
      {packagedInitialsModal}
      {labelCostModal}
      </>
    );
  }

  if (open && !openAwaitsClerkLabel) {
    if (!labelCostAsk && orderStage(open) === 'toShip' && !packPrepReady && !hideGuides) {
      return (
        <>
        <OrderPackPrepGate
          orderKey={open.id}
          onReady={() => setPackPrepReady(true)}
          onCancel={() => setOpen(null)}
        />
        {labelCostModal}
        </>
      );
    }
    return (
      <>
      <AppOrderDetail
        client={client}
        storeId={storeId}
        photoRefreshKey={photoTick}
        accessToken={accessToken}
        order={open}
        money={money}
        stamp={stamp}
        isAdmin={isAdmin}
        busy={busy}
        error={error}
        locationCode={locations[open.sku]?.[0] || ''}
        locationOptions={locationOptions}
        photos={photoMap[open.sku] || []}
        photoUrls={photoUrls}
        sign={sign}
        events={events}
        trackingDraft={trackingDraft}
        onTrackingDraft={setTrackingDraft}
        onBack={() => setOpen(null)}
        onSetLocation={(code) => void setPickLocation(open, code)}
        onPrintLabel={(dl) => void printLabel(open, dl)}
        onMarkPackaged={() => requestMarkPackaged(open)}
        onVerifyWeight={(lb, confirmed) => void verifyOrderWeight(open, lb, confirmed)}
        onMarkShipped={() => markShipped(open)}
        showTracking={seeTracking}
        onMarkDelivered={() => void markDelivered(open)}
        onStepBack={() => void stepBack(open)}
        onFloorCancel={() => void floorCancel(open)}
        onSaveTracking={() => void saveTracking(open)}
        onUploadLabel={() => labelInput.current?.click()}
        onUploadPackProof={() => packProofInput.current?.click()}
        onVoidLabel={() => void voidLabel(open)}
        onRecordLabelCost={isAdmin && (open.channel || '').toLowerCase() !== 'depop' ? () => void recordLabelCost(open) : undefined}
        labelInputRef={labelInput}
        packProofInputRef={packProofInput}
        onLabelOpen={() => setLabelOpen(true)}
        labelOpen={labelOpen}
        onLabelClose={() => setLabelOpen(false)}
        onReload={load}
        ordersOnly={ordersOnly}
        onTicketSubmitted={() => onTicketSubmitted(open.id)}
        reviewPeers={shipmentBuckets.needsReview.find((row) => row.items.some((item) => item.id === open.id))?.items}
        onUrl={(p, u) => mergePhotoUrls({ [p]: u })}
        onLabelFile={(f) => void uploadLabel(open, f)}
        onPackProofFile={(f) => void uploadPackProof(open, f)}
        labelHit={labelHit}
        trackingPick={trackingPick}
        onConfirmTrackingPick={(n, c) => void confirmPickedTracking(open, n, c)}
        onDismissLabelHit={() => setLabelHit(null)}
        onUseMarketplaceTracking={() => void useMarketplaceTracking(open)}
        onUseLabelTracking={(n, c) => void useLabelTracking(open, n, c)}
        onRetryLabelExtract={() => void retryLabelExtract(open)}
        onManualTracking={(n, c) => void manualTracking(open, n, c)}
        storePhone={storePhone}
      />
      {packagedInitialsModal}
      {labelCostModal}
      </>
    );
  }

  const stale = buckets.packaged.filter((o) => packagedStale(o)).length;
  const late = buckets.shipped.filter((o) => shippedStale(o)).length;
  if (replacementOpen && isAdmin) {
    return (
      <AppOrdersReplacement
        client={client}
        storeId={storeId}
        money={money}
        stamp={stamp}
        onClose={() => setReplacementOpen(false)}
        onDone={() => { setReplacementOpen(false); void load(); }}
      />
    );
  }

  const retailCount = seg === 'verifyWeight' ? shipmentBuckets.verifyWeight.length
    : seg === 'toShip' ? shipmentBuckets.toShip.length
      : seg === 'packaged' ? shipmentBuckets.packaged.length
        : 0;
  const showClerkLabels = clerkLabels && seg === 'needsLabel';
  const shipSelect = (isAdmin || ordersOnly) && seg === 'packaged';
  const clerkLabelCount = shipmentBuckets.needsLabel.length;
  const retailSub = !storePhone ? ''
    : showClerkLabels
      ? (clerkLabelCount === 1 ? '1 order needs a label' : `${clerkLabelCount} orders need a label`)
    : seg === 'needsReview'
      ? (shipmentBuckets.needsReview.length === 1 ? '1 order needs review' : `${shipmentBuckets.needsReview.length} orders need review`)
    : seg === 'verifyWeight'
      ? (retailCount === 1 ? '1 item needs an unpacked weight' : `${retailCount} items need an unpacked weight`)
      : seg === 'toShip'
        ? (retailCount === 1 ? '1 order ready to pack' : `${retailCount} orders ready to pack`)
        : seg === 'packaged'
          ? 'Mark packed orders shipped'
          : SEG_SHORT[seg];

  return (
    <div className={`${paulUi ? 'paul-orders' : ''}${storePhone ? ' orders-retail' : ''}`.trim() || undefined}>
      <div className="orders-sticky-head">
      <div className="orders-screen-eyebrow-row">
        {storePhone ? (
          <div className="orders-retail-head">
            <h1>Orders</h1>
            <p>{retailSub}</p>
          </div>
        ) : (
          <p className="orders-screen-eyebrow">Orders · {SEG_SHORT[seg]}</p>
        )}
        {isAdmin && (
          <div className="orders-head-actions">
            <button
              type="button"
              className="orders-bundle-toggle"
              disabled={resyncing}
              onClick={() => {
                setResyncing(!!1);
                setResyncNote('');
                void resyncOrders(accessToken).then(async (note) => {
                  setResyncNote(note);
                  await load();
                }).catch((e) => setError(shortError(errText(e)))).finally(() => setResyncing(!!0));
              }}
            >
              {resyncing ? 'Resyncing…' : 'Resync'}
            </button>
            {(seg === 'verifyWeight' || seg === 'needsLabel' || seg === 'toShip') && (
              <button
                type="button"
                className={`orders-bundle-toggle${bundlePickMode ? ' on' : ''}`}
                aria-pressed={bundlePickMode}
                onClick={() => {
                  setBundlePickMode((on) => {
                    if (on) setSelectedIds([]);
                    return !on;
                  });
                }}
              >
                Bundle
              </button>
            )}
          <div className="orders-add-menu" ref={addMenuRef}>
            <button
              type="button"
              className="orders-add-plus"
              aria-label="Add"
              aria-expanded={addMenuOpen}
              onClick={() => setAddMenuOpen((o) => !o)}
            >
              +
            </button>
            {addMenuOpen && (
              <div className="app-order-nav-pop orders-add-pop" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false);
                    setReplacementOpen(true);
                  }}
                >
                  Replacement
                </button>
              </div>
            )}
          </div>
          </div>
        )}
      </div>
      {resyncNote && <p className="hint">{resyncNote}</p>}
      <div className={`app-segment app-segment-scroll orders-segment${storePhone ? ` orders-retail-rail${isAdmin ? ' is-admin' : ''}` : ''}${clerkLabels ? ' has-clerk-label' : ''}`} role="tablist" ref={tabRowRef}>
        {((clerkLabels ? [
          ['verifyWeight', 'Verify weight', shipmentBuckets.verifyWeight.length],
          ['needsLabel', 'Label', clerkLabelCount],
          ['toShip', 'To ship', shipmentBuckets.toShip.length],
          ['packaged', 'Packaged', shipmentBuckets.packaged.length],
        ] : isAdmin ? [
          ['verifyWeight', 'Verify weight', shipmentBuckets.verifyWeight.length],
          ['needsReview', 'Needs review', shipmentBuckets.needsReview.length],
          ['needsLabel', 'Needs label', shipmentBuckets.needsLabel.length],
          ['toShip', 'To ship', shipmentBuckets.toShip.length],
          ['packaged', 'Packaged', shipmentBuckets.packaged.length],
          ['shipped', 'Shipped', buckets.shipped.length],
          ['delivered', 'Delivered', buckets.delivered.length],
          ['canceled', 'Canceled', buckets.canceled.length],
        ] : [
          ['verifyWeight', 'Verify weight', shipmentBuckets.verifyWeight.length],
          ['toShip', 'To ship', shipmentBuckets.toShip.length],
          ['packaged', 'Packaged', shipmentBuckets.packaged.length],
        ]) as [Seg, string, number][]).map(([id, label, n]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={seg === id}
            className={seg === id ? 'active' : ''}
            onClick={() => { setSeg(id); setTicketSent(!!0); setLabelMoved(!!0); setShipIds([]); setShipNote(''); setSelectedIds([]); setBundlePickMode(false); }}
          >
            {storePhone ? <><b>{n}</b><span>{STORE_PHONE_SEG[id] || label}</span></> : <>{label} {n}</>}
          </button>
        ))}
      </div>
      </div>
      {seg === 'packaged' && stale > 0 ? <p className="app-flag">{stale} packaged over 2 days and not marked shipped.</p> : null}
      {seg === 'shipped' && late > 0 && (
        <p className="app-flag">{late} shipped over 10 days and not marked delivered.</p>
      )}
      {orderSegShowsSearch(seg) && (
        <div className="app-search orders-stage-search">
          <input
            type="search"
            enterKeyHint="search"
            placeholder="Search SKU, buyer, order #, tracking"
            value={orderQuery}
            onChange={(e) => setOrderQuery(e.target.value)}
            aria-label="Search orders"
          />
        </div>
      )}
      {shipSelect && <BulkShipBar rows={shipments} ids={shipIds} busy={busy === 'bulk-ship'} onChange={setShipIds} onShip={() => void markSelectedShipped()} />}
      {shipSelect && shipNote && <p className="order-ticket-sent" role="status">{shipNote}</p>}
      {ticketSent && <p className="order-ticket-sent" role="status">Ticket submitted</p>}
      {labelMoved && showClerkLabels && <p className="order-ticket-sent" role="status">Moved to Pack</p>}
      {error && <p className="app-inline-error">{error}</p>}
      {bundleNote && <p className="app-flag">{bundleNote}</p>}
      <div className={`app-group${selectMode && selectedIds.length >= 2 ? ' has-bundle-bar' : ''}${selectMode && selectedIds.length >= 2 && bundleReady.reason === 'missing_address' ? ' has-ship-to' : ''}`}>
        {!orders && <div className="app-empty-row">Loading…</div>}
        {orders && shipments.length === 0 && (
          storePhone && seg === 'packaged' && !orderQuery.trim() ? (
            <div className="orders-retail-empty">
              <strong>No packed orders waiting</strong>
              <p>Packed boxes show up here until they are marked shipped.</p>
            </div>
          ) : (
            <div className="app-empty-row">
              {orderSegShowsSearch(seg) && orderQuery.trim() ? 'No matches' : 'None right now'}
            </div>
          )
        )}
        {shipments.map((shipment) => {
          if (showClerkLabels) {
            return <ClerkLabelCard key={shipment.id} shipment={shipment} busy={!!busy} moving={busy === `clerk-label:${shipment.id}`} onNext={() => void moveClerkLabel(shipment)} />;
          }
          const lead = shipment.lead;
          const chName = storePhone
            ? shipmentSoldConditionLabel(shipment.items)
            : CHANNEL[(lead.channel || 'website').toLowerCase()] || lead.channel || 'Website';
          const tail = seeTracking && !orderNeedsLabel(lead) ? trackingTail(lead) : '';
          const pick = shipSelect && bulkShippable(shipment)
            ? { selected: shipment.items.every((row) => shipIds.includes(row.id)), onToggle: () => { if (busy !== 'bulk-ship') setShipIds((prev) => toggleBulkShip(prev, shipment)); } }
            : undefined;
          if (shipment.bundled) {
            const rowPackaged = seg === 'toShip' && shipment.items.every((o) => orderCanMarkPackaged(o) || o.packaged_at);
            const unbundleOk = canUnbundle(shipment.items).ok;
            return (
              <AppShipmentCard
                key={shipment.id}
                shipment={shipment}
                bulkShip={pick}
                client={client}
                photoMap={photoMap}
                photoUrls={photoUrls}
                locations={locations}
                locationOptions={locationOptions}
                money={money}
                hideMoney={!isAdmin}
                channelName={chName}
                trackingTail={tail}
                onOpen={(o) => { setOpenShipmentId(null); setOpen(o); }}
                onOpenShipment={() => { setOpen(null); setOpenShipmentId(shipment.id); }}
                onUrl={(p, u) => mergePhotoUrls({ [p]: u })}
                showAddWeight={seg === 'verifyWeight' || seg === 'needsReview' || shipment.items.some((o) => orderNeedsWeightVerify(o))}
                onAddWeight={() => { setOpen(null); setOpenShipmentId(shipment.id); }}
                showUpload={seg === 'needsLabel' && isAdmin && orderNeedsLabel(lead)}
                onUpload={(f) => void uploadLabel(lead, f)}
                onPrint={hasLabel(lead) ? () => void printLabel(lead) : undefined}
                showPackaged={rowPackaged && shipment.items.some((o) => orderCanMarkPackaged(o))}
                onPackaged={() => requestMarkShipmentPackaged(shipment)}
                packagedBusy={busy === 'packaged'}
                showTakePhotos={seg === 'toShip' || seg === 'packaged'}
                onTakePhotoFiles={(files) => void onOrderPhotoFiles(lead, files)}
                photosBusy={busy === 'photos'}
                showWorkingVideo={seg === 'toShip' || seg === 'packaged'}
                onWorkingVideoFile={(file) => void onOrderVideoFile(lead, file)}
                onWorkingVideoError={(message) => setError(message)}
                videoBusy={busy === 'videos'}
                showMarkShipped={seg === 'packaged'}
                onMarkShipped={() => { void markShipped(lead); }}
                storePhone={storePhone}
                showUnbundle={isAdmin && unbundleOk}
                onUnbundle={() => void unbundleShipment(shipment)}
                unbundleBusy={busy === 'unbundle'}
                expanded={expandedIds.includes(shipment.id)}
                onToggleExpand={() => setExpandedIds((prev) => (
                  prev.includes(shipment.id) ? prev.filter((id) => id !== shipment.id) : [...prev, shipment.id]
                ))}
              />
            );
          }
          const o = lead;
          const thumbPhoto = listThumbPhoto(photoMap[o.sku] || []);
          return (
            <AppOrderRow
              key={o.id}
              order={o}
              client={client}
              thumbPath={thumbPhoto?.path || null}
              photoUrls={photoUrls}
              locationCode={locations[o.sku]?.[0]}
              locationOptions={locationOptions}
              money={money}
              hideMoney={!isAdmin}
              channelName={storePhone ? orderSoldConditionLabel(o.condition) : chName}
              trackingTail={tail}
              onOpen={() => setOpen(o)}
              onPrint={hasLabel(o) ? () => void printLabel(o) : undefined}
              onUrl={(p, u) => mergePhotoUrls({ [p]: u })}
              showAddWeight={seg === 'verifyWeight' || seg === 'needsReview'}
              onAddWeight={() => setOpen(o)}
              showUpload={seg === 'needsLabel' && isAdmin && orderNeedsLabel(o)}
              onUpload={(f) => void uploadLabel(o, f)}
              showPackaged={seg === 'toShip' && orderCanMarkPackaged(o)}
              onPackaged={() => requestMarkPackaged(o)}
              packagedBusy={busy === 'packaged'}
              showTakePhotos={seg === 'toShip' || seg === 'packaged'}
              onTakePhotoFiles={(files) => void onOrderPhotoFiles(o, files)}
              photosBusy={busy === 'photos'}
              showWorkingVideo={seg === 'toShip' || seg === 'packaged'}
              onWorkingVideoFile={(file) => void onOrderVideoFile(o, file)}
              onWorkingVideoError={(message) => setError(message)}
              videoBusy={busy === 'videos'}
              showMarkShipped={seg === 'packaged'}
              onMarkShipped={() => { void markShipped(o); }}
              storePhone={storePhone}
              selectMode={selectMode || !!pick}
              bulkShip={!!pick}
              selected={pick ? pick.selected : selectedIds.includes(o.id)}
              onToggleSelect={pick ? pick.onToggle : () => toggleSelectOrder(o)}
              suggestHint={suggestById.get(o.id)}
            />
          );
        })}
      </div>
      {selectMode && selectedIds.length >= 2 && (
        <div className="orders-bundle-bar">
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
              busy === 'bundle'
              || (!bundleReady.ok && bundleReady.reason !== 'missing_address')
              || (bundleReady.reason === 'missing_address' && !shipToReady(shipToDraft))
            }
            onClick={() => void bundleSelected()}
          >
            {busy === 'bundle'
              ? 'Bundling…'
              : bundleReady.reason === 'missing_address'
                ? `Save address & Bundle ${selectedIds.length}`
                : `Bundle ${selectedIds.length}`}
          </button>
          {bundleReady.message && bundleReady.reason !== 'missing_address' && (
            <p className="orders-bundle-hint">{bundleReady.message}</p>
          )}
        </div>
      )}
      {packagedInitialsModal}
      {labelCostModal}
    </div>
  );
}
