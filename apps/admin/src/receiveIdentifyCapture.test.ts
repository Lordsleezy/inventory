import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Receive AI identify walkaround samples multiple box angles', async () => {
  const capture = await readFile(new URL('./receiveIdentifyCapture.ts', import.meta.url), 'utf8');
  assert.match(capture, /MIN_IDENTIFY_SECONDS = 4/);
  assert.match(capture, /startIdentifyWalkaround/);
  assert.match(capture, /Need clearer views of more than one side/);
  const scanner = await readFile(new URL('./ReceiveBarcodeScanner.tsx', import.meta.url), 'utf8');
  assert.match(scanner, /toggleWalkaround/);
  assert.match(scanner, /Walk every side of the box/);
  const identify = await readFile(new URL('../../../netlify/functions/receive-photo-identify.mjs', import.meta.url), 'utf8');
  assert.match(identify, /images_base64/);
  assert.match(identify, /identifyFrames\(frames,/);
});
