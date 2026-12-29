export type LabelPrintKind = 'ios' | 'android' | 'frame';

/** Android Chrome ignores print() on a hidden PDF frame, so the phone prints from the orders page. */
export function labelPrintKind(ua = '', touchPoints = 0, platform = ''): LabelPrintKind {
  if (/iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && touchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'frame';
}

export function phonePrintJobKey(job: string) {
  return `floor-print-${job}`;
}

/** The installed Floor app ignores the print sheet. Chrome can open the printer. */
export function chromeLabelPrintHref(job: string, host: string, origin: string) {
  const path = `/label-print.html?job=${encodeURIComponent(job)}`;
  const https = `${origin}${path}`;
  return `intent://${host}${path}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(https)};end`;
}
