// The routes behind the app's provider list (docs/design/ROUND-APP.md, R2). The caller has already checked the user
// is signed in.
//   GET    /api/providers                       -> { providers: Provider[] }  (shape: providers.mts)
//   GET    /api/providers/events                -> SSE: `providers` ({ providers }) on connect and when a task succeeds,
//                                                   `task` ({ id, task }) on every change of a task
//   POST   /api/providers/:id/install           -> 202 { task }  T3 installs it when it can; else the vendor's own installer
//   POST   /api/providers/:id/sign-in           { method?: "browser" | "device", methodId? } -> 202 { task } once the task has
//                                                   its link (or after 15 s): the link to open, a device code, or a code to paste.
//                                                   From beyond this machine, Codex signs in with a device code whatever `method` says.
//   POST   /api/providers/:id/sign-in/code      { code?, values?, action? } -> 200 { task }  the person's answer
//   DELETE /api/providers/:id/sign-in           -> 200 { task }  stops the sign-in and the process behind it
//   POST   /api/providers/:id/sign-out          -> 200 { ok }
//   POST   /api/providers/:id/turn-on           -> 200 { ok }  a provider that is off in T3
//   POST   /api/providers                       { driver, name } -> 201 { id }  another account of a provider (provider-accounts.mts)
//   DELETE /api/providers/:id                   -> 200 { ok }  takes out one that POST made, while it is signed out
// One task per provider at a time: asking again for the one that runs returns it, asking for the other kind is 409 `busy`.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ProviderAccounts } from "./provider-accounts.mts";
import type { Providers } from "./providers.mts";
import { forwardedFromThisMachine, localHost, loopbackPeer, viaLocalProxy } from "./local-names.mts";

/**
 * Whether the request didn't come from this machine's own browser: a peer that isn't the loopback, a proxy's header (a
 * proxy on this machine connects from the loopback), or a host that isn't the loopback's. Anything in doubt is remote.
 * A portless proxy on this machine (issue #88) is not a remote one: see server/local-names.mts.
 */
export function requestIsRemote(req: IncomingMessage): boolean {
  if (!loopbackPeer(req.socket.remoteAddress)) return true;
  // A tunnel's or another proxy's headers say remote; only the exact shape of a portless proxy on this machine doesn't.
  const proxied = [
    "x-forwarded-for",
    "x-forwarded-host",
    "forwarded",
    "cf-ray",
    "cf-connecting-ip",
    "tailscale-user-login",
  ].some((name) => req.headers[name] !== undefined);
  if (!forwardedFromThisMachine(req.headers) || (proxied && !viaLocalProxy(req.headers))) return true;
  return !localHost(req.headers.host);
}

const ROUTE = /^\/api\/providers(?:\/(events)|\/([^/]+)(?:\/(install|sign-in|sign-in\/code|sign-out|turn-on))?)?$/;
/** What can be asked of one provider; a bare method is the provider itself. */
const ROUTES = new Set([
  "POST install",
  "POST sign-in",
  "POST sign-in/code",
  "DELETE sign-in",
  "POST sign-out",
  "POST turn-on",
  "DELETE",
]);
const HEARTBEAT_MS = 25_000;

export function createProviderRoutes({
  providers,
  accounts,
  send,
  readBody,
  requireJson,
  checkOrigin,
  heartbeatMs = HEARTBEAT_MS,
  isRemote = requestIsRemote,
}: {
  providers: Providers;
  accounts: ProviderAccounts;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  heartbeatMs?: number;
  /** Whether a request came from beyond this machine; the gateway adds its Tailscale listener to the default. */
  isRemote?: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  const streams = new Set<() => void>();

  function openStream(req: IncomingMessage, res: ServerResponse) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      // Proxies must pass each event through as it happens.
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    res.write("retry: 3000\n\n");
    const write = (name: string, data: unknown) => void res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    const off = providers.subscribe((event) => {
      if (event.type === "task") write("task", { id: event.id, task: event.task });
      else write("providers", { providers: event.providers });
    });
    const beat = setInterval(() => res.write(": keep-alive\n\n"), heartbeatMs);
    beat.unref?.();
    const close = () => {
      clearInterval(beat);
      off();
      streams.delete(end);
    };
    const end = () => {
      close();
      res.end();
    };
    streams.add(end);
    req.on("close", close);
    res.on("error", close);
    // The page starts from the list it has now, then follows the events.
    void providers
      .list()
      .then((list) => write("providers", { providers: list }))
      .catch(() => {});
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      const [, events, rawId, action] = match;
      if (!events && !rawId) {
        if (req.method === "POST") {
          if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
          requireJson(req);
          return (send(res, 201, await accounts.add(await readBody(req, 4 << 10)), noStore), true);
        }
        if (req.method !== "GET") return false;
        send(res, 200, { providers: await providers.list() }, noStore);
        return true;
      }
      if (events) {
        if (req.method !== "GET") return false;
        openStream(req, res);
        return true;
      }
      let id: string;
      try {
        id = decodeURIComponent(rawId);
      } catch {
        // a bad escape names no provider
        return (send(res, 404, { error: "No such provider.", code: "unknown-provider" }), true);
      }
      const route = action ? `${req.method} ${action}` : req.method;
      if (!route || !ROUTES.has(route)) return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      switch (route) {
        case "POST install":
          return (send(res, 202, { task: await providers.install(id) }, noStore), true);
        case "DELETE sign-in":
          return (send(res, 200, { task: await providers.cancelSignIn(id) }, noStore), true);
        case "POST sign-out":
          await providers.signOut(id);
          return (send(res, 200, { ok: true }, noStore), true);
        case "POST turn-on":
          await accounts.turnOn(id);
          return (send(res, 200, { ok: true }, noStore), true);
        case "DELETE":
          await accounts.remove(id);
          return (send(res, 200, { ok: true }, noStore), true);
        case "POST sign-in": {
          // The body is optional (`method` picks Codex's device login); when there is one it is JSON.
          const hasBody = Number(req.headers["content-length"] ?? 0) > 0 || Boolean(req.headers["transfer-encoding"]);
          if (hasBody) requireJson(req);
          return (
            send(
              res,
              202,
              {
                task: await providers.signIn(id, hasBody ? await readBody(req, 16 << 10) : {}, {
                  remote: isRemote(req),
                }),
              },
              noStore,
            ),
            true
          );
        }
        default:
          requireJson(req);
          return (send(res, 200, { task: await providers.answer(id, await readBody(req, 16 << 10)) }, noStore), true);
      }
    },
    /** The gateway is stopping. */
    closeStreams() {
      for (const end of streams) end();
    },
  };
}
