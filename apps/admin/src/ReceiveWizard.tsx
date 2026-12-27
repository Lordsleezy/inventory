import { useEffect, useMemo, useRef, useState } from 'react';
import { ReceiveBarcodeScanner } from './ReceiveBarcodeScanner';
import { ManifestReceiveReference, useManifestReceiveReference } from './ManifestReceiveReference';
import { locationMenuLabel, type LocationChoice } from './locationPlace';
import { manifestDefectWarnings } from './manifestReference';
import { adjacentReceiveStep, receiveStepPlan, type ReceiveStepId } from './receiveSteps';
import { askIsBlank, manifestAskDollars } from './scanPricing';

const CONDITIONS: [string, string][] = [
  ['New', 'New'],
  ['Open box', 'Open box'],
  ['Used - Good', 'Used · Good'],
  ['Used - Fair', 'Used · Fair'],
  ['Defective', 'Defective'],
];

type FormSlice = {
  brand: string; title: string; ask: string; cost: string; quantity: string;
  length: string; width: string; height: string; weight: string; condition: string; unbranded: boolean;
  productDepth: string; productWidth: string; productHeight: string; productWeight: string;
  notes: string;
};

type Stock = { sku: string; title: string; quantity: number; condition: string | null; is_stocked: boolean };

export function ReceiveWizard({
  staffMode,
  lookupId, lookupStatus, miss, title, brand, details, source, stockUrl, onWrongPhoto, retailCents, retailKind = null, manifestReference,
  form, update, doNotList, setDoNotList, doNotShip, setDoNotShip, dnsRequired = false,
  hasPhoto, photoPreviews = [], onPhoto, stockPhotoCheck = 'idle', onIdentify, identifying = !!0, identifyingStatus = '',
  noteStorageKey = 'floor-receive-identify-note',
  locations, location, setLocation,
  stockMatches, onAddToStock, addingToStock,
  busy, error, onSave, onSaveDefective, onCancel, onClear, onScan, onReject, onAccept, onCaptureUpc,
  nextSku = '', upc = '', savedNotice = '',
  entry = 'scan', holdForLookup = false, paulUi = false,
}: {
  staffMode: boolean;
  lookupId: string | null;
  lookupStatus: string | null;
  miss: boolean;
  title: string;
  brand: string;
  details: string;
  source: string;
  stockUrl: string;
  onWrongPhoto?: () => void;
  retailCents: number | null;
  retailKind?: 'manifest' | 'catalog' | null;
  manifestReference: ReturnType<typeof useManifestReceiveReference>;
  form: FormSlice;
  update: (key: 'brand' | 'title' | 'ask' | 'cost' | 'quantity' | 'length' | 'width' | 'height' | 'weight' | 'condition' | 'productDepth' | 'productWidth' | 'productHeight' | 'productWeight' | 'notes', value: string) => void;
  doNotList: boolean;
  setDoNotList: (on: boolean) => void;
  doNotShip: boolean;
  setDoNotShip: (on: boolean) => void;
  dnsRequired?: boolean;
  hasPhoto: boolean;
  photoPreviews?: string[];
  onPhoto: (file: File) => void;
  stockPhotoCheck?: 'idle' | 'checking' | 'match' | 'mismatch';
  onIdentify: (files: File[], note?: string) => boolean | void | Promise<boolean | void>;
  identifying?: boolean;
  identifyingStatus?: string;
  /** Persist the No-barcode clerk note across camera remounts (store-scoped). */
  noteStorageKey?: string;
  locations: LocationChoice[];
  location: string;
  setLocation: (code: string) => void;
  stockMatches: Stock[];
  onAddToStock: (sku: string, locationCode: string) => void;
  addingToStock: boolean;
  busy: boolean;
  error: string;
  onSave: () => void;
  onSaveDefective?: (title: string) => Promise<string>;
  onCancel: () => void;
  onClear: () => void;
  onScan: (code: string) => void;
  onReject: () => void;
  onAccept: () => void | Promise<void>;
  /** After a no-barcode match, store the scanned UPC on the manifest line. */
  onCaptureUpc?: (code: string) => void;
  entry?: 'scan' | 'identify' | 'defective' | 'manual';
  holdForLookup?: boolean;
  nextSku?: string;
  upc?: string;
  savedNotice?: string;
  /** Paper redesign. Jacob and Brooke stay on the current receive screens. */
  paulUi?: boolean;
}) {
  const [step, setStep] = useState<ReceiveStepId | 'scan' | 'lookup' | 'identify' | 'defective' | 'unknown' | 'tie-upc'>(
    entry === 'identify' ? 'identify'
      : entry === 'defective' ? 'defective'
      : entry === 'manual' ? 'photo'
      : (holdForLookup ? 'lookup' : 'scan'),
  );
  const [defectiveTitle, setDefectiveTitle] = useState('');
  const [itemNo, setItemNo] = useState('');
  const savedPlace = useRef(location);
  const [defectiveSku, setDefectiveSku] = useState('');
  const [bay, setBay] = useState<number | null>(null);
  const [row, setRow] = useState<number | null>(null);
  const [noLocation, setNoLocation] = useState(false);
  const [stockBayChosen, setStockBayChosen] = useState(false);
  const wasStock = useRef(false);
  const seen = useRef<string | null>(null);
  const returnToReview = useRef(false);

  // Floor Unit Retail first; online catalog retail when no manifesto line matched.
  const floorRetailCents = manifestReference?.reference?.retail_cents
    ?? (retailKind === 'manifest' ? retailCents : null)
    ?? null;
  const catalogRetailCents = retailKind === 'catalog' && retailCents != null && retailCents > 0
    ? retailCents
    : null;
  const knownRetailCents = floorRetailCents ?? catalogRetailCents;
  const manifestRetailCents = knownRetailCents;
  const priceRetailKind = floorRetailCents != null ? 'manifest' : (catalogRetailCents != null ? 'catalog' : null);
  const retailLabel = priceRetailKind === 'catalog' ? 'Online retail' : 'Floor Unit Retail';
  const usesManifestPrice = (form.condition === 'New' || form.condition === 'Open box')
    && knownRetailCents != null && knownRetailCents > 0;
  const plan = useMemo(() => receiveStepPlan({
    doNotList,
    brand: form.unbranded ? 'Unbranded' : form.brand,
    title: form.title,
    hasDims: [form.length, form.width, form.height, form.weight].every(value => Number(value) > 0),
    hasStockMatch: stockMatches.length > 0,
    manifestPrice: usesManifestPrice,
  }), [doNotList, form, stockMatches.length, usesManifestPrice]);

  useEffect(() => {
    document.body.classList.add('receive-steps-open');
    return () => { document.body.classList.remove('receive-steps-open'); };
  }, []);

  useEffect(() => {
    if (step === 'defective' || step === 'tie-upc') return;
    if (!lookupId) {
      seen.current = null;
      // Manual entry has no UPC lookup — stay on the form steps (do not reopen the scanner).
      if (entry === 'manual') return;
      if (entry === 'identify') setStep('identify');
      else if (entry === 'defective') setStep('defective');
      else if (!holdForLookup) setStep('scan');
      return;
    }
    if (lookupStatus === 'loading') { setStep('lookup'); return; }
    if (seen.current === lookupId) return;
    seen.current = lookupId;
    // Catalog hits stay on confirm. A clean Unknown item can photograph the label
    // to fill fields while keeping the scanned barcode.
    setStep(miss && !title ? 'unknown' : 'confirm');
  }, [lookupId, lookupStatus, miss, title, entry, holdForLookup, step]);

  function edit(next: ReceiveStepId) {
    returnToReview.current = true;
    setStep(next);
  }

  function go(delta: number) {
    if (returnToReview.current && step !== 'review') {
      returnToReview.current = false;
      setStep('review');
      return;
    }
    if (step === 'confirm' && delta < 0) { onClear(); return; }
    if (entry === 'manual' && delta < 0) {
      const prev = adjacentReceiveStep(plan, step as ReceiveStepId, -1);
      if (!prev || prev === 'confirm') { onCancel(); return; }
    }
    if (delta > 0 && step === 'brand' && !form.brand.trim()) return;
    if (delta > 0 && step === 'title' && !form.title.trim()) return;
    if (delta > 0 && step === 'dims' && ![form.length, form.width, form.height, form.weight].every(value => Number(value) > 0)) return;
    const next = adjacentReceiveStep(plan, step as ReceiveStepId, delta > 0 ? 1 : -1);
    if (next) setStep(next);
  }

  const bays = [...new Map(locations.map(item => [item.bay_no, item])).values()];
  const baySpots = locations.filter(item => item.bay_no === bay);
  const rows = [...new Set(baySpots.map(item => item.row_no))].filter((value): value is number => value != null);
  const bins = baySpots.filter(item => item.row_no === row);
  const simpleBay = baySpots.length === 1;
  useEffect(() => {
    const entered = step === 'stock';
    if (entered && !wasStock.current) {
      setStockBayChosen(false);
      setBay(null);
      setRow(null);
      setNoLocation(false);
    }
    wasStock.current = entered;
  }, [step]);
  const appliedSaved = useRef(false);
  useEffect(() => {
    if (step !== 'location') { appliedSaved.current = false; return; }
    if (!paulUi || appliedSaved.current) return;
    const spot = locations.find(item => item.code === savedPlace.current);
    if (!spot) return;
    appliedSaved.current = true;
    setNoLocation(false);
    setBay(spot.bay_no ?? null);
    setRow(spot.row_no ?? null);
    setLocation(spot.code);
  }, [paulUi, step, locations, setLocation]);
  function applySavedPlace() {
    const spot = locations.find(item => item.code === savedPlace.current);
    if (!spot) return;
    setNoLocation(false);
    setBay(spot.bay_no ?? null);
    setRow(spot.row_no ?? null);
    setLocation(spot.code);
  }
  function acceptFound() {
    void Promise.resolve(onAccept()).then(() => {
      const digits = String(upc || '').replace(/\D/g, '');
      if (paulUi && entry === 'identify' && digits.length < 8) setStep('tie-upc');
      else setStep('photo');
    });
  }
  function pickBay(item: LocationChoice) {
    setStockBayChosen(true);
    setNoLocation(false);
    setBay(item.bay_no ?? null);
    setRow(null);
    const spots = locations.filter(spot => spot.bay_no === item.bay_no);
    if (spots.length === 1) setLocation(spots[0].code);
    else setLocation('');
  }
  function pickNoLocation() {
    setStockBayChosen(true);
    setNoLocation(true);
    setBay(null);
    setRow(null);
    setLocation('');
  }
  const stockBayReady = stockBayChosen && (noLocation || Boolean(location));
  const bayLabel = noLocation ? 'No location' : location ? locationMenuLabel(locations.find(item => item.code === location) || { code: location }) : 'Pick a bay';

  const retail = manifestRetailCents != null
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(manifestRetailCents / 100)
    : '';
  // Manifest Unit Retail = MSRP on the sheet → New/Open box 10% off; Used under $100 MSRP → 30% off.
  const retailAsk = manifestAskDollars(manifestRetailCents, form.condition);
  function pickCondition(value: string) {
    update('condition', value);
    const askForGrade = manifestAskDollars(manifestRetailCents, value);
    if (value !== 'Defective' && askForGrade) update('ask', askForGrade);
  }
  // If the manifest reference loads after the scan, fill an empty ask from the grade rule.
  useEffect(() => {
    if (!retailAsk || doNotList) return;
    if (form.condition === 'Defective') return;
    if (!askIsBlank(form.ask)) return;
    update('ask', retailAsk);
  }, [retailAsk, doNotList, form.condition, form.ask]); // update is a stable field writer from the parent form
  const nav = (
    <div className="receive-step-nav">
      <button type="button" onClick={() => go(-1)}>Back</button>
      <button type="button" onClick={() => go(1)}>Next</button>
    </div>
  );

  const reference = <ManifestReceiveReference result={manifestReference} />;
  if (step === 'scan') return <ReceiveBarcodeScanner onClose={onCancel} onDetect={onScan} />;
  if (step === 'identify') {
    return <ReceiveBarcodeScanner
      mode="photo"
      identifying={identifying}
      identifyingStatus={identifyingStatus}
      noteStorageKey={noteStorageKey}
      banner={<>{reference}{error && <p className="receive-scanner-error" role="alert">{error}</p>}</>}
      onClose={onCancel}
      onDetect={() => undefined}
      onDefective={() => setStep('defective')}
      onPhoto={(file, note) => {
        // Do not setStep('confirm') here. identifyMissPhoto updates the queue; the
        // lookupId effect advances once title/id are real. Manual confirm while
        // lookupId was still null bounced back to identify and remounted the camera.
        void Promise.resolve(onIdentify(Array.isArray(file) ? file : [file], note)).catch(() => undefined);
      }}
    />;
  }
  if (step === 'tie-upc') {
    return <ReceiveBarcodeScanner
      onClose={() => setStep('confirm')}
      onDetect={(code) => { onCaptureUpc?.(code); setStep('photo'); }}
      onSkip={() => setStep('photo')}
      skipLabel="No code on the box"
      banner={<p className="receive-tie-note">Scan the UPC on the box. It ties this item to the manifest and is saved for the next one.</p>}
    />;
  }
  if (step === 'defective') {
    return (
      <div className="receive-steps">
        <div className="receive-step-top">
          <button type="button" onClick={onCancel}>Cancel</button>
          <strong>Defective</strong>
          <span />
        </div>
        {error && <p className="receive-step-error" role="alert">{error}</p>}
        <div className="receive-step">
          <h2>Title</h2>
          <p>Type a title. This saves as do not list and gives you a SKU.</p>
          {defectiveSku ? (
            <>
              <p className="receive-review-sku" role="status"><span>SKU</span><strong>{defectiveSku}</strong></p>
              <p>Saved as do not list.</p>
              <button type="button" onClick={onCancel}>Done</button>
            </>
          ) : (
            <>
              <input value={defectiveTitle} placeholder="What is it?" autoFocus onChange={event => setDefectiveTitle(event.target.value)} />
              <button type="button" disabled={busy || !defectiveTitle.trim()} onClick={() => {
                void onSaveDefective?.(defectiveTitle.trim()).then(sku => { if (sku) setDefectiveSku(sku); }).catch(() => undefined);
              }}>{busy ? 'Saving…' : 'Save'}</button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="receive-steps">
      <div className="receive-step-top">
        <button type="button" onClick={onCancel}>Cancel</button>
        <strong>Receive</strong>
        <span />
      </div>
      {error && <p className="receive-step-error" role="alert">{error}</p>}
      {step === 'lookup' && <p className={paulUi ? 'receive-lookup' : undefined} role="status">Looking up the barcode…</p>}
      {step === 'unknown' && (
        <div className="receive-step">
          <div className="receive-step-main">
            <h2>Unknown item</h2>
            <p>No catalog match for barcode {upc || 'scanned'}. Photograph the box label to fill brand and title, or enter details by hand.</p>
            {paulUi && (
              <form onSubmit={(event) => { event.preventDefault(); const code = itemNo.trim(); if (code) onScan(code); }}>
                <label>Item number
                  <input value={itemNo} inputMode="numeric" autoComplete="off" onChange={event => setItemNo(event.target.value)} />
                </label>
                <button type="submit" disabled={!itemNo.trim()}>Look up item number</button>
              </form>
            )}
            {reference}
          </div>
          <div className="receive-step-nav">
            <button type="button" onClick={() => setStep('identify')}>{paulUi ? 'Take photo' : 'Take label photo'}</button>
            <button type="button" onClick={() => { void Promise.resolve(onAccept()).then(() => setStep('title')); }}>Enter by hand</button>
            <button type="button" onClick={() => { onReject(); onClear(); }}>Scan again</button>
          </div>
        </div>
      )}
      {step === 'confirm' && (
        <div className="receive-step">
          <div className="receive-step-main">
            {stockUrl ? (
              <figure className="receive-stock-wrap">
                <img className="receive-stock" src={stockUrl} alt="Stock photo" />
                <button type="button" onClick={onWrongPhoto}>Wrong photo</button>
              </figure>
            ) : <p>No stock photo</p>}
            <h2>{title || 'Unknown item'}</h2>
            <p>{[brand, details].filter(Boolean).join(' · ')}</p>
            <p className={manifestRetailCents != null || manifestReference?.reference ? 'manifest-receive-reference' : undefined}>
              {[source, retail && `${retailLabel}: ${retail}`].filter(Boolean).join(' · ')}
              {retailAsk && <small style={{ display: 'block' }}>Ask auto-set at 10% off: ${retailAsk}</small>}
              {(manifestReference?.reference ? manifestDefectWarnings(manifestReference.reference) : []).map(warning => <span key={warning} role="alert">{warning}</span>)}
            </p>
            <p className="receive-step-q"><strong>{paulUi && entry === 'identify' ? 'Is this the item?' : 'Is this it?'}</strong></p>
          </div>
          <div className="receive-step-nav">
            <button type="button" onClick={acceptFound}>Yes, that's it</button>
            <button type="button" onClick={() => { onReject(); onClear(); }}>No — scan again</button>
          </div>
        </div>
      )}
      {step === 'photo' && (
        <div className="receive-step">
          <div className="receive-step-main">
            <h2>Take a real photo <span className="receive-step-req">*</span></h2>
            {stockUrl && (
              <figure className="receive-stock-wrap">
                <img className="receive-stock" src={stockUrl} alt="Stock photo" />
                <button type="button" onClick={onWrongPhoto}>Wrong photo</button>
              </figure>
            )}
            {stockUrl && stockPhotoCheck === 'match' && <p>Stock photo. It saves with the photo you take.</p>}
            {stockPhotoCheck === 'checking' && <p role="status">Checking the stock photo against the real photo…</p>}
            {stockPhotoCheck === 'match' && <p role="status">Stock photo matches the real photo.</p>}
            {stockPhotoCheck === 'mismatch' && <p role="status">Stock photo does not match the real photo. A correct stock photo will be made after save.</p>}
            {stockUrl && photoPreviews.length > 0 && stockPhotoCheck === 'idle' && <p role="status">Stock photo was not confirmed. It stays off until a matching stock photo is made.</p>}
            {!stockUrl && photoPreviews.length > 0 && <p role="status">No stock photo yet. A stock photo will be made after save.</p>}
            {photoPreviews.map(url => <img key={url} className="receive-stock" src={url} alt="Your photo" />)}
            <label className="receive-photo-take">
              <input type="file" accept="image/*" capture="environment" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onPhoto(file); }} />
              <span>{hasPhoto ? 'Take another' : 'Take photo'}</span>
            </label>
            <label className="receive-photo-library">
              <input type="file" accept="image/*" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onPhoto(file); }} />
              <span>Choose from library</span>
            </label>
          </div>
          <div className="receive-step-nav">
            <button type="button" onClick={() => setStep('confirm')}>Back</button>
            <button type="button" disabled={!hasPhoto} onClick={() => go(1)}>Next</button>
          </div>
        </div>
      )}
      {step === 'brand' && (
        <div className="receive-step">
          <h2>Brand <span className="receive-step-req">*</span></h2>
          <input value={form.brand} onChange={event => update('brand', event.target.value)} />
          {nav}
        </div>
      )}
      {step === 'title' && (
        <div className="receive-step">
          <h2>Title <span className="receive-step-req">*</span></h2>
          <input value={form.title} onChange={event => update('title', event.target.value)} />
          {nav}
        </div>
      )}
      {step === 'condition' && (
        <div className="receive-step">
          <h2>Condition <span className="receive-step-req">*</span></h2>
          <div role="radiogroup" aria-label="Condition">
            {CONDITIONS.map(([value, label]) => (
              <label key={value} className="receive-step-choice">
                <input type="radio" name="condition" checked={form.condition === value} onChange={() => pickCondition(value)} />
                {label}
              </label>
            ))}
          </div>
          <label className="receive-step-choice"><input type="checkbox" checked={doNotList} onChange={event => setDoNotList(event.target.checked)} /> Do not list</label>
          <label className="receive-step-choice"><input type="checkbox" checked={doNotShip} disabled={dnsRequired} onChange={event => setDoNotShip(event.target.checked)} /> Do not ship</label>
          {paulUi && form.condition && form.condition !== 'New' && (
            <label className="receive-review-notes">
              <span>What's missing or damaged</span>
              <textarea rows={3} value={form.notes || ''} placeholder="Missing parts, scuffs, what's in the box" onChange={event => update('notes', event.target.value)} />
            </label>
          )}
          <div className="receive-step-nav">
            <button type="button" onClick={() => go(-1)}>Back</button>
            <button type="button" disabled={!form.condition} onClick={() => go(1)}>Next</button>
          </div>
        </div>
      )}
      {step === 'price' && (
        <div className="receive-step">
          <h2>Your price <span className="receive-step-req">*</span></h2>
          {!retail && askIsBlank(form.ask) && (
            <p className="hint">No Floor or online retail yet — type your ask, or search Floor manifests.</p>
          )}
          {retail && (
            <p className="manifest-receive-reference">
              <strong>{retailLabel}: {retail}</strong>
              {retailAsk && <small style={{ display: 'block' }}>Ask auto-set at 10% off: ${retailAsk}</small>}
            </p>
          )}
          <input inputMode="decimal" value={form.ask} placeholder="0.00" onChange={event => update('ask', event.target.value)} />
          <label>Quantity<input inputMode="numeric" value={form.quantity} onChange={event => update('quantity', event.target.value)} /></label>
          {stockMatches[0] && <p>You already have {stockMatches[0].quantity} in stock.</p>}
          {!staffMode && <label>Cost, optional<input inputMode="decimal" value={form.cost} onChange={event => update('cost', event.target.value)} /></label>}
          <div className="receive-step-nav">
            <button type="button" onClick={() => go(-1)}>Back</button>
            <button type="button" disabled={askIsBlank(form.ask)} onClick={() => go(1)}>Next</button>
          </div>
        </div>
      )}
      {step === 'dims' && (
        <div className="receive-step">
          <h2>Size & weight <span className="receive-step-req">*</span></h2>
          <label>Length<input inputMode="decimal" value={form.length} onChange={event => update('length', event.target.value)} /></label>
          <label>Width<input inputMode="decimal" value={form.width} onChange={event => update('width', event.target.value)} /></label>
          <label>Height<input inputMode="decimal" value={form.height} onChange={event => update('height', event.target.value)} /></label>
          <label>Weight, lb<input inputMode="decimal" value={form.weight} onChange={event => update('weight', event.target.value)} /></label>
          {nav}
        </div>
      )}
      {step === 'stock' && (
        <div className="receive-step">
          <h2>You already have {stockMatches[0]?.quantity || 0} of these</h2>
          <p>{stockMatches[0]?.title} · SKU {stockMatches[0]?.sku}</p>
          <label>Add how many?<input inputMode="numeric" value={form.quantity} onChange={event => update('quantity', event.target.value)} /></label>
          <div className="receive-step-main">
            <p className="receive-step-label">Bay for these items</p>
            <div className="receive-step-picks">
              <button type="button" className={stockBayChosen && noLocation ? 'is-on' : ''} onClick={pickNoLocation}>No location</button>
              {bays.map(item => (
                <button type="button" key={item.bay_no} className={stockBayChosen && !noLocation && bay === item.bay_no ? 'is-on' : ''} onClick={() => pickBay(item)}>{item.bay_name || `Bay ${item.bay_no}`}</button>
              ))}
            </div>
            {stockBayChosen && bay != null && !simpleBay && (
              <>
                <p className="receive-step-label">Row</p>
                <div className="receive-step-picks">
                  {rows.map(value => <button type="button" key={value} className={row === value ? 'is-on' : ''} onClick={() => { setStockBayChosen(true); setRow(value); setLocation(''); }}>R{value}</button>)}
                </div>
              </>
            )}
            {stockBayChosen && row != null && (
              <>
                <p className="receive-step-label">Bin</p>
                <div className="receive-step-picks">
                  {bins.map(item => (
                    <button type="button" key={item.code} className={location === item.code ? 'is-on' : ''} onClick={() => { setStockBayChosen(true); setLocation(item.code); }}>{item.bin_no == null ? 'No bin' : `B${item.bin_no}`}</button>
                  ))}
                </div>
              </>
            )}
            <p><strong>{stockBayChosen ? bayLabel : 'Pick a bay for these items'}</strong></p>
          </div>
          <div className="receive-step-nav is-stack">
            <button type="button" disabled={busy || addingToStock || !stockMatches[0] || !stockBayReady} onClick={() => stockMatches[0] && onAddToStock(stockMatches[0].sku, noLocation ? '' : location)}>{addingToStock ? 'Adding…' : 'Add to stock'}</button>
            <button type="button" onClick={() => go(1)}>Receive as a separate item</button>
          </div>
        </div>
      )}
      {step === 'location' && (
        <div className="receive-step">
          <h2>Location</h2>
          <div className="receive-step-main">
            <p className="receive-step-label">Bay</p>
            <div className="receive-step-picks">
              {paulUi && savedPlace.current && (
                <button type="button" className={!noLocation && location === savedPlace.current ? 'is-on' : ''} onClick={applySavedPlace}>Same as last</button>
              )}
              <button type="button" className={noLocation ? 'is-on' : ''} onClick={pickNoLocation}>No location</button>
              {bays.map(item => (
                <button type="button" key={item.bay_no} className={!noLocation && bay === item.bay_no ? 'is-on' : ''} onClick={() => pickBay(item)}>{item.bay_name || `Bay ${item.bay_no}`}</button>
              ))}
            </div>
            {bay != null && !simpleBay && (
              <>
                <p className="receive-step-label">Row</p>
                <div className="receive-step-picks">
                  {rows.map(value => <button type="button" key={value} className={row === value ? 'is-on' : ''} onClick={() => { setRow(value); setLocation(''); }}>R{value}</button>)}
                </div>
              </>
            )}
            {row != null && (
              <>
                <p className="receive-step-label">Bin</p>
                <div className="receive-step-picks">
                  {bins.map(item => (
                    <button type="button" key={item.code} className={location === item.code ? 'is-on' : ''} onClick={() => setLocation(item.code)}>{item.bin_no == null ? 'No bin' : `B${item.bin_no}`}</button>
                  ))}
                </div>
              </>
            )}
            <p><strong>{bayLabel}</strong></p>
          </div>
          <div className="receive-step-nav">
            <button type="button" onClick={() => go(-1)}>Back</button>
            <button type="button" disabled={!noLocation && !location} onClick={() => setStep('review')}>Next</button>
          </div>
        </div>
      )}
      {step === 'review' && (
        <div className="receive-step">
          <div className="receive-step-main">
            <p className="receive-review-sku"><span>SKU</span><strong>{nextSku || '…'}</strong></p>
            <div className="receive-review-photos">
              {photoPreviews.map(url => <button type="button" key={url} onClick={() => edit('photo')}><img src={url} alt="Your photo" /></button>)}
              {stockUrl && <button type="button" onClick={() => edit('photo')}><img src={stockUrl} alt="Stock photo" /></button>}
            </div>
            {([
              ['UPC', upc || '—', 'confirm'],
              ['Brand', form.unbranded ? 'Unbranded' : (form.brand || brand || '—'), 'brand'],
              ['Condition', `${form.condition || '—'}${doNotList ? ' · Do not list' : ''}${doNotShip ? ' · Do not ship' : ''}`, 'condition'],
              ['Price', doNotList ? '' : (form.ask ? `$${form.ask}` : '—'), 'price'],
              ['Quantity', doNotList ? '' : (form.quantity || '1'), 'price'],
              ['Size', doNotList ? '' : ([form.length, form.width, form.height].every(value => Number(value) > 0) ? `${form.length} × ${form.width} × ${form.height} in` : '—'), 'dims'],
              ['Weight', doNotList ? '' : (Number(form.weight) > 0 ? `${form.weight} lb` : '—'), 'dims'],
              ['Location', noLocation || !location ? 'No location' : locationMenuLabel(locations.find(item => item.code === location) || { code: location }), 'location'],
              ['Photos', hasPhoto ? String(photoPreviews.length || 1) : '—', 'photo'],
            ] as [string, string, ReceiveStepId][]).filter(([, value]) => value).map(([label, value, target]) => (
              <button type="button" key={label} className="receive-review-row" onClick={() => edit(target)}>
                <span>{label}</span><strong>{value}</strong>
              </button>
            ))}
            <label className="receive-review-notes">
              <span>Notes</span>
              <textarea
                rows={3}
                value={form.notes || ''}
                placeholder="Anything listing AI / pack should know (missing parts, scuffs, what’s in the box…)"
                enterKeyHint="done"
                onChange={(event) => update('notes', event.target.value)}
              />
            </label>
          </div>
          <div className="receive-step-nav">
            <button type="button" onClick={() => setStep('location')}>Back</button>
            <button type="button" disabled={busy || !hasPhoto || (!doNotList && !form.ask.trim())} onClick={onSave}>{busy ? 'Saving…' : 'Save & scan next'}</button>
          </div>
          {savedNotice && <p className="receive-saved" role="status">Saved · SKU {savedNotice}</p>}
        </div>
      )}
    </div>
  );
}
