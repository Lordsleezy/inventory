import type { SupabaseClient } from '@supabase/supabase-js';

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

/** One in-flight portal_web_orders call. Home, the desk pulse, and Orders share it. */
export function loadPortalWebOrders(client: SupabaseClient): Promise<WebOrdersResult> {
  if (inflight) return inflight;
  const job = Promise.resolve(client.rpc('portal_web_orders', { p_days: 400 })).then((res) => ({
    data: res.data,
    error: res.error ? { message: res.error.message } : null,
  }));
  inflight = job;
  void job.finally(() => {
    if (inflight === job) inflight = null;
  });
  return job;
}
