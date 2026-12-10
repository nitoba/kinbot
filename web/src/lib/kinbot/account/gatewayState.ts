// One question the app asks when its first request failed: did the gateway answer "I can't read my account"? That answer is
// a 503 carrying `status: "unreadable"` (shared/account.mts). Anything else (no answer, a proxy's page) is not that, and the
// caller keeps treating it as a connection that failed. It never throws.
// `reason: "secrets"` says it is closed for another file: the one with its password and keys (#170).
export const gatewayCannotReadAccount = async (): Promise<boolean> => (await unreadable()) !== null;
export const gatewayLostSecrets = async (): Promise<boolean> => (await unreadable())?.reason === "secrets";

async function unreadable(): Promise<{ status?: unknown; reason?: unknown } | null> {
  try {
    const response = await fetch("/api/account", { cache: "no-store", credentials: "same-origin" });
    if (response.status !== 503) return null;
    const body: unknown = await response.json().catch(() => null);
    const said = body && typeof body === "object" ? (body as { status?: unknown; reason?: unknown }) : null;
    return said?.status === "unreadable" ? said : null;
  } catch {
    return null;
  }
}
