import { useState } from 'react';
import { useHideClerkGuides } from './clerkGuideVisibility';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ReceivePanel } from './ReceivePanel';
import { ReceiveRulesGate, isReceiveRulesSkippedToday, type ReceiveEntryMethod } from './ReceiveRulesGate';

type Props = {
  client: SupabaseClient;
  storeId: string;
  accessToken: string;
  staffMode?: boolean;
  onSaved: () => void;
  paulUi?: boolean;
};

/** Desk Receive: rules → method chooser → ReceivePanel. */
export function GatedReceivePanel({ client, storeId, accessToken, staffMode = false, onSaved, paulUi = false }: Props) {
  const hideGuides = useHideClerkGuides();
  const [gate, setGate] = useState<'rules' | 'choose' | null>(() => (isReceiveRulesSkippedToday() ? 'choose' : 'rules'));
  const [method, setMethod] = useState<ReceiveEntryMethod | null>(null);
  const [runId, setRunId] = useState(0);

  function pick(next: ReceiveEntryMethod) {
    setMethod(next);
    setGate(null);
    setRunId((n) => n + 1);
  }

  if (gate) {
    return (
      <div className="receive-home" style={{ minHeight: '60vh', position: 'relative' }}>
        <h1>Receive</h1>
        <p>{hideGuides ? 'Pick how to start.' : 'Read the checklist, then pick how to start.'}</p>
        <ReceiveRulesGate key={gate} startAt={gate} onPick={pick} />
      </div>
    );
  }

  const initialEntry = method === 'video' ? 'identify' : 'scan';
  const initialManual = method === 'manual';

  return (
    <ReceivePanel
      key={runId}
      client={client}
      storeId={storeId}
      accessToken={accessToken}
      staffMode={staffMode}
      paulUi={paulUi}
      initialEntry={initialEntry}
      initialManual={initialManual}
      onSaved={() => {
        onSaved();
        setMethod(null);
        setGate('choose');
      }}
    />
  );
}
