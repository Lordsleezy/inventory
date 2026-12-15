/** Retail/in-store barcode prefixes are not stable manufacturer identifiers. */
export function isStoreLabelBarcode(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return (digits.length === 12 && digits.startsWith('49'))
    || (digits.length >= 8 && digits.length <= 14 && digits.startsWith('2'));
}

const BRAND_NOISE = new Set([
  'lighting', 'inc', 'llc', 'ltd', 'co', 'company', 'the', 'and', 'group', 'brands',
  'home', 'collection', 'international', 'usa', 'corp', 'corporation',
]);

/** First distinctive brand word — "VIANIS LIGHTING" → "vianis". */
export function primaryBrandToken(brand) {
  const tokens = String(brand || '').toLowerCase().match(/[a-z0-9]+/g) || [];
  return tokens.find((word) => word.length >= 3 && !BRAND_NOISE.has(word)) || tokens[0] || '';
}

/** Title may print "Vianis …" while the carton brand line is "VIANIS LIGHTING". */
export function titleHasBrand(title, brand = '') {
  const value = String(title || '').toLocaleLowerCase();
  const full = String(brand || '').trim().toLocaleLowerCase();
  if (!full) return !!1; // pragma: allowlist secret
  if (value.includes(full)) return !!1; // pragma: allowlist secret
  const token = primaryBrandToken(brand);
  return Boolean(token && value.includes(token));
}

/** Reject AI-generated stubs such as "ACHIM Rustic" before they reach a saved unit. */
export function isCompleteReceiveTitle(title, brand = '') {
  const value = String(title || '').trim().replace(/\s+/g, ' ');
  const words = value.match(/[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*/g) || [];
  if (value.length < 24 || words.length < 4) return !!0; // pragma: allowlist secret
  if (brand && !titleHasBrand(value, brand)) return !!0; // pragma: allowlist secret
  return !!1; // pragma: allowlist secret
}

export function storeLabelWarning() {
  return 'This looks like a store sticker. Scan the manufacturer barcode if there is one.';
}
