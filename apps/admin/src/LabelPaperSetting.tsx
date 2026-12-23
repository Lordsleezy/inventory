import type { SupabaseClient } from '@supabase/supabase-js';

export function LabelPaperSetting({ client }: { client: SupabaseClient }) {
  void client;
  return (
    <section className="panel">
      <h2>Shipping labels</h2>
      <p className="hint">Print puts a 4×6 label on a letter page, on the phone and on the desktop.</p>
    </section>
  );
}
