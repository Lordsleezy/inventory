# Floor app suite: architecture and implementation plan

Date: December 28, 2026. Based on `master` at `20eeeeb1`. Status: design proposal; no production behavior has changed.

## 1. Decision

Build **six working apps and one Floor Home**:

1. **Floor Home**: sign-in, app launcher, universal search and scanning, daily tasks, staff, settings, connections, and logs.
2. **Floor Orders**: picking, weighing, labels, packing, shipping, customer pickup, and returns.
3. **Floor Inventory**: manifests, receiving, item details, photos, quantities, and item corrections.
4. **Floor Locations**: bays, bins, putaway, moving stock, and physical audits.
5. **Floor Listings**: marketplace listings, listing photos, channel prices, delisting, and dropship catalog management.
6. **Floor Register**: in-store checkout, receipts, customers, and handing over pickup orders.
7. **Floor Numbers**: sales, profit, expenses, commissions, taxes, month close, safe, and insights.

These are the five areas Paul named, plus Listings. Listings deserves its own app because Floor already maintains several marketplaces, each with its own publishing rules, photo requirements, and synchronization jobs.

Each app gets its own screens, URL, navigation, and JavaScript bundle. All six remain in the existing repository, use one login, and read and write the existing Supabase database. They are published together through the existing release process.

This differs slightly from the earlier suggestion of three or four apps. Paul named Locations separately, and warehouse work is distinct enough to justify it: a person walking the trailer to count or move bins needs a different screen from a person receiving a new shipment. Receiving still includes a location picker, so separating the apps does not add a required switch between them.

![Illustrative Floor Home, Orders, Inventory, and Locations screens](floor-apps-proposal.png)

### Why this structure fits Floor now

- The current admin frontend has about **85,700 lines** of non-test TypeScript, React, and CSS. `App.tsx` is 1,559 lines and contains sign-in, navigation, and much of the financial reporting.
- A production-style build of the current frontend produced a main JavaScript file of **4.47 MB (1.30 MB compressed)** and a main stylesheet of **530 KB (86 KB compressed)**.
- Desktop and phone have separate implementations of several workflows, including `OrdersPage.tsx` (1,489 lines) and `appMode/AppOrders.tsx` (1,394 lines).
- `OrdersPage.tsx` imports `CaptureFileButton` directly from `ReceivePanel.tsx`, which is 3,217 lines. That small camera control ties Orders to the entire receiving module.
- Recent inventory problems crossed app boundaries: a sale changed which location an order displayed, and inventory search hid items that an audit had found. Those records need to stay in one database.

### Measured benefit of separate bundles

An experimental local build created separate entry points from the existing page components. The following figures are the initial JavaScript and its static dependencies. They exclude the future shared app header and some screens, so they are estimates of direction rather than final sizes.

| Proposed app | Initial JavaScript | Compressed JavaScript |
|---|---:|---:|
| Current Floor, main bundle | 4,468 KB | 1,296 KB |
| Orders | 1,133 KB | 383 KB |
| Inventory | 1,616 KB | 455 KB |
| Locations | 1,405 KB | 389 KB |
| Listings | 1,509 KB | 417 KB |
| Register | 333 KB | 94 KB |
| Numbers | 2,149 KB | 641 KB |

Locations is still relatively large in this experiment because `LocationsPage.tsx` imports the full `UnitEditDrawer.tsx`. The split should remove dependencies like this by using a small item summary and a link to Inventory.

## 2. Overall architecture

```mermaid
flowchart TB
  H[Floor Home] --> O[Orders]
  H --> I[Inventory]
  H --> L[Locations]
  H --> S[Listings]
  H --> R[Register]
  H --> N[Numbers]
  O & I & L & S & R & N --> C[Shared login, scanner, printing, item summary, navigation]
  C --> DB[(Supabase Postgres)]
  C --> API[Existing Netlify functions]
  API --> DB
  API --> EXT[eBay, Amazon, TikTok, Square, Shippo, Veeqo, email]
  W[Public store website] --> DB
  W --> API
```

### Hosting and addresses

Host every app on the existing **admin.openboxindustries.com** site:

| App | Address |
|---|---|
| Floor Home | `/` |
| Orders | `/orders/` |
| Inventory | `/inventory/` |
| Locations | `/locations/` |
| Listings | `/listings/` |
| Register | `/register/` |
| Numbers | `/numbers/` |
| Administration | `/admin/` |

The store phone and some store Wi-Fi connections allow only this host. The existing `/api/floor/*` and `/api/sb/*` proxies keep functions and Supabase on that same host. Separate subdomains would require changes to those devices, DNS, and session handling. Paths preserve the current login because browser storage is shared within one origin.

Use Vite's built-in multi-page build. Each app has its own HTML entry and loads only its own code. Keep the existing build output in `apps/admin/dist` during the migration so the current Netlify site and release checks continue to work. The existing admin workspace can become the hosting build for the whole suite; rename it only after all apps have moved, if renaming is still useful.

Switching apps is a normal page navigation. Vite shares common chunks between entries, so the browser can reuse React and other common files from cache. Prefetch another app's entry when the user opens the app switcher, without prefetching every app at startup.

### Repository layout

```text
apps/
  admin/                 Existing host and build during migration
    orders/index.html    Entry for Floor Orders
    inventory/index.html
    locations/index.html
    listings/index.html
    register/index.html
    numbers/index.html
    admin/index.html
    src/
      suite/             One small startup file per app
      ...                Existing files, moved gradually
  pos/, mobile/, adapter/, kiosk/   Existing legacy apps and store-phone launcher

packages/
  cloud/                 Existing Supabase client and staff sessions
  store/                 Existing inventory and receipt helpers
  channels/              Existing marketplace helpers
  payments/              Existing payment helpers
  ui/                    New: shared visual components and design styles
  platform/              New: app registry, navigation, permissions, session provider

netlify/                 One functions deployment and one set of scheduled jobs
supabase/                One database and one migration history
```

Avoid moving hundreds of files before the first app ships. Start by adding entry points that reuse existing components. Then move each app's code into a dedicated directory as that app is extracted. The final source layout is `apps/admin/src/apps/<app>/`, with shared components in packages. If independent builds later become necessary, those directories can become separate npm workspaces without changing user-facing URLs.

Use the name **Register** for the new checkout app. The existing `apps/pos` is the legacy Tauri register and should not be revived for this work.

### Dependency rules

1. An app may import shared packages and its own code.
2. An app may not import another app's screens. It links to that app or uses a deliberately shared component.
3. Shared packages may not import any app.
4. Keep shared packages divided into small exports. A barrel file that exports every component would pull unrelated code back into each bundle.
5. Add a CI check that fails on new cross-app imports or cycles. Record existing violations as a baseline and remove them during extraction.
6. Check the built bundles as well as source imports. For example, Orders must not contain `ReceivePanel`, and Register must not contain the books exporter.

A shared component is justified when at least two apps need the same behavior. Domain-specific components stay with their owner. For example, the item editor belongs to Inventory; other apps show a read-only item summary.

## 3. How the apps work together for staff

### Floor Home

Home shows the apps available to the signed-in person, followed by a short list of work that needs attention:

- Orders waiting for weight verification, labels, packing, or pickup.
- Items flagged for review, missing photos, or missing required details.
- Location audits in progress and unresolved audit discrepancies.
- Marketplace sync failures and items that still need to be delisted.
- For authorized users, today's sales and unresolved financial discrepancies.

Each tile shows a count and opens the relevant queue. Load these counts through one small permission-aware database function. The current `deskPulse.ts` loads full order lists and several other datasets; Home should not repeat that work.

Home also contains support tickets, account settings, staff management, marketplace connections, and system logs. Put administration under `/admin/`, linked from Home, so it does not become another daily-use app.

### Common header and navigation

Every app has the same compact header: **Floor Apps**, the current app name, search, and scan. The app switcher opens a menu of permitted apps. Desktop shows the current app's sections in a left sidebar. Phone shows at most four bottom tabs within the current app.

The default installed app remains **Floor**, opening Home. This keeps one icon for most staff and preserves the existing installed app. Dedicated devices can optionally install a single app: the register computer opens Register, and a warehouse phone can open Locations. Generate a distinct manifest for each app, with a unique `id`, `start_url`, and name.

For optional standalone apps, cross-app links need special testing on iPhone. iOS home-screen apps can have storage separate from Safari and from other home-screen apps. Keep the main Floor icon as the supported default, and verify optional icons on the actual devices before offering them to staff.

The main Floor manifest keeps `scope: "/"`, so all apps open inside the existing installed app. Optional dedicated manifests use their own path as scope.

### Universal search and scanning

One search accepts a SKU, UPC, product name, order number, tracking number, or bin label. Results are grouped by type and filtered by permissions.

- Scanning a SKU in Home shows a small item summary with actions for Inventory, Locations, Orders, Listings, and Register.
- Scanning a SKU in Orders opens matching orders or verifies the current pick.
- Scanning a SKU in Register adds the item to the cart, subject to existing availability checks.
- Scanning a bin label opens that bin in Locations.
- If a number could identify both a SKU and an order, show both choices. Never guess.
- Inventory search continues to include sold, defective, and other item states, with sellable items first.

Use prefixed values for newly printed location and order labels, such as `LOC:21-3-2` and `ORDER:12150`, while continuing to read existing labels. Existing SKU labels remain valid.

### Links between apps

Use stable URLs that contain only record identifiers:

| Link | Opens |
|---|---|
| `/inventory/?sku=12554` | Item details |
| `/inventory/?view=receive&manifest=<id>` | Receiving against a manifest |
| `/locations/?bin=21-3-2` | Bin contents |
| `/locations/?view=move&sku=12554` | Move an item |
| `/orders/?order=<id>` | Order details |
| `/orders/?view=returns&return=<id>` | Return details |
| `/listings/?sku=12554` | Listings for an item |
| `/register/?view=pickup&order=<id>` | Pickup handoff |
| `/numbers/?view=sales&sale=<id>` | Sale and financial details |

Legacy links translated from the old app retain their original `page`, `tab`, and `inventoryTab` parameters. Each new app must accept both those parameters and the new `view` parameter, translating legacy parameters once when the app opens.

Use the internal order ID in links because display order numbers and marketplace IDs can overlap. Never put customer addresses, tokens, or financial data in URLs.

A cross-app link carries a `returnTo` path so Back returns to the originating screen with its filters and scroll position. Accept only same-origin paths belonging to Floor. Use browser history entries for detail screens; the current desktop navigation mostly replaces the current URL.

Keep common actions inside the app where the user is working. Orders displays the pick location and a small item preview. Receiving lets staff choose a bin. Register can start a return. These embedded actions call the same shared functions as the owning app.

### Drafts and interruptions

Save unfinished receiving, packing, audit, and register drafts locally, keyed by store, user, app, and record. Preserve existing storage keys during migration, or copy them once and verify the result. Clear user-specific drafts on sign-out.

When switching apps, stop the camera and release scanner listeners. If a payment or label purchase is in progress, block switching until its result is known. If a form has unsaved changes that cannot be saved as a draft, warn before leaving.

Defer application updates while someone is receiving, packing, counting, or taking payment. Show a small update notice and apply it at a safe point. The current service worker registration reloads the page when a new worker takes control.

## 4. Design of each app

These are the target layouts. The first release of each app reuses its existing desktop and phone screens; the layout changes below follow in separate releases after that app is working independently.

### Floor Orders

**Phone tabs:** Pick, Pack, Shipped, Returns.

- **Pick:** open orders sorted by warehouse location, with the item photo, SKU, pack quantity, and pick location. Combine lines belonging to the same shipment.
- **Pack:** the existing stages: verify weight, needs label, ready to ship, and packaged. Include customer pickups as a filter.
- **Shipped:** tracking, delivery, and tracking exceptions.
- **Returns:** return requests, incoming returns, inspection, and disposition. Show this tab only to users who currently have access.

The order screen shows one primary action for the current stage. Secondary actions go into a menu. This addresses the crowded phone order screens without changing the fulfillment rules.

Orders owns fulfillment status, bundles and splits, shipping labels, tracking, and return cases. It reads item and location information through shared read functions.

A picker who cannot find an item taps **Can't find item**. That creates a review item for Locations and leaves the order open. Substituting another SKU requires an explicit choice and must check pack size: the 8-pack and 16-pack Dove soap records are different products for fulfillment.

After the migration, optionally add a short picking claim so two clerks do not pick the same order. A claim should expire automatically and be advisory; the database transaction remains responsible for preventing duplicate sales and shipments.

### Floor Inventory

**Phone tabs:** Items, Receive, Needs attention, Manifests.

- **Items:** search across all states, with sellable items first; filters for available, sold, defective, and other states.
- **Receive:** single items, multiple quantities, bundles, barcode lookup, photos, and video receiving.
- **Needs attention:** missing details, duplicate items, title corrections, and flagged audits.
- **Manifests:** inbound liquidation lots and the items received against them, visible according to existing permissions.

Inventory owns the item record, SKU, condition, total quantity, photos, acquisition cost, asking price, and manifest. Receiving ends with a choice to assign a bin immediately or leave the item **In Store**, followed by an optional **Create listing** link.

Keep photo matching in receiving. Inventory owns the original and generated photos; Listings decides which approved photos to publish to each channel. AI may suggest information, while a person continues to set the asking price.

### Floor Locations

**Phone tabs:** Bins, Move, Audit, Review.

- **Bins:** browse by bay, row, and bin, including Large Items and In Store.
- **Move:** scan an item, choose or scan the destination, enter quantity, and confirm. Support moving several items to one destination.
- **Audit:** start or resume a bin audit, record counts, mark empty bins, and flag unidentified items.
- **Review:** discrepancies, missing items reported by pickers, and unresolved audit entries.

Locations owns bin definitions, quantities per bin, movement history, and audits. Display the bay's friendly name while retaining its stable internal code.

Orders and other apps use one shared rule for pick locations: warehouse bins first, then In Store. Preserve the recorded pick location after the last unit sells so the packer can still find it.

An audit must be reviewed before it changes inventory. Applying an audit records who approved it and checks whether sales or movements occurred after the count. If stock changed in the meantime, show the conflict instead of overwriting the newer quantity. Unidentified items remain flagged and do not block applying confirmed entries.

### Floor Listings

**Navigation:** Ready, Not ready, Live, Needs removal, Dropship.

- Show all channels for an item, with filters for eBay, Amazon, TikTok, Depop, Mercari, and the website.
- Include categories, channel-specific details, shipping policies, listing prices, and photo order.
- Include manual listing and delisting tasks for channels without an API.
- Keep dropship supplier catalog and publishing here. Dropship customer orders appear in Orders with a dropship label; supplier settings remain accessible from the Dropship section.

Listings owns marketplace listing records and channel-specific overrides. Changing a channel listing does not silently change the item's base asking price. Marketplace connections themselves are managed in Floor Home administration.

### Floor Register

**Navigation:** Sell, Receipts, Pickups.

- Scan items, build a cart, attach a customer, apply permitted discounts, take cash or Square payments, and print or email receipts.
- Show whether an item is reserved for an online order before adding it.
- Start an in-store return from a receipt, creating the same return record used by Orders.
- Let permitted staff hand over a pickup order through the same completion function used by Orders.

Register is the most sensitive app to interrupt. Keep its initial bundle small, preserve the cart across accidental navigation, and never reload it during payment. Retain existing manager approval for voids and discounts.

The register computer can be configured to open Register directly after sign-in. Clerks can still use the app switcher if their role permits it.

### Floor Numbers

**Navigation:** Overview, Sales, Profit, Expenses, Payouts, Tax, Books, Safe, Insights.

- Combine the current Numbers, Reports, Insights, and Safe screens under one app.
- Every financial total links back to the underlying sale, order, return, or item.
- Keep one definition for each financial metric, with Pacific time as the reporting time zone.
- Load spreadsheet and PDF export code only when the user exports.

Numbers owns expenses, commission rules, payouts, accounting periods, tax records, and cash reconciliation. It reads sales and operational records. Corrections to a sale go through an audited correction function.

Clerks who currently see their own commission or a limited safe balance retain only those limited views. Give them a **My pay** or **Safe** entry in Home, backed by restricted data functions, without showing them the full Numbers app.

## 5. Data ownership and transactions

Keep all existing tables in the current Supabase project. Assign each table one owning domain for maintenance. Ownership describes which code is responsible for changes; it does not require moving tables or creating separate databases.

| Domain | Main existing data |
|---|---|
| Floor Home | `stores`, `staff`, `portal_admins`, `store_settings`, `connections`, `events`, `floor_logs`, `desk_tickets` |
| Shared sales core | `sales`, `reservations` |
| Inventory | `units`, `photos`, `floor_products`, `store_manifests`, `receive_jobs`, `stock_movements` |
| Locations | `store_bays`, `store_locations`, `unit_location_stock`, `unit_location_moves`, `unit_pick_locations`, `location_audits` |
| Orders | `web_orders`, `web_order_items`, `channel_orders`, `web_order_labels`, `bundle_links`, `bundle_splits`, `returns` |
| Listings | `listings`, `ebay_drafts`, `unit_channel_categories`, `delist_tasks`, `channel_qty_outbox`, dropship catalog |
| Register | `sales` (shared sales core), `ticket_extras`, `card_charges`, `customers`, `store_cash_movements` |
| Numbers | `portal_expenses`, commission and payout tables, `books_*`, tax and withdrawal tables |

The companion file [floor-app-ownership.json](floor-app-ownership.json) maps current frontend files, database tables found in migrations, and Netlify functions to proposed owners. It is a starting inventory generated from the code and naming patterns; review the relevant entries when extracting each app.

### Operations that must remain one transaction

| Operation | Changes committed together |
|---|---|
| Receive stock | Create or increase inventory, record receiving, assign initial location |
| Sell online or at Register | Record sale, reduce inventory, update location quantities, save pick location, queue marketplace updates |
| Move stock | Reduce source bin, increase destination bin, record movement; total inventory stays the same |
| Cancel an unshipped order | Cancel order, restore inventory and location according to existing rules, record financial reversal |
| Complete a return | Record disposition, restock or write off item, record refund and commission effects |
| Apply an audit | Verify counts are still current, apply approved corrections, record audit history |

Keep these operations in existing PostgreSQL functions and triggers. Separate databases or independent services would make it possible for one part of a sale to succeed while another failed.

Marketplace calls happen after the database transaction through existing queues such as `channel_qty_outbox`, `delist_tasks`, and `alert_outbox`. Keep one scheduler for each job. Do not create separate eBay or Square synchronization jobs for each frontend app.

### Shared contracts

Create small TypeScript modules for the data passed between apps:

- `ItemSummary`: SKU, title, thumbnail, condition, pack quantity, state, quantity on hand, and locations.
- `LocationSummary`: stable location code, friendly bay name, row, bin, and quantity.
- `OrderSummary`: order ID, display number, channel, fulfillment stage, and item lines.
- `SaleSummary`: sale ID, channel, time, and permitted financial fields.

Use separate response types for clerk and financial views. Removing a cost field in the browser is insufficient; the server must omit it.

Keep existing RPC names during extraction. New or changed database functions should remain compatible with the previous frontend release, because installed phones may still run older code. Add new columns and functions first, switch callers next, and remove old ones only after the old frontend is retired.

### Refreshing data between apps

After a successful change, send a small invalidation message through `BroadcastChannel` to other open Floor apps on the same device. Include the record type and ID only. Other apps then refetch authorized data.

When an app becomes visible again, refetch its current screen. For changes made on other devices, use existing Supabase realtime subscriptions where available and polling as a fallback. The store network may block direct Supabase connections, so polling through the same-origin proxy must continue to work.

Never treat cached inventory or order data as authority for a sale, stock movement, or payment.

## 6. Login and permissions

Extract the existing sign-in and session loading from `App.tsx` into one shared provider. Preserve the current Supabase storage configuration so existing users remain signed in. Support both email login and clock number plus PIN.

Signing out signs the user out of all Floor apps in that browser context and clears local user data. If another app detects that the user changed, it clears its displayed data before loading the new user's information.

Preserve current access during the split:

| App | Admin / manager | Owner desk | Clerk |
|---|---|---|---|
| Home | All tasks and administration | Permitted tasks and account | Permitted tasks and account |
| Orders | Full | Current owner permissions | Packing and other currently allowed order work |
| Inventory | Full | Current inventory access | Browse and receive within current limits |
| Locations | Full | Current location access | View, move, and audit within current limits |
| Listings | Full | Preserve current access | Preserve any current limited access |
| Register | Full | Current register access | Checkout and permitted receipts |
| Numbers | Full, subject to existing restrictions | Current financial access | Only existing personal commission or limited safe access |

The exact current rules in `deskNav.ts`, `App.tsx`, `AppModeShell.tsx`, database policies, and server functions are the baseline. Before changing access, capture a test matrix for each role and page. The table above is a summary and does not grant additional permissions.

Later, replace name-based exceptions with explicit permissions stored per staff member. Keep the current exceptions working until that migration is verified.

Hiding an app from Home is only a navigation choice. Every database function and Netlify function must continue to enforce store and role permissions. A separate frontend bundle is not a security boundary.

Clerk guidance remains limited to clerks. Admins, managers, and owners can open any permitted screen directly without checklist popups.

## 7. Backend organization

Keep the existing Netlify functions site, function URLs, webhook URLs, and OAuth callback URLs. Changing those would require updating external services and would add risk without improving the staff experience.

Organize backend code logically by the same domains. Add ownership comments or a manifest first; move library files only when working in that area. Some existing functions span domains: `ebay-sync` and `amazon-sync`, for example, handle sales and listing updates. Mark these as shared integration workers and keep a single execution of each.

Each new backend feature should identify its owning domain in the pull request. Changes to shared sale, inventory, and return transactions run tests for every affected domain.

The public store website remains a separate application using its existing public views and checkout functions.

## 8. Offline behavior and devices

- Cache application files for startup, but do not cache private API responses in the service worker.
- Keep selling and receiving dependent on a live connection, as Floor does today.
- Allow unfinished drafts and audit counts to survive a lost connection on the device. Clearly mark them as unsent and submit them only after reconnection and validation.
- If the connection drops during a payment or label purchase, check the existing transaction's status before allowing a retry.

The current service worker stores every successful navigation under `/index.html`. With multiple apps, visiting Orders would overwrite the cached Home page. Change it to cache each app's HTML separately, keyed by app path, and return the matching app when offline. Keep one root service worker to coordinate updates.

Update the build's cache-clearing code as well. The current Vite configuration deletes all caches once for a given cache version. Any future cleanup must preserve unrelated storage and know about all app caches.

The store-phone kiosk can detect its mode from `?kiosk=1`. Persist that mode for the session and preserve it across app navigation, while continuing to support the existing user-agent detection. Test camera access, hardware scanners, printing, Square payments, and the Android back button on the actual store devices.

## 9. Release and rollback

Build and deploy all frontend apps together from the existing `release` branch. Separate bundles give users smaller, focused apps; a single deployment keeps versions compatible and avoids managing seven hosting sites.

Keep the current release rules: pull requests merge to `master`, and only the release workflow promotes to production. Update the Netlify build-ignore rule to include every new shared package and app directory.

Each app reports its app name and build SHA in errors and performance measurements. Extend the release smoke test to load every app entry and verify that each returns the correct HTML.

Add hosting rules in this order:

1. Existing API proxies.
2. Existing static files, including `/label-print.html`, icons, and assets.
3. Redirect each app path without a trailing slash to the trailing-slash version.
4. Serve the matching app's `index.html` for that app's paths.
5. Keep the existing root fallback for old Floor links.

Add no-cache headers for every app's HTML and manifest. Unknown paths within an app should show that app's not-found screen. Return an actual 404 response for missing JavaScript, CSS, and manifest files so a failed asset request does not return an HTML page.

### Switching users over

Use a per-app rollout setting stored in `store_settings`, with values `off`, `admin`, and `all`. Default every app to `off`.

- `off`: old Floor continues to show the existing screen.
- `admin`: admins can try the new app from Home.
- `all`: everyone with permission uses the new app, and old links redirect to it.

During transition, old and new screens call the same database functions. There is no duplicate business data and no data migration.

The root address continues to serve the old Home until the new Home is enabled. The new Home links to old screens for any app that has not been enabled. If a user opens a new app's direct URL after that app has been disabled, the new entry redirects to the corresponding old screen. Keep a mapping in both directions for every migrated page. If the rollout setting cannot be loaded, use the last known setting for that user; with no known setting, keep the existing screen available.

Preserve old URLs such as `/?page=orders`, `/?page=inventory&inventoryTab=receive`, and OAuth returns such as `/?ebay=1`. Handle authentication and OAuth callback parameters before redirecting. Keep legacy redirects permanently for bookmarks and printed links.

If an app has a problem, set its rollout to `off` to return users to the old screen. Keep the old screen available until the new app has completed at least one week of normal use. After that, remove the duplicate old screen in a cleanup release. A full deployment rollback continues to use the existing rollback workflow; database changes must remain backward compatible because that workflow does not roll back migrations.

## 10. Implementation plan

Estimates below are working days for one developer familiar with Floor, including tests. They are planning ranges, not delivery commitments. Continue normal bug fixes in the currently active version of each screen, and avoid redesigning a screen in the same pull request that first moves it.

| Phase | Work | Estimate | Completion criteria |
|---|---|---:|---|
| 0. Baseline | Record current permissions, routes, bundle sizes, and critical workflows | 1–2 days | Baseline tests and ownership map checked in |
| 1. Shared foundation | Extract session provider, shared header, app registry, routing, service worker changes, and rollout settings | 3–5 days | Home and an empty test entry load with the same login; existing Floor still works |
| 2. Orders pilot | Extract desktop and phone Orders and Returns | 3–5 days | Clerks complete picking, packing, shipping, pickup, and permitted return flows |
| 3. Locations | Extract bins, moves, and audits | 2–4 days | Moves and audits produce the same inventory results |
| 4. Inventory | Extract receiving, manifests, and item editing | 4–6 days | Receiving, photo checks, search, and item edits work on phone and desktop |
| 5. Register | Extract checkout and receipts | 3–4 days | Cash, Square, void, receipt, and pickup tests pass |
| 6. Listings | Extract marketplace and dropship screens | 3–5 days | Listing, editing, delisting, and connection flows work |
| 7. Numbers | Extract financial screens and data loading from `App.tsx` | 5–7 days | Reports match previous totals for the same periods |
| 8. Cleanup | Remove old shells, unused imports, and obsolete rollout switches | 2–3 days | All current pages have one implementation owner |

Total: approximately **26–41 working days**, or six to nine calendar weeks. The first useful release, Home plus Orders, should arrive after roughly **7–12 working days**.

Orders goes first because it is used frequently, has a clear workflow, and exercises links to Inventory, Locations, and Numbers. Numbers goes last because much of its logic is embedded in `App.tsx`.

### First pull requests

1. **Add the app registry and compatibility routes.** Review the initial registry included with this plan, extend tests to every legacy alias, and add reverse mappings for rollback. No visible change.
2. **Extract shared session and formatting code.** Move sign-in, access loading, and common formatting out of `App.tsx`. Keep both desktop and phone behavior unchanged.
3. **Extract small shared components.** Move `CaptureFileButton` out of `ReceivePanel.tsx`; create shared item summary, location display, scanner, and printing exports.
4. **Add multi-page builds and hosting.** Build Home and Orders entries, update service worker caching, and add bundle checks. Leave rollout disabled.
5. **Build Floor Home and the app switcher.** Enable for admins first. Link unmigrated apps back to their existing screens.
6. **Launch the Orders pilot.** Extract the commission data that `App.tsx` currently supplies to `OrdersPage.tsx`, connect desktop and phone screens, and enable the pilot for admins.
7. **Expand Orders to staff.** After two working days without blocking issues, enable it for clerks. Observe for a week before considering the pilot complete.

### Detailed Orders extraction

- Reuse `OrdersPage.tsx` for desktop and `AppOrders.tsx`, `AppOrderDetail.tsx`, and shipment components for phone during the first release.
- Move commission loading into an Orders data hook that loads only what the order screen needs. Clerks must not trigger financial queries.
- Replace imports of receiving internals with the shared capture component.
- Use shared location display and ordering functions.
- Preserve order stages from `orderStage.ts`, bundle behavior, pack photos, label checks, and clerk-only guidance.
- Add direct links for order and return IDs.
- After the pilot is stable, unify duplicated desktop and phone data loading. Keep separate layouts where the phone needs a simpler interaction.

## 11. Testing and acceptance

Every app must pass these checks before staff use it:

- Open directly, refresh, go back, and follow an old bookmark while signed in and signed out.
- Verify admin, owner, and clerk access, including direct URLs and restricted data.
- Check phone widths of 375 and 390 pixels, the store Android phone, and desktop. Ensure fixed buttons do not cover content.
- Complete the app's main workflow and verify the resulting database records in a test environment.
- Simulate a lost connection and an application update during unfinished work.
- Confirm that the app does not load unrelated large modules.

Run an end-to-end business test in a nonproduction environment:

1. Receive two units of an item in Inventory and place them in a warehouse bin.
2. List the item in Listings.
3. Import a marketplace order and verify that Orders shows the warehouse bin.
4. Sell the remaining unit in Register and verify that the marketplace listing is queued for removal.
5. Pack and ship the online order.
6. Return one unit, restock it, and verify its location.
7. Verify both sales, the refund, and resulting profit in Numbers.
8. Repeat the marketplace import and verify that it does not create a second sale.

Use mocked payment and marketplace services for automated tests. Reuse the existing unit tests and `scripts/agent-eyes.mjs` for mobile screenshots.

### Proposed performance targets

- Initial JavaScript below **500 KB compressed** for each operational app, with a goal of 300 KB after removing unnecessary dependencies.
- Shared header and Home below **200 KB compressed**.
- Main screen usable within **3 seconds** on the store phone under normal store Wi-Fi, measured at the 75th percentile.
- No increase in duplicate sales, failed checkouts, or inventory discrepancies attributable to the migration.

These are targets to measure, not current results. If an app exceeds its initial budget, identify the cause and either reduce it or record an explicit exception before rollout.

## 12. Risks and decisions

| Risk | Decision |
|---|---|
| Staff spend more time switching apps | Keep one default Floor icon, a common app switcher, and inline actions for common tasks |
| Shared code grows into another monolith | Use small shared exports and enforce dependency and bundle checks |
| Behavior changes during extraction | Move existing screens first; redesign in separate changes |
| Clerks gain access to financial data | Preserve server-side permissions and test each role |
| Old phones load mismatched files | Keep previous hashed assets available where possible, show safe update prompts, and maintain backward-compatible APIs |
| Duplicate marketplace jobs | Keep one backend and one scheduler |
| Migration stalls halfway | Each phase leaves a usable Floor; unmigrated pages remain accessible through Home |
| Multiple developers or agents edit the same files | Use small pull requests, one app per change, and update the ownership map with each move |

Do not adopt microservices, separate databases, or runtime microfrontends for this project. Reconsider separate backend deployments only if Floor gains several independent development teams or a workload that needs substantially different scaling.

The design also keeps future multi-store work possible by retaining `store_id` throughout. It does not attempt to fix all existing multi-store limitations during the app split.

## 13. What other businesses do

| Company | Relevant approach | Application to Floor |
|---|---|---|
| Shopify | Organized its large core application into business components and built Packwerk to enforce boundaries between them. Its point-of-sale product is a separate app focused on checkout. | Keep one repository and database, enforce boundaries in CI, and give Register a focused checkout experience. |
| Odoo | Presents Inventory, Sales, Point of Sale, Accounting, and other functions as separate apps launched from one menu, using shared business records. | Use Floor Home as the launcher and keep the same app switcher in every app. |
| Square | Combines a central dashboard with dedicated point-of-sale apps. Team permissions control access to functions and sensitive information such as unit cost. | Let the register computer open directly into Register, and manage permissions centrally. |
| Walmart | Brought several associate tools into Me@Walmart, giving store employees one entry point. Its warehouse and store workflows use scanning to identify and verify merchandise. | Keep one default Floor icon on phones, with separate task-focused apps inside it. |
| ShipBob | Combines inventory, receiving, orders, returns, and analytics in one merchant dashboard, with a shared timeline for each order. | Preserve a complete history for each item and order across apps. |
| ShipStation | Provides mobile picking workflows that verify items by barcode and track picking progress. | Give Orders a pick list sorted by bin and verify scanned items against the order. |
| thredUP | Processes secondhand goods through receiving, inspection, identification, photography, putaway, picking, and packing, using the same item identifier throughout. | Keep the Floor SKU as the permanent identifier from receiving through sale and return. |
| Vendoo | Maintains one inventory record and publishes it to multiple resale marketplaces, then delists other channels when an item sells. | Make Listings a separate app while retaining one central inventory and delisting process. |

Shopify and Square also illustrate the value of individual employee sign-in on shared checkout devices. Keep Floor's individual clerk logins so every sale and correction remains attributable to a person. Home summaries must apply the same financial permissions as Numbers.

The common pattern is to separate the screens people use for different jobs while keeping the underlying product, stock, and sales records connected. Walmart is also a useful warning against requiring staff to install and learn many unrelated apps.

Sources:

- [Shopify: Under Deconstruction](https://shopify.engineering/shopify-monolith)
- [Shopify: Enforcing modularity with Packwerk](https://shopify.engineering/enforcing-modularity-rails-apps-packwerk)
- [Shopify: Making point of sale reliable](https://shopify.engineering/making-shopify-point-of-sale-reliable)
- [Odoo: integrated business apps](https://www.odoo.com/ca_ES/blog/business-hacks-1/can-odoo-scale-with-your-growing-business-2586)
- [Shopify POS PINs](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/manage-your-shopify-pos-pin)
- [Square: team permissions](https://squareup.com/help/us/en/article/5822-employee-permissions)
- [Square: inventory management](https://squareup.com/help/us/en/article/6110-manage-inventory-with-the-retail-pos-app)
- [Walmart: Me@Walmart announcement](https://corporate.walmart.com/news/2021/06/03/walmart-unveils-all-in-one-associate-app-me-walmart-and-gives-740-000-associates-a-new-samsung-smartphone)
- [ShipBob fulfillment software](https://www.shipbob.com/fulfillment-software/)
- [ShipStation mobile picking](https://help.shipstation.com/hc/en-us/articles/49132708040347-Introduction-to-Mobile-Picking)
- [thredUP warehouse workflow](https://www.supplychain247.com/article/hanging_it_up_at_thredup)
- [Vendoo](https://www.vendoo.co/)

## 14. Free and open-source projects

**Recommendation: keep Floor's existing code and reuse small open-source libraries.** Floor already contains custom workflows for liquidation manifests, marketplace sales, commissions, warehouse bins, and the register. Replacing it with a general inventory or commerce system would require migrating data and rebuilding those workflows.

### Complete business systems

| Project | License | Assessment |
|---|---|---|
| [InvenTree](https://github.com/inventree/InvenTree) | MIT | Best reference for Locations. It separates parts from stock in locations and supports scanning items into bins, transferring stock, and counting. Floor previously experimented with InvenTree; that code remains under `legacy/`. Borrow its scanning workflow without migrating back to it. |
| [Odoo Community](https://github.com/odoo/odoo) | LGPL-3.0 | Best reference for a suite of apps with one launcher and shared data. Adopting the whole system would replace Floor's current React and Supabase architecture. |
| [ERPNext](https://github.com/frappe/erpnext) | GPL-3.0 | Useful reference for connecting stock movements, sales, purchasing, and accounting. Too broad to adopt for this split. |
| [Medusa](https://github.com/medusajs/medusa) | MIT core; separate license for enterprise materials | TypeScript commerce system with modular domains. Useful reference for defining boundaries between orders, inventory, and fulfillment. |
| [Saleor](https://github.com/saleor/saleor) | BSD-3-Clause | Commerce platform with a separate dashboard. Could inform the public store, but does not replace Floor's internal workflows. |
| [Vendure](https://github.com/vendurehq/vendure) | GPL-3.0 community edition or commercial license | Another modular commerce reference. No need to introduce it. |
| [OpenBoxes](https://github.com/openboxes/openboxes) | EPL-1.0 | Warehouse-oriented reference for receiving, locations, and stock movements. Borrow workflow ideas only. |
| [Open Source Point of Sale](https://github.com/opensourcepos/opensourcepos) | MIT | Reference for Register features such as receipts, customers, and checkout. Keep Floor's existing Register and Square integration. |
| [Metabase](https://github.com/metabase/metabase) | AGPL open-source edition; commercial enterprise edition | Floor already has a Metabase configuration in `infra/metabase/`. It can optionally provide extra internal analysis through the read-only reporting role. Keep daily financial work in Numbers. |
| [Apache Superset](https://github.com/apache/superset) | Apache-2.0 | Alternative analytics tool. Adds another service to operate, so defer unless reporting needs exceed Floor's built-in reports. |

### Libraries and development tools

| Project | License | Decision |
|---|---|---|
| [Vite multi-page builds](https://vite.dev/guide/build.html#multi-page-app) | MIT | **Use now.** Already installed and supports separate HTML entries in one build. |
| [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | MIT | **Add during the foundation phase** to detect forbidden imports and cycles in CI. |
| Existing zxing-wasm, bwip-js, pdf-lib, and ExcelJS | MIT | **Keep.** These already provide barcode scanning, barcode generation, PDF handling, and spreadsheets. Wrap scanning and printing in shared components and load heavy libraries when needed. |
| [Radix Primitives](https://github.com/radix-ui/primitives) | MIT | **Use selectively** if shared dialogs, menus, and tabs need accessible behavior. Preserve Floor's current visual style. |
| [shadcn/ui](https://github.com/shadcn-ui/ui) | MIT | Optional source of reusable components. Avoid a full visual rewrite during migration. |
| [TanStack Query](https://github.com/TanStack/query) | MIT | **Consider after the Orders pilot** for shared fetching, cache invalidation, and refresh behavior. Start with existing data functions to limit migration scope. |
| [Dexie](https://github.com/dexie/Dexie.js) | Apache-2.0 | **Use only if needed** for larger local drafts, especially photos. Existing browser storage is sufficient for small drafts. |
| [Playwright](https://github.com/microsoft/playwright) | Apache-2.0 | **Use for end-to-end tests.** Floor's existing mobile screenshot script already uses it. |
| [Vite PWA plugin](https://github.com/vite-pwa/vite-plugin-pwa) | MIT | Optional improvement for generating service-worker caches. The existing service worker can be corrected without adding this dependency. |
| [Turborepo](https://github.com/vercel/turborepo), [Nx](https://github.com/nrwl/nx) | MIT | Defer. Existing npm workspaces are enough; add build caching only if build times become a problem. |
| [Module Federation](https://github.com/module-federation/core) | MIT | Do not use for this project. Loading independently deployed frontend modules at runtime adds complexity that Floor does not need. |
| Shopify Polaris | — | Shopify's former React Polaris repository is archived. Use existing Floor styles and avoid starting a new dependency on that React library. |

Licenses were checked against the projects' GitHub repositories or installed package metadata. Recheck licenses when adding dependencies.

## 15. Prepared starting point

This branch includes:

- This architecture and migration plan.
- [Ownership map](floor-app-ownership.json), covering current frontend files, database tables, and backend functions.
- An initial [app registry and legacy-route translator](../../apps/admin/src/suite/appRegistry.ts), with [tests](../../apps/admin/src/suite/appRegistry.test.ts). It is disabled by default and is not imported by the running application.

The initial route translator preserves existing query parameters and leaves authentication callbacks in the original entry. When integrating it, apply the existing desktop rule that sends Reports → Sold to Receipts, and verify every integration callback before enabling redirects.

Run the starting tests with:

```bash
node --experimental-strip-types --test apps/admin/src/suite/appRegistry.test.ts apps/admin/src/navigation.test.ts
```

### Ready-to-use instructions for the first implementation task

> Start implementing the Floor app suite described in `docs/architecture/FLOOR-APPS.md`. Build the shared foundation and the Orders pilot, keeping all existing behavior and permissions. Use the existing repository, Supabase database, Netlify backend, and release process. Extract shared sign-in and the small capture component first. Add the Floor Home launcher and Orders entry behind a rollout setting that defaults to off. Preserve old links and the installed Floor app. Test desktop and phone layouts for admin, owner, and clerk access. Do not migrate or reset business data. Submit the changes for review without releasing them unless Paul requests a release.

## 16. Complete mapping of current pages

| Current page | Destination |
|---|---|
| Home, Tickets | Floor Home |
| Orders, Returns | Floor Orders |
| Inventory, Receive, Manifests | Floor Inventory |
| Locations, Audit | Floor Locations |
| Online, eBay, Amazon, TikTok, Depop, Mercari, Dropship catalog | Floor Listings |
| Register, Receipts | Floor Register |
| Live Sales, Numbers, Reports, Safe, Insights | Floor Numbers |
| Connections, Logs, Settings, Cameras | Floor Home → Administration |
