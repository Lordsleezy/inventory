/** Tell Floor about a failed sign-in. Never send the password. */
export function reportFailedLogin(input: {
  identifier: string;
  signInEmails: string[];
  error: unknown;
  app: "admin" | "pos" | "mobile";
  url?: string;
}): void {
  const identifier = String(input.identifier || "").trim();
  if (!identifier) return;
  const err = input.error && typeof input.error === "object" ? input.error as { message?: string; code?: string; status?: number } : null;
  const message = err?.message || (input.error instanceof Error ? input.error.message : String(input.error || ""));
  const url = input.url || loginAttemptUrl();
  try {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier,
        signInEmails: input.signInEmails,
        errorCode: err?.code || (err?.status ? String(err.status) : ""),
        errorMessage: message.slice(0, 200),
        app: input.app,
      }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* reporting must never block the sign-in error */
  }
}

function loginAttemptUrl(): string {
  if (typeof location !== "undefined" && /(^|\.)admin\.openboxindustries\.com$/i.test(location.hostname)) {
    return "/api/floor/login-attempt";
  }
  return "https://inventoryobi.netlify.app/.netlify/functions/login-attempt";
}
