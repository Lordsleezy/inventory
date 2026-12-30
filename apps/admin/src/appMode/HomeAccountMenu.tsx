import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

type Props = {
  initials: string;
  client: SupabaseClient;
  onOpenSettings: () => void;
};

/** Blue initials on Home. Tap for Settings and Sign out. */
export function HomeAccountMenu({ initials, client, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="app-home-account" ref={root}>
      <button
        type="button"
        className="app-clerk-home-avatar"
        aria-label="Account"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {initials}
      </button>
      {open && (
        <div className="app-home-account-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onOpenSettings();
            }}
          >
            Settings
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void client.auth.signOut({ scope: 'local' })}
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
