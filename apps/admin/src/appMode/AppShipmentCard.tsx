import type { SupabaseClient } from '@supabase/supabase-js';
import type { WebOrder } from '../OrdersPage';
import { displayOrderTitle } from '../orderDisplay';
import { OrderQtyBadge } from '../OrderQtyBadge';
import { orderLocationLine } from '../locationOrder';
import type { LocationChoice } from '../locationPlace';
import { hasLabel, orderNeedsLabel, orderNeedsWeightVerify } from '../orderStage';
import { CaptureFileButton } from '../ReceivePanel';
import { PackWorkingVideoButton } from '../PackWorkingVideoButton';
import { UnitListThumb } from '../UnitListThumb';
import { listThumbPhoto } from '../unitPhotos';
import { orderBuyerLabel } from '../orderBuyer';
import type { UnitPhoto } from '../unitPhotos';

export type ShipmentView = {
  id: string;
  bundled: boolean;
  itemCount: number;
  items: WebOrder[];
  lead: WebOrder;
  package?: { length_in?: number; width_in?: number; height_in?: number; weight_lb?: number } | null;
};

type Props = {
  shipment: ShipmentView;
  client: SupabaseClient;
  photoMap: Record<string, UnitPhoto[]>;
  photoUrls: Record<string, string>;
  locations: Record<string, string[]>;
  locationOptions?: LocationChoice[];
  money: (n: number) => string;
  channelName: string;
  trackingTail: string;
  onOpen: (order: WebOrder) => void;
  /** Open the full shipment detail page (preferred over expand-only). */
  onOpenShipment?: () => void;
  onUrl: (path: string, url: string) => void;
  showUpload?: boolean;
  onUpload?: (file: File) => void;
  showAddWeight?: boolean;
  onAddWeight?: () => void;
  onPrint?: () => void;
  showPackaged?: boolean;
  onPackaged?: () => void;
  packagedBusy?: boolean;
  showTakePhotos?: boolean;
  onTakePhotoFiles?: (files: FileList | null) => void;
  photosBusy?: boolean;
  showWorkingVideo?: boolean;
  onWorkingVideoFile?: (file: File) => void;
  onWorkingVideoError?: (message: string) => void;
  videoBusy?: boolean;
  showMarkShipped?: boolean;
  onMarkShipped?: () => void;
  showUnbundle?: boolean;
  onUnbundle?: () => void;
  unbundleBusy?: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  hideMoney?: boolean;
  storePhone?: boolean;
  bulkShip?: { selected: boolean; onToggle: () => void };
};

/** Compact card for a manually bundled shipment. Only the Ship tab adds a checkbox. */
export function AppShipmentCard({
  shipment, client, photoMap, photoUrls, locations, locationOptions = [], money, channelName, trackingTail,
  onOpen, onOpenShipment, onUrl, showUpload, onUpload, showAddWeight, onAddWeight,
  onPrint, showPackaged, onPackaged, packagedBusy, showTakePhotos, onTakePhotoFiles, photosBusy,
  showWorkingVideo, onWorkingVideoFile, onWorkingVideoError, videoBusy,
  showMarkShipped, onMarkShipped, showUnbundle, onUnbundle, unbundleBusy,
  expanded, onToggleExpand, bulkShip, hideMoney = false, storePhone = false,
}: Props) {
  const lead = shipment.lead;
  const needsLabel = orderNeedsLabel(lead);
  const needsWeight = shipment.items.some((order) => orderNeedsWeightVerify(order));
  const inReview = needsWeight && shipment.items.some((order) => !!order.weight_reviews?.length);
  const locLine = orderLocationLine(locations[lead.sku]?.[0], locationOptions);
  const titles = shipment.items
    .map((order) => displayOrderTitle(order.title || order.marketplace_title))
    .filter(Boolean);
  const summary = titles.slice(0, 2).join(' · ');
  const meta = hideMoney
    ? [trackingTail].filter(Boolean).join(' · ')
    : needsLabel || needsWeight
      ? `${channelName} · ${shipment.itemCount} items`
      : [channelName, `${shipment.itemCount} items`, trackingTail].filter(Boolean).join(' · ');
    const pkg = shipment.package;
  const showActions = Boolean(
    (hasLabel(lead) && onPrint)
    || (showAddWeight && onAddWeight)
    || (showUpload && onUpload)
    || (showPackaged && onPackaged)
    || (showTakePhotos && onTakePhotoFiles)
    || (showWorkingVideo && onWorkingVideoFile)
    || (showMarkShipped && onMarkShipped)
    || (showUnbundle && onUnbundle),
  );

  const head = (
      <button
        type="button"
        className="app-order-open-v2"
        onClick={() => {
          if (onOpenShipment) onOpenShipment();
          else onToggleExpand();
        }}
      >
        <span className="app-shipment-thumbs compact">
          {shipment.items.slice(0, 3).map((order) => {
            const photo = listThumbPhoto(photoMap[order.sku] || []);
            return (
              <UnitListThumb
                key={order.id}
                client={client}
                photoPath={photo?.path || null}
                urls={photoUrls}
                onUrl={onUrl}
                className="app-shipment-thumb"
                placeholder={<span className="app-shipment-thumb no-photo">—</span>}
              />
            );
          })}
        </span>
        <span className="app-order-copy">
          <span className="app-order-title">{shipment.itemCount} items · {orderBuyerLabel(lead) || 'Buyer'}</span>
          <span className="app-order-sku-line clamp-2">{summary}{titles.length > 2 ? '…' : ''}</span>
          <span className="app-order-meta">{meta}</span>
          {pkg && (
            <span className="app-order-meta">
              Box {pkg.length_in}×{pkg.width_in}×{pkg.height_in} in · {pkg.weight_lb} lb
            </span>
          )}
          {shipment.itemCount < 2 && (
            <span className={`app-order-loc${locLine ? '' : ' missing'}`}>{locLine || 'IN STORE'}</span>
          )}
          {needsWeight && <span className="app-order-problem">{inReview ? 'Needs review' : 'Verify weight'}</span>}
          {!needsWeight && needsLabel && <span className="app-order-problem">Needs label</span>}
          {!needsWeight && lead.weight_verified_lb != null && (
            <span className="app-order-meta">Verified {lead.weight_verified_lb} lb</span>
          )}
          {!needsWeight && (lead.channel || '').toLowerCase() === 'ebay' && lead.ebay_weight_synced_at && lead.ebay_weight_sync_ok && (
            <span className="app-order-meta ok-text">Weight sent to eBay ✓</span>
          )}
          {!needsWeight && (lead.channel || '').toLowerCase() === 'ebay' && lead.ebay_weight_synced_at && lead.ebay_weight_sync_ok === false && (
            <span className="app-order-meta bad-text">{lead.ebay_weight_sync_error || 'eBay weight sync failed'}</span>
          )}
          {lead.tracking_needs_entry && !lead.tracking_number && (
            <span className="app-order-problem">Tracking needed — open to enter</span>
          )}
        </span>
      </button>
  );

  return (
    <div className={`app-row app-shipment-card compact${needsLabel || needsWeight ? ' needs-label' : ''}${bulkShip ? ' bulk-ship-row' : ''}`}>
      {bulkShip ? (
        <div className="app-order-row-mainline">
          <label className="app-order-check">
            <input type="checkbox" checked={bulkShip.selected} onChange={bulkShip.onToggle} aria-label={`Select SKU ${lead.sku}`} />
          </label>
          {head}
        </div>
      ) : head}
      <div className="app-shipment-lines compact" data-open={expanded ? 'true' : 'true'}>
          {shipment.items.map((order) => {
            const lineLocLine = orderLocationLine(locations[order.sku]?.[0], locationOptions);
            const photo = listThumbPhoto(photoMap[order.sku] || []);
            return (
              <button
                key={order.id}
                type="button"
                className="app-shipment-line"
                onClick={() => onOpen(order)}
              >
                <UnitListThumb
                  client={client}
                  photoPath={photo?.path || null}
                  urls={photoUrls}
                  onUrl={onUrl}
                  className="app-shipment-line-thumb"
                  placeholder={<span className="app-shipment-line-thumb no-photo">—</span>}
                />
                <span className="app-shipment-line-copy">
                  <OrderQtyBadge qty={order.line_qty} className="compact" />
                  <span className="app-order-title clamp-2">{displayOrderTitle(order.title || order.marketplace_title)}</span>
                  <span className="app-order-sku-line"><span className="lbl">SKU</span> <strong>{order.sku}</strong></span>
                  <span className={`app-order-loc${lineLocLine ? '' : ' missing'}`}>
                    {lineLocLine || 'IN STORE'}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      {showActions && (
        <div className="app-order-row-actions">
          {showPackaged && onPackaged && (
            <button type="button" className="app-order-action-primary" disabled={packagedBusy} onClick={onPackaged}>
              {packagedBusy ? '…' : storePhone ? 'Pack' : 'Packaged'}
            </button>
          )}
          {!storePhone && showTakePhotos && onTakePhotoFiles && (
            <span className="app-order-take-photos-wrap" onClick={(e) => e.stopPropagation()}>
              <CaptureFileButton
                label={photosBusy ? 'Saving…' : 'Take photos'}
                className="app-order-action-outline app-order-take-photos-btn"
                capture
                multiple
                disabled={photosBusy || videoBusy}
                onFiles={onTakePhotoFiles}
              />
            </span>
          )}
          {!storePhone && showWorkingVideo && onWorkingVideoFile && (
            <span className="app-order-take-photos-wrap" onClick={(e) => e.stopPropagation()}>
              <PackWorkingVideoButton
                label={videoBusy ? 'Saving…' : 'Working video'}
                className="app-order-action-outline app-order-working-video-btn"
                disabled={photosBusy || videoBusy}
                onFile={onWorkingVideoFile}
                onError={onWorkingVideoError}
              />
            </span>
          )}
          {hasLabel(lead) && onPrint && (
            <button type="button" className="app-order-action-outline" onClick={onPrint}>Print</button>
          )}
          {showAddWeight && onAddWeight && (
            <button type="button" className="app-order-action-outline" onClick={onAddWeight}>
              {inReview ? 'Review' : storePhone ? 'Weigh' : 'Add weight'}
            </button>
          )}
          {showUpload && onUpload && (
            <label className="app-order-action-outline app-order-upload-v2">
              Upload
              <input type="file" accept="application/pdf,image/*" onChange={(e) => {
                const f = e.target.files?.[0]; e.target.value = ''; if (f) onUpload(f);
              }} />
            </label>
          )}
          {showMarkShipped && onMarkShipped && (
            <button type="button" className="app-order-action-primary app-order-mark-ship" onClick={onMarkShipped}>
              Mark shipped
            </button>
          )}
          {showUnbundle && onUnbundle && (
            <button type="button" className="app-order-action-outline" disabled={unbundleBusy} onClick={onUnbundle}>
              Unbundle
            </button>
          )}
        </div>
      )}
    </div>
  );
}
