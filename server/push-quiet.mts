// "push only what needs me". Three small pieces the push store leans on, kept out of push.mts so that file stays close to
// Kinbot's: who is active right now (a visible, focused tab with recent input, said by a heartbeat), what to do with a
// push while someone is, and what a failed send means in words a person can act on.
import { WebPushError } from "web-push";

export type DeviceKind = "phone" | "desktop";

/** Whether `device` is something a subscription may carry: the page's word for it, never trusted further than that. */
export const isDeviceKind = (value: unknown): value is DeviceKind => value === "phone" || value === "desktop";

/** What a page says about itself every few seconds. `active`: visible, focused and the person touched it recently. */
export type ClientReport = { id: string; device: DeviceKind; active: boolean };

/** A heartbeat older than this has lapsed: the tab closed, slept, or lost its network. Two missed beats of 12 s, and a little more. */
export const ACTIVE_MS = 30_000;
const MAX_CLIENTS = 50;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** `undefined`: no report. `null`: a malformed one, which is refused and changes nothing. */
export function parseClientReport(value: unknown): ClientReport | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") return null;
  const { id, device, active } = value as { id?: unknown; device?: unknown; active?: unknown };
  if (typeof id !== "string" || !CLIENT_ID.test(id)) return null;
  if (device !== "phone" && device !== "desktop") return null;
  if (typeof active !== "boolean") return null;
  return { id, device, active };
}

/**
 * Who is active now. Only an active client is kept (looking away or going idle forgets it at once), and only for
 * `ACTIVE_MS` after its last heartbeat. A desktop that is active holds a push back from every other device; a phone
 * that is active holds nothing back (its own page shows what it needs, and the desktop in the background is harmless).
 */
export function createActivity({ now }: { now: () => number }) {
  /** By person and the page's id: a person's page never stands in for, or replaces, another's. */
  const clients = new Map<
    string,
    {
      /** (stage 2.8) Whose page: a person's id, or null for the server's owner. Only their own devices are quiet for it. */
      who: string | null;
      device: DeviceKind;
      endpoint?: string;
      /** What the page has open, as `viewKey` writes it, or null. */ view: string | null;
      until: number;
    }
  >();
  /** The kind of device behind each subscription, learned from its page. Unknown counts as a phone. */
  const kinds = new Map<string, DeviceKind>();

  const prune = (time: number) => {
    for (const [id, client] of clients) if (client.until <= time) clients.delete(id);
  };

  return {
    /** A heartbeat. `endpoint`: this page's own subscription, when the gateway holds it. `who`: whose page (null: the owner's). */
    report(client: ClientReport, endpoint?: string, view: string | null = null, who: string | null = null) {
      const time = now();
      prune(time);
      if (endpoint) kinds.set(endpoint, client.device);
      const key = `${who ?? ""}\u0000${client.id}`;
      if (!client.active) {
        clients.delete(key);
        return;
      }
      if (!clients.has(key) && clients.size >= MAX_CLIENTS) return;
      clients.set(key, {
        who,
        device: client.device,
        ...(endpoint ? { endpoint } : {}),
        view,
        until: time + ACTIVE_MS,
      });
    },
    learn(endpoint: string, device: DeviceKind) {
      kinds.set(endpoint, device);
    },
    forget(endpoint: string) {
      kinds.delete(endpoint);
      for (const client of clients.values()) if (client.endpoint === endpoint) delete client.endpoint;
    },
    kindOf(endpoint: string): DeviceKind | undefined {
      return kinds.get(endpoint);
    },
    /**
     * Whether an active desktop of `who`'s has exactly this open (`bot:<slug>`, `room:<id>`, `thread:<id>`): then it showed that
     * person what it is. Somebody else looking at the same room showed them nothing.
     */
    desktopViewing(target: string | null, who: string | null = null): boolean {
      const time = now();
      prune(time);
      return (
        !!target &&
        [...clients.values()].some(
          (client) => client.who === who && client.device === "desktop" && client.view === target,
        )
      );
    },
    /** Whether a desktop of `who`'s (null: the server owner's) is active now. */
    desktopActive(who: string | null = null): boolean {
      const time = now();
      prune(time);
      return [...clients.values()].some((client) => client.who === who && client.device === "desktop");
    },
    /**
     * Whether an active desktop makes this subscription's push redundant: a desktop of the same person (`who`), another device,
     * and this one not a desktop itself. Another person at their desk quiets nobody's phone but their own.
     */
    holds(endpoint: string, who: string | null = null): boolean {
      const time = now();
      prune(time);
      if (kinds.get(endpoint) === "desktop") return false;
      return [...clients.values()].some(
        (client) => client.who === who && client.device === "desktop" && client.endpoint !== endpoint,
      );
    },
    /** When the soonest active desktop lapses if it stays silent, or null. */
    lapsesAt(): number | null {
      const time = now();
      prune(time);
      const times = [...clients.values()].filter((client) => client.device === "desktop").map((client) => client.until);
      return times.length ? Math.min(...times) : null;
    },
  };
}

export type PushFailureReason = "expired" | "vapid" | "rejected" | "too-large" | "rate-limited" | "service" | "network";
export type PushFailure = { reason: PushFailureReason; status: number };

/** What a failed send means. The push service's answer is the evidence; a throw with no answer never reached it. */
export function classifyPushError(error: unknown): PushFailure {
  const status =
    error instanceof WebPushError
      ? error.statusCode
      : typeof (error as { statusCode?: unknown })?.statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 0;
  const text = `${(error as Error)?.message ?? ""} ${error instanceof WebPushError ? error.body : ""}`;
  if (status === 404 || status === 410) return { reason: "expired", status };
  if (status === 401 || status === 403) return { reason: "vapid", status };
  if (status === 400) return { reason: /vapid|jwt|authori[sz]|\bkey\b/iu.test(text) ? "vapid" : "rejected", status };
  if (status === 413) return { reason: "too-large", status };
  if (status === 429) return { reason: "rate-limited", status };
  if (status >= 500) return { reason: "service", status };
  if (status > 0) return { reason: "rejected", status };
  // Thrown before the request left (web-push checks the keys and the contact itself), or never answered.
  return { reason: /vapid/iu.test(text) ? "vapid" : "network", status: 0 };
}

/**
 * Who may say what a page is doing. A page's own fetch always carries an Origin; a script on this machine (a Bot that is
 * not isolated) does not, and could keep every phone quiet by claiming a desktop is active. So a report with no Origin
 * needs the signed-in session; one with an Origin must come from this app's own pages (the gateway checks that before).
 */
export function presenceAllowed(
  req: { headers: { origin?: string | string[] | undefined } },
  hasSession: boolean,
): boolean {
  return req.headers.origin !== undefined || hasSession;
}
