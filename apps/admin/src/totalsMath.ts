// Inventory totals (inventory_totals()). Total / not-ready / DNS / defective are
// physical pieces (qty_on_hand). not_listed is ready pieces. not_listed_groups is the
// item/group count shown on Ready to list. Pack SKUs are the same stock as their parent
// and are left out of those counts. total_skus is the in-stock stock SKU count. Listed is
// one per in-stock stock SKU whose family is live on eBay. listed_pieces is the qty behind
// those listings for balance math.
export type InventoryTotalsData = {
  total: number;
  total_skus?: number;
  listed: number;
  listed_pieces?: number;
  not_listed: number;
  not_listed_skus?: number;
  not_listed_pieces?: number;
  not_listed_groups?: number;
  not_listed_packs?: number;
  defective: number;
  dns?: number;
  not_ready?: number;
  never_list?: number;
};
export type InventoryBucket = 'total' | 'listed' | 'not_listed' | 'not_ready' | 'dns' | 'defective';
export const INVENTORY_BUCKET_LABELS: Record<InventoryBucket, string> = {
  total: 'Total inventory', listed: 'Listed', not_listed: 'Not listed', not_ready: 'Not ready to list',
  dns: 'DNS — Do not ship', defective: 'Defective / not sellable',
};
export function inventoryBucketStatus(bucket: InventoryBucket): string {
  return bucket === 'dns' || bucket === 'defective' ? bucket : `inventory_${bucket}`;
}

/** Ready to list is the item/group count. Pieces stay on not_listed for the stock balance. */
export function readyToListCount(t: InventoryTotalsData): number {
  return t.not_listed_groups ?? t.not_listed_skus ?? t.not_listed;
}

/** Physical pieces behind every bucket must equal Total inventory. */
export function totalsBalance(t: InventoryTotalsData): boolean {
  const listedPieces = t.listed_pieces ?? t.listed;
  return listedPieces + t.not_listed + t.defective + (t.dns || 0) + (t.not_ready || 0) + (t.never_list || 0) === t.total;
}
