import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import type { StaffSession } from '@floor/cloud';
import { RegisterPage } from '../RegisterPage';
import { MoneyPage } from '../MoneyPage';
import { BooksPage } from '../BooksPage';
import { ManifestsPage } from '../ManifestsPage';
import { LocationsPage } from '../LocationsPage';
import { AuditPage } from '../AuditPage';
import { TicketsPage } from '../TicketsPage';
import { InsightsPage } from '../InsightsPage';
import { AppTabPanel } from './AppTabPanel';
import { useAwaitableRefresh } from './useAwaitableRefresh';
import { AppInventory } from './AppInventory';
import { AppItemDetail } from './AppItemDetail';
import { AppReceive } from './AppReceive';
import { AppOrders } from './AppOrders';
import { AppCommission } from './AppCommission';
import { ReturnsPage } from '../ReturnsPage';
import { ClaimsPage } from '../ClaimsPage';
import { AppChannel } from './AppChannel';
import {
  AppMoreHome,
  AppMoreOther,
  AppLiveSales,
  AppConnections,
  AppReportsNative,
  AppDepopNative,
  AppSettingsNative,
  type MoreId,
} from './AppMore';
import { DropshipPage } from '../dropship/DropshipPage';
import { ReceiptsPage } from '../ReceiptsPage';
import type { OnlineCfg, Rule, CommissionOverride } from '../payouts';
import { parseNavFromLocation } from '../navigation';
import { deskRoleLabel, phoneTabIds } from '../deskNav';
import { LiveBuildBanner } from '../LiveBuildBanner';
import { isAndroid, isStandaloneApp } from './isAppMode';
import { removeStorePhoneCornerControls } from './storePhoneFloaters';
import { GuidedClerkPage } from '../GuidedClerkPage';
import { INVENTORY_GUIDE, REGISTER_GUIDE } from '../clerkGuides';
import { AppHome } from './AppHome';
import { AppClerkHome } from './AppClerkHome';
import { TraciHome } from '../TraciHome';
import type { TraciQueue } from '../traciHome';
import type { DeskPulse } from '../deskPulse';

export type AppTab = 'home' | 'inventory' | 'receive' | 'register' | 'orders' | 'returns' | 'more' | 'settings' | 'locations' | 'commission' | 'tickets';

type Props = {
  client: SupabaseClient;
  session: Session;
  storeId: string;
  fullAccess: boolean;
  /** Owner desk: staff floor tabs plus Reports / Safe / Manifests / Books under More. */
  ownerAccess?: boolean;
  /** Jacob and Brooke: Safe tab shows the cash amount only. */
  safeCash?: boolean;
  /** Brooke phone only: Commission tab with owed amount. */
  commissionTab?: boolean;
  /** Clock login 2222: Orders only. */
  ordersOnly?: boolean;
  /** Paul's ops dashboard UI. Other people keep the current screens. */
  paulUi?: boolean;
  /** Desk pulse for Paul Home (to ship, verify weight, sales today). */
  pulse?: DeskPulse;
  staffSession: StaffSession | null;
  money: (n: number) => string;
  stamp: (s: string) => string;
  rules: Rule[];
  onlineCfg: OnlineCfg;
  commissionOverrides: Map<string, CommissionOverride>;
  personName: (id: string) => string;
  busy: boolean;
  onCommissionChanged: (ticketKey: string, next: CommissionOverride | null) => void;
  settingsSlot?: React.ReactNode;
  /** Numbers (profit / fees / expenses / tax / sold). */
  reportsSlot?: React.ReactNode;
  /** Standalone Payouts (owed + week/month/all-time). */
  payoutsSlot?: React.ReactNode;
  onReportsOpen?: () => void;
  /** Load payout people and expenses when Settings opens. Reports already request this. */
  onNeedMoneyData?: () => void;
  reportsAction?: 'add' | 'download' | 'owner';
  onReportsAction?: () => void;
};

/** Clerk tab bar. Paul phone swaps Inventory for Home. */
const TABS: { id: AppTab; label: string; icon: React.ReactNode; adminOnly?: boolean; associateOnly?: boolean }[] = [
  {
    id: 'home',
    label: 'Home',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-9.5z" />
      </svg>
    ),
  },
  {
    id: 'inventory',
    label: 'Inventory',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 7h16v12H4z" /><path d="M8 7V5h8v2" />
      </svg>
    ),
  },
  {
    id: 'receive',
    label: 'Receive',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M13 3v10h4l-5 8-5-8h4V3z" />
      </svg>
    ),
  },
  {
    id: 'register',
    label: 'Register',
    associateOnly: true,
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <circle cx="12" cy="12" r="8" /><path d="M12 7v10M9.5 9.5c.8-1 4.2-1 5 1s-1.5 2.5-2.5 2.5 3 1 2.5 3-3.5 1.2-4.5.2" />
      </svg>
    ),
  },
  {
    id: 'orders',
    label: 'Orders',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M7 7h10M7 12h10M7 17h6" /><path d="M4 4h16v16H4z" />
      </svg>
    ),
  },
  {
    id: 'returns',
    label: 'Returns',
    adminOnly: true,
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 12a8 8 0 1 0 2.3-5.6" /><path d="M4 4v5h5" />
      </svg>
    ),
  },
  {
    id: 'more',
    label: 'More',
    adminOnly: true,
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor">
        <circle cx="6" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="18" cy="12" r="1.6" />
      </svg>
    ),
  },
  {
    id: 'tickets',
    label: 'Tickets',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M5 5h14v11H9l-4 3V5z" />
      </svg>
    ),
  },
  {
    id: 'settings',
    label: 'Settings',
    associateOnly: true,
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <circle cx="12" cy="12" r="3" />
        <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4l1.4-1.4M17 7l1.4-1.4" />
      </svg>
    ),
  },
  {
    id: 'locations',
    label: 'Locations',
    associateOnly: true,
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M3 7h18M5 7v13h14V7M7 12h10M12 7v13" />
      </svg>
    ),
  },
  {
    id: 'commission',
    label: 'Payout',
    associateOnly: !!1,
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M12 3v18M8 8.5c1.2-1.5 6.5-1.5 6.5 2s-2.5 2.8-2.5 2.8 4 1.2 4 3.7-4.5 2.5-6.5.8" />
      </svg>
    ),
  },
];

export function AppModeShell({
  client,
  session,
  storeId,
  fullAccess,
  ownerAccess = false,
  safeCash = false,
  commissionTab = !!0,
  ordersOnly = !!0,
  paulUi = !!0,
  pulse,
  staffSession,
  money,
  stamp,
  rules: _rules,
  onlineCfg: _onlineCfg,
  commissionOverrides: _commissionOverrides,
  personName: _personName,
  busy: _busy,
  onCommissionChanged: _onCommissionChanged,
  settingsSlot,
  reportsSlot,
  payoutsSlot,
  onReportsOpen,
  onNeedMoneyData,
  reportsAction,
  onReportsAction,
}: Props) {
  void _rules;
  void _onlineCfg;
  void _commissionOverrides;
  void _personName;
  void _busy;
  void _onCommissionChanged;
  const moneyAccess = fullAccess || ownerAccess;
  const cashTab = safeCash && !moneyAccess;
  const showCommission = commissionTab && !moneyAccess;
  // Retail Home / Receive / Orders / Inventory apply to every phone login.
  const storePhone = true;
  const storePhoneKiosk = isAndroid() && isStandaloneApp();
  const homeDesk = true;
  const opsHome = paulUi && (fullAccess || ownerAccess);
  const [tab, setTab] = useState<AppTab>(() => {
    let printReturn = '';
    try { printReturn = sessionStorage.getItem('floor-print-return') || ''; } catch { /* private mode */ }
    const backFromPrint = new URLSearchParams(location.search).get('page') === 'orders' || printReturn === 'toShip';
    if (backFromPrint) return 'orders';
    if (ordersOnly) return 'home';
    if (homeDesk) return 'home';
    if (!fullAccess && !ownerAccess) return 'inventory';
    const page = parseNavFromLocation().page;
    if (fullAccess && page === 'returns') return 'returns';
    if (moneyAccess && ['reports', 'payouts', 'books', 'withdrawals', 'manifests'].includes(page)) return 'more';
    return 'inventory';
  });
  const [invAttention, setInvAttention] = useState<string | null>(null);
  const [focusOrderId, setFocusOrderId] = useState<string | null>(null);
  const [itemSku, setItemSku] = useState<string | null>(null);
  const [itemMissing, setItemMissing] = useState<string[]>([]);
  const [morePage, setMorePage] = useState<MoreId | null>(() => moneyAccess && ['reports', 'payouts', 'books', 'withdrawals', 'manifests'].includes(parseNavFromLocation().page) ? parseNavFromLocation().page as MoreId : null);
  /** When a page was opened from Other, Back returns there instead of More home. */
  const [moreReturnTo, setMoreReturnTo] = useState<MoreId | null>(null);
  const [booksDetail, setBooksDetail] = useState(false);
  const [booksTitle, setBooksTitle] = useState('Reports');
  const [booksBack, setBooksBack] = useState<() => void>(() => () => setMorePage(null));
  const [channel, setChannel] = useState<'ebay' | 'amazon' | 'tiktok' | null>(null);
  const leaveMorePage = () => {
    if (moreReturnTo) {
      setMorePage(moreReturnTo);
      setMoreReturnTo(null);
      return;
    }
    setMorePage(null);
  };
  const [invKey, setInvKey] = useState(0);
  const [ordersKey, setOrdersKey] = useState(0);
  const [ordersQueue, setOrdersQueue] = useState<TraciQueue | null>(null);
  const [locKey, setLocKey] = useState(0);
  const bumpInv = useCallback(() => setInvKey((n) => n + 1), []);
  const bumpOrders = useCallback(() => setOrdersKey((n) => n + 1), []);
  const bumpLoc = useCallback(() => setLocKey((n) => n + 1), []);
  const invPull = useAwaitableRefresh(bumpInv);
  const ordersPull = useAwaitableRefresh(bumpOrders);
  const locPull = useAwaitableRefresh(bumpLoc);
  const scrollPos = useRef<Record<string, number>>({});
  const reportsOpenRef = useRef(onReportsOpen);
  reportsOpenRef.current = onReportsOpen;
  useEffect(() => { if (morePage === 'reports' || morePage === 'payouts') reportsOpenRef.current?.(); }, [morePage]);
  useEffect(() => { if (morePage === 'settings') onNeedMoneyData?.(); }, [morePage, onNeedMoneyData]);
  const [inventoryMounted, setInventoryMounted] = useState(() => !homeDesk);
  useEffect(() => {
    if (tab === 'inventory' || itemSku) setInventoryMounted(true);
  }, [tab, itemSku]);

  useEffect(() => {
    document.documentElement.classList.add('app-mode', 'dark', 'floor-store-phone');
    document.body.classList.add('app-mode');
    const meta = document.querySelector('meta[name="viewport"]');
    if (meta && !/viewport-fit=cover/.test(meta.getAttribute('content') || '')) {
      meta.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1, user-scalable=no');
    }
    const pin = () => {
      const inner = window.innerHeight;
      const vv = window.visualViewport;
      const keyboard = vv ? inner - vv.height - vv.offsetTop : 0;
      const visualBottom = vv ? Math.round(vv.offsetTop + vv.height) : inner;
      // iPhone home-screen app: the layout viewport can stop short of the glass
      // by about the status-bar height, which leaves a band under the tab bar.
      const standalone = window.matchMedia('(display-mode: standalone)').matches
        || Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
      const portrait = window.innerHeight >= window.innerWidth;
      const screenLong = Math.max(window.screen.height || 0, window.screen.width || 0);
      const screenShort = Math.min(window.screen.height || 0, window.screen.width || 0);
      const screenH = standalone ? Math.round(portrait ? screenLong : screenShort) : 0;
      const shortBy = screenH - inner;
      const glassH = shortBy > 1 && shortBy <= 120 ? screenH : 0;
      const h = keyboard > 80 && vv
        ? visualBottom
        : Math.max(inner, document.documentElement.clientHeight, visualBottom, glassH);
      document.documentElement.style.setProperty('--floor-app-h', `${h}px`);
      const bar = document.querySelector<HTMLElement>('.app-tabbar');
      if (!bar) return;
      bar.style.bottom = '0px';
      bar.style.left = '0px';
      bar.style.right = '0px';
      bar.style.transform = '';
      bar.style.removeProperty('padding-bottom');
      const gap = Math.round(h - bar.getBoundingClientRect().bottom);
      if (gap > 1) bar.style.transform = `translateY(${gap}px)`;
      const iosHome = Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;visibility:hidden;padding-bottom:env(safe-area-inset-bottom, 0px)';
      document.body.appendChild(probe);
      const envPad = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
      probe.remove();
      if (iosHome && keyboard <= 80 && glassH > 0 && envPad < 1) {
        bar.style.setProperty('padding-bottom', '34px', 'important');
        document.documentElement.style.setProperty('--floor-tab-safe', '34px');
      } else {
        document.documentElement.style.removeProperty('--floor-tab-safe');
      }
    };
    pin();
    requestAnimationFrame(pin);
    window.visualViewport?.addEventListener('resize', pin);
    window.addEventListener('resize', pin);
    window.addEventListener('orientationchange', pin);
    let startX = 0;
    let startY = 0;
    const atTop = (target: EventTarget | null) => {
      let node = target instanceof Element ? target : null;
      while (node && node !== document.documentElement) {
        if (node instanceof HTMLElement) {
          const oy = getComputedStyle(node).overflowY;
          if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 2 && node.scrollTop > 2) return false;
        }
        node = node.parentElement;
      }
      return (document.scrollingElement?.scrollTop || 0) <= 2;
    };
    const onFocus = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      window.setTimeout(() => target.scrollIntoView({ block: 'center', inline: 'nearest' }), 60);
    };
    const onStart = (e: TouchEvent) => {
      startX = e.touches[0]?.clientX ?? 0;
      startY = e.touches[0]?.clientY ?? 0;
    };
    const onMove = (e: TouchEvent) => {
      const x = e.touches[0]?.clientX ?? startX;
      const y = e.touches[0]?.clientY ?? startY;
      const dx = x - startX;
      const dy = y - startY;
      if (dy < 12 || Math.abs(dx) > Math.abs(dy) || !atTop(e.target)) return;
      if (e.cancelable) e.preventDefault();
    };
    document.addEventListener('touchstart', onStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onMove, { capture: true, passive: false });
    document.addEventListener('focusin', onFocus);
    return () => {
      document.documentElement.classList.remove('app-mode', 'dark', 'floor-store-phone');
      document.body.classList.remove('app-mode');
      document.documentElement.style.removeProperty('--floor-app-h');
      document.documentElement.style.removeProperty('--floor-tab-safe');
      window.visualViewport?.removeEventListener('resize', pin);
      window.removeEventListener('resize', pin);
      window.removeEventListener('orientationchange', pin);
      document.removeEventListener('touchstart', onStart, { capture: true });
      document.removeEventListener('touchmove', onMove, { capture: true });
      document.removeEventListener('focusin', onFocus);
    };
  }, []);

  useEffect(() => {
    if (!storePhoneKiosk) return;
    let frame = 0;
    const run = () => {
      frame = 0;
      removeStorePhoneCornerControls(document);
    };
    const kick = () => {
      if (frame) return;
      frame = requestAnimationFrame(run);
    };
    kick();
    const obs = new MutationObserver(kick);
    obs.observe(document.body, { childList: true, subtree: true });
    return () => {
      obs.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [storePhoneKiosk]);

  useEffect(() => {
    const onPop = () => {
      if (itemSku) { setItemSku(null); history.pushState({ floorApp: 1 }, ''); return; }
      if (channel) { setChannel(null); history.pushState({ floorApp: 1 }, ''); return; }
      if (morePage) {
        if (moreReturnTo) { setMorePage(moreReturnTo); setMoreReturnTo(null); }
        else setMorePage(null);
        history.pushState({ floorApp: 1 }, '');
      }
    };
    history.pushState({ floorApp: 1 }, '');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [itemSku, morePage, moreReturnTo, channel]);

  const deskKind = fullAccess ? 'admin' : ownerAccess ? 'owner' : 'staff';

  function switchTab(next: AppTab) {
    const allowed = phoneTabIds(deskKind, { safeCash: cashTab, commission: showCommission, paulUi, ordersOnly });
    // Paul can still open Inventory from Home/More even though it is off the tab bar.
    if (!allowed.includes(next) && !(homeDesk && next === 'inventory')) {
      next = ordersOnly ? 'home' : homeDesk ? 'home' : 'inventory';
    }
    const panel = document.querySelector('.app-tab-panel:not([hidden])') as HTMLElement | null;
    if (panel && tab) scrollPos.current[tab] = panel.scrollTop;
    setTab(next);
    setItemSku(null);
    setMorePage(null);
    setMoreReturnTo(null);
    setChannel(null);
    if (next !== 'inventory') setInvAttention(null);
    setFocusOrderId(null);
    requestAnimationFrame(() => {
      const el = document.querySelector(`.app-tab-panel[data-tab="${next}"]`) as HTMLElement | null;
      if (el) el.scrollTop = scrollPos.current[next] || 0;
    });
  }

  const openMorePage = (p: MoreId) => {
    if (p === 'shipping-labels') return;
    if ((p === 'audit' || p === 'locations') && !fullAccess && !ownerAccess) return;
    history.pushState({ floorApp: 1, more: p }, '');
    setTab('more');
    setMoreReturnTo(null);
    setMorePage(p);
    setItemSku(null);
    setChannel(null);
  };

  const tabs = phoneTabIds(deskKind, { safeCash: cashTab, commission: showCommission, paulUi, ordersOnly }).map((id) => TABS.find((t) => t.id === id)).filter((t): t is (typeof TABS)[number] => !!t);
  const stackOpen = !!(itemSku || morePage || channel);

  return (
    <div className="app-mode-root">
      <LiveBuildBanner />
      <div className="app-mode-main">
        {homeDesk && (
          <div className="app-tab-panel" data-tab="home" hidden={tab !== 'home'}>
            {tab === 'home' && ordersOnly && (
              <TraciHome
                client={client}
                displayName={staffSession?.displayName || null}
                email={session.user.email || null}
                onOpenOrders={(queue) => {
                  setOrdersQueue(queue);
                  switchTab('orders');
                }}
              />
            )}
            {tab === 'home' && !ordersOnly && opsHome && pulse && (
              <AppHome
                client={client}
                accessToken={session.access_token}
                storeId={storeId}
                displayName={staffSession?.displayName || null}
                email={session.user.email || null}
                money={money}
                pulse={pulse}
                storePhone={storePhone}
                onOpenOrders={() => switchTab('orders')}
                onOpenTickets={() => openMorePage('tickets')}
                onOpenMissingCost={() => {
                  setInvAttention('missing-cost');
                  switchTab('inventory');
                }}
                onOpenLiveSales={() => openMorePage('sales')}
                onOpenSettings={() => openMorePage('settings')}
              />
            )}
            {tab === 'home' && !ordersOnly && !opsHome && storePhone && (
              <AppClerkHome
                client={client}
                displayName={staffSession?.displayName || null}
                email={session.user.email || null}
                money={money}
                pulse={pulse}
                onOpenOrders={() => switchTab('orders')}
                onOpenReceive={() => switchTab('receive')}
                onOpenRegister={() => switchTab('register')}
                onOpenInventory={() => switchTab('inventory')}
                onOpenPayout={showCommission ? () => switchTab('commission') : undefined}
                onOpenSettings={() => openMorePage('settings')}
              />
            )}
            {tab === 'home' && !ordersOnly && !opsHome && !storePhone && (
              <div className="app-clerk-home">
                <p className="eyebrow">FLOOR</p>
                <h1>Home</h1>
                <p>Find a unit, receive stock, or open an order.</p>
                <button type="button" onClick={() => switchTab('inventory')}><strong>Inventory</strong><small>In stock, sold, and defective</small></button>
                <button type="button" onClick={() => switchTab('receive')}><strong>Receive</strong><small>Add a unit</small></button>
                <button type="button" onClick={() => switchTab('orders')}><strong>Orders</strong><small>Ship and track</small></button>
              </div>
            )}
          </div>
        )}

        <AppTabPanel
          tab="inventory"
          hidden={tab !== 'inventory' || !!itemSku}
          onPullRefresh={invPull.pull}
        >
          {/* Paul lands on Home. Mount Inventory on first visit, then keep it so the return is instant. */}
          {inventoryMounted && <GuidedClerkPage guide={INVENTORY_GUIDE}>
            <AppInventory
              refreshKey={invKey}
              onPullReady={invPull.ready}
              client={client}
              storeId={storeId}
              fullAccess={fullAccess}
              staffMode={!fullAccess}
              money={money}
              stamp={stamp}
              attentionSection={invAttention}
              paulUi={paulUi}
              storePhone={storePhone}
              onOpen={(sku, missingFields) => {
                setItemMissing(missingFields || []);
                history.pushState({ floorApp: 1, sku }, '');
                setItemSku(sku);
              }}
            />
          </GuidedClerkPage>}
        </AppTabPanel>

        {itemSku && (
          <AppItemDetail
            client={client}
            storeId={storeId}
            accessToken={session.access_token}
            sku={itemSku}
            missingFields={itemMissing}
            money={money}
            canDelete={fullAccess}
            staffMode={!fullAccess}
            onBack={() => setItemSku(null)}
            onChanged={() => setInvKey((n) => n + 1)}
            onSellInStore={() => {
              setItemSku(null);
              if (fullAccess) {
                switchTab('more');
                setMorePage('register');
              } else {
                switchTab('register');
              }
            }}
          />
        )}

        <div className="app-tab-panel" data-tab="receive" hidden={tab !== 'receive'}>
          {tab === 'receive' && (
            <AppReceive
              client={client}
              storeId={storeId}
              accessToken={session.access_token}
              staffMode={!fullAccess}
              storePhone={storePhone}
              seeReceivedToday={fullAccess || ownerAccess}
              paulUi={paulUi}
              onSaved={() => setInvKey((n) => n + 1)}
            />
          )}
        </div>

        <div className="app-tab-panel app-register" data-tab="register" hidden={tab !== 'register'}>
          {tab === 'register' && (
            staffSession
              ? (
                paulUi && fullAccess
                  ? <RegisterPage staffSession={staffSession} variant="app" />
                  : (
                    <GuidedClerkPage guide={REGISTER_GUIDE}>
                      <RegisterPage staffSession={staffSession} variant="app" />
                    </GuidedClerkPage>
                  )
              )
              : <p className="app-footer-count">This login can’t ring sales. Ask an owner to add a staff row.</p>
          )}
        </div>

        <AppTabPanel tab="orders" hidden={tab !== 'orders'} onPullRefresh={ordersPull.pull}>
          {tab === 'orders' && (
            <AppOrders
              client={client}
              storeId={storeId}
              accessToken={session.access_token}
              money={money}
              stamp={stamp}
              isAdmin={fullAccess}
              seeTracking={fullAccess || ownerAccess}
              refreshKey={ordersKey}
              onPullReady={ordersPull.ready}
              focusOrderId={focusOrderId}
              onFocusHandled={() => setFocusOrderId(null)}
              paulUi={paulUi}
              storePhone={storePhone}
              ordersOnly={ordersOnly}
              focusQueue={ordersQueue}
              onFocusQueueHandled={() => setOrdersQueue(null)}
            />
          )}
        </AppTabPanel>

        {fullAccess && (
          <div className="app-tab-panel" data-tab="returns" hidden={tab !== 'returns'}>
            {tab === 'returns' && (
              <ReturnsPage client={client} storeId={storeId} money={money} stamp={stamp} variant="app" accessToken={session.access_token} />
            )}
          </div>
        )}

        <div className="app-tab-panel" data-tab="more" hidden={tab !== 'more' || stackOpen}>
          {tab === 'more' && !morePage && !channel && (
            <AppMoreHome
              client={client}
              session={session}
              storeId={storeId}
              fullAccess={fullAccess}
              ownerAccess={ownerAccess}
              staffSession={staffSession}
              money={money}
              safeCash={cashTab}
              paulUi={paulUi}
              ordersOnly={ordersOnly}
              onOpenInventory={() => switchTab('inventory')}
              setPage={(p) => {
                if (p === 'shipping-labels') return;
                if ((p === 'audit' || p === 'locations') && !fullAccess && !ownerAccess) return;
                history.pushState({ floorApp: 1, more: p }, '');
                setMoreReturnTo(null);
                setMorePage(p);
              }}
              onOpenChannel={(ch) => {
                history.pushState({ floorApp: 1, channel: ch }, '');
                setMoreReturnTo(null);
                setChannel(ch);
              }}
            />
          )}
        </div>
        {cashTab && morePage === 'withdrawals' && (
          <AppReportsNative onBack={() => setMorePage(null)} title="Safe">
            <MoneyPage client={client} storeId={storeId} accessToken={session.access_token} money={money} stamp={stamp} cashOnly />
          </AppReportsNative>
        )}
        {cashTab && morePage === 'receipts' && (
          <AppReportsNative onBack={() => setMorePage(null)} title="Receipts">
            <ReceiptsPage client={client} money={money} stamp={stamp} variant="app" canEdit={false} />
          </AppReportsNative>
        )}
        {(fullAccess || ownerAccess) && (
        <AppTabPanel
          tab="locations"
          hidden={tab !== 'locations'}
          onPullRefresh={locPull.pull}
        >
          {tab === 'locations' && (
            <LocationsPage
              client={client}
              storeId={storeId}
              canManage={fullAccess}
              canAddBay
              variant="app"
              accessToken={session.access_token}
              money={money}
              refreshKey={locKey}
              onPullReady={locPull.ready}
              onSellInStore={() => switchTab('register')}
            />
          )}
        </AppTabPanel>
        )}

        {showCommission && (
          <div className="app-tab-panel" data-tab="commission" hidden={tab !== 'commission'}>
            {tab === 'commission' && <AppCommission client={client} money={money} />}
          </div>
        )}

        {fullAccess && channel && (
          <div hidden={!!itemSku}>
          <AppChannel
            channel={channel}
            accessToken={session.access_token}
            money={money}
            onOpenItem={sku => { setItemMissing([]); history.pushState({ floorApp: 1, sku }, ""); setItemSku(sku); }}
            onBack={() => {
              setChannel(null);
              // Stay on Other when the board was opened from there.
              if (moreReturnTo === 'other') setMorePage('other');
            }}
          />
          </div>
        )}

        {fullAccess && morePage === 'claims' && storeId && (
          <div className="app-stack">
            <ClaimsPage client={client} storeId={storeId} money={money} stamp={stamp} variant="app" onBack={leaveMorePage} />
          </div>
        )}
        {fullAccess && morePage === 'returns' && (
          <div className="app-stack">
            <div className="app-nav">
              <button type="button" onClick={leaveMorePage}>More</button>
              <div className="app-nav-title">Returns</div>
              <span />
            </div>
            <ReturnsPage client={client} storeId={storeId} money={money} stamp={stamp} variant="app" accessToken={session.access_token} />
          </div>
        )}
        {fullAccess && morePage === 'sales' && (
          <AppLiveSales client={client} storeId={storeId} money={money} stamp={stamp} onBack={leaveMorePage} />
        )}
        {fullAccess && morePage === 'receipts' && (
          <AppReportsNative onBack={leaveMorePage} title="Receipts">
            <ReceiptsPage client={client} money={money} stamp={stamp} variant="app" />
          </AppReportsNative>
        )}
        {fullAccess && morePage === 'other' && !channel && !itemSku && (
          <AppMoreOther
            client={client}
            session={session}
            onBack={() => { setMoreReturnTo(null); setMorePage(null); }}
            setPage={(p) => {
              history.pushState({ floorApp: 1, more: p }, '');
              setMoreReturnTo('other');
              setMorePage(p);
            }}
            onOpenChannel={(ch) => {
              history.pushState({ floorApp: 1, channel: ch }, '');
              setMoreReturnTo('other');
              setMorePage('other');
              setChannel(ch);
            }}
          />
        )}
        {fullAccess && morePage === 'connections' && (
          <AppConnections
            client={client}
            accessToken={session.access_token}
            money={money}
            stamp={stamp}
            onBack={leaveMorePage}
            backLabel={moreReturnTo === 'other' ? 'Other' : 'More'}
          />
        )}
        {moneyAccess && morePage === 'reports' && (
          <AppReportsNative onBack={leaveMorePage} title="Numbers" action={reportsAction} onAction={onReportsAction}>
            {reportsSlot || <p className="app-footer-count">Numbers unavailable.</p>}
          </AppReportsNative>
        )}
        {moneyAccess && morePage === 'payouts' && (
          <AppReportsNative
            onBack={leaveMorePage}
            title="Payouts"
            action="calendar"
            onAction={() => window.dispatchEvent(new Event('floor:payouts-calendar'))}
          >
            {payoutsSlot || <p className="app-footer-count">Payouts unavailable.</p>}
          </AppReportsNative>
        )}
        {moneyAccess && morePage === 'withdrawals' && (
          <AppReportsNative onBack={leaveMorePage} title="Safe">
            <MoneyPage client={client} storeId={storeId} accessToken={session.access_token} money={money} stamp={stamp} />
          </AppReportsNative>
        )}
        {moneyAccess && morePage === 'books' && (
          <AppReportsNative onBack={() => booksBack()} title={booksTitle} backLabel={booksDetail ? 'Reports' : (moreReturnTo === 'other' ? 'Other' : 'More')}>
            <BooksPage client={client} storeId={storeId} money={money} native onNativeNavigation={(detail, title, back) => { setBooksDetail(detail); setBooksTitle(detail ? (title || 'Reports') : 'Reports'); setBooksBack(() => back || leaveMorePage); }} />
          </AppReportsNative>
        )}
        {moneyAccess && morePage === 'manifests' && (
          <AppReportsNative onBack={leaveMorePage} title="Manifests" backLabel={moreReturnTo === 'other' ? 'Other' : 'More'}>
            <ManifestsPage client={client} storeId={storeId} money={money} />
          </AppReportsNative>
        )}
        {ownerAccess && morePage === 'cameras' && (
          <AppReportsNative onBack={leaveMorePage} title="Cameras">
            <section className="desk-empty"><h2>No cameras yet</h2><p>Feeds are not connected.</p></section>
          </AppReportsNative>
        )}
        {ownerAccess && morePage === 'locations' && (
          <LocationsPage
            client={client}
            storeId={storeId}
            canManage={false}
            canAddBay
            variant="app"
            onBack={leaveMorePage}
            accessToken={session.access_token}
            money={money}
            onSellInStore={() => switchTab('register')}
          />
        )}
        {fullAccess && morePage === 'locations' && (
          <LocationsPage
            client={client}
            storeId={storeId}
            canManage
            variant="app"
            onBack={leaveMorePage}
            backLabel={moreReturnTo === 'other' ? 'Other' : 'More'}
            accessToken={session.access_token}
            money={money}
            onSellInStore={() => { setMoreReturnTo(null); setMorePage('register'); }}
          />
        )}
        {fullAccess && morePage === 'insights' && (
          <AppReportsNative onBack={leaveMorePage} title="Insights" backLabel={moreReturnTo === 'other' ? 'Other' : 'More'}>
            <InsightsPage client={client} money={money} />
          </AppReportsNative>
        )}
        {fullAccess && morePage === 'dropship' && (
          <DropshipPage
            client={client}
            session={session}
            money={money}
            embed="app"
            onBack={leaveMorePage}
            backLabel={moreReturnTo === 'other' ? 'Other' : 'More'}
          />
        )}
        {fullAccess && morePage === 'depop' && (
          <AppDepopNative client={client} accessToken={session.access_token} money={money} onBack={leaveMorePage} backLabel={moreReturnTo === 'other' ? 'Other' : 'More'} />
        )}
        {fullAccess && morePage === 'register' && (
          <AppReportsNative onBack={leaveMorePage} title="Register">
            {staffSession
              ? <RegisterPage staffSession={staffSession} variant="app" />
              : <p className="app-footer-count">This login can’t ring sales. Ask an owner to add a staff row.</p>}
          </AppReportsNative>
        )}
        {(fullAccess || ownerAccess) && morePage === 'audit' && (
          <div className="app-stack">
            <AuditPage
              client={client}
              variant="app"
              onBack={leaveMorePage}
              backLabel="More"
            />
          </div>
        )}
        {morePage === 'tickets' && (
          <div className="app-stack">
            <TicketsPage
              client={client}
              variant="app"
              onBack={leaveMorePage}
              backLabel="More"
              requireGuide
              canManageQueue={fullAccess}
              storeId={storeId}
              onOpenOrder={tabs.some((t) => t.id === 'orders') ? (id) => { switchTab('orders'); setFocusOrderId(id); } : undefined}
            />
          </div>
        )}
        {ordersOnly && (
          <div className="app-tab-panel" data-tab="tickets" hidden={tab !== 'tickets'}>
            {tab === 'tickets' && (
              <TicketsPage
                client={client}
                variant="app"
                canManageQueue={false}
                storeId={storeId}
                onOpenOrder={(id) => { switchTab('orders'); setFocusOrderId(id); }}
              />
            )}
          </div>
        )}
        {ordersOnly && (
          <div className="app-tab-panel" data-tab="settings" hidden={tab !== 'settings'}>
            {tab === 'settings' && (
              <AppSettingsNative
                client={client}
                fullAccess={fullAccess}
                staffSession={staffSession}
                session={session}
                deskLabel={deskRoleLabel(deskKind)}
                settingsSlot={settingsSlot || <p className="app-footer-count">Settings unavailable.</p>}
              />
            )}
          </div>
        )}
        {(fullAccess || ownerAccess || !!staffSession) && morePage === 'settings' && (
          <AppSettingsNative
            client={client}
            fullAccess={fullAccess}
            staffSession={staffSession}
            session={session}
            deskLabel={deskRoleLabel(deskKind)}
            settingsSlot={settingsSlot || <p className="app-footer-count">Settings unavailable.</p>}
            onBack={leaveMorePage}
            backLabel={moreReturnTo === 'other' ? 'Other' : 'More'}
          />
        )}

      </div>

      <nav className="app-tabbar" aria-label="App">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={tab === t.id || (t.id === 'more' && tab === 'inventory') ? 'active' : ''}
            onClick={() => switchTab(t.id)}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
