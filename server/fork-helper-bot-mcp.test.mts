// fork (#169): the arguments of `bot_create` are checked like the owner's New bot form, the caller is the bearer's bot, and the shared
// bearer can't make one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHelperBotTools, helperBotInput, HELPER_BOT_TOOLS } from "./fork-helper-bot-mcp.mts";

const creator = { slug: "alpha", name: "Alpha", section: "Work" };
const made: { input: any; origin: any }[] = [];
const tools = createHelperBotTools({
  getBot: async (slug) => (slug === "alpha" ? creator : null),
  create: async (input, origin) => {
    made.push({ input, origin });
    return { slug: "helper-one", name: input.name };
  },
});
const context = (botSlug: string | null) => ({
  auth: { botSlug, legacy: botSlug === null },
  botFor: async () => {
    throw new Error("the thread id isn't what says who is asking");
  },
});
const text = (result: any) => result.content[0].text as string;

test("bot_create is a tool of the bot MCP, and the caller is the bearer's bot", async () => {
  assert.deepEqual(
    tools.tools.map((tool) => tool.name),
    HELPER_BOT_TOOLS.map((tool) => tool.name),
  );
  const done: any = await tools.call(
    "bot_create",
    {
      name: " Helper One ",
      label: "Checks invoices",
      shape: "egg",
      color: "teal",
      brief: "Start now",
      createdBy: "Mallory",
      threadId: "x",
    },
    context("alpha"),
  );
  assert.equal(done.isError, undefined, text(done));
  assert.equal(JSON.parse(text(done)).slug, "helper-one");
  const { input, origin } = made.at(-1)!;
  assert.deepEqual(input, {
    name: "Helper One",
    section: "Work",
    label: "Checks invoices",
    shape: "egg",
    color: "teal",
  });
  assert.deepEqual(
    origin,
    { createdBy: "Alpha", brief: "Start now" },
    "who made it is the bot, not a name in the call",
  );
});

test("the shared bearer, and a bearer of a bot that is gone, make nothing", async () => {
  const before = made.length;
  assert.match(text(await tools.call("bot_create", { name: "X" }, context(null))), /doesn't name one/);
  assert.match(text(await tools.call("bot_create", { name: "X" }, context("ghost"))), /wasn't found/);
  assert.match(text(await tools.call("nope", {}, context("alpha"))), /Unknown tool/);
  assert.equal(made.length, before);
});

const ok = (args: Record<string, unknown>) => helperBotInput(args, creator);

test("a name, a face, a role and a brief are checked before anything is made", () => {
  assert.throws(() => ok({}), /Enter a name/);
  assert.throws(() => ok({ name: "   " }), /Enter a name/);
  assert.throws(() => ok({ name: "n".repeat(101) }), /limited to 100/);
  assert.throws(() => ok({ name: 7 }), /name must be text/);
  assert.throws(() => ok({ name: "A", shape: "triangle" }), /shape must be one of/);
  assert.throws(() => ok({ name: "A", label: "l".repeat(61) }), /label is limited to 60/);
  assert.throws(() => ok({ name: "A", brief: "b".repeat(20_001) }), /brief is limited to 20,000/);
  assert.equal(ok({ name: "A", shape: "ball" }).input.shape, "ball");
  assert.equal(ok({ name: "A", shape: "sphere" }).input.shape, "sphere", "the older names the engine still reads");
  assert.equal(ok({ name: "A" }).input.section, "Work");
  assert.equal(helperBotInput({ name: "A" }, { section: null }).input.section, null);
  assert.deepEqual(Object.keys(ok({ name: "A" }).input).toSorted(), ["name", "section"]);
});
