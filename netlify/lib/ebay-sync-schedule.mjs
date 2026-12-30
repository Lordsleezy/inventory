/**
 * eBay order sync runs at 10:00 and 22:00 America/Los_Angeles.
 * Netlify cron is UTC and does not follow daylight saving, so the schedule
 * wakes at both Pacific offsets. The function runs only in those two hours.
 */
export const EBAY_SYNC_TIME_ZONE = "America/Los_Angeles";
export const EBAY_SYNC_HOURS = [10, 22];
export const EBAY_SYNC_CRON = "0 5,6,17,18 * * *";

export function pacificHour(date = new Date(), timeZone = EBAY_SYNC_TIME_ZONE) {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
  }).format(date);
  return Number(hour);
}

export function isEbaySyncWindow(date = new Date()) {
  return EBAY_SYNC_HOURS.includes(pacificHour(date));
}
