export type LabelPrintKind = 'ios' | 'android' | 'frame';

/** Screen layout for the phone print page. The printed sheet stays the PDF page size. */
export type PhonePrintAspect = {
  platform: 'ios' | 'android';
  safeTop: boolean;
  autoPrint: boolean;
  preview: 'width' | 'page';
};

/** Android Chrome ignores print() on a hidden PDF frame, so the phone prints from the orders page. */
export function labelPrintKind(ua = '', touchPoints = 0, platform = ''): LabelPrintKind {
  if (/iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && touchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'frame';
}

/** iPhone print controls sit under the status bar, so iOS gets its own on-screen layout. */
export function phonePrintAspect(kind: LabelPrintKind): PhonePrintAspect | null {
  if (kind === 'ios') return { platform: 'ios', safeTop: true, autoPrint: false, preview: 'width' };
  if (kind === 'android') return { platform: 'android', safeTop: false, autoPrint: true, preview: 'page' };
  return null;
}
