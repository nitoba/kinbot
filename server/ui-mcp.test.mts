// (#204) ui_show on the Bots' tool server: a good spec is accepted, a bad one comes back to the bot with every problem, and
// the tool is listed beside the Vault's: a description short enough for every agent to read whole, the catalog in its parameter's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { UI_EXAMPLES } from "../shared/ui-examples.mts";
import { UI_CATALOG, checkUiSpec } from "../shared/ui-spec.mts";
import { UI_TOOLS, createUiTools } from "./ui-mcp.mts";
import { createBotTools } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const textOf = (result: ToolResult) => result.content.map((part) => part.text).join("\n");

function tools(log: string[] = []) {
  return createBotTools({
    vault: {} as Parameters<typeof createBotTools>[0]["vault"],
    access: { itemsFor: async () => "all" as const, add: async () => {} },
    findBotByThread: async () => ({ slug: "alpha" }),
    listTabs: async () => [],
    typeIntoTab: async () => {},
    extra: createUiTools({ log: (line) => log.push(line) }),
  });
}
const call = async (bot: ReturnType<typeof tools>, args: Record<string, unknown>) =>
  (await bot.handleRpc(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ui_show", arguments: args } },
    { botSlug: "alpha" },
  ))!.result as ToolResult;

test("the tool is listed beside the Vault's: its description fits where an agent cuts it, its parameter's holds the catalog", async () => {
  const bot = tools();
  const list = await bot.handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { botSlug: "alpha" });
  const listed = (list!.result as { tools: { name: string; description: string; inputSchema: any }[] }).tools;
  const tool = listed.find((entry) => entry.name === "ui_show");
  assert.ok(tool);
  assert.ok(listed.some((entry) => entry.name === "vault_list"));
  const pieces = tool.inputSchema.properties.spec.description as string;
  for (const type of Object.keys(UI_CATALOG)) assert.ok(pieces.includes(`${type}:`), type);
  assert.ok(Buffer.byteLength(tool.description) < 2048, String(Buffer.byteLength(tool.description)));
  const example = /^\{"root".*$/m.exec(tool.description);
  assert.equal(checkUiSpec(example![0]).ok, true, "the example is a card");
  assert.match(tool.description, /question tool/);
  assert.match(tool.description, /request_secret/);
  assert.equal(UI_TOOLS[0].name, "ui_show");
});

test("a valid spec is accepted and says that the answer comes as the person's next message", async () => {
  const log: string[] = [];
  const result = await call(tools(log), { spec: UI_EXAMPLES.plans });
  assert.equal(result.isError, undefined);
  assert.equal(JSON.parse(textOf(result)).shown, true);
  assert.match(textOf(result), /next message/);
  assert.ok(log.some((line) => /ui_show \d+ elements/.test(line)));
});

test("an invalid spec comes back to the bot with every problem, and nothing is shown", async () => {
  const result = await call(tools(), {
    spec: {
      root: "c",
      elements: {
        c: { type: "Card", props: { title: "x", icon: "lock" }, children: ["p"] },
        p: { type: "PasswordField", props: {} },
      },
    },
  });
  assert.equal(result.isError, true);
  const text = textOf(result);
  assert.match(text, /The card wasn't drawn\. Fix these and call ui_show again/);
  assert.match(text, /icon "lock" is refused/);
  assert.match(text, /"PasswordField" isn't in the catalog and never will be/);
  assert.doesNotMatch(text, /"shown"/);
});

test("a missing spec, text that isn't JSON and an oversized spec are refused the same way", async () => {
  const bot = tools();
  assert.equal((await call(bot, {})).isError, true);
  assert.equal((await call(bot, { spec: "{nope" })).isError, true);
  const huge = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["t"] },
      t: { type: "Text", props: { text: "y" }, pad: "z".repeat(40_000) },
    },
  };
  assert.match(textOf(await call(bot, { spec: huge })), /bytes; the limit is 32768/);
});
