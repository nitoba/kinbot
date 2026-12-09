// fork (#125): the routes behind Settings › Room router. The caller has already checked the user is signed in; only a
// signed-in person reaches these, and no bot has a tool for them.
//   GET    /api/router          the setup as the page reads it: the provider (its key only as a hint), the status, the
//                               daily limit and count, the last passing test and the rooms that use the router
//   POST   /api/router/test     { provider, apiKey? } -> { result }: two sample messages against two made-up bots
//   PUT    /api/router          { provider, apiKey? } -> { result, saved, router }: tests first and saves only on a pass
//   PATCH  /api/router          { limit } the daily limit
//   POST   /api/router/resume   "Try now": ends a pause
//   DELETE /api/router          removes the setup (and the key); rooms set to the router go back to their lead
// The key is never in a response, a log line or an error: a failure says what the provider answered, not what was sent.
import type { IncomingMessage, ServerResponse } from "node:http";
import { needsKey, parseKey, parseProvider, type RouterStore } from "./fork-router-config.mts";
import type { RoomRouter } from "./fork-room-router.mts";
import type { Room } from "./rooms.mts";
import type { RouterView, TestResult } from "../shared/fork-router.mts";

export function createRouterRoutes({
  store,
  router,
  rooms,
  changed = () => {},
  send,
  readBody,
  requireJson,
  checkOrigin,
  now = () => Date.now(),
}: {
  store: RouterStore;
  router: RoomRouter;
  rooms: { list(): Promise<Room[]>; update(id: string, patch: Record<string, unknown>): Promise<Room> };
  /** Something about the router changed: the page's other open tabs read it again. */
  changed?: () => void;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  now?: () => number;
}) {
  const noStore = { "cache-control": "no-store" };

  const usingRouter = async () =>
    (await rooms.list())
      .filter((room) => !room.parentId && room.settings.defaultResponder === "router")
      .map((room) => ({ id: room.id, name: room.name }));

  async function view(): Promise<RouterView> {
    const state = await router.state();
    const shown = store.shown();
    return {
      status: state.status,
      provider: shown.provider,
      limit: shown.limit,
      used: store.used(),
      pausedUntil: state.pausedUntil,
      pauseReason: state.pauseReason,
      lastTest: shown.lastTest,
      rooms: await usingRouter(),
    };
  }

  /** The draft's provider and the key to test it with: a typed one, or the saved one for the same service. */
  async function draft(req: IncomingMessage) {
    requireJson(req);
    const body = (await readBody(req)) ?? {};
    const provider = parseProvider(body.provider);
    const typed = parseKey(body.apiKey);
    const key = needsKey(provider) ? (typed ?? (await store.savedKeyFor(provider))) : null;
    return { provider, key, typed };
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const path = url.pathname;
      if (path !== "/api/router" && !path.startsWith("/api/router/")) return false;
      const method = req.method ?? "GET";
      if (method === "GET" && path === "/api/router") return (send(res, 200, await view(), noStore), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      try {
        if (method === "POST" && path === "/api/router/test") {
          const { provider, key } = await draft(req);
          const result: TestResult = await router.test(provider, key);
          if (result.ok) await store.recordTest({ ms: result.ms, at: new Date(now()).toISOString() }).catch(() => {});
          return (send(res, 200, { result }, noStore), true);
        }
        if (method === "PUT" && path === "/api/router") {
          const { provider, key } = await draft(req);
          const result = await router.test(provider, key);
          if (!result.ok) return (send(res, 200, { result, saved: false, router: await view() }, noStore), true);
          await store.save(provider, key, { ms: result.ms, at: new Date(now()).toISOString() });
          router.resume();
          changed();
          return (send(res, 200, { result, saved: true, router: await view() }, noStore), true);
        }
        if (method === "PATCH" && path === "/api/router") {
          requireJson(req);
          await store.setLimit(((await readBody(req)) ?? {}).limit);
          changed();
          return (send(res, 200, await view(), noStore), true);
        }
        if (method === "POST" && path === "/api/router/resume") {
          router.resume();
          changed();
          return (send(res, 200, await view(), noStore), true);
        }
        if (method === "DELETE" && path === "/api/router") {
          const affected = await usingRouter();
          await store.remove();
          router.resume();
          // A room can't be left on a router that isn't there: each goes back to its lead, as the page said.
          for (const room of affected) await rooms.update(room.id, { settings: { defaultResponder: "lead" } });
          changed();
          return (send(res, 200, { ...(await view()), removedFrom: affected }, noStore), true);
        }
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (typeof status === "number" && status >= 400 && status < 500)
          return (send(res, status, { error: (error as Error).message }, noStore), true);
        throw error;
      }
      return (send(res, 404, { error: "not found" }), true);
    },
  };
}
