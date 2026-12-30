import type { SupabaseClient } from '@supabase/supabase-js';
import { withWeightReviews, type WeightReview } from './weightOrderTicket.ts';

/** Unit grade for each order SKU. Clerks read units_pos; admin reads units. */
export async function loadOrderConditions(
  client: SupabaseClient,
  storeId: string,
  skus: string[],
  staffView: boolean,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const unique = [...new Set(skus.filter((sku) => sku && sku !== 'UNMATCHED'))];
  if (!unique.length) return result;
  const table = staffView ? 'units_pos' : 'units';
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const { data, error } = await client.from(table).select('sku, condition').eq('store_id', storeId).in('sku', chunk);
    if (error) throw error;
    for (const row of data || []) {
      const grade = String(row.condition || '').trim();
      if (row.sku && grade) result[String(row.sku)] = grade;
    }
  }
  return result;
}

type WebOrdersResult = {
  data: unknown;
  error: { message: string } | null;
};

let inflight: Promise<WebOrdersResult> | null = null;
let lastReviews: WeightReview[] = [];

/** Open need-weight tickets. A failed read keeps the last answer so held orders stay held. */
async function loadWeightReviews(client: SupabaseClient): Promise<WeightReview[]> {
  try {
    const { data, error } = await client.rpc('portal_order_weight_reviews');
    if (!error && Array.isArray(data)) lastReviews = data as WeightReview[];
  } catch {
    // Orders still load.
  }
  return lastReviews;
}

/** The next load starts fresh. Call after a ticket opens or closes. */
export function dropInflightWebOrders() {
  inflight = null;
}

/** One in-flight portal_web_orders call. Home, the desk pulse, and Orders share it. */
export function loadPortalWebOrders(client: SupabaseClient): Promise<WebOrdersResult> {
  if (inflight) return inflight;
  const job = Promise.all([
    Promise.resolve(client.rpc('portal_web_orders', { p_days: 400 })),
    loadWeightReviews(client),
  ]).then(([res, reviews]) => ({
    data: withWeightReviews(res.data, reviews),
    error: res.error ? { message: res.error.message } : null,
  }));
  inflight = job;
  void job.finally(() => {
    if (inflight === job) inflight = null;
  });
  return job;
}
