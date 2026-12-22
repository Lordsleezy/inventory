import type { SupabaseClient } from '@supabase/supabase-js';
import { compareBays, locationMenuLabel, type LocationChoice } from './locationPlace.ts';

export function locationCompare(a: string, b: string): number {
  const left = a.split('-').map(Number), right = b.split('-').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

function choiceForCode(code: string, choices: LocationChoice[]): LocationChoice {
  const hit = choices.find((location) => location.code === code);
  if (hit) return hit;
  const parts = locationParts(code);
  if (!parts) return { code, bay_no: 0, bay_name: null };
  const named = choices.find((location) => Number(location.bay_no) === parts.bay && String(location.bay_name || '').trim());
  return {
    code,
    bay_no: parts.bay,
    row_no: parts.row,
    bin_no: parts.bin,
    bay_name: named?.bay_name ?? null,
  };
}

/** Bay 1–15 first, then Old bays, then named spots. Falls back to the raw code when bay names are missing. */
export function orderLocationCompare(a: string, b: string, choices: LocationChoice[] = []): number {
  if (!choices.some((location) => String(location.bay_name || '').trim())) return locationCompare(a, b);
  const left = choiceForCode(a, choices);
  const right = choiceForCode(b, choices);
  const bay = compareBays(
    { bay_no: left.bay_no, bay_name: left.bay_name },
    { bay_no: right.bay_no, bay_name: right.bay_name },
  );
  if (bay) return bay;
  return locationCompare(a, b);
}

/** Pick location first when that unit is still stocked there. Otherwise Bay 1–15 before Old bays. */
export function orderPickCodes(codes: string[], choices: LocationChoice[] = [], pick?: string | null): string[] {
  const unique = [...new Set(codes.filter(Boolean))];
  unique.sort((a, b) => orderLocationCompare(a, b, choices));
  if (pick && unique.includes(pick)) return [pick, ...unique.filter((code) => code !== pick)];
  return unique;
}

export function locationParts(code?: string | null) {
  if (!code) return null;
  const [bay, row, bin] = code.split('-').map(Number);
  if (!Number.isFinite(bay) || !Number.isFinite(row)) return null;
  return { bay, row, bin: Number.isFinite(bin) ? bin : null, display: `BAY ${bay}`, slot: `R${row}${Number.isFinite(bin) ? `-B${bin}` : ''}` };
}

/** Order/shipment loc line. Prefers bay display names (Bay 2) over raw bay_no codes (20-2-1 → Bay 20). */
export function orderLocationLine(code?: string | null, choices: LocationChoice[] = []) {
  if (!code) return '';
  const hit = choices.find((location) => location.code === code);
  if (hit && String(hit.bay_name || '').trim()) return locationMenuLabel(hit).toUpperCase();
  const parts = locationParts(code);
  if (!parts) return '';
  // Codes keep the stable bay_no (often 19–33 for display Bay 1–15). Resolve the name from any row in that bay.
  const bayName = String(hit?.bay_name || '').trim()
    || String(choices.find((location) => Number(location.bay_no) === parts.bay && String(location.bay_name || '').trim())?.bay_name || '').trim();
  if (bayName) {
    return locationMenuLabel({
      code,
      bay_no: parts.bay,
      row_no: parts.row,
      bin_no: parts.bin,
      bay_name: bayName,
    }).toUpperCase();
  }
  return `${parts.display} · ${parts.slot}`.toUpperCase();
}

/** Attach store_bays.name onto bare store_locations rows. */
export async function loadLocationChoices(
  client: SupabaseClient,
  storeId: string,
): Promise<LocationChoice[]> {
  const { data: bayList } = await client.rpc('portal_bay_list');
  const fromRpc = ((bayList as { locations?: LocationChoice[] } | null)?.locations) || [];
  if (fromRpc.some((row) => String(row.bay_name || '').trim())) return fromRpc;
  const [{ data: bins }, { data: bays }] = await Promise.all([
    client.from('store_locations').select('code,bay_no,row_no,bin_no').eq('store_id', storeId).order('bay_no').order('row_no').order('bin_no'),
    client.from('store_bays').select('bay_no,name').eq('store_id', storeId),
  ]);
  const nameBy = Object.fromEntries((bays || []).map((bay) => [bay.bay_no, bay.name]));
  return (bins || []).map((bin) => ({
    ...bin,
    bay_name: nameBy[bin.bay_no] ?? null,
  })) as LocationChoice[];
}

export async function loadOrderLocations(client: SupabaseClient, storeId: string, skus: string[]) {
  const result: Record<string, string[]> = {};
  const unique = [...new Set(skus.filter((sku) => sku && sku !== 'UNMATCHED'))];
  const stockChunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 100) stockChunks.push(unique.slice(i, i + 100));
  const stockPages = await Promise.all(stockChunks.map(async (chunk) => {
    const { data, error } = await client.from('unit_location_stock')
      .select('sku,location_code').eq('store_id', storeId).in('sku', chunk);
    if (error) throw error;
    return data || [];
  }));
  for (const rows of stockPages) {
    for (const row of rows) (result[row.sku] ||= []).push(row.location_code);
  }
  const pickBy: Record<string, string> = {};
  const pickChunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 100) pickChunks.push(unique.slice(i, i + 100));
  const pickPages = await Promise.all(pickChunks.map(async (chunk) => {
    const { data, error } = await client.from('unit_pick_locations')
      .select('sku,location_code').eq('store_id', storeId).in('sku', chunk);
    if (error) throw error;
    return data || [];
  }));
  for (const rows of pickPages) {
    for (const row of rows) {
      pickBy[row.sku] = row.location_code;
      if (!result[row.sku]?.length) result[row.sku] = [row.location_code];
    }
  }
  const moved = unique.filter(sku => !result[sku]?.length);
  const moveChunks: string[][] = [];
  for (let i = 0; i < moved.length; i += 100) moveChunks.push(moved.slice(i, i + 100));
  const movePages = await Promise.all(moveChunks.map(async (chunk) => {
    const { data, error } = await client.from('unit_location_moves')
      .select('sku,to_location,moved_at').eq('store_id', storeId).in('sku', chunk)
      .order('moved_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }));
  for (const rows of movePages) {
    for (const row of rows) if (!result[row.sku]?.length) result[row.sku] = [row.to_location];
  }
  const choices = await loadLocationChoices(client, storeId);
  for (const sku of Object.keys(result)) result[sku] = orderPickCodes(result[sku], choices, pickBy[sku]);
  return result;
}
