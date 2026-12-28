import type { InventoryTab } from './navigation.ts';
import { inventoryBucketStatus, type InventoryBucket } from './totalsMath.ts';

export type InventoryListId = 'in-stock' | 'sold' | 'defective';
export type InventoryReadiness =
  | 'any'
  | 'listed'
  | 'not_ready'
  | 'needs_check'
  | 'in_store'
  | 'dns'
  | 'never_list'
  | 'missing_cost';

export const INVENTORY_READINESS: [InventoryReadiness, string][] = [
  ['listed', 'Listed'],
  ['not_ready', 'Not ready'],
  ['needs_check', 'Needs check'],
  ['in_store', 'In store'],
  ['dns', 'DNS'],
  ['never_list', 'Never list'],
];

const TOOL_TABS: InventoryTab[] = [
  'left-store',
  'merge-duplicates',
  'fix-titles',
  'receive',
  'lookup-test',
  'products',
  'measure-mat',
  'missing-category',
];

export function isInventoryToolTab(tab: InventoryTab): boolean {
  return TOOL_TABS.includes(tab);
}

export function inventoryListFromTab(tab: InventoryTab): InventoryListId {
  if (tab === 'sold') return 'sold';
  if (tab === 'defective') return 'defective';
  return 'in-stock';
}

export function inventoryReadinessFromTab(tab: InventoryTab): InventoryReadiness {
  if (tab === 'listed') return 'listed';
  if (tab === 'not-ready' || tab === 'not-listed') return 'not_ready';
  if (tab === 'needs-check') return 'needs_check';
  if (tab === 'no-location') return 'in_store';
  if (tab === 'dns') return 'dns';
  if (tab === 'never-list') return 'never_list';
  if (tab === 'unfinished') return 'missing_cost';
  return 'any';
}

export function inventoryTabFromBoard(list: InventoryListId, readiness: InventoryReadiness): InventoryTab {
  if (list === 'sold') return 'sold';
  if (list === 'defective') return 'defective';
  if (readiness === 'listed') return 'listed';
  if (readiness === 'not_ready') return 'not-ready';
  if (readiness === 'needs_check') return 'needs-check';
  if (readiness === 'in_store') return 'no-location';
  if (readiness === 'dns') return 'dns';
  if (readiness === 'never_list') return 'never-list';
  if (readiness === 'missing_cost') return 'unfinished';
  return 'in-stock';
}

export function inventoryBoardQuery(list: InventoryListId, readiness: InventoryReadiness): {
  status: string;
  unfinished: boolean;
  locationUnassigned: boolean;
} {
  if (list === 'sold') return { status: 'sold', unfinished: false, locationUnassigned: false };
  if (list === 'defective') return { status: 'defective', unfinished: false, locationUnassigned: false };
  if (readiness === 'listed') return { status: inventoryBucketStatus('listed'), unfinished: false, locationUnassigned: false };
  if (readiness === 'not_ready') return { status: inventoryBucketStatus('not_ready'), unfinished: false, locationUnassigned: false };
  if (readiness === 'needs_check') return { status: 'needs_check', unfinished: false, locationUnassigned: false };
  if (readiness === 'in_store') return { status: 'in_stock', unfinished: false, locationUnassigned: true };
  if (readiness === 'dns') return { status: 'dns', unfinished: false, locationUnassigned: false };
  if (readiness === 'never_list') return { status: 'inventory_never_list', unfinished: false, locationUnassigned: false };
  if (readiness === 'missing_cost') return { status: 'all', unfinished: true, locationUnassigned: false };
  return { status: 'in_stock', unfinished: false, locationUnassigned: false };
}

export function inventoryReadinessLabel(readiness: InventoryReadiness): string {
  if (readiness === 'any') return 'In stock';
  if (readiness === 'missing_cost') return 'Missing cost';
  return INVENTORY_READINESS.find(([id]) => id === readiness)?.[1] || 'In stock';
}

export function inventoryListingState(unit: {
  missing?: string[] | null;
  photo_count?: number | null;
  ask_cents?: number | null;
  package_weight_lb?: number | null;
  not_for_sale?: boolean | null;
  defective?: boolean | null;
  state?: string | null;
}): 'Listed' | 'Not ready' | 'Ready' {
  if (unit.not_for_sale || unit.defective || unit.state === 'sold') return 'Ready';
  if (unit.missing?.length) return 'Not ready';
  if (!unit.photo_count || unit.ask_cents == null) return 'Not ready';
  if (unit.package_weight_lb == null || Number(unit.package_weight_lb) <= 0) return 'Not ready';
  return 'Ready';
}

export type { InventoryBucket };
