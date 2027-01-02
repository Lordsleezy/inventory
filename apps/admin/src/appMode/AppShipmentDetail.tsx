import { useMemo, useState, type RefObject } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { displayOrderTitle, orderPackSkuLine, orderSkuLine, shipmentSoldConditionLabel } from '../orderDisplay';
import { OrderQtyBadge } from '../OrderQtyBadge';
import { locationParts, orderLocationLine } from '../locationOrder';
import { locationMenuLabel, type LocationChoice } from '../locationPlace';
import {
  clerkMadeLabel, hasLabel, orderCanMarkPackaged, orderCanStepBack, orderHasClearableLabel, orderNeedsLabel,
  orderNeedsWeightVerify, orderStage, orderStepBackActionLabel,
  carrierTrackUrl, type OrderStage,
} from '../orderStage';
import { listThumbPhoto, type UnitPhoto } from '../unitPhotos';
import type { WebOrder } from '../OrdersPage';
import { orderBuyerLabel } from '../orderBuyer';
import { UnitListThumb } from '../UnitListThumb';
import { LabelTrackingPicker, LabelTrackingResult } from '../LabelTrackingResult';
import { LabelTrackingProblem } from '../LabelTrackingProblem';
import { formatTrackingDisplay } from '../trackingNormalize';
import { AppOrderStageLine } from './AppOrderStageLine';
import { PackOrderPhotos } from '../packOrderPhotos';
import { WeightOrderTicket } from '../WeightOrderTicket';
import { OrderReviewCard } from '../OrderReviewCard';
import type { ShipmentView } from './AppShipmentCard';

const CHANNEL: Record<string, string> = {
  website: 'Website', ebay: 'eBay', amazon: 'Amazon', tiktok: 'TikTok', depop: 'Depop', mercari: 'Mercari',
};

function shortDate(iso?: string | null) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
}

function statusStamp(iso?: string | null) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles',
  });
}

export type AppShipmentDetailProps = {
  client: SupabaseClient;
  storeId: string;
  photoRefreshKey?: number;
  shipment: ShipmentView;
  money: (n: number) => string;
  isAdmin: boolean;
  showTracking?: boolean;
  busy: string;
  error: string;
  locations: Record<string, string[]>;
  locationOptions: LocationChoice[];
  photoMap: Record<string, UnitPhoto[]>;
  photoUrls: Record<string, string>;
  trackingDraft: string;
  onTrackingDraft: (v: string) => void;
  onBack: () => void;
  onSetLocation: (order: WebOrder, code: string) => void;
  onPrintLabel: (download?: boolean) => void;
  onMarkPackaged: () => void;
  onMarkShipped: () => void | Promise<boolean>;
  onMarkDelivered: () => void;
  onStepBack: () => void;
  onSaveTracking: () => void;
  onUploadLabel: () => void;
  onVoidLabel: () => void;
  labelInputRef: RefObject<HTMLInputElement | null>;
  onUrl: (path: string, url: string) => void;
  onLabelFile: (file: File) => void;
  labelHit?: { number: string; carrier?: string | null; layer?: string | null } | null;
  trackingPick?: { number: string; carrier?: string | null; source?: string | null }[] | null;
  onConfirmTrackingPick?: (number: string, carrier?: string | null) => void;
  onDismissLabelHit?: () => void;
  onUseMarketplaceTracking?: () => void;
  onUseLabelTracking?: (number: string, carrier: string) => void;
  onRetryLabelExtract?: () => void;
  onManualTracking?: (number: string, carrier: string) => void;
  onUnbundle?: () => void;
  unbundleBusy?: boolean;
  showUnbundle?: boolean;
  onVerifyWeight?: (weightLb: number) => void;
  onTicketSubmitted?: () => void;
  onReload?: () => void;
  storePhone?: boolean;
  ordersOnly?: boolean;
  onRecordLabelCost?: () => void;
};

/** Full shipment page for a manual bundle — same black/white flow as a single order. */
export function AppShipmentDetail(props: AppShipmentDetailProps) {
  const {
    client, storeId, photoRefreshKey = 0, shipment, isAdmin, showTracking = false, busy, error, // pragma: allowlist secret
    locations, locationOptions, photoMap, photoUrls,
    trackingDraft, onTrackingDraft, onBack, onSetLocation,
    onPrintLabel, onMarkPackaged, onMarkShipped, onMarkDelivered, onStepBack,
    onSaveTracking, onUploadLabel, onVoidLabel, labelInputRef,
    onUrl, onLabelFile, labelHit, trackingPick, onConfirmTrackingPick, onDismissLabelHit,
    onUseMarketplaceTracking, onUseLabelTracking, onRetryLabelExtract, onManualTracking,
    onUnbundle, unbundleBusy, showUnbundle, onVerifyWeight, storePhone = false, ordersOnly = false,
  } = props;

  const [weightDraft, setWeightDraft] = useState('');
  const lead = shipment.lead;
  const stage = orderStage(lead);
  const ch = (lead.channel || 'website').toLowerCase();
  const paid = lead.status === 'paid';
  const ship = lead.fulfillment === 'ship';
  const labeled = hasLabel(lead);
  const channelName = CHANNEL[ch] || lead.channel || 'Website';
  const soldAs = storePhone ? shipmentSoldConditionLabel(shipment.items) : channelName;
  const trackNo = showTracking ? (lead.tracking_number || lead.marketplace_tracking_number) : '';
  const trackHref = carrierTrackUrl(trackNo, lead.carrier);
  const pkg = shipment.package;
  const needsEntry = Boolean(lead.tracking_needs_entry && !lead.tracking_number);
  const showProblem = Boolean(
    lead.label_tracking_mismatch || lead.tracking_exception || needsEntry,
  );

  const labelMeta = useMemo(() => {
    if (lead.label_file_name) return lead.label_file_name;
    if (lead.label_storage_path) {
      const seg = lead.label_storage_path.split('/').pop();
      if (seg) return seg;
    }
    return 'Label';
  }, [lead.label_file_name, lead.label_storage_path]);
  const labelDate = shortDate(lead.label_uploaded_at || lead.label_purchased_at);

  const needsWeight = shipment.items.some((o) => orderNeedsWeightVerify(o));
  const dock = (() => {
    if (!paid || !ship || stage === 'canceled' || stage === 'delivered') return null;
    if (needsWeight) {
      return {
        kicker: 'Next step',
        label: 'Confirm box weight',
        action: () => {
          const lb = Number(String(weightDraft || '').trim());
          if (!Number.isFinite(lb) || lb <= 0) return;
          onVerifyWeight?.(lb);
        },
        primary: busy === 'weight' ? '…' : 'Save box weight',
      };
    }
    if (orderNeedsLabel(lead) && isAdmin) {
      return { kicker: 'Next step', label: 'Upload label', action: onUploadLabel, primary: 'Upload label' };
    }
    if (stage === 'toShip' && shipment.items.some((o) => orderCanMarkPackaged(o))) {
      return { kicker: storePhone ? 'Next' : 'Next step', label: storePhone ? 'Box is sealed' : 'Pack it up', action: onMarkPackaged, primary: busy === 'packaged' ? '…' : storePhone ? 'Mark packed' : 'Mark packaged' };
    }
    if (stage === 'packaged') {
      return { kicker: 'Next step', label: 'Hand to carrier', action: () => { void onMarkShipped(); }, primary: 'Mark shipped' };
    }
    if (stage === 'shipped' && isAdmin) {
      return { kicker: 'Next step', label: 'Confirm delivery', action: onMarkDelivered, primary: busy === 'delivered' ? '…' : 'Mark delivered' };
    }
    return null;
  })();

  async function copyTrack() {
    const text = formatTrackingDisplay(lead.carrier, trackNo);
    if (!text) return;
    try { await navigator.clipboard.writeText(text.replace(/^[^\s]+\s/, '')); } catch { /* ignore */ }
  }

  return (
    <div className={`app-stack app-order-detail-stack app-order-detail-v2${storePhone ? ' orders-retail-detail' : ''}`}>
      <div className="app-order-detail-scroll">
        <div className="app-nav app-order-nav">
          <button type="button" onClick={onBack}>‹ Orders</button>
          <div className="app-nav-title">Shipment</div>
          {isAdmin && (orderCanStepBack(lead) || showUnbundle) ? (
            <div className="app-order-nav-menu">
              <ShipmentMenu
                busy={!!busy}
                canStepBack={orderCanStepBack(lead)}
                stepBackLabel={orderStepBackActionLabel(lead)}
                onStepBack={onStepBack}
                showUnbundle={!!showUnbundle}
                onUnbundle={onUnbundle}
                unbundleBusy={unbundleBusy}
                canVoid={lead.label_origin === 'bought' && !lead.delivered_at}
                onVoid={onVoidLabel}
              />
            </div>
          ) : (
            <button type="button" style={{ visibility: 'hidden' }} aria-hidden>·</button>
          )}
        </div>

        <div className="app-order-hero-v2">
          <div className="app-shipment-detail-thumbs" aria-hidden>
            {shipment.items.slice(0, 3).map((order) => {
              const photo = listThumbPhoto(photoMap[order.sku] || []);
              return (
                <UnitListThumb
                  key={order.id}
                  client={client}
                  photoPath={photo?.path || null}
                  urls={photoUrls}
                  onUrl={onUrl}
                  eager
                  className="app-shipment-detail-thumb"
                  placeholder={<span className="app-shipment-detail-thumb empty" />}
                />
              );
            })}
          </div>
          <div className="app-order-hero-v2-copy">
            <h2 className="app-order-hero-v2-title">
              {shipment.itemCount} items · {orderBuyerLabel(lead) || 'Buyer'}
            </h2>
            <p className="app-order-hero-v2-meta">
              {soldAs} · {shortDate(lead.paid_at || lead.created_at)}
              {pkg ? ` · Box ${pkg.length_in}×${pkg.width_in}×${pkg.height_in} in · ${pkg.weight_lb} lb` : ''}
            </p>
          </div>
        </div>

        {isAdmin && <OrderReviewCard client={client} orders={shipment.items} onReleased={() => props.onReload?.()} />}

        {ship && stage !== 'canceled' && <AppOrderStageLine stage={stage as OrderStage} />}

        {needsWeight && (
          <section className="app-order-ready">
            <h3 className="app-order-ready-head">Verify weight</h3>
            <p className="app-order-status-sub">Weigh the whole packed box once. That one weight covers every item in this shipment.</p>
            <label className="app-order-weight-field">
              <span className="app-order-step-label">Box weight (lb)</span>
              <input
                inputMode="decimal"
                value={weightDraft}
                onChange={(e) => setWeightDraft(e.target.value)}
                placeholder="0.00"
                aria-label="Box weight in pounds"
              />
            </label>
          </section>
        )}

        <section className="app-shipment-items">
          <h3 className="app-order-ready-head">Items in this box</h3>
          <ul className="app-shipment-item-list">
            {shipment.items.map((order) => {
              const code = locations[order.sku]?.[0] || '';
              const parts = locationParts(code);
              const photo = listThumbPhoto(photoMap[order.sku] || []);
              return (
                <li key={order.id} className="app-shipment-item-row">
                  <UnitListThumb
                    client={client}
                    photoPath={photo?.path || null}
                    urls={photoUrls}
                    onUrl={onUrl}
                    className="app-shipment-item-thumb"
                    placeholder={<span className="app-shipment-item-thumb no-photo">—</span>}
                  />
                  <div className="app-shipment-item-copy">
                    <OrderQtyBadge qty={order.line_qty} className="compact" />
                    <p className="app-order-title clamp-2">{displayOrderTitle(order.title || order.marketplace_title)}</p>
                    <p className="app-order-sku-line"><span className="lbl">{orderPackSkuLine(order) ? 'Grab' : 'SKU'}</span> <strong>{orderPackSkuLine(order) ? orderSkuLine(order).replace(/^Grab /, '') : order.sku}</strong></p>
                    {orderPackSkuLine(order) ? <p className="app-order-sku-line"><span className="lbl">Pack SKU</span> <strong>{orderPackSkuLine(order)}</strong></p> : null}
                    {stage === 'toShip' && paid && ship ? (
                      <label className={`app-order-pick-loc-v2${parts ? '' : ' missing'}`}>
                        <strong>{orderLocationLine(code, locationOptions) || (parts ? `Bay ${parts.bay} · ${parts.slot}` : 'In store')}</strong>
                        <select
                          aria-label={`Set pick location for SKU ${order.sku}`}
                          value={code}
                          disabled={!!busy || !locationOptions.length}
                          onChange={(e) => onSetLocation(order, e.target.value)}
                        >
                          <option value="">{parts ? 'Change location' : 'Set location'}</option>
                          {locationOptions.map((location) => (
                            <option key={location.code} value={location.code}>{locationMenuLabel(location)}</option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p className={`app-order-loc${parts ? '' : ' missing'}`}>
                        {orderLocationLine(code, locationOptions) || (parts ? `${parts.display} · ${parts.slot}`.toUpperCase() : 'IN STORE')}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        {isAdmin && clerkMadeLabel(lead) && (
          <section className="app-order-ready">
            <h3 className="app-order-ready-head">Label</h3>
            <p className="app-order-label-meta">Made outside Floor{lead.clerk_label_done_by_name ? ` by ${lead.clerk_label_done_by_name}` : ''}</p>
            {props.onRecordLabelCost && (
              <div className="app-order-label-btns">
                <button type="button" className="app-order-outline-btn" disabled={!!busy} onClick={props.onRecordLabelCost}>
                  {lead.label_cost_cents != null ? 'Edit label cost' : 'Record label cost'}
                </button>
              </div>
            )}
          </section>
        )}

        {labeled && (
          <section className="app-order-ready">
            <h3 className="app-order-ready-head">Label</h3>
            <div className="app-order-step-body app-order-step-label-block">
              <p className="app-order-label-meta">{soldAs} · {labelMeta}{labelDate ? ` · ${labelDate}` : ''}</p>
              {trackNo ? (
                <>
                  <p className="app-order-tracking-full">{formatTrackingDisplay(lead.carrier, trackNo)}</p>
                  <p className="app-order-tracking-links">
                    <button type="button" className="app-order-text-link" onClick={() => void copyTrack()}>Copy</button>
                    {trackHref && (
                      <>
                        {' · '}
                        <a className="app-order-text-link" href={trackHref} target="_blank" rel="noreferrer">Track</a>
                      </>
                    )}
                  </p>
                </>
              ) : null}
              <div className="app-order-label-btns">
                <button type="button" className="app-order-outline-btn" disabled={!!busy} onClick={() => onPrintLabel(false)}>Print label</button>
                <button type="button" className="app-order-outline-btn" disabled={!!busy} onClick={() => onPrintLabel(true)}>Save PDF</button>
              </div>
              {error && <p className="app-inline-error">{error}</p>}
              {!trackNo && needsEntry ? (
                <p className="app-order-problem">Tracking still needed — enter it below.</p>
              ) : null}
            </div>
            {isAdmin && orderHasClearableLabel(lead) && (
              <button type="button" className="app-order-text-back" disabled={!!busy} onClick={onStepBack}>
                {orderStepBackActionLabel(lead)}
              </button>
            )}
          </section>
        )}

        {stage === 'packaged' && (
          <div className="app-order-status-card">
            <p className="app-order-status-title">Packaged · {statusStamp(lead.packaged_at)}{lead.packaged_initials ? ` · ${lead.packaged_initials}` : ''}</p>
            <p className="app-order-status-sub">Tap Mark shipped when you hand it off.</p>
            {trackNo && (
              <>
                <p className="app-order-tracking-full">{formatTrackingDisplay(lead.carrier, trackNo)}</p>
                <p className="app-order-tracking-links">
                  <button type="button" className="app-order-text-link" onClick={() => void copyTrack()}>Copy</button>
                  {trackHref && (
                    <>
                      {' · '}
                      <a className="app-order-text-link" href={trackHref} target="_blank" rel="noreferrer">Track</a>
                    </>
                  )}
                </p>
              </>
            )}
          </div>
        )}

        {(stage === 'shipped' || stage === 'delivered') && (
          <div className="app-order-status-card">
            <p className="app-order-status-title">
              {stage === 'delivered' ? 'Delivered' : 'Shipped'} · {statusStamp(stage === 'delivered' ? lead.delivered_at : lead.shipped_at)}
            </p>
            {trackNo && (
              <>
                <p className="app-order-tracking-full">{formatTrackingDisplay(lead.carrier, trackNo)}</p>
                <p className="app-order-tracking-links">
                  <button type="button" className="app-order-text-link" onClick={() => void copyTrack()}>Copy</button>
                  {trackHref && (
                    <>
                      {' · '}
                      <a className="app-order-text-link" href={trackHref} target="_blank" rel="noreferrer">Track</a>
                    </>
                  )}
                </p>
              </>
            )}
          </div>
        )}

        {isAdmin && showProblem && (
          <LabelTrackingProblem
            order={lead}
            busy={!!busy}
            onUseMarketplace={() => onUseMarketplaceTracking?.()}
            onUseLabel={(n, c) => onUseLabelTracking?.(n, c)}
            onManual={(n, c) => onManualTracking?.(n, c)}
            onRetry={() => onRetryLabelExtract?.()}
            onReplace={onUploadLabel}
          />
        )}
        {isAdmin && labelHit && <LabelTrackingResult hit={labelHit} onDismiss={onDismissLabelHit} />}
        {isAdmin && trackingPick && trackingPick.length > 0 && onConfirmTrackingPick && (
          <LabelTrackingPicker
            candidates={trackingPick}
            busy={!!busy}
            onPick={(n, c) => onConfirmTrackingPick(n, c)}
            onManual={() => onTrackingDraft('')}
          />
        )}
        {isAdmin && needsEntry && !showProblem && (
          <form className="app-order-track-entry" onSubmit={(e) => { e.preventDefault(); void onSaveTracking(); }}>
            <label>
              <span className="eyebrow">Tracking number</span>
              <input value={trackingDraft} onChange={(e) => onTrackingDraft(e.target.value)} placeholder="From the label" autoComplete="off" />
            </label>
            <button type="submit" className="secondary" disabled={!!busy || trackingDraft.trim().length < 8}>
              {busy === 'tracking' ? 'Saving…' : 'Save tracking'}
            </button>
          </form>
        )}

        {(stage === 'toShip' || stage === 'packaged') && (
          <section className="app-shipment-pack-media">
            {shipment.items.map((order) => (
              <div key={order.id} className="app-shipment-pack-media-item">
                <p className="app-order-sku-line"><span className="lbl">SKU</span> <strong>{order.sku}</strong></p>
                <PackOrderPhotos
                  client={client}
                  storeId={storeId}
                  order={order}
                  refreshKey={photoRefreshKey}
                  showButton
                  captureOnly
                  photoOnly={ordersOnly}
                />
              </div>
            ))}
          </section>
        )}

        {error && <p className="app-inline-error">{error}</p>}
        {isAdmin && orderCanStepBack(lead) && (
          <button type="button" className="app-order-step-back" disabled={!!busy} onClick={onStepBack}>
            {busy === 'step-back' ? 'Saving…' : 'Move back one step'}
          </button>
        )}
        {!isAdmin && needsWeight && (
          <WeightOrderTicket
            client={client}
            orderId={lead.id}
            sku={lead.sku}
            title={lead.title || lead.marketplace_title}
            onSubmitted={props.onTicketSubmitted}
          />
        )}
      </div>

      {dock && (
        <div className="app-order-dock-v2">
          <div className="app-order-dock-v2-copy">
            <span className="eyebrow">{dock.kicker}</span>
            <strong>{dock.label}</strong>
          </div>
          <button
            type="button"
            className="app-order-dock-v2-btn"
            disabled={!!busy || dock.primary.startsWith('…') || (needsWeight && !(Number(String(weightDraft || '').trim()) > 0))}
            onClick={() => dock.action()}
          >
            {dock.primary}
          </button>
        </div>
      )}


      <input
        ref={labelInputRef}
        type="file"
        accept="application/pdf,image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onLabelFile(f);
        }}
      />
    </div>
  );
}

function ShipmentMenu({
  busy, canStepBack, stepBackLabel, onStepBack, showUnbundle, onUnbundle, unbundleBusy, canVoid, onVoid,
}: {
  busy: boolean;
  canStepBack: boolean;
  stepBackLabel: string;
  onStepBack: () => void;
  showUnbundle: boolean;
  onUnbundle?: () => void;
  unbundleBusy?: boolean;
  canVoid: boolean;
  onVoid: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label="Shipment actions" onClick={() => setMenuOpen((o) => !o)}>···</button>
      {menuOpen && (
        <div className="app-order-nav-pop">
          {canStepBack && (
            <button type="button" disabled={busy} onClick={() => { setMenuOpen(false); onStepBack(); }}>
              {stepBackLabel}
            </button>
          )}
          {showUnbundle && onUnbundle && (
            <button type="button" disabled={busy || unbundleBusy} onClick={() => { setMenuOpen(false); onUnbundle(); }}>
              Unbundle
            </button>
          )}
          {canVoid && (
            <button type="button" disabled={busy} onClick={() => { setMenuOpen(false); onVoid(); }}>Void label</button>
          )}
        </div>
      )}
    </>
  );
}
