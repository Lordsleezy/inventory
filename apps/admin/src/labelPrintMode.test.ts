import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { labelPrintKind } from './labelPrintKind.ts';

test('the store phone opens the Android print dialog instead of a hidden PDF frame', () => {
  const moto = 'Mozilla/5.0 (Linux; Android 14; moto g play - 2024) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
  assert.equal(labelPrintKind(moto), 'android');
  assert.equal(labelPrintKind('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'ios');
  assert.equal(labelPrintKind('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0'), 'frame');
});

test('phone print uses the cut-down label page instead of a Chrome intent', () => {
  const src = readFileSync(new URL('./labelPrint.ts', import.meta.url), 'utf8');
  const orders = readFileSync(new URL('./appMode/AppOrders.tsx', import.meta.url), 'utf8');
  const dialog = readFileSync(new URL('./LabelDialog.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../public/label-print.html', import.meta.url), 'utf8');
  assert.match(src, /preparePhoneLabelPrint/);
  assert.match(src, /printPreparedPhoneLabel/);
  assert.match(src, /showPhoneLabel/);
  assert.match(src, /publishPhonePrintPage/);
  assert.match(src, /current_store_id/);
  assert.match(src, /portal_store_id/);
  assert.match(src, /label-print\.html/);
  assert.match(src, /@page \{ size: \$\{wide\} \$\{tall\}/);
  assert.match(src, /natural\.width/);
  assert.match(orders, /showPhoneLabel/);
  assert.match(orders, /warmLabel/);
  assert.match(dialog, /showPhoneLabel/);
  assert.match(dialog, /preparePhoneLabelPrint/);
  assert.doesNotMatch(orders, /Tap Print again to open the print sheet/);
  const detail = readFileSync(new URL('./appMode/AppOrderDetail.tsx', import.meta.url), 'utf8');
  assert.match(detail, /Print label/);
  const labelBlock = detail.slice(detail.indexOf('app-order-step-label-block'), detail.indexOf('<PackOrderPhotos'));
  assert.match(labelBlock, /Print label/);
  assert.ok(labelBlock.indexOf('Print label') > labelBlock.indexOf('trackNo &&'));
  assert.match(src, /PRINT_PAPER: LabelPaper = 'letter'/);
  assert.match(orders, /PRINT_PAPER/);
  assert.match(dialog, /PRINT_PAPER/);
  assert.doesNotMatch(orders, /shareWarmedLabel/);
  assert.doesNotMatch(src, /Building the label|intent:\/\/|about:blank|startAndroidPrint|openChromeLabelPrint|shareLabelFile\(file\)/);
  assert.doesNotMatch(orders, /startAndroidPrint/);
  assert.match(page, /params\.getAll\('src'\)/);
  assert.match(page, /location\.origin/);
  assert.match(page, /window\.print\(\)/);
});
