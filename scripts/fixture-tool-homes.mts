// The other AI apps' config files, as sample data for the connectors fixture (issue #82, part 2): what Claude Code, Codex, Claude
// Desktop and Cursor hold on a person's machine, written into the fixture's own home so "Import" has something to find. Every address
// is under `.example.invalid` and every key is invented: nothing here can reach a real server.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { sourceFile } from "../server/mcp-sources.mts";

export const TOOL_SECRET = "BSA-fixture-0000000000000000";
export const TOOL_DB_PASSWORD = "fixture-db-password";

export const CLAUDE_CODE_SAMPLE = {
  numStartups: 12,
  mcpServers: {
    filesystem: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Documents"],
      env: {},
    },
    "brave-search": {
      type: "stdio",
      command: "npx",
      args: ["-y", "@brave/brave-search-mcp-server"],
      env: { BRAVE_API_KEY: TOOL_SECRET },
    },
    sentry: { type: "http", url: "https://mcp.sentry.example.invalid/mcp" },
    context7: { type: "http", url: "https://mcp.context7.example.invalid/mcp" },
  },
};

export const CODEX_SAMPLE = `model = "gpt-5"

[mcp_servers.postgres]
command = "uvx"
args = ["postgres-mcp", "--access-mode=restricted"]

[mcp_servers.postgres.env]
DATABASE_URI = "postgresql://readonly:${TOOL_DB_PASSWORD}@localhost:5432/analytics"

[mcp_servers.playwright]
command = "npx"
args = ["@playwright/mcp@latest"]
`;

/** Claude Desktop keeps its file elsewhere on each system: where the import looks for it on this one. */
export const claudeDesktopFile = (home: string) => sourceFile("claude-desktop", { home, env: {} }).file;

export async function seedToolHomes(root: string) {
  const home = path.join(root, "home");
  const put = async (relative: string, content: string) => {
    await mkdir(path.dirname(path.join(home, relative)), { recursive: true });
    await writeFile(path.join(home, relative), content);
  };
  await put(".claude.json", JSON.stringify(CLAUDE_CODE_SAMPLE, null, 2) + "\n");
  await put(".codex/config.toml", CODEX_SAMPLE);
  await put(
    path.relative(home, claudeDesktopFile(home)),
    JSON.stringify(
      { mcpServers: { memory: { command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] } } },
      null,
      2,
    ) + "\n",
  );
  await put(
    ".cursor/mcp.json",
    JSON.stringify({ mcpServers: { fetch: { command: "uvx", args: ["mcp-server-fetch"] } } }, null, 2) + "\n",
  );
}
