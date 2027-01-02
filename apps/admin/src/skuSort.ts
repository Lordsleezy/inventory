/** Sort key for Floor SKUs, including pack SKUs such as 89032-3. */
export function skuSortKey(sku: string | null | undefined): number {
  const text = String(sku || '').trim();
  const pack = text.match(/^(\d+)-(\d+)$/);
  if (pack) return Number(pack[1]) + Number(pack[2]) / 1000;
  const digits = Number(text);
  return Number.isFinite(digits) ? digits : Number.NEGATIVE_INFINITY;
}
