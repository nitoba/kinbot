// Settings › Organization's AI account and connected apps (#306): what an organization connects, and the owner's choice.
//   GET /api/organizations/:id/connections  -> { ai, mcp, executor } as `ChoiceView`s (ids only: the app names them)
//   PUT /api/organizations/:id/connections  { ai?: { ids } | { shared: true } | null, mcp?: same, executorShared?: boolean }
//                                            -> the same view. null: back to the default (everything for the first, nothing
//                                            for another). 409 when an id is another organization's.
import type { IncomingMessage } from "node:http";
import { logEvent } from "./action-log.mts";
import { can } from "./organizations.mts";
import { ConnectionsError, parseChoice, type ConnectionsStore, type ListChoice } from "./organization-connections.mts";
import type { ConnectionsLink } from "./organization-connections-live.mts";
import type { OrganizationsStore } from "./organizations-store.mts";
import { createRouter, type SendFn } from "./routes/router.mts";

const ROUTE = /^\/api\/organizations\/(org_[a-f0-9]{12})\/connections$/;
const NO_STORE = { "cache-control": "no-store" };

/** A choice as sent: null (back to the default), a list of ids, or `{ shared: true }`. */
function choice(value: unknown): ListChoice | null {
  if (value === null) return null;
  const parsed = parseChoice(value);
  if (!parsed) throw new ConnectionsError("Send a list of ids, or { shared: true }.");
  return parsed;
}

export function createConnectionsRoutes({
  organizations,
  connections,
  link,
  known,
  changed,
  send,
  readBody,
  requireJson,
}: {
  organizations: () => OrganizationsStore | null;
  connections: ConnectionsStore;
  link: ConnectionsLink;
  /** The AI accounts (T3 provider instances) and MCP servers there are now. */
  known: () => Promise<{ instances: string[]; servers: string[] }>;
  /** What an organization may use changed: the bots' tools and switches are written again. */
  changed: () => void;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();
  /** The organization, when the owner reaches it; else a 404 (never "not yours"). */
  const reach = (res: Parameters<SendFn>[0], id: string) => {
    const store = organizations();
    if (!store) return void send(res, 503, { error: "The organizations can't be read right now." });
    const owner = { kind: "server-owner" as const, organizations: new Set(store.list().map((org) => org.id)) };
    if (!store.find(id) || !can(owner, "organization.rename", { kind: "organization", org: id }))
      return void send(res, 404, { error: "Organization not found." });
    return store;
  };
  const view = async (id: string) => ({ ...link.view(id, await known()), first: link.layout().ids[0] === id });
  type View = Awaited<ReturnType<typeof view>>;
  /** (stage 4) What the organization gained or lost, one entry each, by id (an AI account's, a server's). */
  const note = (orgId: string, before: View, after: View) => {
    const entry = (connected: boolean, connection: "ai" | "mcp" | "executor", name?: string) =>
      logEvent({
        orgId,
        actor: { personId: null, serverOwner: true },
        kind: connected ? "connection.connected" : "connection.disconnected",
        ...(name ? { subject: { name } } : {}),
        details: { connection },
      });
    for (const kind of ["ai", "mcp"] as const) {
      for (const id of after[kind].ids) if (!before[kind].ids.includes(id)) entry(true, kind, id);
      for (const id of before[kind].ids) if (!after[kind].ids.includes(id)) entry(false, kind, id);
    }
    if (before.executor.kind !== after.executor.kind) entry(after.executor.kind !== "none", "executor");
  };

  router.get(ROUTE, async ({ res, match }) => {
    if (!reach(res, match![1])) return;
    return send(res, 200, await view(match![1]), NO_STORE);
  });

  router.put(ROUTE, async ({ req, res, match }) => {
    requireJson(req);
    const body = await readBody(req, 8192);
    const id = match![1];
    if (!reach(res, id)) return;
    // What was saved before a part was refused still counts: the bots' switches follow it either way.
    const before = await view(id);
    let saved = false;
    try {
      const layout = link.layout();
      if (body.ai !== undefined) saved = !!(await connections.setChoice(layout, id, "ai", choice(body.ai)));
      if (body.mcp !== undefined) saved = !!(await connections.setChoice(layout, id, "mcp", choice(body.mcp))) || saved;
      if (typeof body.executorShared === "boolean")
        saved = !!(await connections.setExecutorShared(layout, id, body.executorShared)) || saved;
    } catch (error) {
      if (saved) {
        changed();
        note(id, before, await view(id));
      }
      if (error instanceof ConnectionsError) return send(res, error.status, { error: error.message });
      throw error;
    }
    changed();
    const after = await view(id);
    note(id, before, after);
    return send(res, 200, after, NO_STORE);
  });

  return router;
}
