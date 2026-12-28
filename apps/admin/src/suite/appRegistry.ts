import { parseNavFromLocation, type MainPage } from '../navigation.ts';

/** Proposed Floor suite. Not connected to the running application yet. */
export const FLOOR_APPS = {
  home: { label: 'Floor Home', path: '/' },
  orders: { label: 'Floor Orders', path: '/orders/' },
  inventory: { label: 'Floor Inventory', path: '/inventory/' },
  locations: { label: 'Floor Locations', path: '/locations/' },
  listings: { label: 'Floor Listings', path: '/listings/' },
  register: { label: 'Floor Register', path: '/register/' },
  numbers: { label: 'Floor Numbers', path: '/numbers/' },
  admin: { label: 'Floor Administration', path: '/admin/' },
} as const;

export type FloorApp = keyof typeof FLOOR_APPS;

export const PAGE_APPS = {
  home: 'home',
  register: 'register',
  sales: 'numbers',
  orders: 'orders',
  returns: 'orders',
  receipts: 'register',
  inventory: 'inventory',
  online: 'listings',
  marketplaces: 'admin',
  ebay: 'listings',
  amazon: 'listings',
  tiktok: 'listings',
  depop: 'listings',
  mercari: 'listings',
  reports: 'numbers',
  books: 'numbers',
  withdrawals: 'numbers',
  manifests: 'inventory',
  locations: 'locations',
  audit: 'locations',
  tickets: 'home',
  insights: 'numbers',
  dropship: 'listings',
  cameras: 'admin',
  remote: 'numbers',
  logs: 'admin',
  settings: 'admin',
} as const satisfies Record<MainPage, FloorApp>;

export type Rollout = 'off' | 'admin' | 'all';

/** Only local Floor pages may be used as return destinations. */
export function safeReturnPath(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return '/';
  try {
    const url = new URL(value, 'https://floor.invalid');
    if (url.origin !== 'https://floor.invalid') return '/';
    const path = url.pathname;
    const allowed = path === '/' || Object.values(FLOOR_APPS).some(
      app => app.path !== '/' && (path === app.path || path === app.path.slice(0, -1) || path.startsWith(app.path)),
    );
    return allowed ? `${url.pathname}${url.search}${url.hash}` : '/';
  } catch {
    return '/';
  }
}

/**
 * Translate an existing bookmark after its destination app is enabled.
 * Return null to leave the current application in control.
 * This function only routes; destination apps and servers still enforce access.
 */
export function suiteDestination(
  href: string,
  rollout: Partial<Record<FloorApp, Rollout>>,
  access: 'admin' | 'owner' | 'staff',
): string | null {
  const url = new URL(href, 'https://floor.invalid');
  if (url.pathname !== '/' && url.pathname !== '/index.html') return null;

  // Existing authentication and integration callbacks must finish in the old entry.
  const hash = url.hash.replace(/^#/, '');
  const hashParams = new URLSearchParams(hash);
  for (const key of ['code', 'state', 'access_token', 'refresh_token', 'error', 'error_description', 'type', 'ebay']) {
    if (url.searchParams.has(key) || hashParams.has(key)) return null;
  }

  const nav = parseNavFromLocation(url);
  const app = PAGE_APPS[nav.page];
  if (app === 'home') return null;
  const mode = rollout[app] ?? 'off';
  if (mode === 'off' || (mode === 'admin' && access !== 'admin')) return null;

  const query = new URLSearchParams(hashParams.has('page') ? hashParams.toString() : '');
  for (const [key, value] of url.searchParams) query.set(key, value);
  query.set('page', nav.page);
  if (nav.page === 'inventory') {
    query.delete('inv');
    query.set('inventoryTab', nav.inventoryTab);
  }
  if (nav.page === 'reports') query.set('tab', nav.reportTab);

  const legacyHash = hash && !hash.includes('=');
  const hashRoute = hashParams.has('page');
  return `${FLOOR_APPS[app].path}?${query.toString()}${legacyHash || hashRoute ? '' : url.hash}`;
}
