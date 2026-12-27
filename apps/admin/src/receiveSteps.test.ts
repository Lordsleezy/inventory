import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { adjacentReceiveStep, receiveStepPlan } from './receiveSteps.ts';

test('a full catalog hit only asks for the photo, condition, price, and location', () => {
  assert.deepEqual(receiveStepPlan({
    doNotList: false, brand: 'Disney', title: 'Halloween Village',
    hasDims: true, hasStockMatch: false,
  }), ['confirm', 'photo', 'condition', 'price', 'location', 'review']);
});

test('Do not list skips price, dims, and stock, and never asks for eBay', () => {
  assert.deepEqual(receiveStepPlan({
    doNotList: true, brand: '', title: '',
    hasDims: false, hasStockMatch: true,
  }), ['confirm', 'photo', 'brand', 'condition', 'location', 'review']);
});

test('a filled size screen still advances to the stock screen', () => {
  const plan = receiveStepPlan({
    doNotList: false, brand: 'Duracell', title: 'Lantern',
    hasDims: true, hasStockMatch: true,
  });
  assert.equal(adjacentReceiveStep(plan, 'dims', 1), 'stock');
});

test('a missing title is asked, and eBay category never is', () => {
  assert.deepEqual(receiveStepPlan({
    doNotList: false, brand: 'Duracell', title: '',
    hasDims: false, hasStockMatch: true,
  }), ['confirm', 'photo', 'title', 'condition', 'price', 'dims', 'stock', 'location', 'review']);
});

test('New and Open box with a manifest price skip the price screen', () => {
  assert.deepEqual(receiveStepPlan({
    doNotList: false, brand: 'Kohler', title: 'Terzet',
    hasDims: true, hasStockMatch: false, manifestPrice: true,
  }), ['confirm', 'photo', 'condition', 'location', 'review']);
});

test('a used unit still asks for a price when the manifest has one', () => {
  assert.deepEqual(receiveStepPlan({
    doNotList: false, brand: 'Kohler', title: 'Terzet',
    hasDims: true, hasStockMatch: false, manifestPrice: false,
  }), ['confirm', 'photo', 'condition', 'price', 'location', 'review']);
});

test('manifest UPC scans auto-set ask at 10% off Unit Retail, not full MSRP', async () => {
  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /manifestAskDollars/);
  assert.match(wizard, /10% off/);
  assert.doesNotMatch(wizard, /manifestRetailCents \/ 100\)\.toFixed\(2\)/);
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /manifestAskDollars/);
});

test('unknown barcode scans offer a label photo; catalog hits stay on confirm', async () => {
  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /miss && !title \? 'unknown' : 'confirm'/);
  assert.match(wizard, /Take label photo/);
  assert.match(wizard, /No catalog match for barcode/);
  assert.match(wizard, /No — scan again/);
  assert.doesNotMatch(wizard, /setStep\('identify'\); \}>No</);
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /Never auto-open picture scan after a UPC lookup/);
  assert.match(panel, /Photo scan is only for items with no barcode/);
  assert.doesNotMatch(panel, /Scan with camera/);
  assert.doesNotMatch(panel, /Scan with photo/);
});

test('no barcode opens the Gemini camera, and Defective is the title-only save', async () => {
  const home = await readFile(new URL('./appMode/AppReceive.tsx', import.meta.url), 'utf8');
  assert.match(home, /setPendingUpc\(null\); setEntry\('identify'\); openForm\(false\); \}\}>No barcode<\/button>/);
  assert.match(home, /setEntry\('defective'\); openForm\(false\); \}\}>Defective<\/button>/);
  const scanner = await readFile(new URL('./ReceiveBarcodeScanner.tsx', import.meta.url), 'utf8');
  assert.match(scanner, /receive-scanner-shutter/);
  assert.match(scanner, /aria-label=\{recording \? 'Scanning box' : 'Start 20 second box scan'\}/);
  assert.match(scanner, /startIdentifyWalkaround/);
  assert.match(scanner, /Walk every side of the box/);
  assert.match(scanner, /disabled=\{identifying \|\| recording\}/);
  assert.doesNotMatch(scanner, />OK</);
  assert.doesNotMatch(scanner, /Take picture of item for identification/);
  assert.match(scanner, /Description · added' : 'Description'/);
  assert.match(scanner, /Note for photo identify/);
  assert.match(scanner, /This is not a search/);
  assert.match(scanner, /noteStorageKey/);
  assert.match(scanner, /clerkNote/);
  assert.match(scanner, />Defective</);
  const identifyPanel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(identifyPanel, /note: String\(clerkNote/);
  // clerkNote must stay outside the identify try — manifesto match reads it after identity.
  const identifyFn = await readFile(new URL('../../../netlify/functions/receive-photo-identify.mjs', import.meta.url), 'utf8');
  const hoist = identifyFn.indexOf('const clerkNote = String(body.note');
  const identifyTry = identifyFn.indexOf('identified = await identifyFrames');
  const manifestNote = identifyFn.indexOf('note: clerkNote, lines:');
  assert.ok(hoist > 0 && hoist < identifyTry, 'clerkNote is declared before identifyFrames');
  assert.ok(manifestNote > identifyTry, 'manifest match still passes clerkNote after identify');
  const css = await readFile(new URL('./style.css', import.meta.url), 'utf8');
  assert.match(css, /button\.receive-scanner-shutter/);
  assert.match(css, /is-recording/);
  assert.match(css, /border-radius:999px/);
  assert.match(css, /background:#e10600/);
  assert.match(css, /receive-scanner-note/);
  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /onSaveDefective\?\.\(defectiveTitle\.trim\(\)\)/);
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /do_not_list: true, defective: true/);
  assert.match(panel, /p_condition: SCRATCH/);
});

test('adding to an existing SKU asks for a bay before it saves', async () => {
  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /Bay for these items/);
  assert.match(wizard, /Pick a bay for these items/);
  assert.match(wizard, /onAddToStock\(stockMatches\[0\]\.sku, noLocation \? '' : location\)/);
  assert.match(wizard, /!stockBayReady/);
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /p_location: place/);
});

test('an AI photo identify fills the same product fields a UPC scan fills', async () => {
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /category: photoText\(json.fill\?\.category \|\| identity\.category\)/);
  assert.match(panel, /description: photoText\(json.fill\?\.description \|\| identity\.description\)/);
  assert.match(panel, /Size: photoText\(identity\.size\)/);
  assert.match(panel, /catalogReceiveCode/);
  assert.match(panel, /manifestAskDollars\(retailNow\?\.cents\)/);
  assert.match(panel, /manifestAskDollars\(r\?\.receive\?\.manifest_retail_cents\)/);
  assert.match(panel, /identifyUpc = catalogReceiveCode\(withPhotos/);
  assert.match(panel, /retailKind=\{/);
  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /Online retail/);
  assert.match(wizard, /Floor Unit Retail/);
  assert.match(wizard, /manifestRetailCents != null \|\| manifestReference\?\.reference/);
  const identifyFn = await readFile(new URL('../../../netlify/functions/receive-photo-identify.mjs', import.meta.url), 'utf8');
  assert.match(identifyFn, /lookupIdentifyManifestRetail/);
  assert.match(identifyFn, /mergeIdentifyManifestRetail/);
  assert.match(identifyFn, /receive_photo\.identify_manifest_retail/);
  assert.match(identifyFn, /lookupIdentifyCatalogRetail/);
  assert.match(identifyFn, /mergeIdentifyCatalogRetail/);
  assert.match(identifyFn, /receive_photo\.identify_catalog_retail/);
  assert.match(identifyFn, /identify_catalog_retail_miss/);
  const webRetail = await readFile(new URL('../../../netlify/lib/identify-web-retail.mjs', import.meta.url), 'utf8');
  assert.match(webRetail, /lookupAmazonRetailAndMainPhotos/);
  assert.match(webRetail, /enrichIdentityAgrees/);
  assert.match(webRetail, /Yinleader transformer/);
  const enrichLib = await readFile(new URL('../../../netlify/lib/receive-identify-enrich.mjs', import.meta.url), 'utf8');
  assert.match(enrichLib, /System 2/);
  assert.match(enrichLib, /enrichIdentifyCatalog/);
  assert.match(enrichLib, /enrichIdentityAgrees/);
  assert.match(enrichLib, /No Gemini Google Search/);
  assert.match(enrichLib, /DuckDuckGo/);
  const catalogRetail = await readFile(new URL('../../../netlify/lib/identify-manifest-retail.mjs', import.meta.url), 'utf8');
  assert.match(catalogRetail, /System 2 catalog enrich/);
  assert.match(identifyFn, /Prefer System 2 enrich seeds/);
  assert.match(identifyFn, /enrich_catalog_timeout/);
  assert.match(identifyFn, /System 2: fill ask \+ photos when Floor left either blank/);
  assert.match(identifyFn, /manufacturer_identity_reject/);
  assert.match(identifyFn, /When the carton title wins, keep the carton brand too/);
  assert.match(enrichLib, /rankEnrichPhotos/);
  assert.match(enrichLib, /receive-enrich-v3-finish/);
  assert.match(enrichLib, /enrichFinishConflicts/);
  assert.match(enrichLib, /enrichWantedFinish/);
  assert.match(identifyFn, /matchScanToManifest/);
  assert.match(identifyFn, /match_method/);
  assert.match(identifyFn, /isAccessoryListing/);
  assert.match(identifyFn, /buildIdentifyCard/);
  assert.match(identifyFn, /unit_retail_cents/);
  const manifestPick = await readFile(new URL('../../../netlify/lib/manifest-pick.mjs', import.meta.url), 'utf8');
  assert.match(manifestPick, /exactModelManifestItem/);
  assert.match(manifestPick, /Never dump the whole manifesto/);
  const retailLib = await readFile(new URL('../../../netlify/lib/identify-manifest-retail.mjs', import.meta.url), 'utf8');
  assert.match(retailLib, /fall back to online catalog retail/i);
  assert.match(retailLib, /unit_retail_cents/);
  assert.match(panel, /Floor Unit Retail first/);
  assert.match(panel, /online catalog retail only when no manifesto/i);
  assert.match(panel, /never write ask/i);
  // Size/color live in photoSpecifics — completePhotoTitle must not append them again.
  assert.match(identifyFn, /do not append them again/);
  assert.match(identifyFn, /Prefer the full Floor card/);
  assert.match(identifyFn, /finishIdentifyManifestAndStock/);
  assert.match(identifyFn, /finish_identify/);
  assert.match(identifyFn, /identify_manifest_retail_miss/);
  assert.match(identifyFn, /withCartonFeatures/);
  assert.match(identifyFn, /Prefer carton Model: \/ box_sku/);
  assert.match(identifyFn, /resolveIdentifyStockPhotos/);
  assert.match(identifyFn, /receive_photo\.stock_avenues/);
  assert.match(identifyFn, /receive_photo\.stock_cleaned_fallback/);
  assert.match(identifyFn, /finishSearchPhrase/);
  assert.match(identifyFn, /finish_sku/);
  const avenuesLib = await readFile(new URL('../../../netlify/lib/receive-stock-avenues.mjs', import.meta.url), 'utf8');
  assert.match(avenuesLib, /finish_sku/);
  assert.match(avenuesLib, /amazon_main/);
  assert.match(avenuesLib, /Oil Rubbed Bronze/);
  assert.match(avenuesLib, /enrich_catalog/);
  assert.match(avenuesLib, /enrichIdentityAgrees/);
  assert.doesNotMatch(avenuesLib, /preferFinishCandidates/);
  assert.doesNotMatch(avenuesLib, /Sibling finishes are demoted/);
  assert.match(identifyFn, /receiveIdentifyModel/);
  assert.match(identifyFn, /identityReadyForStockSearch/);
  assert.match(identifyFn, /extractPrintedBoxSku/);
  assert.match(identifyFn, /skipped_weak_identity/);
  const identifyGuards = await readFile(new URL('../../../netlify/lib/receive-identify-guards.mjs', import.meta.url), 'utf8');
  assert.match(identifyGuards, /gemini-3\.8-flash/);
  assert.match(identifyGuards, /flash-lite/);
  assert.doesNotMatch(
    identifyFn.slice(identifyFn.indexOf('function completePhotoTitle'), identifyFn.indexOf('function completePhotoTitle') + 1200),
    /code \? `Model \$\{code\}` : '', identity\.size, identity\.color/,
  );
});

test('UPC lookup searches for stock photos when the barcode catalog has none', async () => {
  const lookup = await readFile(new URL('../../../netlify/lib/upc-lookup.mjs', import.meta.url), 'utf8');
  assert.match(lookup, /Barcode catalog hit with no GTIN images/);
  assert.match(lookup, /catalogStockPhotos\(storeId, \{ brand: merged\.brand, title: merged\.title \}\)/);
  assert.match(lookup, /fillUpcLookupCardEnrich/);
  assert.match(lookup, /fillLookupCardFromEnrich/);
  const enrichLib = await readFile(new URL('../../../netlify/lib/receive-identify-enrich.mjs', import.meta.url), 'utf8');
  assert.match(enrichLib, /fillLookupCardFromEnrich/);
  const manufacturer = await readFile(new URL('../../../netlify/lib/manufacturer-code-lookup.mjs', import.meta.url), 'utf8');
  assert.match(manufacturer, /fillManufacturerCardEnrich/);
  assert.match(manufacturer, /fillLookupCardFromEnrich/);
});

test('No barcode identify waits for the server and only advances on a real fill', async () => {
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /xhr\.timeout = 55000/);
  assert.match(panel, /Identifying product/);
  assert.match(panel, /Never check manifests before identity/i);
  assert.match(panel, /Checking Floor manifests/);
  assert.match(panel, /action: 'finish_identify'/);
  assert.match(panel, /defer_finish/);
  assert.doesNotMatch(panel, /action: 'identify_manifest'/);
  assert.match(panel, /photoSessionKey\.current = active\.id/);
  assert.match(panel, /priorPhotoSessionKey/);
  assert.match(panel, /identifyMissPhoto\(raw: File \| File\[\] \| null, alreadyStaged = !!0, clerkNote = ''\): Promise<boolean>/);
  assert.match(panel, /images_base64/);
  assert.match(await readFile(new URL('./ReceiveBarcodeScanner.tsx', import.meta.url), 'utf8'), /startIdentifyWalkaround/);
  assert.match(panel, /noteStorageKey=\{`floor-receive-identify-note:\$\{storeId\}`\}/);
  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /identifying=\{identifying\}/);
  assert.match(wizard, /noteStorageKey=\{noteStorageKey\}/);
  // Advance only via the lookupId effect once the queue has a real title — not by setStep in onPhoto.
  assert.doesNotMatch(wizard, /onIdentify\(file, note\)\)\.then/);
  assert.match(wizard, /lookupId effect advances once title/);
  assert.match(wizard, /setStep\(miss && !title \? 'unknown' : 'confirm'\)/);
});

test('clerks keep the identified manifest, and stock photos are saved on the SKU', async () => {
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /if \(r\?\.receive\?\.manifest_id\) setManifestId/);
  assert.doesNotMatch(panel, /!staffMode && r\?\.receive\?\.manifest_id/);
  assert.match(panel, /manifest: titleOnlyReceive \? null : manifestId/);
  assert.match(panel, /save_received_stock_photos/);
  assert.match(panel, /checkStockPhotoAgainstReal/);
  assert.match(panel, /stockPhotoCheck !== 'match'/);
  assert.match(panel, /Stock photo does not match the real photo/);
  const wizardCheck = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizardCheck, /stockPhotoCheck === 'mismatch'/);
  assert.match(wizardCheck, /stockPhotoCheck === 'match'/);
  assert.match(wizardCheck, /Stock photo was not confirmed/);
  assert.doesNotMatch(panel, /!r\?\.receive\?\.internal && stockUrl/);
});

test('Wrong photo cycles finish variants for the same model', async () => {
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /finish_variant_photos/);
  assert.match(panel, /finishVariantsFetched/);
  assert.match(panel, /Color: finish/);
  assert.match(panel, /manufacturer_code/);
  assert.match(panel, /Prefer finish siblings only/);
  const identify = await readFile(new URL('../../../netlify/functions/receive-photo-identify.mjs', import.meta.url), 'utf8');
  assert.match(identify, /finish_variant_photos/);
  assert.match(identify, /lookupFinishVariantPhotos/);
  assert.match(identify, /resolveFinishModelStem/);
  const variants = await readFile(new URL('../../../netlify/lib/receive-finish-variants.mjs', import.meta.url), 'utf8');
  assert.match(variants, /Oil Rubbed Bronze/);
  assert.match(variants, /orderFinishVariantsForCycle/);
  assert.match(variants, /resolveFinishModelStem/);
  assert.match(variants, /Hard reject: no carton model/);
});

test('eBay category and specifics never get a Receive screen', () => {
  assert.deepEqual(receiveStepPlan({
    doNotList: false, brand: 'Infinity X1', title: 'Flashlight',
    hasDims: true, hasStockMatch: false,
  }), ['confirm', 'photo', 'condition', 'price', 'location', 'review']);
});

test('review screen has a notes box that saves into p_notes for AI listing', async () => {
  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /receive-review-notes/);
  assert.match(wizard, /update\('notes'/);
  assert.match(wizard, /Anything listing AI \/ pack should know/);
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /form\.notes\.trim\(\)/);
  assert.match(panel, /p_notes: notes \|\| null/);
  const enrich = await readFile(new URL('../../../netlify/functions/video-scan-enrich-background.mjs', import.meta.url), 'utf8');
  assert.match(enrich, /clerkNotes/);
  assert.match(enrich, /listingBodyWithNotes/);
  assert.match(enrich, /Clerk receive notes/);
  assert.match(enrich, /researchWithNotes/);
});
