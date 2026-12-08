// fork: the routes behind "Import" in Settings › Connectors' add dialog (issue #82, part 2). The caller has already checked the
// user is signed in.
//   GET  /api/mcp/import/sources   the servers found in Claude Code, Codex, Claude Desktop and Cursor on this machine, with no
//                                  secret value in the answer, and which are already added
//   POST /api/mcp/import           { items: [{ key, fingerprint, name?, copySecrets? }] } -> { results }: a server whose fingerprint (of what
//                                  was shown) no longer matches its file is refused; saves each chosen server. The files
//                                  are read again here; a secret goes along only for an item whose `copySecrets` is true.
// Nothing here writes to any tool's own config.
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  importServers,
  readSources,
  viewSources,
  type ExistingServer,
  type SourceContext,
} from "./fork-mcp-sources.mts";

const MAX_ITEMS = 100;

export function createMcpImportRoutes({
  context,
  unavailable = () => null,
  existing,
  save,
  changed = () => {},
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  context: () => SourceContext;
  /** Why Import can't be used here, or null. A profile of its own never reads the owner's other apps' files. */
  unavailable?: () => string | null;
  /** The servers T3 already has, by name. */
  existing: () => Promise<Record<string, ExistingServer>>;
  /** The gateway's own save of one server (it words its errors and keeps secrets out of them). */
  save: (name: string, input: Record<string, unknown>) => Promise<unknown>;
  /** Told after something was saved, so other open pages read the list again. */
  changed?: () => void;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/mcp/import/sources" && req.method === "GET") {
        const why = unavailable();
        if (why) return (send(res, 200, { sources: [], unavailable: why }, noStore), true);
        const found = await readSources(context());
        let servers: Record<string, ExistingServer> = {};
        try {
          servers = await existing();
        } catch {
          // T3 can't say what is added: nothing is marked, and the save refuses a taken name anyway.
        }
        send(res, 200, { sources: viewSources(found, servers) }, noStore);
        return true;
      }
      if (url.pathname === "/api/mcp/import" && req.method === "POST") {
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        const why = unavailable();
        if (why) return (send(res, 403, { error: why }), true);
        requireJson(req);
        const body = await readBody(req, 64 * 1024);
        const items = body && typeof body === "object" && Array.isArray(body.items) ? body.items : null;
        if (
          !items ||
          items.length === 0 ||
          items.length > MAX_ITEMS ||
          items.some((item: unknown) => !item || typeof (item as { key?: unknown }).key !== "string")
        )
          return (send(res, 400, { error: "Send the servers to import as items: [{ key }]." }), true);
        let servers: Record<string, ExistingServer> = {};
        try {
          servers = await existing();
        } catch {
          // Saving checks names itself.
        }
        const results = await importServers(
          items.map((item: { key: string; name?: unknown; copySecrets?: unknown; fingerprint?: unknown }) => ({
            key: item.key,
            ...(typeof item.name === "string" ? { name: item.name } : {}),
            ...(typeof item.fingerprint === "string" ? { fingerprint: item.fingerprint } : {}),
            copySecrets: item.copySecrets === true,
          })),
          context(),
          { existing: servers, save },
        );
        if (results.some((result) => result.ok)) changed();
        send(res, 200, { results }, noStore);
        return true;
      }
      return false;
    },
  };
}
