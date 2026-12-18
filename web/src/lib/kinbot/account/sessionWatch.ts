// A session that ends while the app is open (the owner ended this device from another one, or "sign out of the others", or the
// 90 days): every request of the app then answers 401 `signed-out`, and the streams close. The page notices in three ways and puts
// the sign-in over the app, which stays mounted so what was being written stays:
//   - any same-origin /api or /t3 answer of 401 with `signed-out` (a wrapper of `fetch`, so no caller has to remember),
//   - the gateway's streams closing, and the window coming back (visible, focused, online), which ask GET /api/account.
// Only an account that is `ready` ends this way. The password from before accounts has its own, older path (boot's `signedOut`).
import { useApp } from "../../../store";
import { markEnded, refreshAccountState, useAccount } from "./accountStore.ts";
import { resumeSession } from "./sessionActions.ts";

const MIN_GAP_MS = 2_500;
let lastCheck = 0;
let installed = false;

/** Whether the app is running (not at its door) and has an account that could have ended its session. */
const running = () => useApp.getState().auth === "ready";

/** Asks the gateway whether this browser is still in. A network failure says nothing: no connection isn't "signed out". */
export async function checkSession(force = false): Promise<void> {
  if (!running()) return;
  const now = Date.now();
  if (!force && now - lastCheck < MIN_GAP_MS) return;
  lastCheck = now;
  const state = await refreshAccountState();
  if (!state || !running()) return;
  if (state.status === "ready" && !state.signedIn) markEnded();
  // Signed back in from another tab: the sign-in over this one has nothing left to ask.
  else if (state.signedIn && useAccount.getState().ended) void resumeSession();
}

/** A 401 that says `signed-out` from the app's own routes, as a response the caller still gets to read. */
export async function noticeSignedOut(url: string, response: Response): Promise<void> {
  if (response.status !== 401 || !running()) return;
  let path: string;
  try {
    const target = new URL(url, location.href);
    if (target.origin !== location.origin) return;
    path = target.pathname;
  } catch {
    return;
  }
  // The account's own routes answer 401 for a wrong password or code; they say `signed-out` only when it is true.
  if (!path.startsWith("/api/") && !path.startsWith("/t3/")) return;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  if (body && typeof body === "object" && (body as { code?: unknown }).code === "signed-out") void checkSession(true);
}

const wake = () => void checkSession();

/** Starts watching. Once per page. Returns the way to stop, for a test. */
export function watchSession(): () => void {
  if (installed || typeof window === "undefined") return () => {};
  installed = true;
  const original = window.fetch;
  window.fetch = async (input, init) => {
    const response = await original.call(window, input, init);
    if (response.status === 401) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      void noticeSignedOut(url, response);
    }
    return response;
  };
  const visible = () => document.visibilityState === "visible" && wake();
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("online", wake);
  window.addEventListener("focus", wake);
  // The streams: when the gateway ends this device it closes them at once, so a closed one is worth a question.
  let before = useApp.getState().connection;
  const unsubscribe = useApp.subscribe((state) => {
    if (state.connection === "closed" && before !== "closed") wake();
    before = state.connection;
  });
  return () => {
    installed = false;
    window.fetch = original;
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("online", wake);
    window.removeEventListener("focus", wake);
    unsubscribe();
  };
}

export function resetSessionWatchForTest() {
  lastCheck = 0;
}
