// The routes behind "Import" in Settings › Connectors' add dialog (issue #82, part 2). The caller has already checked the
// user is signed in.
//   GET  /api/mcp/import/sources   the servers found in Claude Code, Codex, Claude Desktop and Cursor on this machine, with no
//                                  secret value in the answer, and which are already added
//   POST /api/mcp/import           { items: [{ key, fingerprint, name?, copySecrets? }] } -> { results }: a server whose fingerprint (of what
//                                  was shown) no longer matches its file is refused; saves each chosen server. The files
//                                  are read again here; a secret goes along only for an item whose `copySecrets` is true.
//   POST /api/mcp/probe            { url } -> { status: "open" | "oauth" | "credentials" | "unreachable", … }: does that address ask for an
//                                  OAuth sign-in (the MCP authorization spec's discovery, `mcp-oauth-probe.mts`). No credentials
//                                  are sent, and it goes only to the address typed and the sign-in details that address names.
// Nothing here writes to any tool's own config.
import type { IncomingMessage, ServerResponse } from "node:http";
import { probeOAuth, type Probe } from "./mcp-oauth-probe.mts";
import { importServers, readSources, viewSources, type ExistingServer, type SourceContext } from "./mcp-sources.mts";

const MAX_ITEMS = 100;
/** Said to a device that isn't this computer: the files are this computer's, and so are the keys in them. */
export const REMOTE_IMPORT_MESSAGE =
  "Import works on the computer where Kinbot runs. Open Kinbot there to import your other apps' servers.";

export function createMcpImportRoutes({
  context,
  unavailable = () => null,
  existing,
  save,
  probe = probeOAuth,
  remote = () => false,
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
  save: (name: string, input: Record<string, unknown>, req: IncomingMessage) => Promise<unknown>;
  /** Asks an address whether it needs an OAuth sign-in (a test gives its own). */
  probe?: (url: unknown) => Promise<Probe>;
  /** Whether the request comes from another device (a phone on the tailnet, a tunnel): it may not read this computer's other apps' files, copy their keys, or make it call an address. */
  remote?: (req: IncomingMessage) => boolean;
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
        if (remote(req)) return (send(res, 403, { error: REMOTE_IMPORT_MESSAGE }, noStore), true);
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
      if (url.pathname === "/api/mcp/probe" && req.method === "POST") {
        // A POST that makes the gateway call an address: the app's own origin only, like every other change.
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (remote(req))
          return (send(res, 403, { error: "Checking an address for a sign-in only works from this computer." }), true);
        requireJson(req);
        const body = await readBody(req, 8 * 1024);
        if (!body || typeof body.url !== "string") return (send(res, 400, { error: "Send the address as url." }), true);
        send(res, 200, await probe(body.url), noStore);
        return true;
      }
      if (url.pathname === "/api/mcp/import" && req.method === "POST") {
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (remote(req)) return (send(res, 403, { error: REMOTE_IMPORT_MESSAGE }, noStore), true);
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
          { existing: servers, save: (name, input) => save(name, input, req) },
        );
        if (results.some((result) => result.ok)) changed();
        send(res, 200, { results }, noStore);
        return true;
      }
      return false;
    },
  };
}
