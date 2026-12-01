/* Console access rule used by src/proxy.ts. Pure functions so they can be tested without a server.
 *
 *  - CONSOLE_PASSWORD set  -> every page and API call needs it (HTTP Basic, any user name),
 *                             except /api/health, the webhook (own token) and the gateway (GATEWAY_TOKEN header).
 *  - not set, production   -> everything except /api/health answers 503 "set CONSOLE_PASSWORD" (CONSOLE_AUTH=off opts out).
 *  - not set, development  -> open, for local work.
 */
export type AuthEnv = Record<string, string | undefined>;
export type AuthDecision = { allow: true } | { allow: false; status: 401 | 503; message: string };

function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function basicPassword(header: string | null): string {
  const m = /^Basic\s+(.+)$/i.exec(header ?? "");
  if (!m) return "";
  try {
    const decoded = atob(m[1].trim());
    const i = decoded.indexOf(":");
    return i < 0 ? decoded : decoded.slice(i + 1);
  } catch {
    return "";
  }
}

export function decideAccess(
  req: { pathname: string; authorization: string | null; gatewayToken: string | null },
  env: AuthEnv
): AuthDecision {
  if (req.pathname === "/api/health") return { allow: true };

  const password = String(env.CONSOLE_PASSWORD ?? "");
  if (!password) {
    if (String(env.CONSOLE_AUTH ?? "").toLowerCase() === "off") return { allow: true };
    if (env.NODE_ENV !== "production") return { allow: true };
    return { allow: false, status: 503, message: "Set CONSOLE_PASSWORD (or CONSOLE_AUTH=off to run open) and restart." };
  }

  // The inbound webhook checks its own secret; it must not be callable without one once auth is on.
  if (req.pathname === "/api/webhooks/inbound") {
    const secret = String(env.PATCHBAY_WEBHOOK_SECRET ?? "");
    if (!secret || secret === "change-me") {
      return { allow: false, status: 503, message: "Set PATCHBAY_WEBHOOK_SECRET to a real value to use the inbound webhook." };
    }
    return { allow: true };
  }

  const gw = String(env.GATEWAY_TOKEN ?? "");
  if (gw && gw !== "change-me" && req.gatewayToken && safeEqual(req.gatewayToken, gw)) return { allow: true };

  if (safeEqual(basicPassword(req.authorization), password)) return { allow: true };
  return { allow: false, status: 401, message: "Sign in required." };
}
