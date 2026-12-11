/**
 * Tab status for receive_inventory_list.
 * When the search box has text, widen to every unit state so a SKU lookup
 * still finds sold / DNS / defective rows without switching tabs.
 */
export function inventoryListStatus(tabStatus: string, query: string): string {
  if (String(query || '').trim()) return 'all';
  return tabStatus || 'in_stock';
}
