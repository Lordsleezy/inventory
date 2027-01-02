import type { SupabaseClient } from '@supabase/supabase-js';
import type { WebOrder } from '../OrdersPage';
import { displayOrderTitle, orderPackOfLine, orderPackSkuLine, orderSkuLine } from '../orderDisplay';
import { OrderQtyBadge } from '../OrderQtyBadge';
import { orderLocationLine } from '../locationOrder';
import type { LocationChoice } from '../locationPlace';
import { hasLabel, orderNeedsLabel, orderNeedsWeightVerify, orderChip } from '../orderStage';
import { orderBuyerLabel, orderBuyerMissingLabel } from '../orderBuyer';
import { CaptureFileButton } from '../ReceivePanel';
import { PackWorkingVideoButton } from '../PackWorkingVideoButton';
import { UnitListThumb } from '../UnitListThumb';

type Props = {
  order: WebOrder;
  client: SupabaseClient;
  thumbPath: string | null;
  photoUrls: Record<string, string>;
  locationCode: string | undefined;
  locationOptions?: LocationChoice[];
  money: (n: number) => string;
  channelName: string;
  trackingTail: string;
  onOpen: () => void;
  onPrint?: () => void;
  hideMoney?: boolean;
  onUrl: (path: string, url: string) => void;
  showUpload?: boolean;
  onUpload?: (file: File) => void;
  /** Verify weight tab: open the order to enter weight (not a label upload). */
  showAddWeight?: boolean;
  onAddWeight?: () => void;
  showStepBack?: boolean;
  onStepBack?: () => void;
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
  selectMode?: boolean;
  bulkShip?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  suggestHint?: string;
  storePhone?: boolean;
};

export function AppOrderRow({
  order, client, thumbPath, photoUrls, locationCode, locationOptions = [], money, channelName, trackingTail,
  onOpen, onPrint, onUrl, showUpload, onUpload, showAddWeight, onAddWeight,
  hideMoney = false, showStepBack, onStepBack,
  showPackaged, onPackaged, packagedBusy, showTakePhotos, onTakePhotoFiles, photosBusy, showWorkingVideo, onWorkingVideoFile, onWorkingVideoError, videoBusy, showMarkShipped, onMarkShipped,
  selectMode = false, selected = false, onToggleSelect, bulkShip = !!0, suggestHint, storePhone = false,
}: Props) {
  const locLine = orderLocationLine(locationCode, locationOptions);
  const chip = orderChip(order);
  const needsLabel = orderNeedsLabel(order);
  const needsWeight = orderNeedsWeightVerify(order);
  const problem = needsWeight || needsLabel || chip.tone === 'warn';
  const title = displayOrderTitle(order.title || order.marketplace_title);
  const buyerName = orderBuyerLabel(order);
  const meta = hideMoney
    ? [trackingTail].filter(Boolean).join(' · ')
    : needsLabel || needsWeight
      ? `${channelName} · ${money(order.item_cents || 0)}`
      : [channelName, money(order.item_cents || 0), trackingTail].filter(Boolean).join(' · ');
  const listPhotos = storePhone ? false : showTakePhotos;
  const listVideo = storePhone ? false : showWorkingVideo;
  const showActions = Boolean(
    (hasLabel(order) && onPrint)
    || (showAddWeight && onAddWeight)
    || (showUpload && onUpload)
    || (showStepBack && onStepBack)
    || (showPackaged && onPackaged)
    || (listPhotos && onTakePhotoFiles)
    || (listVideo && onWorkingVideoFile)
    || (showMarkShipped && onMarkShipped),
  );
  const inReview = needsWeight && !!order.weight_reviews?.length;
  const problemText = inReview ? 'Needs review' : needsWeight ? 'Verify weight' : needsLabel ? 'Needs label' : chip.text;

  return (
    <div className={`app-row app-order-row-v2${needsLabel || needsWeight ? ' needs-label' : ''}${selected ? ' selected' : ''}${bulkShip ? ' bulk-ship-row' : ''}`}>
      <div className="app-order-row-mainline">
        {selectMode && (
          <label className="app-order-check">
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect?.()}
              aria-label={`Select SKU ${order.sku}`}
            />
          </label>
        )}
        <button type="button" className="app-order-open-v2" onClick={onOpen}>
          <UnitListThumb
            client={client}
            photoPath={thumbPath}
            urls={photoUrls}
            onUrl={onUrl}
            className="app-order-thumb-v2"
            placeholder={<span className="app-order-thumb-v2 no-photo">No photo</span>}
          />
          <span className="app-order-copy">
            {storePhone ? (
              <>
                <OrderQtyBadge qty={order.line_qty} />
                {orderPackSkuLine(order) ? (
                  <>
                    <span className="app-order-grab">{orderSkuLine(order)}</span>
                    <span className="app-order-pack-sku">{orderPackSkuLine(order)}</span>
                    <span className="app-order-title">{title}</span>
                    <span className="app-order-meta">
                      {[orderPackOfLine(order), locLine || 'In store', !needsWeight && order.weight_verified_lb != null ? `${order.weight_verified_lb} lb` : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="app-order-title">{title}</span>
                    <span className="app-order-meta">
                      {[channelName, orderSkuLine(order), locLine || 'In store', !needsWeight && order.weight_verified_lb != null ? `${order.weight_verified_lb} lb` : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </>
                )}
                {suggestHint && <span className="app-order-suggest">{suggestHint}</span>}
              </>
            ) : (
              <>
            <span className={`app-order-buyer${buyerName ? '' : ' missing'}`}>{buyerName || orderBuyerMissingLabel(order)}</span>
            <OrderQtyBadge qty={order.line_qty} />
            <span className="app-order-title">{title}</span>
            <span className="app-order-sku-line"><span className="lbl">{orderPackSkuLine(order) ? 'Grab' : 'SKU'}</span> <strong>{orderPackSkuLine(order) ? orderSkuLine(order).replace(/^Grab /, '') : (order.sku || '—')}</strong></span>
            {orderPackSkuLine(order) ? <span className="app-order-sku-line"><span className="lbl">Pack SKU</span> <strong>{orderPackSkuLine(order)}</strong></span> : null}
            <span className="app-order-meta">{meta}</span>
            <span className={`app-order-loc${locLine ? '' : ' missing'}`}>{locLine || 'IN STORE'}</span>
            {suggestHint && <span className="app-order-suggest">{suggestHint}</span>}
            {problem && (
              <span className="app-order-problem">{problemText}</span>
            )}
            {!needsWeight && order.weight_verified_lb != null && (
              <span className="app-order-meta">Verified {order.weight_verified_lb} lb</span>
            )}
              </>
            )}
            {!needsWeight && (order.channel || '').toLowerCase() === 'ebay' && order.ebay_weight_synced_at && order.ebay_weight_sync_ok && (
              <span className="app-order-meta ok-text">Weight sent to eBay ✓</span>
            )}
            {!needsWeight && (order.channel || '').toLowerCase() === 'ebay' && order.ebay_weight_synced_at && order.ebay_weight_sync_ok === false && (
              <span className="app-order-meta bad-text">{order.ebay_weight_sync_error || 'eBay weight sync failed'}</span>
            )}
          </span>
        </button>
      </div>
      {showActions && (
        <div className={`app-order-row-actions${selectMode ? ' with-check' : ''}`}>
          {showPackaged && onPackaged && (
            <button
              type="button"
              className="app-order-action-primary"
              disabled={packagedBusy}
              onClick={(e) => { e.stopPropagation(); onPackaged(); }}
            >
              {packagedBusy ? '…' : storePhone ? 'Pack' : 'Packaged'}
            </button>
          )}
          {listPhotos && onTakePhotoFiles && (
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
          {listVideo && onWorkingVideoFile && (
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
          {hasLabel(order) && onPrint && (
            <button type="button" className="app-order-action-outline" onClick={(e) => { e.stopPropagation(); onPrint(); }}>Print</button>
          )}
          {showAddWeight && onAddWeight && (
            <button
              type="button"
              className="app-order-action-outline"
              onClick={(e) => { e.stopPropagation(); onAddWeight(); }}
            >
              {inReview ? 'Review' : storePhone ? 'Weigh' : 'Add weight'}
            </button>
          )}
          {showUpload && onUpload && (
            <label className="app-order-action-outline app-order-upload-v2" onClick={(e) => e.stopPropagation()}>
              Upload
              <input type="file" accept="application/pdf,image/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onUpload(f); }} />
            </label>
          )}
          {showStepBack && onStepBack && (
            <button
              type="button"
              className="app-order-action-outline"
              onClick={(e) => { e.stopPropagation(); onStepBack(); }}
            >
              Step back
            </button>
          )}
          {showMarkShipped && onMarkShipped && (
            <button
              type="button"
              className="app-order-action-primary app-order-mark-ship"
              onClick={(e) => { e.stopPropagation(); onMarkShipped(); }}
            >
              Mark shipped
            </button>
          )}
        </div>
      )}
    </div>
  );
}
