// (#174) Executor's own token in a bot's tool config files (`BOT_TOOL_FILES`), as Kinbot wrote them before #101. Since then they
// hold the gateway's address and the bot's own token, which is not looked for. Only a hash leaves here.
import { createHash } from "node:crypto";
import { parseToml } from "./toml-lite.mts";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** The hash of Executor's token in one file's text, or null. */
export function executorTokenIn(file: string, text: string): string | null {
  let server: Record<string, unknown>;
  try {
    server = file.endsWith(".toml")
      ? record(record(parseToml(text).mcp_servers).executor)
      : record(record(record(JSON.parse(text)).mcpServers).executor);
    // The gateway's own address, with the bot's token.
    if (new URL(String(server.url)).pathname.replace(/\/$/, "").endsWith("/mcp/executor")) return null;
  } catch {
    return null;
  }
  const headers = record(server.headers ?? server.http_headers);
  const token = /^Bearer\s+(\S+)$/.exec(String(headers.Authorization ?? ""))?.[1];
  return token ? tokenHash(token) : null;
}
