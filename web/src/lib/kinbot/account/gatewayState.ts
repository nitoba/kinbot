// One question the app asks when its first request failed: did the gateway answer "I can't read my account"? That answer is
// a 503 carrying `status: "unreadable"` (shared/account.mts). Anything else (no answer, a proxy's page) is not that, and the
// caller keeps treating it as a connection that failed. It never throws.
export async function gatewayCannotReadAccount(): Promise<boolean> {
  try {
    const response = await fetch("/api/account", { cache: "no-store", credentials: "same-origin" });
    if (response.status !== 503) return false;
    const body: unknown = await response.json().catch(() => null);
    return !!body && typeof body === "object" && (body as { status?: unknown }).status === "unreadable";
  } catch {
    return false;
  }
}
