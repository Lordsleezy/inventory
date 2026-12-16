import { useState, type ReactNode } from 'react';
import { ClerkGuideGate } from './ClerkGuideGate';
import type { ClerkGuide } from './clerkGuides';

/** Shows a job guide once per mount, then the page. */
export function GuidedClerkPage({ guide, children }: { guide: ClerkGuide; children: ReactNode }) {
  const [ready, setReady] = useState(false);
  if (!ready) {
    return <ClerkGuideGate guide={guide} onContinue={() => setReady(true)} />;
  }
  return <>{children}</>;
}
