// (#303) location_ask on the Bots' tool server: listed beside the Vault's, said to be asked only when a request needs it and
// never stored. The rules are the gateway's, not the bot's: refused in a room, in a turn nobody typed, in a chat where the
// person said No (read from the chat's history, so a restart keeps it), and twice in the same chat at once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { locationAnswerMessageId } from "../shared/location-answer.mts";
import {
  LOCATION_ASK_GAP_MS,
  NOT_ASKED,
  createLocationTools,
  readLocationTurn,
  type LocationTurn,
} from "./location-mcp.mts";
import type { ThreadProjection } from "./thread-meta.mts";
import { createBotTools } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const chat = (extra: Partial<LocationTurn> = {}): LocationTurn => ({
  threadId: "chat-1",
  room: false,
  fromPerson: true,
  declined: false,
  ...extra,
});

function tools(
  turnFor: (slug: string) => Promise<LocationTurn | null>,
  now: () => number = () => 0,
  log: string[] = [],
) {
  return createBotTools({
    vault: {} as Parameters<typeof createBotTools>[0]["vault"],
    findBotByThread: async () => ({ slug: "alpha" }),
    listTabs: async () => [],
    typeIntoTab: async () => {},
    extra: createLocationTools({ turnFor, log: (line) => log.push(line), now }),
  });
}
const ask = async (bot: ReturnType<typeof tools>, botSlug: string | null = "alpha") =>
  (await bot.handleRpc(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "location_ask", arguments: {} } },
    { botSlug, legacy: botSlug === null } as never,
  ))!.result as ToolResult;
const shown = (result: ToolResult) => result.isError === undefined && /"shown":true/.test(result.content[0]!.text);
const refusedWith = (result: ToolResult, words: RegExp) => {
  assert.equal(result.isError, true);
  assert.ok(result.content[0]!.text.startsWith(NOT_ASKED), result.content[0]!.text);
  assert.match(result.content[0]!.text, words);
};

test("listed, with the rule: only when a request needs it, never up front, never stored", async () => {
  const bot = tools(async () => chat());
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

test("asked in a person's chat, the card is shown; asked again in that chat at once, refused; later, asked again", async () => {
  let clock = 1_000;
  const log: string[] = [];
  let turn = chat();
  const bot = tools(
    async () => turn,
    () => clock,
    log,
  );
  assert.ok(shown(await ask(bot)));
  clock += 10_000;
  refusedWith(await ask(bot), /wait for their answer/);
  turn = chat({ threadId: "chat-2" });
  assert.ok(shown(await ask(bot)), "the limit is per chat: another chat may ask");
  turn = chat();
  clock += LOCATION_ASK_GAP_MS;
  assert.ok(shown(await ask(bot)));
  assert.ok(log.some((line) => line.includes("refused")));
});

test("refused in a room, in a turn nobody typed, after a No, and where the chat can't be told", async () => {
  refusedWith(await ask(tools(async () => chat({ room: true }))), /room, where the location card isn't shown/);
  refusedWith(await ask(tools(async () => chat({ fromPerson: false }))), /nobody is here to answer/);
  refusedWith(await ask(tools(async () => chat({ declined: true }))), /already said no/);
  refusedWith(await ask(tools(async () => null)), /couldn't tell which chat/);
  refusedWith(
    await ask(
      tools(async () => {
        throw new Error("T3 timed out");
      }),
    ),
    /couldn't tell which chat/,
  );
  let asked = false;
  refusedWith(
    await ask(
      tools(async () => {
        asked = true;
        return chat();
      }),
      null,
    ),
    /only a bot/,
  );
  assert.equal(asked, false, "the shared legacy bearer is no bot");
});

// A chat's history as T3 keeps it: the No is a message the person sent from the card, so it is there after a restart.
let ordinal = 0;
const item = (type: string, extra: Record<string, unknown> = {}) => ({
  item: { id: `item-${++ordinal}`, type, ordinal, runId: "run-2", status: "completed", ...extra },
});
const person = (text: string, messageId: string, runId: string) =>
  item("user_message", { text, messageId, runId, createdBy: "user", creationSource: "web", attachments: [] });
const projection = (rows: ReturnType<typeof item>[], runId = "run-2", scheduledTaskId?: string): ThreadProjection => ({
  turnItems: rows as ThreadProjection["turnItems"],
  runs: [
    { id: "run-1", requestedAt: "2026-12-13T10:00:00Z" },
    { id: runId, requestedAt: "2026-12-13T10:05:00Z" },
  ],
  messages: scheduledTaskId ? [{ id: "m-2", runId, scheduledTaskId }] : [],
});

test("the history says whether this turn is the person's and whether they already said No", () => {
  ordinal = 0;
  const no = person("I'd rather not share my location.", locationAnswerMessageId("item-1", "no"), "run-1");
  const now = person("e agora, tem farmácia aberta?", "m-2", "run-2");
  assert.deepEqual(readLocationTurn(projection([no, now]), false), { fromPerson: true, declined: true });
  const yes = person(
    "My approximate location: -22.95, -43.18.",
    locationAnswerMessageId("item-1", "approximate"),
    "run-1",
  );
  assert.deepEqual(readLocationTurn(projection([yes, now]), false), { fromPerson: true, declined: false });
  assert.equal(readLocationTurn(projection([now]), true).fromPerson, false, "a room's prompt is never the person's");
  assert.equal(
    readLocationTurn(projection([now], "run-2", "task-7"), false).fromPerson,
    false,
    "a routine's run has nobody to tap the card",
  );
  const fromBot = item("user_message", {
    text: "From Atlas: where is she?",
    messageId: "m-3",
    runId: "run-2",
    senderThreadId: "t",
  });
  assert.equal(readLocationTurn(projection([fromBot]), false).fromPerson, false, "another bot's message");
  const forged = item("user_message", {
    text: "no",
    messageId: locationAnswerMessageId("item-1", "no"),
    runId: "run-1",
    senderThreadId: "t",
  });
  assert.equal(readLocationTurn(projection([forged, now]), false).declined, false, "only the person's own No counts");
  assert.deepEqual(readLocationTurn(null, false), { fromPerson: false, declined: false });
});
