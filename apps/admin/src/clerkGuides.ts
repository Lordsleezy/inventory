/** Floor clerk job guides — clear, professional, step-by-step. */

export type ClerkGuideStep = { title: string; body: string };

export type ClerkGuideId =
  | 'orders'
  | 'inventory'
  | 'locations'
  | 'register'
  | 'tickets'
  | 'order_pack';

export type ClerkGuide = {
  id: ClerkGuideId;
  headline: string;
  sub: string;
  continueLabel: string;
  steps: ClerkGuideStep[];
};


const SKIP_PREFIX = 'floor:clerk-guide-skip:';

/** Local calendar day YYYY-MM-DD. */
export function clerkGuideDayKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isClerkGuideSkippedToday(id: ClerkGuideId, now = new Date()) {
  try {
    return localStorage.getItem(SKIP_PREFIX + id) === clerkGuideDayKey(now);
  } catch {
    return false;
  }
}

export function setClerkGuideSkippedToday(id: ClerkGuideId, now = new Date()) {
  try {
    localStorage.setItem(SKIP_PREFIX + id, clerkGuideDayKey(now));
  } catch {
    /* private mode */
  }
}

const TICKETS_TIP: ClerkGuideStep = {
  title: 'If you have any issues',
  body: 'Navigate to the Tickets tab and submit a ticket.',
};

export const ORDERS_GUIDE: ClerkGuide = {
  id: 'orders',
  headline: 'Read before fulfilling orders',
  sub: 'How we pick, weigh, label, pack, and hand off every shipment',
  continueLabel: 'I understand — open Orders',
  steps: [
    {
      title: '1. Know the stages',
      body: 'Every ship order moves in this order: Verify weight → Needs label (admin) → To ship → Packaged → Shipped. Do not skip ahead.',
    },
    {
      title: '2. Verify weight — pull the item',
      body: 'Open the order. Note the SKU, title, and location. Go to that bay or bin and bring only that item. Confirm it matches the order before you weigh.',
    },
    {
      title: '3. Verify weight — weigh and submit',
      body: 'Weigh the item as Floor asks. Enter the weight carefully. When weight is saved, the order goes to Needs label for an administrator.',
    },
    {
      title: '4. Needs label — admin only',
      body: 'An administrator buys or uploads the shipping label. When the label is ready, the order moves to To ship.',
    },
    {
      title: '5. To ship — do these two steps first',
      body: 'Before photos, video, or boxing: (1) Get the item in hand. (2) Print the shipping label for this order only. Do not pack until both are done.',
    },
    {
      title: '6. To ship — test and document',
      body: 'Power on or operate the product so you know it works. Take clear photos. Record a short video of it working. If the channel requires a pack proof photo, capture that too.',
    },
    {
      title: '7. To ship — pack for transit',
      body: 'Choose a box or bag that fits. The item must not shift or rattle. Pad it so it can survive drops and rough handling. Seal every seam — tape boxes fully; close bags securely.',
    },
    {
      title: '8. To ship — label and mark packaged',
      body: 'Affix the label flat so the barcode can be scanned. Enter your initials and tap Packaged. The order moves to Packaged.',
    },
    {
      title: '9. Packaged → Shipped',
      body: 'When a courier run or mail drop is ready, open Packaged. Sign each shipment out to Shipped as it leaves. Do not mark Shipped early.',
    },
    {
      title: '10. Order problems',
      body: 'Wrong item, missing unit, damaged goods, label trouble, or anything unsafe: stop. Do not guess.',
    },
    TICKETS_TIP,
  ],
};

/** Shown when opening a To ship order — must acknowledge before packing actions. */
export const ORDER_PACK_GUIDE: ClerkGuide = {
  id: 'order_pack',
  headline: 'Before you pack this order',
  sub: 'Complete these steps in order — the first two are required first',
  continueLabel: 'Ready to pack',
  steps: [
    {
      title: '1. Get the item (required first)',
      body: 'Physically pick up the item for this order. Confirm SKU and condition match what the customer bought.',
    },
    {
      title: '2. Print the label (required first)',
      body: 'Print the shipping label for this order only. Keep it with the item. Do not use another order’s label.',
    },
    {
      title: '3. Test that it works',
      body: 'Operate the product. If it fails or looks wrong, stop. Do not ship a bad unit.',
    },
    {
      title: '4. Photos and working video',
      body: 'Take clear photos of the item. Record a short video showing it working. Add any required pack proof for the channel.',
    },
    {
      title: '5. Pack securely',
      body: 'No wiggle room. Enough padding for a rough ride. Tape or seal every opening. Label barcode readable and not folded over an edge.',
    },
    {
      title: '6. Mark packaged',
      body: 'When the box is closed and labeled, enter your initials and mark Packaged.',
    },
    TICKETS_TIP,
  ],
};

export const INVENTORY_GUIDE: ClerkGuide = {
  id: 'inventory',
  headline: 'Read before using Inventory',
  sub: 'Find units, open details, and keep stock accurate',
  continueLabel: 'I understand — open Inventory',
  steps: [
    {
      title: '1. What this tab is for',
      body: 'Inventory is the live list of units on hand. Use it to look up a SKU, check location, photos, and status — not to invent stock.',
    },
    {
      title: '2. Search first',
      body: 'Search by SKU, title, or UPC when you can. Open one item at a time so you do not mix units.',
    },
    {
      title: '3. Trust the location field',
      body: 'If Floor shows a bay or bin, go there. If the item is not there, do not mark it found elsewhere without updating location.',
    },
    {
      title: '4. Photos and details',
      body: 'Use the item screen to confirm you have the right product. Clerks: follow store rules before changing price, DNS, or listing fields.',
    },
    {
      title: '5. Receiving new stock',
      body: 'New units go through Receive — not by editing an old SKU into something else.',
    },
    TICKETS_TIP,
  ],
};

export const LOCATIONS_GUIDE: ClerkGuide = {
  id: 'locations',
  headline: 'Read before using Locations',
  sub: 'Bays, bins, and putting items away correctly',
  continueLabel: 'I understand — open Locations',
  steps: [
    {
      title: '1. Purpose',
      body: 'Locations map where every unit lives on the floor. Accurate bins save time on every order and audit.',
    },
    {
      title: '2. Put-away',
      body: 'After receive or a move, place the item in the bin Floor shows — or assign the bin you actually used before you walk away.',
    },
    {
      title: '3. Moves',
      body: 'If you relocate an item, update the location in Floor the same trip. Do not leave “ghost” stock in the old bin.',
    },
    {
      title: '4. Do not invent bins',
      body: 'Only use bays and bins that exist in Floor. Ask an administrator before creating structure changes.',
    },
    TICKETS_TIP,
  ],
};

export const REGISTER_GUIDE: ClerkGuide = {
  id: 'register',
  headline: 'Read before using Register',
  sub: 'Ring sales cleanly and escalate money issues',
  continueLabel: 'I understand — open Register',
  steps: [
    {
      title: '1. Purpose',
      body: 'Register is for in-store sales. Scan or add the correct SKU, confirm price and qty, then take payment.',
    },
    {
      title: '2. Right item every time',
      body: 'Match the physical product to the SKU on screen before you charge. If it will not scan, do not invent a line — use a Can’t scan ticket.',
    },
    {
      title: '3. Voids and refunds',
      body: 'Do not void or refund on your own unless store policy says you may. Ask an administrator when unsure.',
    },
    {
      title: '4. Cash and drawers',
      body: 'Follow house rules for cash. Shortages and overages get reported — never “fix” the drawer quietly.',
    },
    TICKETS_TIP,
  ],
};

export const TICKETS_GUIDE: ClerkGuide = {
  id: 'tickets',
  headline: 'Welcome to Tickets',
  sub: 'If you have an issue with anything, please submit a ticket',
  continueLabel: 'I understand — open Tickets',
  steps: [
    {
      title: '1. Can’t scan',
      body: 'If you are having trouble inventorying an item, create a Can’t scan ticket.',
    },
    {
      title: '2. Technical',
      body: 'If you are having a software glitch or error, create a Technical ticket.',
    },
    {
      title: '3. Order issue',
      body: 'If you are having an issue with an order, create an Order issue ticket.',
    },
    {
      title: '4. Other',
      body: 'For any other issues, select Other.',
    },
    {
      title: '5. My tickets',
      body: 'Your submitted tickets stay under My tickets. You can see when each one is resolved. After it is resolved, send a follow-up if you still need help.',
    },
  ],
};

export function clerkGuideById(id: ClerkGuideId): ClerkGuide {
  switch (id) {
    case 'orders': return ORDERS_GUIDE;
    case 'inventory': return INVENTORY_GUIDE;
    case 'locations': return LOCATIONS_GUIDE;
    case 'register': return REGISTER_GUIDE;
    case 'tickets': return TICKETS_GUIDE;
    case 'order_pack': return ORDER_PACK_GUIDE;
    default: return ORDERS_GUIDE;
  }
}
