// fork: Needs you's dismissed failures on the gateway (`/api/needs/dismissed`, server/fork-needs-dismissed.mts). `loadDismissed` reads
// the list (at start, after a reconnect); `receiveDismissed` takes the list another tab or device sent on /api/events;
// `dismissFailure` hides the failure at once, sends it, and puts it back when the gateway refuses. A dismissal still on its way
// stays applied over whatever list arrives meanwhile, so a late answer doesn't bring the item back for a moment.
import { dismiss, parseDismissed, type Dismissal, type Dismissed } from "../../../../shared/fork-needs-dismissed.mts";
import { apiRequest } from "../api";
import { useDismissed } from "./needsDismissed";

/** What the gateway last said, and what is still on its way. The page shows the second applied over the first. */
let server: Dismissed = {};
let pending: Dismissal[] = [];
let loading: Promise<void> | null = null;

const publish = () =>
  useDismissed.setState({
    dismissed: pending.reduce((all, { id, at }) => dismiss(all, id, at, Date.now()), server),
    loaded: true,
  });

const settle = (list: Dismissed) => {
  server = list;
  publish();
};

/** `GET /api/needs/dismissed`. Callers that ask while it is on its way share it; a gateway without the route hides nothing. */
export function loadDismissed(): Promise<void> {
  loading ??= apiRequest<{ dismissed: unknown }>("/api/needs/dismissed", { cache: "no-store" })
    .then(({ dismissed }) => settle(parseDismissed(dismissed)))
    .catch(() => {
      if (!useDismissed.getState().loaded) publish();
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The list the gateway broadcast after a dismissal on this device or another. */
export function receiveDismissed(input: unknown) {
  settle(parseDismissed(input));
}

/** Hides the failure of thread `id` that failed at `at`. Resolves false when the gateway didn't take it (the failure is back). */
export async function dismissFailure(id: string, at: string): Promise<boolean> {
  const dismissal = { id, at };
  pending = [...pending, dismissal];
  publish();
  try {
    const { dismissed } = await apiRequest<{ dismissed: unknown }>("/api/needs/dismissed", {
      method: "POST",
      body: JSON.stringify(dismissal),
    });
    pending = pending.filter((item) => item !== dismissal);
    settle(parseDismissed(dismissed));
    return true;
  } catch {
    pending = pending.filter((item) => item !== dismissal);
    publish();
    return false;
  }
}
