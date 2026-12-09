// fork: how a token Kinbot got by signing in reaches T3 (issue #72): as the server's `Authorization: Bearer …` header, a `sensitive` value T3 keeps in
// its secret store, with the server's other headers and its OAuth client left as they are. A token is for the address it was obtained for, so the
// delivery names that address and refuses (ServerChangedError) when the server has another one by then: a server pointed somewhere else never gets it.
import { ServerChangedError } from "./fork-oauth-signin.mts";
import type { McpServerInput } from "./mcp-servers.mts";

/** The part of the MCP settings this needs (`createMcpServers`'s own `list` and `save`; a test gives its own). */
export type TokenTarget = {
  list: (environmentId?: string | null) => Promise<{
    supported: boolean;
    servers: Record<
      string,
      {
        enabled: boolean;
        url?: string;
        headers?: Record<string, string | { stored: boolean }>;
        oauth?: { clientId: string; clientSecret?: string | { stored: boolean } };
      }
    >;
  }>;
  save: (name: string, input: McpServerInput, environmentId?: string | null) => Promise<unknown>;
};

const same = (a: string | undefined, b: string) => {
  const left = a ? URL.parse(a) : null;
  const right = URL.parse(b);
  return left !== null && right !== null && left.href === right.href;
};

export function createTokenDelivery(target: () => TokenTarget) {
  return {
    /** The server's address in T3, or null when there is no such server (or it is a command). */
    async serverUrl(name: string, environmentId: string | null): Promise<string | null> {
      const list = await target().list(environmentId);
      const url = list.supported ? list.servers[name]?.url : undefined;
      return typeof url === "string" && url ? url : null;
    },
    async deliver(name: string, environmentId: string | null, token: string, expectedUrl: string): Promise<void> {
      const list = await target().list(environmentId);
      const server = list.supported ? list.servers[name] : undefined;
      if (!server?.url || !same(server.url, expectedUrl)) throw new ServerChangedError();
      const headers: Record<string, string | { stored: true } | { secret: string }> = {};
      for (const [header, value] of Object.entries(server.headers ?? {})) {
        if (header.toLowerCase() === "authorization") continue;
        if (typeof value === "string") headers[header] = value;
        else if (value.stored) headers[header] = { stored: true };
      }
      headers.Authorization = { secret: `Bearer ${token}` };
      const secret = server.oauth?.clientSecret;
      await target().save(
        name,
        {
          enabled: server.enabled,
          url: server.url,
          headers,
          ...(server.oauth
            ? {
                oauth: {
                  clientId: server.oauth.clientId,
                  ...(typeof secret === "object" && secret.stored ? { clientSecret: { stored: true as const } } : {}),
                },
              }
            : {}),
        },
        environmentId,
      );
    },
  };
}
