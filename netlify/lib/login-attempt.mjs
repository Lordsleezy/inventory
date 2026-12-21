/** Normalize a failed Floor sign-in before it is stored. Passwords are dropped. */

const APPS = new Set(["admin", "pos", "mobile"]);

export function clientIp(headers = {}) {
  const raw =
    headers["x-nf-client-connection-ip"] ||
    headers["X-Nf-Client-Connection-Ip"] ||
    headers["client-ip"] ||
    headers["Client-Ip"] ||
    String(headers["x-forwarded-for"] || headers["X-Forwarded-For"] || "")
      .split(",")[0]
      .trim();
  return String(raw || "").trim().slice(0, 80) || null;
}

export function loginAttemptRow(body, headers = {}) {
  const src = body && typeof body === "object" ? body : {};
  const identifier = String(src.identifier || "").trim().slice(0, 120);
  if (!identifier) {
    const err = new Error("identifier_required");
    err.status = 400;
    throw err;
  }
  const emails = Array.isArray(src.signInEmails) ? src.signInEmails : [];
  const signInEmails = [...new Set(
    emails
      .map((email) => String(email || "").trim().toLowerCase().slice(0, 160))
      .filter((email) => email.includes("@")),
  )].slice(0, 6);
  const app = APPS.has(String(src.app || "")) ? String(src.app) : null;
  return {
    identifier,
    sign_in_emails: signInEmails,
    error_code: String(src.errorCode || "").trim().slice(0, 80) || null,
    error_message: String(src.errorMessage || "").trim().slice(0, 200) || null,
    ip: clientIp(headers),
    user_agent: String(headers["user-agent"] || headers["User-Agent"] || "").trim().slice(0, 200) || null,
    app,
  };
}

export function publicLoginAttempt(row) {
  return {
    id: row.id,
    created_at: row.created_at,
    identifier: row.identifier,
    sign_in_emails: row.sign_in_emails || [],
    error_code: row.error_code,
    error_message: row.error_message,
    ip: row.ip,
    user_agent: row.user_agent,
    app: row.app,
  };
}
