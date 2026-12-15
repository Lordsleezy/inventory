/**
 * Extra eBay ask cover for heavy / furniture-style pieces.
 * Paul: bake an extra $30 into the list price for this class of stock.
 */

export const HEAVY_FURNITURE_BUFFER_CENTS = 3000;

const HEAVY_RE =
  /\b(furniture|sofa|sectional|couch|loveseat|recliner|ottoman|armchair|dining\s+chair|office\s+chair|desk|table|dresser|cabinet|wardrobe|bookshelf|bookcase|shelving|shelf|nightstand|headboard|bed\s+frame|mattress|buffet|sideboard|credenza|hutch|armoire|entertainment\s+center|tv\s+stand|console\s+table|coffee\s+table|end\s+table|mirror\s+cabinet|cart|rack)\b/i;

/**
 * @param {{ title?: string|null, category?: string|null, brand?: string|null, model?: string|null, package_weight_lb?: number|null, package_length_in?: number|null, package_width_in?: number|null, package_height_in?: number|null }} unit
 */
export function isHeavyFurniture(unit) {
  const blob = `${unit?.title || ""} ${unit?.category || ""} ${unit?.brand || ""} ${unit?.model || ""}`;
  if (HEAVY_RE.test(blob)) return !!1;
  const lb = Number(unit?.package_weight_lb) || 0;
  if (lb >= 30) return !!1;
  const l = Number(unit?.package_length_in) || 0;
  const w = Number(unit?.package_width_in) || 0;
  const h = Number(unit?.package_height_in) || 0;
  const dims = [l, w, h].filter((n) => n > 0).sort((a, b) => b - a);
  if (dims.length === 3) {
    const volume = dims[0] * dims[1] * dims[2];
    const girth = dims[0] + 2 * (dims[1] + dims[2]);
    if (lb >= 20 && (volume >= 4000 || girth >= 100)) return !!1;
  }
  return !!0;
}

/** Extra cents to add on top of floor/bump when listing heavy furniture. */
export function heavyFurnitureBufferCents(unit) {
  return isHeavyFurniture(unit) ? HEAVY_FURNITURE_BUFFER_CENTS : 0;
}
