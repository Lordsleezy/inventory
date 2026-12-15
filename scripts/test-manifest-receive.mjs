/** Real ReceivePanel in Chromium with mocked catalog and manifest APIs. No live requests. */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseManifestLines } from '../apps/admin/src/manifestLines.ts';
const playwright = await import(process.env.MANIFEST_PLAYWRIGHT_PATH ? pathToFileURL(process.env.MANIFEST_PLAYWRIGHT_PATH).href : 'playwright');
const browserType = process.env.MANIFEST_BROWSER === 'webkit' ? playwright.webkit : playwright.chromium;
const manifestLines = parseManifestLines(await readFile(new URL('../apps/admin/test-fixtures/manifest-receive-upcs.csv', import.meta.url), 'utf8'));
function fixtureReference(upc) {
  const matches = manifestLines.filter(line => line.upc_normalized === upc);
  if (!matches.length) return null;
  const defective = matches.filter(line => /SALVAGE|DAMAGED|DEFECTIVE|FOR_PARTS/i.test(line.condition));
  return { retail_cents: matches[0].unit_retail_cents, manifest_name: 'B-Stock 316-unit test manifest', manifest_on: '2026-10-28',
    warnings: defective.length ? [{ manifest_name: 'B-Stock 316-unit test manifest', total_qty: matches.reduce((n, line) => n + line.qty, 0),
      defective_qty: defective.reduce((n, line) => n + line.qty, 0), conditions: [...new Set(defective.map(line => line.condition))] }] : [] };
}
const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ReceivePanel } from './apps/admin/src/ReceivePanel';
    const scenario = window.__scenario;
    window.__calls = [];
    const client = {
      rpc: async (name, args) => {
        window.__calls.push({ name, args });
        if (name === 'portal_manifest_receive_reference') {
          const reference = scenario.useFixtureReference ? scenario.fixtureReferences?.[args?.p_upc] || null : scenario.reference;
          if (scenario.delayed) return new Promise(resolve => { window.__release = () => resolve({ data: reference }); });
          return { data: reference, error: scenario.failed ? { message: 'unavailable' } : null };
        }
        if (name === 'receive_group_lookup') return { data: scenario.groups || [] };
        if (name === 'portal_receive_stock_match') return { data: scenario.stockMatches || [], error: null };
        if (name === 'portal_receive_options' || name === 'staff_receive_options') return { data: { next_sku: '10001', categories: ['Home'], conditions: ['New'], test_statuses: ['untested'] } };
        if (name === 'portal_bay_list') return { data: { locations: [{ code: '1-1', bay_no: 1, row_no: 1, bin_no: null, bay_name: 'Bay 1' }] }, error: null };
        if (name === 'portal_ebay_category_form') {
          return { data: {
            path: 'Home > Lamps',
            fields: [
              { name: 'Brand', required: true },
              { name: 'Type', required: true, selection_only: true, allowed: ['Table Lamp'] },
            ],
          }, error: null };
        }
        return { data: null };
      },
      from: table => {
        window.__calls.push({ table });
        const chain = new Proxy({}, { get: (_, key) => key === 'then' ? resolve => resolve({ data: [] }) : () => chain });
        return chain;
      },
    };
    window.fetch = async (url, options) => {
      const body = JSON.parse(options?.body || '{}');
      window.__calls.push({ url, body });
      if (String(url).includes('upc-lookup')) return new Response(JSON.stringify(scenario.storeLabel
        ? { store_label: true, true_miss: true, amazon: { found: false }, upcitemdb: { found: false }, merged: { not_found: true } }
        : scenario.miss
        ? { true_miss: true, amazon: { found: false }, upcitemdb: { found: false }, merged: { not_found: true } }
        : { amazon: { found: true }, merged: { title: 'Catalog Brand Model Lamp', brand: 'Catalog Brand', model: 'Catalog Model', category: 'Home' }, receive: scenario.staff ? { ebay_category_id: '12345' } : undefined }), { status: 200 });
      if (String(url).includes('ebay-specifics')) {
        const fields = [
          { name: 'Brand', required: true },
          { name: 'Type', required: true, selection_only: true, allowed: ['Table Lamp'] },
        ];
        const attributes = { Brand: body.identity?.brand || 'Catalog Brand', Type: 'Table Lamp' };
        if (body.action === 'suggest-for-title') {
          return new Response(JSON.stringify({
            ok: true,
            suggestions: [{ category_id: '12345', path: 'Home > Lamps', category_name: 'Lamps', best_match: true }],
            preselect: { category_id: '12345', path: 'Home > Lamps' },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          ok: true, path: 'Home > Lamps', fields, attributes, prefilled: ['Brand', 'Type'],
          conditions: [{ grade: 'New', conditionId: '1000', ebayName: 'New' }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, price: { count: 0 }, fields: [], aspects: [] }), { status: 200 });
    };
    const initialUpc = Object.prototype.hasOwnProperty.call(scenario, 'initialUpc') ? scenario.initialUpc : '096801681609';
    createRoot(document.getElementById('root')).render(<ReceivePanel client={client} storeId="10000000-0000-0000-0000-000000000001" accessToken="test-only" onSaved={() => {}} staffMode={!!scenario.staff} storePhoneMode={!!scenario.staff} appChrome={!!scenario.staff} initialUpc={initialUpc} />);
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', external: ['@techstark/opencv-js'], jsx: 'automatic', define: { 'import.meta.env': '{}' },
});
const browser = await browserType.launch({ headless: true, ...(process.env.MANIFEST_CHROMIUM_PATH ? { executablePath: process.env.MANIFEST_CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
const ref = { retail_cents: 4999, manifest_name: 'Oct 28 B-Stock load', manifest_on: '2026-10-28', warnings: [] };
async function open(scenario) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', error => console.error('Receive test page error:', error.message));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('https://floor-receive.test/');
  await page.addStyleTag({ content: await readFile(new URL('../apps/admin/src/style.css', import.meta.url), 'utf8') });
  await page.evaluate(() => document.documentElement.classList.add('app-mode'));
  const fixtureReferences = Object.fromEntries(manifestLines.map(line => [line.upc_normalized, fixtureReference(line.upc_normalized)]));
  await page.evaluate(value => { window.__scenario = value; }, { ...scenario, fixtureReferences });
  await page.addScriptTag({ content: outputFiles[0].text });
  const marker = scenario.initialUpc === null
    ? (scenario.staff ? 'text=Type UPC' : 'input[placeholder="Scan or type · Enter"]')
    : scenario.staff ? 'text=Is this it?' : 'input[placeholder="0.00"]';
  await page.locator(marker).waitFor();
  return page;
}
async function scan(upc, scenario) {
  const page = await open({ ...scenario, initialUpc: null });
  const input = scenario.staff ? page.getByLabel('Type UPC') : page.getByPlaceholder('Scan or type · Enter');
  await input.fill(upc);
  await input.press('Enter');
  // Catalog hits land on confirm ("Is this it?"); store stickers / clean misses open Unknown item.
  if (scenario.staff) await page.getByText(/Is this it\?|Unknown item/).waitFor();
  else await page.locator('input[placeholder="0.00"]').waitFor();
  await page.waitForFunction(code => window.__calls.some(call => call.name === 'portal_manifest_receive_reference' && call.args?.p_upc === code), upc);
  return page;
}
async function reachPrice(page) {
  const yes = await page.getByRole('button', { name: "Yes, that's it" }).boundingBox();
  const no = await page.getByRole('button', { name: 'No — scan again' }).boundingBox();
  assert.ok(yes && no && no.x >= yes.x + yes.width + 8, 'Yes and No have a gap');
  const header = await page.locator('.receive-step-top').boundingBox();
  assert.ok(header && header.y <= 20, 'the step header sits at the top');
  await page.getByRole('button', { name: "Yes, that's it" }).click();
  const take = page.locator('.receive-photo-take');
  const takeBox = await take.boundingBox();
  const libraryBox = await page.locator('.receive-photo-library').boundingBox();
  assert.ok(takeBox && takeBox.height >= 48, 'Take photo is a button');
  assert.ok(libraryBox && libraryBox.y >= takeBox.y + takeBox.height - 1, 'Choose from library is on its own row');
  assert.equal(await take.locator('input').getAttribute('capture'), 'environment');
  assert.equal(await take.evaluate(label => {
    const rect = label.getBoundingClientRect();
    return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.tagName;
  }), 'INPUT', 'the tap lands on the camera input');
  const nav = await page.locator('.receive-step-nav').boundingBox();
  assert.ok(nav && nav.y > 640, 'Back and Next sit at the bottom');
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'item.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(4096, 1) });
  await page.getByRole('button', { name: 'Next' }).click();
  // New/Open box with a manifest retail skips the price screen — use Used so price stays reachable.
  const condition = page.getByRole('radio', { name: 'Used · Good' });
  await condition.waitFor({ state: 'visible' });
  await condition.check();
  await pinned(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('input[placeholder="0.00"]').waitFor();
  await pinned(page);
}
async function pinned(page) {
  const header = await page.locator('.receive-step-top').boundingBox();
  const nav = await page.locator('.receive-step-nav').boundingBox();
  assert.ok(header && header.y <= 20, 'the step header sits at the top');
  assert.ok(nav && nav.y > 640 && nav.y < 800, 'the step buttons sit at the bottom');
}
async function fields(page) {
  return page.locator('input:not([type="file"]), textarea, select').evaluateAll(elements => elements.map(e => ({ type: e.type, value: e.value, checked: e.checked })));
}
try {
  const baseline = await open({ reference: null });
  const baselineFields = await fields(baseline);
  assert.equal(await baseline.getByText('Floor Unit Retail:', { exact: !!0 } /* pragma: allowlist secret */).count(), 0);
  const matched = await open({ reference: ref });
  await matched.locator('.manifest-receive-reference').filter({ hasText: 'Floor Unit Retail: $49.99' }).first().waitFor();
  await matched.getByText('Ask auto-set at 10% off: $44.99', { exact: true }).first().waitFor();
  assert.equal(await matched.locator('input[placeholder="0.00"]').inputValue(), '44.99', 'matched UPC auto-sets ask at 10% off Unit Retail');
  // Brand/title/cost/qty stay catalog-driven; only ask is filled from manifest MSRP.
  const matchedFields = await fields(matched);
  assert.deepEqual(
    matchedFields.map((f, i) => (f.value === '44.99' ? { ...f, value: '' } : f)),
    baselineFields,
    'manifest reference only auto-sets ask (10% off); other fields stay catalog-driven',
  );
  await matched.locator('input[placeholder="0.00"]').fill('17.50');
  assert.equal(await matched.locator('input[placeholder="0.00"]').inputValue(), '17.50');
  assert.match(await matched.locator('.manifest-receive-reference').first().innerText(), /from Oct 28 B-Stock load/);
  const miss = await open({ reference: { ...ref, warnings: [{ manifest_name: ref.manifest_name, total_qty: 2, defective_qty: 2, conditions: ['SALVAGE'] }] }, miss: true });
  await miss.getByText(/Photo scan is only for items with no barcode/).waitFor();
  await miss.getByPlaceholder('Brand, title, UPC, item #').waitFor();
  assert.equal(await miss.getByRole('dialog').count(), 0, 'catalog miss does not open picture scan');
  assert.match(await miss.locator('.manifest-receive-reference').first().innerText(), /Manifest warns an item with this UPC is defective \(SALVAGE\)/);
  const missBaseline = await open({ reference: null, miss: true });
  await missBaseline.getByText(/Photo scan is only for items with no barcode/).waitFor();
  assert.equal(await missBaseline.getByRole('dialog').count(), 0, 'catalog miss without manifest does not open picture scan');
  assert.equal(await miss.locator('input[placeholder="0.00"]').inputValue(), '44.99', 'catalog miss still gets 10% off when the UPC is on a manifest');
  assert.equal(await missBaseline.locator('input[placeholder="0.00"]').inputValue(), '', 'catalog miss without a manifest leave ask blank');
  const mixed = await open({ reference: { ...ref, warnings: [{ manifest_name: ref.manifest_name, total_qty: 14, defective_qty: 2, conditions: ['SALVAGE'] }] } });
  await mixed.getByText('2 of 14 units of this UPC on the manifest are marked SALVAGE. Check this one.', { exact: true }).first().waitFor();
  assert.equal(await mixed.locator('input[placeholder="0.00"]').inputValue(), '44.99', 'SALVAGE warning still auto-sets ask at 10% off');
  const slow = await open({ reference: ref, delayed: true });
  assert.equal(await slow.locator('input[placeholder="0.00"]').inputValue(), '', 'receive form does not wait for manifest lookup');
  await slow.locator('input[placeholder="0.00"]').fill('29.95');
  await slow.evaluate(() => window.__release());
  await slow.locator('.manifest-receive-reference').filter({ hasText: 'Floor Unit Retail: $49.99' }).first().waitFor();
  assert.equal(await slow.locator('input[placeholder="0.00"]').inputValue(), '29.95', 'late manifest response does not overwrite typed price');
  const failed = await open({ reference: null, failed: true });
  await failed.getByText('Manifest reference unavailable. Keep receiving or retry the scan.', { exact: true }).first().waitFor();
  assert.deepEqual(await fields(failed), baselineFields);
  const staff = await open({ staff: true, reference: { ...ref, warnings: [{ manifest_name: ref.manifest_name, total_qty: 14, defective_qty: 2, conditions: ['SALVAGE'] }] } });
  await staff.locator('.manifest-receive-reference').filter({ hasText: 'Floor Unit Retail: $49.99' }).first().waitFor();
  assert.match(await staff.locator('.manifest-receive-reference').first().innerText(), /2 of 14/);
  assert.equal(await staff.locator('input[placeholder="Leave blank if unknown"]').count(), 0, 'clerk cost control stays hidden');
  assert.equal(await staff.evaluate(() => window.__calls.filter(call => call.table === 'store_manifests').length), 0, 'clerk needs only the narrow reference RPC');
  await reachPrice(staff);
  assert.equal(await staff.locator('input[placeholder="0.00"]').inputValue(), '34.99', 'clerk Used path sets ask at 30% off under-$100 MSRP');
  await staff.getByLabel('Quantity').fill('11');
  assert.equal(await staff.getByLabel('Quantity').inputValue(), '11', 'clerk can set Qty 11 from the price step');
  const repeat = await open({ staff: true, reference: ref, stockMatches: [{ sku: '11500', title: 'Example Portable Radio', quantity: 8, condition: 'New', is_stocked: true, can_convert: false }] });
  await reachPrice(repeat);
  await repeat.locator('input[placeholder="0.00"]').fill('24.99');
  await repeat.getByText(/already have \d+ in stock/).waitFor();
  await repeat.getByRole('button', { name: 'Next' }).click();
  await repeat.getByLabel('Length').fill('1');
  await repeat.getByLabel('Width').fill('1');
  await repeat.getByLabel('Height').fill('1');
  await repeat.getByLabel('Weight, lb').fill('1');
  await pinned(repeat);
  await repeat.getByRole('button', { name: 'Next' }).click();
  await pinned(repeat);
  await repeat.getByText('Pick a bay for these items').waitFor();
  await repeat.getByRole('button', { name: 'Bay 1' }).click();
  await repeat.getByRole('button', { name: 'Add to stock' }).click();
  await repeat.waitForFunction(() => window.__calls.some(call => call.name === 'portal_stock_receive_add' && call.args?.p_sku === '11500' && call.args?.p_quantity === 1 && call.args?.p_location === '1-1'));
  assert.equal(await repeat.locator('input[placeholder="Leave blank if unknown"]').count(), 0, 'stock reuse cannot expose clerk cost');
  console.log('PASS: manifest retail, no-match, catalog miss → manifest search (no photo prompt), all fields isolated, SALVAGE/mixed warnings, manual price, slow/failing sidecar.');
  for (const isStaff of [false, true]) {
    for (const testCase of [
      { upc: '199268613418', price: '$49.99', ask: '44.99' },
      { upc: '096801681609', price: '$98.99', ask: '89.09' },
      { upc: '810180401883', price: '$49.99', ask: '44.99', warning: 'SALVAGE' },
      { upc: '493240033691', price: '$39.99', ask: '35.99', storeLabel: true },
    ]) {
      const page = await scan(testCase.upc, { staff: isStaff, useFixtureReference: true, storeLabel: testCase.storeLabel });
      await page.locator('.manifest-receive-reference').filter({ hasText: `Floor Unit Retail: ${testCase.price}` }).first().waitFor();
      if (testCase.storeLabel) await page.getByText(/store sticker/i).first().waitFor();
      if (isStaff) {
        assert.equal(await page.locator('input[placeholder="0.00"]').count(), 0, `${testCase.upc} staff confirm/unknown step has no ask field yet`);
        if (testCase.storeLabel) await page.getByRole('button', { name: 'Take label photo' }).waitFor();
      } else {
        assert.equal(await page.locator('input[placeholder="0.00"]').inputValue(), testCase.ask, `${testCase.upc} auto-sets ask at 10% off`);
      }
      if (testCase.warning) assert.match(await page.locator('.manifest-receive-reference').first().innerText(), new RegExp(testCase.warning));
      if (isStaff) assert.equal(await page.locator('input[placeholder="Leave blank if unknown"]').count(), 0, 'clerk cost control stays hidden');
      await page.close();
    }
    const noMatch = await scan(isStaff ? '012345678905' : '999999999999', { staff: isStaff, useFixtureReference: true });
    assert.equal(await noMatch.locator('.manifest-receive-reference').count(), 0, 'unlisted UPC has no manifest retail row');
    await noMatch.close();
  }
  console.log('PASS: clerk/admin scan each manifest UPC (including leading-zero and 49-prefix codes), SALVAGE warning, and no-match; all prior receive-sidecar checks pass.');
} finally { await browser.close(); }
