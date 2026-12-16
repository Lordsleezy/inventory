import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Receive AI identify walkaround is a fixed 20 second auto scan', async () => {
  const capture = await readFile(new URL('./receiveIdentifyCapture.ts', import.meta.url), 'utf8');
  assert.match(capture, /IDENTIFY_SCAN_SECONDS = 20/);
  assert.match(capture, /MAX_STILLS = 6/);
  assert.match(capture, /startIdentifyWalkaround/);
  assert.match(capture, /Manual stop is disabled/);
  assert.match(capture, /Need clearer views of more than one side/);
  const scanner = await readFile(new URL('./ReceiveBarcodeScanner.tsx', import.meta.url), 'utf8');
  assert.match(scanner, /startWalkaround/);
  assert.doesNotMatch(scanner, /toggleWalkaround/);
  assert.match(scanner, /Start 20 second box scan/);
  assert.match(scanner, /Walk every side of the box/);
  assert.match(scanner, /disabled=\{identifying \|\| recording\}/);
  const identify = await readFile(new URL('../../../netlify/functions/receive-photo-identify.mjs', import.meta.url), 'utf8');
  assert.match(identify, /images_base64/);
  assert.match(identify, /identifyFrames\(frames,/);
  assert.match(identify, /seekMatchingStockPhotos|resolveIdentifyStockPhotos/);
});
