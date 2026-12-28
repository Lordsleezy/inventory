import { useState, type ReactNode } from 'react';
import { useHideClerkGuides } from './clerkGuideVisibility';
import { ClerkGuideGate } from './ClerkGuideGate';
import { isClerkGuideSkippedToday, type ClerkGuide } from './clerkGuides';

/** Shows a job guide once per mount (unless skipped for today), then the page. */
export function GuidedClerkPage({ guide, children }: { guide: ClerkGuide; children: ReactNode }) {
  const hideGuides = useHideClerkGuides();
  const [ready, setReady] = useState(() => isClerkGuideSkippedToday(guide.id));
  if (!ready && !hideGuides) {
    return <ClerkGuideGate guide={guide} onContinue={() => setReady(true)} />;
  }
  return <>{children}</>;
}
