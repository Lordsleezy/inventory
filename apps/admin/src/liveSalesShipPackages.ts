import type { SupabaseClient } from '@supabase/supabase-js';
import {
  channelMayNeedShipLabel,
  isRealLabelShipSource,
  type ShipEstimateSettings,
  type ShipPackage,
} from './cheapestShipEstimate.ts';

type DimRow = {
  sku: string;
  package_length_in: number | null;
  package_width_in: number | null;
  package_height_in: number | null;
  package_weight_lb: number | null;
};

/** SKUs that still need a cheapest-label estimate (no bought label yet). */
export function skusNeedingShipEstimate(
  lines: { sku?: string | null; channel?: string | null; ship_cost_source?: string | null; ship_cost_cents?: number | null; baked_ship_cents?: number | null }[],
): string[] {
  const out = new Set<string>();
  for (const line of lines) {
    if (!channelMayNeedShipLabel(line.channel)) continue;
    if (isRealLabelShipSource(line.ship_cost_source)) continue;
    // Include estimated/baked lines so we can replace ledger quotes with zone-6 cheapest.
    const sku = String(line.sku || '').trim();
    if (sku) out.add(sku);
  }
  return [...out];
}

/** Load package dims for Live Sales est. shipping (units table). */
export async function loadShipPackagesForSkus(
  client: SupabaseClient,
  skus: string[],
): Promise<Record<string, ShipPackage>> {
  const uniq = [...new Set(skus.map((s) => String(s || '').trim()).filter(Boolean))];
  const bySku: Record<string, ShipPackage> = {};
  for (let i = 0; i < uniq.length; i += 100) {
    const chunk = uniq.slice(i, i + 100);
    const { data, error } = await client
      .from('units')
      .select('sku,package_length_in,package_width_in,package_height_in,package_weight_lb')
      .in('sku', chunk);
    if (error) throw error;
    for (const row of (data || []) as DimRow[]) {
      bySku[row.sku] = {
        length_in: row.package_length_in,
        width_in: row.package_width_in,
        height_in: row.package_height_in,
        weight_lb: row.package_weight_lb,
      };
    }
  }
  return bySku;
}

/** Store manual USPS tier table used when Shippo isn't quoted yet. */
export async function loadShipEstimateSettings(
  client: SupabaseClient,
  storeId: string,
): Promise<ShipEstimateSettings> {
  const { data, error } = await client
    .from('store_settings')
    .select('key,value')
    .eq('store_id', storeId)
    .in('key', ['manual_shipping_tiers', 'manual_oversize_cents']);
  if (error) throw error;
  const settings: ShipEstimateSettings = {};
  for (const row of data || []) {
    if (row.key === 'manual_shipping_tiers' && Array.isArray(row.value)) {
      settings.manual_shipping_tiers = row.value as { max_lb: number; cents: number }[];
    }
    if (row.key === 'manual_oversize_cents') {
      const n = Number(row.value);
      if (Number.isFinite(n) && n > 0) settings.manual_oversize_cents = n;
    }
  }
  return settings;
}
