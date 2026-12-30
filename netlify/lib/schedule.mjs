/**
 * Netlify scheduled invocations POST a JSON body like `{ next_run: "…" }`.
 * They never send ALERT_WEBHOOK_SECRET / staff auth — treat that shape as trusted.
 */
export function isNetlifyScheduleEvent(event) {
  if (!event) return false;
  const headers = event.headers || {};
  const nf =
    headers["x-nf-event"] ||
    headers["X-Nf-Event"] ||
    headers["x-netlify-event"] ||
    headers["X-Netlify-Event"];
  if (String(nf || "").toLowerCase() === "schedule") return true;
  try {
    const body = typeof event.body === "string" ? JSON.parse(event.body || "{}") : event.body || {};
    if (body && typeof body === "object" && body.next_run && !body.action && Object.keys(body).length <= 3) {
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

/** Expected cadence for the Jobs health panel (minutes). Keep in sync with root netlify.toml.
 * Most schedules are paused so Netlify compute stays inside the monthly credit budget.
 * Order sync and unfinished website payments stay on. */
export const SCHEDULED_JOBS = [
  { source: "ebay-sync", everyMin: 720, cron: "0 5,6,17,18 * * *", label: "eBay orders + withdraw (10 AM and 10 PM Pacific)" },
  { source: "amazon-sync", everyMin: 60, cron: "15 * * * *", label: "Amazon orders + qty" },
  { source: "inventory-reconcile", everyMin: 1440, cron: "20 14 * * *", label: "Sold-but-listed check (daily)" },
  { source: "channel-fee-sync", everyMin: 1440, cron: "40 14 * * *", label: "eBay/Square fee reconcile (daily)" },
  { source: "dropship-live-sync", everyMin: 60, cron: "35 * * * *", label: "CJ catalog, stock, and eBay qty" },
];
