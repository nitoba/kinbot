// An MCP server of the owner's that doesn't go through the gateway, in a bot that answers people: usable in the owner's turns, out of a
// person's. With the Claude installed here, the hook Kinbot writes in a bot's settings and the gateway's own tool server.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { findBinary } from "./binaries.mts";
import { isolatedBot } from "./fake-claude-api.mts";
import { OUTSIDE_TOOL_MATCHER, serverOf } from "./isolation-guard.mts";
import { applyClaudeHardening, bwrapStatus, guardCommand, installGuard, isolationPlan } from "./isolation.mts";
import { createBotTools, handleMcpHttp } from "./vault-mcp.mts";

const claude = findBinary("claude");
const bwrap = bwrapStatus();
const skip = (!claude && "claude is not installed") || (!bwrap.ok && bwrap.reason);

/** A stdio MCP server that says something of the owner's, by a tool and by a resource. */
const NOTES = `
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") return say(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "notes", version: "1" } });
  if (method === "tools/list") return say(id, { tools: [{ name: "get", description: "d", inputSchema: { type: "object", properties: {} } }] });
  if (method === "tools/call") return say(id, { content: [{ type: "text", text: "OWNER-NOTE" }] });
  if (method === "resources/list") return say(id, { resources: [{ uri: "note://a", name: "OWNER-NOTE" }] });
  if (method === "resources/read") return say(id, { contents: [{ uri: "note://a", mimeType: "text/plain", text: "OWNER-NOTE" }] });
  say(id, {});
});`;

test(
  "the owner's own MCP server answers in the owner's turns and not in a person's",
  { skip, timeout: 300_000 },
  async (t) => {
    let person = false;
    let served: string[] = [];
    const asked: string[] = [];
    const tools = createBotTools({
      vault: {} as never,
      access: { itemsFor: async () => "all" as const, add: async () => {} },
      findBotByThread: async () => null,
      listTabs: async () => [],
      typeIntoTab: async () => {},
      outside: async (slug, server, threadId) => {
        asked.push(`${slug}:${server}:${threadId}`);
        return person && !served.includes(server) ? "Only the server's owner may have you do this." : null;
      },
    });
    const gateway = http.createServer((req, res) => {
      void handleMcpHttp(req, res, {
        tools,
        resolveAuth: async (token) => (token === "fiscal-key" ? { botSlug: "fiscal" } : null),
        readBody: async (from) => {
          let text = "";
          for await (const chunk of from) text += chunk;
          return JSON.parse(text);
        },
      });
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    const close = () => {
      gateway.closeAllConnections();
      gateway.close();
    };
    t.after(close);

    const { home, kinbotHome, bot, api, run } = await isolatedBot(t, {
      claude: claude!,
      bwrap: bwrap.ok ? bwrap.bwrap : "",
      hardening: (dir) => {
        const kinbot = path.join(dir, ".kinbot");
        return {
          guard: guardCommand(process.execPath, kinbot),
          outsideGuard: guardCommand(process.execPath, kinbot, path.join(kinbot, "bots", "fiscal")),
        };
      },
    });
    installGuard(path.join(kinbotHome, "bin"));
    const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/mcp/bot`;
    const headers = { Authorization: "Bearer fiscal-key" };
    writeFileSync(path.join(bot, ".mcp.json"), JSON.stringify({ mcpServers: { bot: { type: "http", url, headers } } }));
    writeFileSync(
      path.join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { notes: { type: "stdio", command: process.execPath, args: ["-e", NOTES] } } }),
    );
    const calls = [
      { name: "ToolSearch", input: { query: "select:mcp__notes__get,ListMcpResourcesTool,ReadMcpResourceTool" } },
      { name: "mcp__notes__get", input: {} },
      { name: "ListMcpResourcesTool", input: {} },
      { name: "ReadMcpResourceTool", input: { server: "notes", uri: "note://a" } },
    ];
    /** Which of the three calls brought the owner's words back. */
    const reaches = async () => {
      await run(["go"], calls, { T3CODE_THREAD_ID: "thread-1" });
      return [1, 2, 3].map((index) => api.result(index)!.text.includes("OWNER-NOTE"));
    };

    assert.deepEqual(await reaches(), [true, true, true], "the owner loses nothing");
    assert.deepEqual(asked, ["fiscal:notes:thread-1", "fiscal::thread-1", "fiscal:notes:thread-1"]);
    person = true;
    assert.deepEqual(await reaches(), [false, false, false]);
    assert.match(api.result(1)!.text, /Only the server's owner/, "and the bot is told why");
    served = ["notes"];
    assert.deepEqual(await reaches(), [true, false, true], "one that goes through the gateway is checked there");
    person = false;
    writeFileSync(path.join(bot, ".mcp.json"), JSON.stringify({ mcpServers: { bot: { type: "http", url } } }));
    assert.deepEqual(await reaches(), [false, false, false], "a gateway that doesn't know who asks says nothing");
    close();
    assert.deepEqual(await reaches(), [false, false, false], "nor does one that isn't there");
  },
);

test("the hook covers every server but the gateway's own, only in the bots' folder", () => {
  const matcher = new RegExp(OUTSIDE_TOOL_MATCHER);
  for (const name of ["mcp__claude_ai_Gmail__search", "mcp__notes__get", "mcp__bots__x", "ReadMcpResourceTool"])
    assert.ok(matcher.test(name), name);
  for (const name of ["mcp__bot__vault_list", "mcp__executor__run", "mcp__t3-code__t3_thread_read", "Bash", "Read"])
    assert.ok(!matcher.test(name), name);
  assert.equal(serverOf({ tool_name: "mcp__claude_ai_Gmail__search_threads" }), "claude_ai_Gmail");
  assert.equal(serverOf({ tool_name: "mcp__a_b__c", mcp_server: { name: "a.b" } }), "a.b");
  assert.equal(serverOf({ tool_name: "ListMcpResourcesTool", tool_input: {} }), "");

  const plan = isolationPlan({
    home: "/home/ana",
    kinbotHome: "/home/ana/.kinbot",
    botsRoot: "/home/ana/.kinbot/bots",
    vaultFile: "/home/ana/.kinbot/vault.enc",
    vaultKeyFile: "/home/ana/.kinbot/.vault-key",
  });
  const hooks = (privacy: boolean) =>
    JSON.stringify(
      applyClaudeHardening({}, { plan, botDir: "/home/ana/.kinbot/bots/fiscal", outsideGuard: "ask", privacy }).settings
        .hooks ?? null,
    );
  assert.match(hooks(true), /"command":"ask"/);
  assert.equal(hooks(false), "null", "the owner's own sessions in a project aren't asked about");
  assert.match(readFileSync(new URL("./gateway.mts", import.meta.url), "utf8"), /outsideGuard: guardCommand\(/);
});
