/** Live sales Today / This week / This month windows in America/Los_Angeles calendar days. */

export type LiveSalesRangeId = "today" | "week" | "month";

export function addDaysYmd(date: string, amount: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
}

/** Monday of the calendar week that contains `ymd` (UTC noon trick matches LA YMD). */
export function mondayWeekStart(ymd: string): string {
  const wd = new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDaysYmd(ymd, -((wd + 6) % 7));
}

export function monthStart(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

/**
 * Inclusive start day + exclusive end day for portal_sales.
 * "This week" is Monday→today, clipped to the 1st so it never outruns "This month".
 */
export function liveSalesWindow(
  range: LiveSalesRangeId,
  todayYmd: string,
): { start: string; endExclusive: string } {
  const endExclusive = addDaysYmd(todayYmd, 1);
  if (range === "today") return { start: todayYmd, endExclusive };
  if (range === "month") return { start: monthStart(todayYmd), endExclusive };
  const week = mondayWeekStart(todayYmd);
  const month = monthStart(todayYmd);
  return { start: week < month ? month : week, endExclusive };
}
