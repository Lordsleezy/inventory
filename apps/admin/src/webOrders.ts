import type { SupabaseClient } from '@supabase/supabase-js';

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
