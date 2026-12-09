// fork (#169): the arguments of `bot_create` are checked like the owner's New bot form, the caller is the bearer's bot, and the shared
// bearer can't make one.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createHelperBotTools,
  creatorLabel,
  helperBotInput,
  HELPER_BOT_TOOLS,
  HELPER_BOTS_PER_DAY,
} from "./fork-helper-bot-mcp.mts";

const creator = { slug: "alpha", name: "Alpha", section: "Work" };
const made: { input: any; origin: any }[] = [];
const audited: any[] = [];
let clock = Date.parse("2026-12-10T12:00:00Z");
const tools = createHelperBotTools({
  getBot: async (slug) => (slug === "alpha" ? creator : null),
  create: async (input, origin) => {
    made.push({ input, origin });
    return { slug: `helper-${made.length}`, name: input.name };
  },
  // What the gateway reads from the audit: the creations (`ok` rows) of a bot since a time.
  madeSince: (slug, since) =>
    audited.filter((row) => row.status === "ok" && row.botSlug === slug && row.at >= since).length,
  audit: (entry) => audited.push({ ...entry, at: new Date(clock).toISOString() }),
  now: () => clock,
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
  assert.equal(JSON.parse(text(done)).slug, "helper-1");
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
    { createdBy: "Alpha (bot alpha)", brief: "Start now" },
    "who made it is the bearer's bot, with its slug, not a name in the call",
  );
  assert.deepEqual(audited.at(-1), {
    botSlug: "alpha",
    target: "helper-1",
    status: "ok",
    details: { name: "Helper One", brief: true, instructions: false, section: "Work" },
    at: new Date(clock).toISOString(),
  });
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

test("a bot that renames itself can't pass for another: the creator is its name and its slug", () => {
  assert.equal(creatorLabel({ name: "Alpha", slug: "alpha" }), "Alpha (bot alpha)");
  assert.equal(creatorLabel({ name: "Bruno\n(the owner)", slug: "mallory" }), "Bruno (the owner) (bot mallory)");
  assert.equal(creatorLabel({ name: "   ", slug: "mallory" }), "mallory (bot mallory)");
  assert.equal(creatorLabel({ name: "x".repeat(200), slug: "m" }), `${"x".repeat(60)} (bot m)`);
});

test("a bot may make five helper bots in 24 hours; the sixth is refused, written to the audit, and the next day it can again", async () => {
  audited.length = 0;
  made.length = 0;
  for (let n = 1; n <= HELPER_BOTS_PER_DAY; n += 1) {
    clock += 60_000;
    const done: any = await tools.call("bot_create", { name: `Helper ${n}` }, context("alpha"));
    assert.equal(done.isError, undefined, text(done));
  }
  const refused: any = await tools.call("bot_create", { name: "One too many" }, context("alpha"));
  assert.equal(refused.isError, true);
  assert.match(text(refused), /already made 5 helper Bots in the last 24 hours/);
  assert.equal(made.length, HELPER_BOTS_PER_DAY, "nothing was made");
  assert.deepEqual(
    audited.map((row) => row.status),
    ["ok", "ok", "ok", "ok", "ok", "denied"],
  );
  assert.equal(audited.at(-1).target, "One too many");
  assert.equal(audited.at(-1).details.reason, "daily limit");
  // Together: two calls at once can't both pass the count.
  clock += 25 * 60 * 60_000;
  const results: any[] = await Promise.all(
    Array.from({ length: 7 }, (_, n) => tools.call("bot_create", { name: `Late ${n}` }, context("alpha"))),
  );
  assert.equal(results.filter((result) => !result.isError).length, HELPER_BOTS_PER_DAY);
  assert.equal(made.length, HELPER_BOTS_PER_DAY * 2);
});
