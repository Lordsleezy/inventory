import assert from 'node:assert/strict';
import { durableOrderPhotoFiles, orderPhotoFiles, orderPhotoSku } from './packOrderPhotoFiles.ts';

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

assert.equal(orderPhotoSku('11466'), '11466');
assert.equal(orderPhotoSku('99898'), '99898');
assert.throws(() => orderPhotoSku('UNMATCHED'), /no SKU/);
assert.throws(() => orderPhotoSku(''), /no SKU/);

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
})();

console.log('packOrderPhotos.test.ts: ok');
