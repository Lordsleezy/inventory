const KEY = 'floor:admin-return';

export type AdminReturnSession = {
  access_token: string;
  refresh_token: string;
  label: string;
};

export function readAdminReturn(): AdminReturnSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AdminReturnSession;
    if (!parsed?.access_token || !parsed?.refresh_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveAdminReturn(session: AdminReturnSession) {
  sessionStorage.setItem(KEY, JSON.stringify(session));
}

export function clearAdminReturn() {
  sessionStorage.removeItem(KEY);
}
