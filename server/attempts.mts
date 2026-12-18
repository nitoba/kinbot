// Failed sign-ins, counted per client (routes/auth.mts, routes/account.mts): too many and that client waits. Bounded and
// pruned, so a gateway that runs for months doesn't grow.
import type { IncomingMessage } from "node:http";
import { createPeerCheck, type PeerCheck } from "./loopback-peer.mts";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_CLIENTS = 10_000;
// Failed sign-ins from every client without a device cookie, together, per window. A known device never counts
// toward it or waits on it, so someone rotating addresses can't lock the user out of a browser they signed in from.
const MAX_FAILURES_ALL = 30;
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;

type Limit = { max?: number; windowMs?: number };

const defaultPeerCheck = createPeerCheck();

export function createAttempts({
  isolated = () => false,
  now = Date.now,
  proxyPeer = defaultPeerCheck,
  shared: sharedCap = true,
}: {
  /**
   * Whether clients without a device count toward one cap together (sign-ins do). Off, each address only has its own: what
   * guesses something other than the owner's password (an invite's secret) never makes the owner wait.
   */
  shared?: boolean;
  /** Bots are isolated (docs/design/ISOLATION.md): a process on this computer may be a bot's, not a proxy. */
  isolated?: () => boolean;
  now?: () => number;
  /** (#173) Whether the loopback client is a proxy no bot can be (`loopback-peer.mts`); a test hands in its own. */
  proxyPeer?: PeerCheck;
} = {}) {
  const attempts = new Map<string, { count: number; last: number }>();
  let all = { count: 0, since: 0 };

  function prune() {
    for (const [key, entry] of attempts) if (now() - entry.last >= WINDOW_MS) attempts.delete(key);
    while (attempts.size >= MAX_CLIENTS) {
      const oldest = attempts.keys().next().value;
      if (oldest === undefined) break;
      attempts.delete(oldest);
    }
  }

  function clientIp(req: IncomingMessage) {
    const peer = req.socket.remoteAddress ?? "?";
    // Only a proxy on this machine (cloudflared, tailscale serve) is trusted to say who the client is.
    // It appends the client it saw as the last hop; earlier entries come from the client and can be anything.
    if (!LOOPBACK.test(peer)) return peer;
    // While bots are isolated, a bot's process on the loopback could name any client it likes, so every loopback
    // request shares one count (and every 127.x address is the same machine), unless the kernel says the other end is a
    // proxy no bot can be (#173): then a browser coming through it has its own count, which a bot can't use up.
    if (isolated() && !proxyPeer(req.socket)) return "loopback";
    const client =
      String(req.headers["x-forwarded-for"] ?? "")
        .split(",")
        .pop()!
        .trim() || peer;
    return client === "::1" ? "127.0.0.1" : client.replace(/^::ffff:(?=127\.)/i, ""); // [::1] is the same computer, not five more tries (#245)
  }

  /** How long this client still waits, in milliseconds; 0 when it may try. `device`: the device it is known to be. */
  function waitMs(
    req: IncomingMessage,
    device: string | null,
    { max = MAX_FAILURES, windowMs = WINDOW_MS }: Limit = {},
  ) {
    const own = attempts.get(device ?? clientIp(req));
    const mine = own && own.count >= max ? own.last + windowMs - now() : 0;
    const everyones = sharedCap && !device && all.count >= MAX_FAILURES_ALL ? all.since + WINDOW_MS - now() : 0;
    return Math.max(0, mine, everyones);
  }

  /**
   * Counts a failure now, before the password is checked, so requests sent together can't all pass the check before any
   * of them counts. What it returns takes it back.
   */
  function begin(req: IncomingMessage, device: string | null, { windowMs = WINDOW_MS }: Limit = {}) {
    const key = device ?? clientIp(req);
    prune();
    const entry = attempts.get(key);
    attempts.set(key, { count: !entry || now() - entry.last >= windowMs ? 1 : entry.count + 1, last: now() });
    let shared = { count: 0 };
    if (!device && sharedCap) {
      if (now() - all.since >= WINDOW_MS) all = { count: 0, since: now() };
      shared = all;
      all.count++;
    }
    const uncount = () => {
      if (!device && shared === all) all.count--; // only if its window is still the current one
    };
    return {
      /** It was right: the client starts over. */
      worked: () => {
        attempts.delete(key);
        uncount();
      },
      /** It wasn't wrong, and proves nothing yet: what came before still counts. */
      undo: () => {
        const mine = attempts.get(key);
        if (mine) mine.count--;
        uncount();
      },
    };
  }

  return {
    clientIp,
    waitMs,
    begin,
    /** One client starts over: its address, and the device it is, when it is one. Nobody else's count changes. */
    forget: (req: IncomingMessage, device: string | null) => {
      attempts.delete(clientIp(req));
      if (device) attempts.delete(device);
    },
    clear: () => {
      attempts.clear();
      all = { count: 0, since: 0 };
    },
  };
}

export type Attempts = ReturnType<typeof createAttempts>;
