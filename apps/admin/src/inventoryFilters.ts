export const INVENTORY_RECEIVED_FILTERS = [
  ['any', 'Any time'],
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['90d', 'Last 90 days'],
  ['older90', 'Older than 90 days'],
] as const;

export const INVENTORY_PRICE_FILTERS = [
  ['any', 'Any price'],
  ['under25', 'Under $25'],
  ['25to50', '$25 to $50'],
  ['50to100', '$50 to $100'],
  ['over100', '$100 and up'],
] as const;

export const INVENTORY_SORTS = [
  ['sku', 'Newest SKU'],
  ['received', 'Recently received'],
  ['received_asc', 'Oldest received'],
  ['price', 'Price low to high'],
  ['price_desc', 'Price high to low'],
] as const;

export type InventoryReceivedFilter = (typeof INVENTORY_RECEIVED_FILTERS)[number][0];
export type InventoryPriceFilter = (typeof INVENTORY_PRICE_FILTERS)[number][0];
export type InventorySort = (typeof INVENTORY_SORTS)[number][0];

export type InventoryListFilters = {
  received: InventoryReceivedFilter;
  price: InventoryPriceFilter;
  sort: InventorySort;
};

export const DEFAULT_INVENTORY_FILTERS: InventoryListFilters = {
  received: 'any',
  price: 'any',
  sort: 'sku',
};

export function inventoryFiltersActive(filters: InventoryListFilters): boolean {
  return filters.received !== 'any' || filters.price !== 'any' || filters.sort !== 'sku';
}

export function inventoryFilterRpcArgs(filters: InventoryListFilters): {
  p_sort: InventorySort;
  p_received: InventoryReceivedFilter;
  p_price: InventoryPriceFilter;
} {
  return {
    p_sort: filters.sort,
    p_received: filters.received,
    p_price: filters.price,
  };
}

/** New list arguments are sent only when a filter needs them, so the current list call stays valid. */
export function inventoryListRpcExtras(filters: InventoryListFilters): {
  p_sort?: InventorySort;
  p_received?: InventoryReceivedFilter;
  p_price?: InventoryPriceFilter;
} {
  if (!inventoryFiltersActive(filters)) return {};
  return inventoryFilterRpcArgs(filters);
}
