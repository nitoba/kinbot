// MCP server routes: /api/mcp*. Bodies can carry secrets, so failures are answered here and never logged.
import type { IncomingMessage } from "node:http";
import { createRouter, type RouteContext, type SendFn } from "./router.mts";
import type { EventStream } from "./events.mts";
import { signInErrorForLog, type McpServers } from "../mcp-servers.mts";

/**
 * (#306) The organization a request is for, as MCP servers go: with two organizations or more, the page shows only its
 * servers, and none of another's is turned on, changed or signed in to from it. Null: nothing is limited.
 */
export type McpOrgScope = {
  allows: (name: string) => boolean;
  /** A server this organization is adding becomes its own (before it is saved: no other organization's bot gets it). */
  claim: (name: string) => Promise<void>;
  /**
   * Every bot project on the machine held to its organization's servers now (a new server, saved off, is switched off in
   * the projects of the organizations that don't have it). False when one of them couldn't be: the server stays off.
   */
  holdAll: () => Promise<boolean>;
  /** A server was saved (or, with a project, a project's switch): another organization's bots have it off again. */
  changed: (projectId?: string) => void;
};

/** Read by route-classes.mts too, which builds the same patterns. */
export const NAME = "([a-z][a-z0-9_-]{0,47})";
export const PROJECT = "([\\w:.-]{1,256})";

export function createMcpRoutes({
  mcp,
  events,
  send,
  readBody,
  requireJson,
  onRemoved,
  onConnection,
  scope = async () => null,
}: {
  /** (stage 4) A server was added or removed, for the action log. */
  onConnection?: (req: IncomingMessage, name: string, connected: boolean) => void;
  mcp: McpServers;
  /** The request's limit: by the bot of `projectId` when there is one, else by the tab's organization. */
  scope?: (req: IncomingMessage, environmentId: string | undefined, projectId?: string) => Promise<McpOrgScope | null>;
  /** (#72) a server was removed from T3's settings (the sign-in Kinbot did for it must go too). */
  onRemoved?: (name: string, environmentId: string | undefined) => void;
  events: EventStream;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();
  /**
   * An error with no status answers a fixed message, never its own (a failed save may repeat a secret). A sign-in route says so as a
   * sign-in, and logs the real error without the callback address or any query value (`signInErrorForLog`).
   */
  const safe =
    (handler: (ctx: RouteContext) => Promise<unknown>, { signIn = false } = {}) =>
    async (ctx: RouteContext) => {
      try {
        return send(ctx.res, 200, await handler(ctx), { "cache-control": "no-store" });
      } catch (error) {
        const status = Number((error as { status?: number }).status) || 500;
        if (status === 500 && signIn) console.error(`[mcp] ${ctx.url.pathname} failed:`, signInErrorForLog(error));
        return send(ctx.res, status, {
          error:
            status !== 500
              ? String((error as Error).message)
              : signIn
                ? "Something went wrong with the sign-in. Try again in a moment."
                : "Something went wrong saving the MCP server.",
        });
      }
    };
  // A PUT always carries an object: `null` never deletes (that's DELETE).
  const body = async (req: IncomingMessage) => {
    requireJson(req);
    const value = await readBody(req, 64 * 1024);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Object.assign(new Error("Send the server as a JSON object."), { status: 400 });
    return value;
  };
  const changed = (scope: string) => events.emit("mcp", { action: "changed", scope });

  const envOf = (url: URL) => url.searchParams.get("environmentId") || undefined;
  const otherOrg = () =>
    Object.assign(new Error("That MCP server is another organization's."), { status: 409, code: "other-organization" });
  /** Refuses a server the request's organization can't use. */
  const mustAllow = async (req: IncomingMessage, url: URL, name: unknown, projectId?: string) => {
    const limit = await scope(req, envOf(url), projectId);
    if (limit && typeof name === "string" && !limit.allows(name)) throw otherOrg();
    return limit;
  };

  router.get(
    "/api/mcp",
    safe(async ({ req, url }) => {
      const list = await mcp.list(envOf(url));
      const limit = await scope(req, envOf(url));
      if (!limit) return list;
      const mine = <T,>(record: Record<string, T>) =>
        Object.fromEntries(Object.entries(record).filter(([name]) => limit.allows(name)));
      return {
        ...list,
        servers: mine(list.servers as Record<string, unknown>),
        projects: Object.fromEntries(
          Object.entries(list.projects as Record<string, Record<string, unknown>>).map(([id, servers]) => [
            id,
            mine(servers),
          ]),
        ),
      };
    }),
  );
  // Stage a proposed server without saving it: initialize + tools/list against the edited copy.
  router.post(
    "/api/mcp/verify",
    safe(async ({ req, url }) => {
      const value = await body(req);
      const name = String(value.name ?? "");
      const projectId = value.projectId === undefined ? undefined : String(value.projectId);
      if (!value.input || typeof value.input !== "object" || Array.isArray(value.input))
        throw Object.assign(new Error("Send the proposed server as input."), { status: 400 });
      // (#306) Checking another organization's server would reuse the secrets saved for it.
      await mustAllow(req, url, name, projectId);
      return mcp.verify(name, value.input, projectId, envOf(url));
    }),
  );
  router.put(
    new RegExp(`^/api/mcp/servers/${NAME}$`),
    safe(async ({ req, url, match }) => {
      const limit = await scope(req, envOf(url));
      const input = await body(req);
      // A new name is this organization's; one that is there already and not its own is another's.
      const added = onConnection || limit ? !(match![1] in (await mcp.list(envOf(url))).servers) : false;
      const fresh = !!limit && added;
      if (limit && !fresh && !limit.allows(match![1])) throw otherOrg();
      let result;
      if (fresh) {
        await limit!.claim(match![1]);
        // A new server is saved off first, switched off in every other organization's bot projects, and only then on:
        // no session of theirs starts with it in between. One that couldn't be switched off there stays off.
        result = await mcp.save(match![1], { ...input, enabled: false }, envOf(url));
        if (input.enabled !== false) {
          if (await limit!.holdAll()) result = await mcp.save(match![1], input, envOf(url));
          else result = { ...result, keptOff: true };
        }
      } else result = await mcp.save(match![1], input, envOf(url));
      if (added) onConnection?.(req, match![1], true);
      limit?.changed();
      changed("environment");
      return result;
    }),
  );
  router.delete(
    new RegExp(`^/api/mcp/servers/${NAME}$`),
    safe(async ({ req, url, match }) => {
      await mustAllow(req, url, match![1]);
      // Asked before: a name that was no server is removed from nothing, and nothing is disconnected.
      const before = onConnection ? await mcp.list(envOf(url)).catch(() => null) : null;
      const existed = Boolean(before && match![1] in before.servers);
      const result = await mcp.save(match![1], null, envOf(url));
      onRemoved?.(match![1], envOf(url));
      if (existed) onConnection?.(req, match![1], false);
      changed("environment");
      return result;
    }),
  );
  router.put(
    new RegExp(`^/api/mcp/projects/${PROJECT}/servers/${NAME}$`),
    safe(async ({ req, url, match }) => {
      const input = await body(req);
      // Switching another organization's server off in a project is always fine; anything else is refused. The
      // organization is the one of the bot whose project it is, whatever tab asks.
      const limit =
        input.enabled !== false
          ? await mustAllow(req, url, match![2], match![1])
          : await scope(req, envOf(url), match![1]);
      const result = await mcp.saveProject(match![1], match![2], input, envOf(url));
      limit?.changed(match![1]);
      changed(match![1]);
      return result;
    }),
  );
  router.delete(
    new RegExp(`^/api/mcp/projects/${PROJECT}/servers/${NAME}$`),
    safe(async ({ req, url, match }) => {
      const limit = await mustAllow(req, url, match![2], match![1]);
      const result = await mcp.saveProject(match![1], match![2], null, envOf(url));
      limit?.changed(match![1]); // back to the server's own switch: held off again where it is another organization's
      changed(match![1]);
      return result;
    }),
  );
  router.get(
    new RegExp(`^/api/mcp/projects/${PROJECT}/effective$`),
    safe(async ({ url, match }) => ({ servers: await mcp.effective({ projectId: match![1] }, envOf(url)) })),
  );
  router.get(
    /^\/api\/mcp\/machines\/([a-zA-Z0-9_-]{1,128})$/,
    safe(async ({ url, match }) => mcp.linked(match![1], url.searchParams.get("projectId") || undefined)),
  );
  router.post(
    "/api/mcp/sync",
    safe(async ({ req }) => {
      const input = await body(req);
      const result = await mcp.syncToFleet(input);
      changed("fleet");
      return result;
    }),
  );
  router.get(
    "/api/mcp/gateway",
    safe(({ url }) => mcp.gatewayServers(envOf(url))),
  );
  router.post(
    /^\/api\/mcp\/gateway\/(start|complete|sign-out)$/,
    safe(
      async ({ req, url, match }) => {
        const step = match![1] === "sign-out" ? "signOut" : (match![1] as "start" | "complete");
        const input = await body(req);
        await mustAllow(req, url, input.name);
        const result = await mcp.gatewaySignIn(step, { ...input, environmentId: envOf(url) });
        changed("gateway");
        return result;
      },
      { signIn: true },
    ),
  );
  router.post(
    /^\/api\/mcp\/sign-in\/(start|complete|check)$/,
    safe(
      async ({ req, url, match }) => {
        const input = await body(req);
        await mustAllow(req, url, input.server);
        return mcp.signIn(match![1] as "start" | "complete" | "check", { ...input, environmentId: envOf(url) });
      },
      { signIn: true },
    ),
  );

  return { handle: router.handle };
}
