import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromeLabelPrintHref, labelPrintKind, phonePrintJobKey } from './labelPrintKind.ts';

test('the store phone opens the Android print dialog instead of a hidden PDF frame', () => {
  const moto = 'Mozilla/5.0 (Linux; Android 14; moto g play - 2024) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
  assert.equal(labelPrintKind(moto), 'android');
  assert.equal(labelPrintKind('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'ios');
  assert.equal(labelPrintKind('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0'), 'frame');
});

test('phone print uses the cut-down label page instead of the share sheet', () => {
  const src = readFileSync(new URL('./labelPrint.ts', import.meta.url), 'utf8');
  const orders = readFileSync(new URL('./appMode/AppOrders.tsx', import.meta.url), 'utf8');
  const dialog = readFileSync(new URL('./LabelDialog.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../public/label-print.html', import.meta.url), 'utf8');
  assert.match(src, /preparePhoneLabelPrint/);
  assert.match(src, /printPreparedPhoneLabel/);
  assert.match(src, /showPhoneLabel/);
  assert.match(src, /openChromeLabelPrint/);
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
  assert.doesNotMatch(src, /Building the label|about:blank|startAndroidPrint/);
  assert.doesNotMatch(orders, /startAndroidPrint/);
  assert.equal(phonePrintJobKey('phone-1'), 'floor-print-phone-1');
  assert.equal(
    chromeLabelPrintHref('phone-1', 'admin.openboxindustries.com', 'https://admin.openboxindustries.com'),
    'intent://admin.openboxindustries.com/label-print.html?job=phone-1#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=https%3A%2F%2Fadmin.openboxindustries.com%2Flabel-print.html%3Fjob%3Dphone-1;end',
  );
  assert.match(page, /floor-print-/);
  assert.match(page, /window\.print\(\)/);
  assert.match(page, /Tap Print and choose the printer/);
});
