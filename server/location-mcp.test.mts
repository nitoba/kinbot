// (#303) location_ask on the Bots' tool server: listed beside the Vault's, said to be asked only when a request needs it and
// never stored, and a second ask from the same bot right away is refused (a loop, not a new need).
import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCATION_ASK_GAP_MS, createLocationTools } from "./location-mcp.mts";
import { createBotTools } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function tools(now: () => number, log: string[] = []) {
  return createBotTools({
    vault: {} as Parameters<typeof createBotTools>[0]["vault"],
    findBotByThread: async () => ({ slug: "alpha" }),
    listTabs: async () => [],
    typeIntoTab: async () => {},
    extra: createLocationTools({ log: (line) => log.push(line), now }),
  });
}
const ask = async (bot: ReturnType<typeof tools>) =>
  (await bot.handleRpc(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "location_ask", arguments: {} } },
    { botSlug: "alpha" } as never,
  ))!.result as ToolResult;

test("listed, with the rule: only when a request needs it, never up front, never stored", async () => {
  const bot = tools(() => 0);
  const list = await bot.handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const tool = (list!.result as { tools: { name: string; description: string; inputSchema: any }[] }).tools.find(
    (entry) => entry.name === "location_ask",
  );
  assert.ok(tool);
  assert.match(tool.description, /only when/);
  assert.match(tool.description, /Never up front/);
  assert.match(tool.description, /never write it to memory/);
  assert.ok(Buffer.byteLength(tool.description) < 2048);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), [], "the bot sends nothing the card would show");
});

test("asked, the card is shown; asked again at once, refused; later, asked again", async () => {
  let clock = 1_000;
  const log: string[] = [];
  const bot = tools(() => clock, log);
  const first = await ask(bot);
  assert.equal(first.isError, undefined);
  assert.match(first.content[0]!.text, /"shown":true/);
  clock += 10_000;
  const again = await ask(bot);
  assert.equal(again.isError, true);
  assert.match(again.content[0]!.text, /wait for their answer/);
  clock += LOCATION_ASK_GAP_MS;
  assert.equal((await ask(bot)).isError, undefined);
  assert.ok(log.some((line) => line.includes("refused")));
});
