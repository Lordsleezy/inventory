/** Plan remapping stock from one bay/bin layout onto another. */

export type ReassignLocation = {
  code: string;
  bay_no: number;
  row_no?: number;
  bin_no?: number | null;
  stock: number;
};

export type ReassignPair = {
  from: string;
  to: string;
  stock: number;
};

export type ReassignBlocked = {
  code: string;
  stock: number;
  reason: 'destination_missing' | 'same_bay' | 'same_bin';
};

/** Rewrite `fromBay-row[-bin]` onto `toBay-row[-bin]`. */
export function remapBayCode(code: string, fromBay: number, toBay: number): string | null {
  const parts = String(code || '').split('-');
  if (parts.length < 2 || parts.length > 3) return null;
  if (Number(parts[0]) !== fromBay) return null;
  if (!Number.isInteger(fromBay) || !Number.isInteger(toBay) || toBay < 1) return null;
  return [String(toBay), ...parts.slice(1)].join('-');
}

/**
 * Whole-bay remap: same row and bin on the destination bay.
 * `overrides` lets a line land on any real bin when that slot does not exist.
 */
export function planBayReassign(
  fromBay: number,
  toBay: number,
  locations: ReassignLocation[],
  overrides: Record<string, string> = {},
): { pairs: ReassignPair[]; blocked: ReassignBlocked[] } {
  if (!Number.isInteger(fromBay) || !Number.isInteger(toBay) || fromBay < 1 || toBay < 1) {
    return { pairs: [], blocked: [] };
  }
  if (fromBay === toBay) {
    return { pairs: [], blocked: [{ code: String(fromBay), stock: 0, reason: 'same_bay' }] };
  }
  const destCodes = new Set(
    locations.filter((row) => row.bay_no === toBay).map((row) => row.code),
  );
  const known = new Set(locations.map((row) => row.code));
  const pairs: ReassignPair[] = [];
  const blocked: ReassignBlocked[] = [];
  for (const loc of locations) {
    if (loc.bay_no !== fromBay) continue;
    const stock = Number(loc.stock || 0);
    if (stock < 1) continue;
    const chosen = String(overrides[loc.code] || '').trim();
    const rewritten = remapBayCode(loc.code, fromBay, toBay);
    const to = chosen || rewritten || '';
    const mapped = Boolean(to) && to !== loc.code && known.has(to) && (Boolean(chosen) || destCodes.has(to));
    if (!mapped) {
      blocked.push({ code: loc.code, stock, reason: 'destination_missing' });
      continue;
    }
    pairs.push({ from: loc.code, to, stock });
  }
  return { pairs, blocked };
}

/** One bin → another bin (or floor spot). */
export function planBinReassign(
  fromCode: string,
  toCode: string,
  stock: number,
): { pair: ReassignPair | null; blocked: ReassignBlocked | null } {
  const from = String(fromCode || '').trim();
  const to = String(toCode || '').trim();
  const qty = Number(stock || 0);
  if (!from || !to) return { pair: null, blocked: null };
  if (from === to) return { pair: null, blocked: { code: from, stock: qty, reason: 'same_bin' } };
  if (qty < 1) return { pair: null, blocked: null };
  return { pair: { from, to, stock: qty }, blocked: null };
}

export function reassignTotals(pairs: ReassignPair[]) {
  return {
    bins: pairs.length,
    units: pairs.reduce((sum, row) => sum + Number(row.stock || 0), 0),
  };
}

/** Payload for portal_reassign_location_stock. */
export function reassignRpcPairs(pairs: ReassignPair[]) {
  return pairs.map((row) => ({ from: row.from, to: row.to }));
}

export function wholeBayButton(plan: { pairs: ReassignPair[]; blocked: ReassignBlocked[] }) {
  if (plan.blocked.some((row) => row.reason === 'same_bay')) {
    return { disabled: true, label: 'Pick two different bays' };
  }
  const missing = plan.blocked.filter((row) => row.reason === 'destination_missing').length;
  if (missing > 0) {
    return { disabled: true, label: `Pick a bin for ${missing} line${missing === 1 ? '' : 's'} to continue` };
  }
  const totals = reassignTotals(plan.pairs);
  if (!totals.bins) return { disabled: true, label: 'Nothing to move' };
  const bins = `${totals.bins} bin${totals.bins === 1 ? '' : 's'}`;
  const units = `${totals.units} unit${totals.units === 1 ? '' : 's'}`;
  return { disabled: false, label: `Move ${bins} · ${units}` };
}
