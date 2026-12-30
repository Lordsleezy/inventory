import type { MainPage } from './navigation';

export type DeskLink = {
  page: MainPage;
  label: string;
  hint: string;
  inventoryTab?: 'in-stock' | 'receive' | 'lookup-test' | 'merge-duplicates' | 'fix-titles';
  reportTab?: 'profit' | 'shipping' | 'expenses' | 'payouts' | 'returns' | 'replacements' | 'sales-tax' | 'ship-audit';
};

export type DeskGroup = { label: string; links: DeskLink[] };

/** Desktop sidebar and Home grid. Nothing removed; Other is gone because its items live here. */
export const DESK_GROUPS: DeskGroup[] = [
  {
    label: 'Sell',
    links: [
      { page: 'register', label: 'Register', hint: 'Point of sale' },
      { page: 'sales', label: 'Live Sales', hint: 'Today’s tickets' },
      { page: 'orders', label: 'Orders', hint: 'Ship & track' },
      { page: 'shipping-labels', label: 'Shipping labels', hint: 'Cheapest Pirate Ship label' },
      { page: 'returns', label: 'Returns', hint: 'Open & closed' },
      { page: 'claims', label: 'Claims', hint: 'USPS lost & damaged' },
      { page: 'receipts', label: 'Receipts', hint: 'Sold & reprints' },
    ],
  },
  {
    label: 'Stock',
    links: [
      { page: 'inventory', label: 'Inventory', hint: 'Units on hand' },
      { page: 'inventory', label: 'Receive', hint: 'Add a unit', inventoryTab: 'receive' },
      { page: 'manifests', label: 'Manifests', hint: 'Inbound lots' },
      { page: 'locations', label: 'Locations', hint: 'Bays & bins' },
      { page: 'audit', label: 'Audit', hint: 'Count the floor' },
      { page: 'tickets', label: 'Tickets', hint: "Can't scan & tech" },
    ],
  },
  {
    label: 'Money',
    links: [
      { page: 'reports', label: 'Numbers', hint: 'Profit, fees, tax' },
      { page: 'books', label: 'Reports', hint: 'Month close' },
      { page: 'withdrawals', label: 'Safe', hint: 'Cash accounts' },
    ],
  },
  {
    label: 'Channels',
    links: [
      { page: 'ebay', label: 'eBay', hint: 'Listed & sold' },
      { page: 'depop', label: 'Depop', hint: 'Listed & manual' },
      { page: 'amazon', label: 'Amazon', hint: 'Listed & catalog' },
      { page: 'tiktok', label: 'TikTok', hint: 'Listed & sold' },
      { page: 'dropship', label: 'Dropship', hint: 'Suppliers' },
      { page: 'marketplaces', label: 'Connections', hint: 'Sync & login' },
    ],
  },
  {
    label: 'System',
    links: [
      { page: 'insights', label: 'Insights', hint: 'Category pace' },
      { page: 'cameras', label: 'Cameras', hint: 'Store feeds' },
      { page: 'logs', label: 'Logs', hint: 'Jobs & errors' },
      { page: 'settings', label: 'Settings', hint: 'People & split' },
    ],
  },
];

/** Steve / owner desk: grouped like admin, without channels or ops noise. */
export const OWNER_DESK_GROUPS: DeskGroup[] = [
  {
    label: 'Sell',
    links: [
      { page: 'register', label: 'Register', hint: 'Point of sale' },
      { page: 'orders', label: 'Orders', hint: 'Ship & track' },
      { page: 'shipping-labels', label: 'Shipping labels', hint: 'Cheapest Pirate Ship label' },
    ],
  },
  {
    label: 'Stock',
    links: [
      { page: 'inventory', label: 'Inventory', hint: 'Units on hand', inventoryTab: 'in-stock' },
      { page: 'inventory', label: 'Receive', hint: 'Add a unit', inventoryTab: 'receive' },
      { page: 'manifests', label: 'Manifests', hint: 'Inbound lots' },
      { page: 'locations', label: 'Locations', hint: 'Bays & bins' },
      { page: 'audit', label: 'Audit', hint: 'Count the floor' },
      { page: 'tickets', label: 'Tickets', hint: "Can't scan & tech" },
    ],
  },
  {
    label: 'Money',
    links: [
      { page: 'reports', label: 'Numbers', hint: 'Profit, fees, tax' },
      { page: 'books', label: 'Reports', hint: 'Month close' },
      { page: 'withdrawals', label: 'Safe', hint: 'Cash accounts' },
    ],
  },
  {
    label: 'System',
    links: [
      { page: 'cameras', label: 'Cameras', hint: 'Store feeds' },
      { page: 'settings', label: 'Settings', hint: 'Your account' },
    ],
  },
];

export const OWNER_JUMP_LINKS: DeskLink[] = [
  { page: 'reports', label: 'Numbers', hint: '' },
  { page: 'books', label: 'Reports', hint: '' },
  { page: 'withdrawals', label: 'Safe', hint: '' },
  { page: 'manifests', label: 'Manifests', hint: '' },
  { page: 'cameras', label: 'Cameras', hint: '' },
  { page: 'locations', label: 'Locations', hint: '' },
];

export const HOME_INVENTORY_LINKS: DeskLink[] = [
  { page: 'inventory', label: 'In stock', hint: '', inventoryTab: 'in-stock' },
  { page: 'inventory', label: 'Receive', hint: '', inventoryTab: 'receive' },
  { page: 'inventory', label: 'Merge duplicates', hint: '', inventoryTab: 'merge-duplicates' },
  { page: 'inventory', label: 'Fix titles', hint: '', inventoryTab: 'fix-titles' },
  { page: 'inventory', label: 'Lookup test', hint: '', inventoryTab: 'lookup-test' },
];

export const HOME_REPORT_LINKS: DeskLink[] = [
  { page: 'reports', label: 'Profit', hint: '', reportTab: 'profit' },
  { page: 'reports', label: 'Fees', hint: '', reportTab: 'shipping' },
  { page: 'reports', label: 'Expenses', hint: '', reportTab: 'expenses' },
  { page: 'reports', label: 'Payouts', hint: '', reportTab: 'payouts' },
  { page: 'reports', label: 'Sales tax', hint: '', reportTab: 'sales-tax' },
  { page: 'reports', label: 'Shipping check', hint: '', reportTab: 'ship-audit' },
];

export const ASSOCIATE_LINKS: DeskLink[] = [
  { page: 'register', label: 'Register', hint: 'Point of sale' },
  { page: 'inventory', label: 'Inventory', hint: 'Units on hand', inventoryTab: 'in-stock' },
  { page: 'inventory', label: 'Receive', hint: 'Add a unit', inventoryTab: 'receive' },
  { page: 'orders', label: 'Orders', hint: 'Ship & track' },
  { page: 'shipping-labels', label: 'Shipping labels', hint: 'Cheapest Pirate Ship label' },
  { page: 'tickets', label: 'Tickets', hint: "Can't scan & tech" },
  { page: 'settings', label: 'Settings', hint: 'Your account' },
];

/** @deprecated Use OWNER_DESK_GROUPS — kept for tests importing flat list labels. */
export const OWNER_EXTRA_LINKS: DeskLink[] = [
  { page: 'reports', label: 'Numbers', hint: 'Profit, fees, tax' },
  { page: 'withdrawals', label: 'Safe', hint: 'Cash accounts' },
  { page: 'manifests', label: 'Manifests', hint: 'Inbound lots' },
  { page: 'books', label: 'Reports', hint: 'Month close' },
  { page: 'cameras', label: 'Cameras', hint: 'Store feeds' },
];

export const OWNER_LINKS: DeskLink[] = [
  ...ASSOCIATE_LINKS.filter((l) => l.page !== 'settings'),
  { page: 'locations', label: 'Locations', hint: 'Bays & bins' },
  { page: 'audit', label: 'Audit', hint: 'Count the floor' },
  ...OWNER_EXTRA_LINKS,
  { page: 'settings', label: 'Settings', hint: 'Your account' },
];

export type DeskAccess = 'admin' | 'owner' | 'staff';

/** Visual order of the phone tab bar. Membership is filtered per desk. */
/** Catch-all tab (More or Settings) is always last. */
export const PHONE_TAB_ORDER = ['home', 'inventory', 'receive', 'register', 'orders', 'locations', 'commission', 'returns', 'more', 'settings'] as const;

const PHONE_TAB_MEMBERSHIP: Record<DeskAccess, readonly string[]> = {
  admin: ['inventory', 'receive', 'register', 'orders', 'locations', 'more'],
  owner: ['inventory', 'receive', 'register', 'orders', 'locations', 'more'],
  // Staff catch-all is More (Tickets, Settings live there — not bottom tabs).
  staff: ['inventory', 'receive', 'register', 'orders', 'more'],
};

/** Phone dock. Admin and owner keep Locations. Clerks do not. Shipping labels stay on desktop. */
const PHONE_DOCK_TABS: Record<DeskAccess, readonly string[]> = {
  admin: ['home', 'receive', 'register', 'orders', 'locations', 'more'],
  owner: ['home', 'receive', 'register', 'orders', 'locations', 'more'],
  staff: ['home', 'receive', 'register', 'orders', 'more'],
};

/** Clock login 2222 is an orders-only desk. */
export function viewerIsOrdersOnly(email?: string | null): boolean {
  const local = String(email || '').trim().toLowerCase().split('@')[0];
  return local === '2222';
}

export function phoneTabIds(access: DeskAccess, opts?: { safeCash?: boolean; commission?: boolean; paulUi?: boolean; ordersOnly?: boolean }): string[] {
  void opts?.paulUi;
  if (opts?.ordersOnly) return ['home', 'orders', 'tickets', 'settings'];
  const tabs: string[] = [...PHONE_DOCK_TABS[access]];
  // Jacob / Brooke phone: Payout owed + request / confirm. Not for admin/owner.
  if (access === 'staff' && opts?.commission) tabs.splice(tabs.length - 1, 0, 'commission');
  void opts?.safeCash; // Safe/Receipts stay under More for cash staff
  void PHONE_TAB_MEMBERSHIP;
  return tabs;
}

/**
 * Explicit admin membership is a portal_admins row. It wins over staff.role,
 * so a store owner who is also the real admin keeps the full desk.
 * staff.role = owner with no portal_admins row is the restricted owner desk.
 * Missing, blank, or unknown roles are staff. Never default to admin.
 */
export function resolveDeskAccess(staffRole: string | null | undefined, portalAdmin: boolean): DeskAccess {
  if (portalAdmin) return 'admin';
  if (staffRole === 'owner') return 'owner';
  if (staffRole === 'manager') return 'admin';
  return 'staff';
}

export function deskNavGroups(access: DeskAccess, opts?: { safeCash?: boolean; ordersOnly?: boolean }): DeskGroup[] {
  if (opts?.ordersOnly) {
    return [{
      label: 'Your desk',
      links: [
        { page: 'orders', label: 'Orders', hint: 'Ship & track' },
        { page: 'tickets', label: 'Tickets', hint: 'Submit and track' },
        { page: 'settings', label: 'Settings', hint: 'Your account' },
      ],
    }];
  }
  if (access === 'admin') return DESK_GROUPS;
  if (access === 'owner') return OWNER_DESK_GROUPS;
  if (!opts?.safeCash) return [{ label: 'Your desk', links: ASSOCIATE_LINKS }];
  const links = ASSOCIATE_LINKS.filter((link) => link.page !== 'settings');
  links.push({ page: 'withdrawals', label: 'Safe', hint: 'Cash in the safe' });
  links.push({ page: 'receipts', label: 'Receipts', hint: 'Sold & reprints' });
  const settings = ASSOCIATE_LINKS.find((link) => link.page === 'settings');
  if (settings) links.push(settings);
  return [{ label: 'Your desk', links }];
}

export function deskAllowedPages(access: DeskAccess, opts?: { safeCash?: boolean; ordersOnly?: boolean }): MainPage[] | null {
  if (opts?.ordersOnly) return ['home', 'orders', 'tickets', 'settings'];
  if (access === 'admin') return null;
  if (access === 'owner') {
    return ['home', 'register', 'inventory', 'orders', 'shipping-labels', 'locations', 'audit', 'tickets', 'settings', 'reports', 'withdrawals', 'manifests', 'books', 'cameras'];
  }
  const pages: MainPage[] = ['home', 'register', 'inventory', 'orders', 'shipping-labels', 'tickets', 'settings'];
  if (opts?.safeCash) pages.push('withdrawals', 'receipts');
  return pages;
}

export function deskRoleLabel(access: DeskAccess): string {
  if (access === 'admin') return 'Admin';
  if (access === 'owner') return 'Owner';
  return 'Staff';
}
