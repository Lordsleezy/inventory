import type { SupabaseClient } from '@supabase/supabase-js';
import { unmatchedSalesLines, type LiveSalesBreakdownLine } from './liveSalesBreakdown';

/** Paid marketplace orders Floor could not link to a SKU. A failed lookup leaves matched sales showing. */
export async function loadUnmatchedSales(client: SupabaseClient, from: string, to: string): Promise<LiveSalesBreakdownLine[]> {
  try {
    const { data, error } = await client.rpc('portal_unmatched_orders', { p_from: from, p_to: to });
    return error ? [] : unmatchedSalesLines(data);
  } catch {
    return [];
  }
}
