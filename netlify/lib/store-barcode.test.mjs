import test from 'node:test';
import assert from 'node:assert/strict';
import { isCompleteReceiveTitle, isStoreLabelBarcode } from '../../shared/store-barcode.mjs';

test('recognizes known retailer-label barcode patterns', () => {
  assert.equal(isStoreLabelBarcode('490680352443'), true);
  assert.equal(isStoreLabelBarcode('200123456789'), true);
  assert.equal(isStoreLabelBarcode('054006628959'), false);
});

test('accepts descriptive branded and unbranded photo-identification titles, not stubs', () => {
  assert.equal(isCompleteReceiveTitle('ACHIM Buffalo Check Window Curtain Panel, 42 x 84 in, Sage/Cream', 'ACHIM'), true);
  assert.equal(isCompleteReceiveTitle('ACHIM Rustic', 'ACHIM'), false);
  assert.equal(isCompleteReceiveTitle('Threshold Linen Curtain Panel 54 x 84 in Cream', 'ACHIM'), false);
  assert.equal(isCompleteReceiveTitle('Jewelry Organizer Box with Necklace Stand, White and Gold'), true);
  assert.equal(isCompleteReceiveTitle('Jewelry Organizer'), false);
});

test('multi-word carton brands match titles that print only the primary brand word', () => {
  assert.equal(isCompleteReceiveTitle('Vianis Outdoor Wall Sconce Model V81281', 'VIANIS LIGHTING'), !!1); // pragma: allowlist secret
  assert.equal(isCompleteReceiveTitle('Vianis Dusk To Dawn Outdoor Wall Sconce V81281', 'VIANIS LIGHTING'), !!1); // pragma: allowlist secret
  assert.equal(isCompleteReceiveTitle('ACHIM Rustic', 'VIANIS LIGHTING'), !!0); // pragma: allowlist secret
});
