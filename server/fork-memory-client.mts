// fork: the gateway's side of the conversation with Kinbot's own ai-memory (issue #112), over the loopback only.
//   Reads  (a bot's own key): the read-only REST API, `POST /api/v1/search` and `GET /api/v1/workspaces/…/pages/…`.
//   Writes (the root token, only the gateway has it): the MCP tools `memory_write_page` and `memory_delete_page`.
// `node:http` and not `fetch`: Bun's fetch follows proxy variables, and this must never leave the loopback.
import http from "node:http";

export const WORKSPACE = "kinbot";

/** An answer ai-memory refused (4xx/5xx) or one that doesn't parse. The message never holds a token. */
export class MemoryError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.name = "MemoryError";
    this.status = status;
  }
}

export type RawHit = {
  workspace: string;
  project: string;
  path: string;
  title: string;
  kind?: string;
  snippet: string;
  rank: number;
};

export type PageListing = { path: string; title: string; kind?: string; updated_at?: string };
export type RawPage = { path: string; title: string; body_markdown: string };

const TIMEOUT_MS = 8_000;

function call(
  base: URL,
  method: "GET" | "POST",
  pathname: string,
  token: string | null,
  body?: unknown,
  timeoutMs = TIMEOUT_MS,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const request = http.request(
      {
        host: base.hostname,
        port: base.port,
        path: pathname,
        method,
        agent: false,
        headers: {
          accept: "application/json, text/event-stream",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(payload ? { "content-type": "application/json", "content-length": String(payload.length) } : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) return request.destroy(new MemoryError("The memory store's answer is too large"));
          chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }),
        );
        response.on("error", reject);
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new MemoryError("The memory store didn't answer in time")));
    request.on("error", (error) =>
      reject(
        error instanceof MemoryError
          ? error
          : new MemoryError(
              `The memory store isn't answering (${(error as NodeJS.ErrnoException).code ?? error.message})`,
            ),
      ),
    );
    if (payload) request.write(payload);
    request.end();
  });
}

const refusal = (status: number, text: string) => {
  let reason = "";
  try {
    const parsed = JSON.parse(text);
    reason = String(parsed?.error ?? parsed?.message ?? "");
  } catch {
    reason = text.slice(0, 160);
  }
  return new MemoryError(reason.slice(0, 240) || `The memory store answered ${status}`, status);
};

const pagePath = (workspace: string, project: string, page: string) =>
  `/api/v1/workspaces/${encodeURIComponent(workspace)}/projects/${encodeURIComponent(project)}/pages/${page.split("/").map(encodeURIComponent).join("/")}`;

export function createMemoryClient({ url }: { url: () => string | null }) {
  const base = () => {
    const current = url();
    if (!current) throw new MemoryError("The memory store isn't running");
    return new URL(current);
  };

  async function json<T>(method: "GET" | "POST", pathname: string, token: string, body?: unknown): Promise<T> {
    const { status, text } = await call(base(), method, pathname, token, body);
    if (status < 200 || status >= 300) throw refusal(status, text);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new MemoryError("The memory store's answer didn't parse", status);
    }
  }

  /** One MCP tool call, as the root. Throws the tool's own message when it says it failed. */
  async function tool(token: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const answer = await json<{
      result?: { content?: { text?: string }[]; isError?: boolean };
      error?: { message?: string };
    }>("POST", "/mcp", token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    if (answer.error)
      throw new MemoryError(String(answer.error.message ?? "The memory store refused the call").slice(0, 240));
    const text = answer.result?.content?.[0]?.text ?? "";
    if (answer.result?.isError) throw new MemoryError(text.slice(0, 240) || "The memory store refused the call");
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  return {
    /** Liveness only: the one route that needs no token. */
    async healthy(timeoutMs = 1_000): Promise<boolean> {
      try {
        const { status } = await call(base(), "GET", "/healthz", null, undefined, timeoutMs);
        return status === 200;
      } catch {
        return false;
      }
    },
    /** FTS over the given projects of the kinbot workspace; ai-memory refuses one the key can't read, as a whole. */
    search: (token: string, { q, projects, limit }: { q: string; projects: string[]; limit: number }) =>
      json<RawHit[]>("POST", "/api/v1/search", token, {
        q,
        scopes: projects.map((project) => ({ workspace: WORKSPACE, project })),
        limit,
      }),
    readPage: (token: string, project: string, page: string) =>
      json<RawPage>("GET", pagePath(WORKSPACE, project, page), token),
    listPages: (token: string, project: string) =>
      json<PageListing[]>(
        "GET",
        `/api/v1/workspaces/${encodeURIComponent(WORKSPACE)}/projects/${encodeURIComponent(project)}/pages`,
        token,
      ),
    status: (token: string) => json<Record<string, any>>("GET", "/admin/status", token),
    /** Every workspace/project pair in the store (root only): the gateway looks for projects of bots that are gone. */
    listProjects: async (token: string): Promise<{ workspace: string; project: string }[]> =>
      (
        (await json<{ projects?: { workspace_name: string; project_name: string }[] }>("GET", "/admin/projects", token))
          .projects ?? []
      ).map((entry) => ({ workspace: entry.workspace_name, project: entry.project_name })),
    writePage: (token: string, project: string, page: string, title: string, body: string) =>
      tool(token, "memory_write_page", { workspace: WORKSPACE, project, path: page, title, body, kind: "note" }),
    deletePage: (token: string, project: string, page: string) =>
      tool(token, "memory_delete_page", { workspace: WORKSPACE, project, path: page }),
  };
}

export type MemoryClient = ReturnType<typeof createMemoryClient>;
