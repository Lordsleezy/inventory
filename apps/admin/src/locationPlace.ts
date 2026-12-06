import { digitsOnly, normalizeUpc, UPC_NOT_APPLICABLE, upcValidationMessage, upcVariants } from './upcValidate.ts';

export type LocationAllocation = { location_code: string; quantity: number };
export type LocationMovePlan = { from: string | null; to: string | null; quantity: number };

/** Spoken location. Codes stay `bay-row-bin`; a missing bin is the floor spot. */
export function locationPhrase(code?: string | null) {
  const [bay, row, bin] = String(code || '').split('-');
  if (!bay || !row || !Number.isFinite(Number(bay)) || !Number.isFinite(Number(row))) return code || '';
  if (!bin) return `Bay ${bay} · Row ${row} · Floor`;
  return `Bay ${bay} · Row ${row} · Bin ${bin}`;
}

export type LocationChoice = {
  code: string;
  bay_no?: number;
  row_no?: number;
  bin_no?: number | null;
  bay_name?: string | null;
};

/** A named bay keeps its name. Numbered bays stay "Bay 4". */
export function bayTitle(bayNo: number, name?: string | null) {
  const trimmed = (name || '').trim();
  return trimmed || `Bay ${bayNo}`;
}

/** Menu text. A named floor spot is just the name. */
export function locationMenuLabel(loc: LocationChoice): string {
  const name = loc.bay_name?.trim();
  const row = loc.row_no;
  const bin = loc.bin_no;
  if (name && row === 1 && bin == null) return name;
  if (name && row != null) {
    if (bin == null) return `${name} · Row ${row} · Floor`;
    return `${name} · R${row}-B${bin}`;
  }
  if (loc.bay_no != null && row != null) {
    return `Bay ${loc.bay_no} · R${row}${bin == null ? '' : `-B${bin}`}`;
  }
  return locationPhrase(loc.code) || loc.code;
}

/** Bay 1–15 first, then Old 1, then other names, then unnamed bays. */
export function bayDisplayRank(name?: string | null, bayNo = 0): [number, number, number] {
  const trimmed = (name || '').trim();
  const bayN = /^bay\s+(\d+)$/i.exec(trimmed);
  if (bayN) return [0, Number(bayN[1]), bayNo];
  const oldN = /^old\s+(\d+)$/i.exec(trimmed);
  if (oldN) return [1, Number(oldN[1]), bayNo];
  if (trimmed) return [2, bayNo, bayNo];
  return [3, bayNo, bayNo];
}

export function compareBays(
  a: { bay_no?: number; name?: string | null; bay_name?: string | null },
  b: { bay_no?: number; name?: string | null; bay_name?: string | null },
) {
  const left = bayDisplayRank(a.name ?? a.bay_name, a.bay_no ?? 0);
  const right = bayDisplayRank(b.name ?? b.bay_name, b.bay_no ?? 0);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** Spoken slot using the bay's display name, not the number stored in the code. */
export function slotPhrase(bayNo: number, name: string | null | undefined, rowNo: number, binNo: number | null) {
  const title = bayTitle(bayNo, name);
  if (binNo == null) return `${title} · Row ${rowNo} · Floor`;
  return `${title} · Row ${rowNo} · Bin ${binNo}`;
}

export function slotCompact(bayNo: number, name: string | null | undefined, rowNo: number, binNo: number | null) {
  const title = bayTitle(bayNo, name);
  if (binNo == null) return `${title} R${rowNo} · Floor`;
  return `${title} R${rowNo}·B${binNo}`;
}

export function layoutSummary(rowBins: number[]) {
  const rows = rowBins.length;
  if (!rows) return 'no rows';
  const same = rowBins.every((count) => count === rowBins[0]);
  if (same && rowBins[0] === 0) return `${rows} floor row${rows === 1 ? '' : 's'}`;
  if (same && rowBins[0] > 0) return `${rows} rows × ${rowBins[0]} bins`;
  return `${rows} rows`;
}

/** Rows the destination has that the source bay does not. */
export function openRowsNote(fromRows: number, toRows: number, toName: string) {
  if (toRows <= fromRows) return '';
  const start = fromRows + 1;
  if (start === toRows) return `Row ${start} in ${toName} stays open.`;
  return `Rows ${start}–${toRows} in ${toName} stay open.`;
}

/** Bay 1–15, then Old bays, then other names, then walking order inside a bay. */
export function sortLocationChoices<T extends LocationChoice>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const bay = compareBays(
      { bay_no: a.bay_no, bay_name: a.bay_name },
      { bay_no: b.bay_no, bay_name: b.bay_name },
    );
    if (bay) return bay;
    const row = (a.row_no || 0) - (b.row_no || 0);
    if (row) return row;
    return (a.bin_no || 0) - (b.bin_no || 0);
  });
}

export type ScanCandidate = { sku: string; title: string; upc?: string | null };

/** Barcode forms to try when the location box is handed a UPC. A short SKU stays a SKU. */
export function upcScanKeys(raw: string): string[] {
  const code = String(raw ?? '').trim();
  if (!code || /\s/.test(code)) return [];
  const normalized = normalizeUpc(code);
  if (normalized.ok) return upcVariants(normalized.upcA || digitsOnly(code), normalized);
  const digits = digitsOnly(code);
  if (digits.length >= 8 && digits === code) return [digits];
  return [];
}

/** One in-stock SKU is used. Several SKUs on the same UPC have to be picked. An exact SKU wins. */
export function resolveLocationCode(raw: string, candidates: ScanCandidate[]) {
  const code = String(raw ?? '').trim();
  const exact = candidates.find((row) => row.sku === code);
  if (exact) return { action: 'use' as const, sku: exact.sku };
  const keys = new Set(upcScanKeys(code));
  if (!keys.size) return { action: 'miss' as const, upc: false };
  const hits = new Map<string, ScanCandidate>();
  for (const row of candidates) {
    const upc = String(row.upc || '').trim();
    if (upc && keys.has(upc)) hits.set(row.sku, row);
  }
  const choices = [...hits.values()].sort((a, b) => a.sku.localeCompare(b.sku, undefined, { numeric: true }));
  if (choices.length === 1) return { action: 'use' as const, sku: choices[0].sku };
  if (choices.length > 1) return { action: 'pick' as const, choices };
  return { action: 'miss' as const, upc: true };
}

/** A typed SKU with no barcode yet. A scanned UPC is already the barcode, so it does not ask. */
export function skuMissingUpc(raw: string, candidates: ScanCandidate[]) {
  const code = String(raw ?? '').trim();
  if (!code || upcScanKeys(code).length) return null;
  const row = candidates.find((item) => item.sku === code);
  if (!row || String(row.upc || '').trim()) return null;
  return { sku: row.sku, title: row.title || '' };
}

/** A real barcode on the item. "Does not apply" is not a barcode, so the location box still asks. */
export function barcodeOnUnit(unit: { upc?: unknown } | null | undefined): 'missing' | 'set' {
  const upc = String(unit?.upc ?? '').trim();
  if (!upc || /^(does not apply|n\/?a)$/i.test(upc)) return 'missing';
  return 'set';
}

/**
 * Ask before the SKU is put in a bay.
 * `missing` means the inventory item was found and no barcode is stored on it, even when
 * the quick list missed the row or the item is marked Does not apply. `unknown` only asks
 * when that list already showed a blank UPC.
 */
export function shouldAskForUpc(raw: string, candidates: ScanCandidate[], detail: 'missing' | 'set' | 'unknown') {
  const code = String(raw ?? '').trim();
  if (!code) return false;
  const exact = candidates.find((row) => row.sku === code);
  if (exact && barcodeOnUnit(exact) === 'set') return false;
  if (detail === 'set') return false;
  if (detail === 'missing') return true;
  if (!exact && upcScanKeys(code).length) return false;
  return Boolean(exact && barcodeOnUnit(exact) === 'missing');
}

/** Barcode to store on the item. A bad scan stays on the prompt. No UPC is a real choice. */
export function upcToStore(raw: string, none = false): { ok: true; upc: string } | { ok: false; message: string } {
  if (none) return { ok: true, upc: UPC_NOT_APPLICABLE };
  const message = upcValidationMessage(raw);
  if (message) return { ok: false, message };
  const normalized = normalizeUpc(raw);
  const digits = digitsOnly(raw);
  const upc = digits.length === 13 ? normalized.ean13
    : digits.length === 14 ? normalized.gtin14
    : normalized.upcA;
  return { ok: true, upc: upc || digits };
}

export function unitsLabel(count: number) {
  const n = Math.max(0, Number(count) || 0);
  return `${n} unit${n === 1 ? '' : 's'}`;
}

/**
 * Put `quantity` into `target` by moving units that already sit in another bin
 * first, then taking the rest from unassigned stock. Never adds a second copy.
 */
export function planPlaceInBin(
  onHand: number,
  allocations: LocationAllocation[],
  target: string,
  quantity: number,
): LocationMovePlan[] {
  if (!target) throw new Error('Choose a bin.');
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error('Enter how many are going into this bin.');
  const assigned = allocations.reduce((sum, row) => sum + row.quantity, 0);
  const loose = Math.max(0, onHand - assigned);
  const elsewhere = allocations.filter((row) => row.location_code !== target);
  const available = elsewhere.reduce((sum, row) => sum + row.quantity, 0) + loose;
  if (quantity > available) {
    const here = allocations.find((row) => row.location_code === target)?.quantity ?? 0;
    if (here > 0 && available === 0) throw new Error('Those units are already in this bin.');
    throw new Error('Not enough stock outside this bin.');
  }
  const moves: LocationMovePlan[] = [];
  let left = quantity;
  for (const row of elsewhere) {
    if (left <= 0) break;
    const take = Math.min(left, row.quantity);
    if (take > 0) {
      moves.push({ from: row.location_code, to: target, quantity: take });
      left -= take;
    }
  }
  if (left > 0) moves.push({ from: null, to: target, quantity: left });
  return moves;
}

/** Take `quantity` off the shelf. Sources are the bins that currently hold it. */
export function planUnassign(allocations: LocationAllocation[], quantity: number): LocationMovePlan[] {
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error('Enter how many to unassign.');
  const assigned = allocations.reduce((sum, row) => sum + row.quantity, 0);
  if (assigned < 1) throw new Error('Nothing is assigned to a bin yet.');
  if (quantity > assigned) throw new Error('Not enough stock is in a bin.');
  const moves: LocationMovePlan[] = [];
  let left = quantity;
  for (const row of allocations) {
    if (left <= 0) break;
    const take = Math.min(left, row.quantity);
    if (take > 0) {
      moves.push({ from: row.location_code, to: null, quantity: take });
      left -= take;
    }
  }
  return moves;
}

/** Split a typed or pasted list into unique SKUs, keeping the first spelling. */
export function parseBulkSkus(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const sku = part.trim();
    if (!sku) continue;
    const key = sku.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sku);
  }
  return out;
}

export function addBulkSkus(existing: string[], raw: string): string[] {
  const seen = new Set(existing.map((sku) => sku.toLowerCase()));
  const next = [...existing];
  for (const sku of parseBulkSkus(raw)) {
    const key = sku.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(sku);
  }
  return next;
}

/** Location code for a chosen bay, row, and bin. A floor row has no bin number. */
export function slotTagCode(bayNo: number, rowNo: number, binCount: number, binNo: number | null): string {
  if (!Number.isInteger(bayNo) || bayNo < 1) throw new Error('Choose a bay.');
  if (!Number.isInteger(rowNo) || rowNo < 1) throw new Error('Choose a row.');
  if (binCount === 0) return `${bayNo}-${rowNo}`;
  if (binNo == null || !Number.isInteger(binNo) || binNo < 1 || binNo > binCount) throw new Error('Choose a bin.');
  return `${bayNo}-${rowNo}-${binNo}`;
}

/** First slot in the bay. A floor row has no bins, so the code is bay-row. */
export function bayTagCode(bayNo: number, rowBins: number[]): string {
  if (!rowBins.length) throw new Error('That bay has no rows.');
  const bins = rowBins[0];
  return slotTagCode(bayNo, 1, bins, bins === 0 ? null : 1);
}

export type BulkUpcAsk = { sku: string; title: string; value: string; target?: 'scan' | 'bulk' };

export type BulkTagDraft = {
  draft: string;
  bay: string;
  row: string;
  bin: string;
  skus: string[];
  ask: BulkUpcAsk | null;
};

export type BulkTagMemory = {
  session: string | null;
  local: string | null;
  /** Session cookie still present. A full app restart drops it. */
  sessionLive: boolean;
};

function parseBulkTagDraft(raw: string | null): BulkTagDraft | null {
  if (!raw) return null;
  try {
    const body = JSON.parse(raw) as Partial<BulkTagDraft>;
    const skus = Array.isArray(body.skus) ? body.skus.map((sku) => String(sku).trim()).filter(Boolean) : [];
    const draft = String(body.draft ?? '');
    const bay = String(body.bay ?? '');
    const row = String(body.row || '1');
    const bin = String(body.bin || '1');
    const askBody = body.ask;
    const askSku = askBody && String(askBody.sku || '').trim();
    const askTarget = askBody?.target === 'scan' || askBody?.target === 'bulk' ? askBody.target : undefined;
    const ask = askSku
      ? { sku: askSku, title: String(askBody?.title || ''), value: String(askBody?.value || ''), ...(askTarget ? { target: askTarget } : {}) }
      : null;
    if (!skus.length && !draft.trim() && !bay && !ask) return null;
    return { draft, bay, row, bin, skus, ask };
  } catch {
    return null;
  }
}

/** The open tab wins. After a phone reload, the copy survives only for this app session. */
export function readBulkTagDraft(memory: BulkTagMemory): BulkTagDraft | null {
  const fromSession = parseBulkTagDraft(memory.session);
  if (fromSession) return fromSession;
  if (!memory.sessionLive) return null;
  return parseBulkTagDraft(memory.local);
}

/** An empty form drops both copies. Anything typed keeps a session copy and a reload copy. */
export function writeBulkTagDraft(memory: BulkTagMemory, draft: BulkTagDraft): BulkTagMemory {
  const saved = parseBulkTagDraft(JSON.stringify(draft));
  if (!saved) return { session: null, local: null, sessionLive: memory.sessionLive };
  const raw = JSON.stringify(saved);
  return { session: raw, local: raw, sessionLive: true };
}

const BULK_TAG_KEY = 'floor:location-bulk-tag';
const BULK_TAG_COOKIE = 'floor_loc_bulk_session';

function bulkTagMemory(): BulkTagMemory {
  return {
    session: sessionStorage.getItem(BULK_TAG_KEY),
    local: localStorage.getItem(BULK_TAG_KEY),
    sessionLive: document.cookie.split(';').some((part) => part.trim().startsWith(`${BULK_TAG_COOKIE}=`)),
  };
}

function storeBulkTagMemory(memory: BulkTagMemory) {
  if (memory.session == null) sessionStorage.removeItem(BULK_TAG_KEY);
  else sessionStorage.setItem(BULK_TAG_KEY, memory.session);
  if (memory.local == null) localStorage.removeItem(BULK_TAG_KEY);
  else localStorage.setItem(BULK_TAG_KEY, memory.local);
  if (memory.sessionLive && !document.cookie.split(';').some((part) => part.trim().startsWith(`${BULK_TAG_COOKIE}=`))) {
    document.cookie = `${BULK_TAG_COOKIE}=1; Path=/; SameSite=Lax`;
  }
}

export function loadBulkTagDraft(): BulkTagDraft | null {
  try {
    const memory = bulkTagMemory();
    const draft = readBulkTagDraft(memory);
    if (!memory.sessionLive) localStorage.removeItem(BULK_TAG_KEY);
    return draft;
  } catch {
    return null;
  }
}

export function saveBulkTagDraft(draft: BulkTagDraft) {
  try {
    storeBulkTagMemory(writeBulkTagDraft(bulkTagMemory(), draft));
  } catch {
    /* private mode still keeps the form until this page closes */
  }
}

/** A smaller layout is refused while a removed slot still holds units. */
export function layoutBlocked(
  bayNo: number,
  nextRows: number[],
  locations: { bay_no: number; row_no: number; bin_no: number | null; code: string; stock: number }[],
) {
  for (const loc of locations) {
    if (loc.bay_no !== bayNo || loc.stock <= 0) continue;
    const bins = nextRows[loc.row_no - 1];
    const held = unitsLabel(loc.stock);
    if (bins == null) return `Row ${loc.row_no} still has ${held}. Move them before removing the row.`;
    if (bins === 0 && loc.bin_no != null) return `Bin ${loc.code} still has ${held}. Move them before making this a floor row.`;
    if (bins > 0 && (loc.bin_no == null || loc.bin_no > bins)) return `Bin ${loc.code} still has ${held}. Move them before removing it.`;
  }
  return null;
}
