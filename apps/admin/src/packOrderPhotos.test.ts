import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  durableOrderPhotoFiles,
  durableOrderVideoFiles,
  orderPhotoFiles,
  orderPhotoSku,
  orderVideoFiles,
} from './packOrderPhotoFiles.ts';
import { PACK_WORKING_VIDEO_MAX_SECONDS } from './packWorkingVideo.ts';

{
  const keep = orderPhotoFiles([
    new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' }),
    new File([new Uint8Array([1])], 'b.bin', { type: 'application/octet-stream' }),
    new File([new Uint8Array([1])], 'c.heic', { type: 'image/heic' }),
    new File([new Uint8Array([1])], 'd.txt', { type: 'text/plain' }),
    new File([new Uint8Array([1])], 'e.jpg', { type: '' }),
  ]);
  assert.deepEqual(
    keep.map((file) => file.name),
    ['a.jpg', 'b.bin', 'c.heic', 'e.jpg'],
  );
}

{
  const keep = orderVideoFiles([
    new File([new Uint8Array([1])], 'a.mp4', { type: 'video/mp4' }),
    new File([new Uint8Array([1])], 'b.webm', { type: 'video/webm' }),
    new File([new Uint8Array([1])], 'c.bin', { type: 'application/octet-stream' }),
    new File([new Uint8Array([1])], 'd.mov', { type: '' }),
    new File([new Uint8Array([1])], 'e.jpg', { type: 'image/jpeg' }),
  ]);
  assert.deepEqual(
    keep.map((file) => file.name),
    ['a.mp4', 'b.webm', 'd.mov'],
  );
}

assert.equal(orderPhotoSku('11466'), '11466');
assert.equal(orderPhotoSku('99898'), '99898');
assert.equal(orderPhotoSku('89032-3'), '89032-3');
assert.throws(() => orderPhotoSku('UNMATCHED'), /no SKU/);
assert.throws(() => orderPhotoSku(''), /no SKU/);
assert.equal(PACK_WORKING_VIDEO_MAX_SECONDS, 30);
{
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'packWorkingVideo.ts'), 'utf8');
  assert.match(src, /audio: false/);
  assert.match(src, /Could not start|audio/);
}

await (async () => {
  const bytes = new Uint8Array(64).fill(7);
  const copied = await durableOrderPhotoFiles([
    new File([bytes], 'cam.jpg', { type: 'image/jpeg' }),
    new File([new Uint8Array([1])], 'tiny.jpg', { type: 'image/jpeg' }),
  ]);
  assert.equal(copied.length, 1);
  assert.equal(copied[0].type, 'image/jpeg');
  assert.equal(copied[0].size, 64);
  assert.deepEqual(new Uint8Array(await copied[0].arrayBuffer()), bytes);

  const videoBytes = new Uint8Array(2048).fill(3);
  const videos = await durableOrderVideoFiles([
    new File([videoBytes], 'working.mp4', { type: 'video/mp4' }),
    new File([new Uint8Array([1])], 'tiny.mp4', { type: 'video/mp4' }),
  ]);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].type, 'video/mp4');
  assert.equal(videos[0].size, 2048);
})();

{
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'packOrderPhotos.tsx'), 'utf8');
  assert.match(src, /setViewIndex\(index\)/);
  assert.match(src, /createPortal/);
  assert.match(src, /app-order-photo-lightbox/);
  assert.match(src, /aria-label=\{kind === 'video' \? 'Open video' : 'Enlarge photo'\}/);
  assert.match(src, />\s*Next\s*</);
  assert.match(src, />\s*Previous\s*</);
  assert.match(src, /captureOnly/);
  assert.match(src, /!captureOnly/);
  assert.match(src, /Record working video/);
  assert.match(src, /photoOnly \? 'Take photo'/);
  assert.match(src, /!photoOnly/);
}

console.log('packOrderPhotos.test.ts: ok');
