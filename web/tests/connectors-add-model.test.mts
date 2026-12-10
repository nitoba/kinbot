// Which bots get a connector, and the words of the add dialog (issue #82, part 2). The plan is the fewest writes T3's per-project switches
// need to make a server on for exactly the bots chosen; it is checked here without a page, and the calls it makes are checked in
// connectors-add-page.test.mts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chosen,
  choiceOf,
  compatNote,
  executorBots,
  executorExcept,
  importable,
  keysLine,
  planSwitches,
  type FoundServer,
  type Target,
} from "../src/lib/kinbot/connectorsAdd.ts";

const target = (slug: string): Target => ({
  bot: { slug, name: slug[0]!.toUpperCase() + slug.slice(1) },
  projectId: `p-${slug}`,
});
const targets = ["atlas", "dev", "beta"].map(target);
const own = (enabled: boolean) => ({ enabled }) as never;
const plan = (enabled: boolean, owns: Record<string, never>, want: "all" | string[]) =>
  planSwitches(
    { enabled },
    targets.map((entry) => ({ projectId: entry.projectId, own: owns[entry.projectId] })),
    want === "all" ? "all" : new Set(want.map((slug) => `p-${slug}`)),
  );

test("all bots is the server on for everyone, with no bot keeping a switch of its own", () => {
  assert.deepEqual(plan(true, {}, "all"), { global: null, bots: [] }, "already so: nothing to write");
  assert.deepEqual(plan(false, {}, "all"), { global: true, bots: [] });
  assert.deepEqual(
    plan(false, { "p-dev": own(true) }, "all"),
    { global: true, bots: [{ projectId: "p-dev", op: "inherit" }] },
    "a switch that now says what the server says is taken away",
  );
});

test("some bots wanted is the server off for everyone and on for each of them alone", () => {
  assert.deepEqual(plan(true, {}, ["atlas"]), { global: false, bots: [{ projectId: "p-atlas", op: "on" }] });
  assert.deepEqual(plan(false, {}, ["atlas", "beta"]), {
    global: null,
    bots: [
      { projectId: "p-atlas", op: "on" },
      { projectId: "p-beta", op: "on" },
    ],
  });
  // A bot that had its own switch off for a server that was on, and is not wanted: it follows the server, which is now off.
  assert.deepEqual(plan(true, { "p-dev": own(false) }, ["atlas"]), {
    global: false,
    bots: [
      { projectId: "p-atlas", op: "on" },
      { projectId: "p-dev", op: "inherit" },
    ],
  });
  // None wanted writes nothing but the server's own switch.
  assert.deepEqual(plan(true, {}, []), { global: false, bots: [] });
});

test("a bot that has its own definition of the server is left as it is", () => {
  const replaced = { "p-dev": { enabled: true, command: "other" } as never };
  assert.deepEqual(plan(true, replaced, ["atlas"]), { global: false, bots: [{ projectId: "p-atlas", op: "on" }] });
  assert.deepEqual(
    plan(false, replaced, "all"),
    { global: true, bots: [] },
    "Dev's own server isn't touched by all bots either",
  );
});

test("every bot picked one by one is not all bots: the server stays off for new ones", () => {
  const on = { "p-atlas": own(true), "p-dev": own(true), "p-beta": own(true) };
  assert.deepEqual(plan(false, on, ["atlas", "dev", "beta"]), { global: null, bots: [] }, "nothing to write");
  assert.equal(plan(true, {}, ["atlas", "dev", "beta"]).global, false);
});

test("Executor's list keeps the hidden bots that were out, and keeps them all out when it couldn't be read", () => {
  const shown = ["atlas", "dev"];
  const now = { except: ["ghost"], denied: false, unshown: ["ghost", "other"] };
  assert.deepEqual(executorExcept({ mode: "all" }, shown, now), ["ghost"]);
  assert.deepEqual(executorExcept({ mode: "some", slugs: ["atlas"] }, shown, now), ["dev", "ghost"]);
  assert.deepEqual(executorExcept({ mode: "all" }, shown, { ...now, except: [], denied: true }), ["ghost", "other"]);
});

test("a choice is read from the bots that are on, and covers the bots it names", () => {
  const every = ["atlas", "dev", "beta"];
  assert.deepEqual(choiceOf(true, every, targets), { mode: "all" });
  assert.deepEqual(choiceOf(false, every, targets), { mode: "some", slugs: every }, "a new bot would not get it");
  assert.deepEqual(choiceOf(true, ["dev"], targets), { mode: "some", slugs: ["dev"] });
  assert.deepEqual(choiceOf(true, [], targets), { mode: "some", slugs: [] });
  assert.deepEqual(
    chosen({ mode: "all" }, targets).map((entry) => entry.bot.slug),
    ["atlas", "dev", "beta"],
  );
  assert.deepEqual(
    chosen({ mode: "some", slugs: ["beta", "nobody"] }, targets).map((entry) => entry.bot.slug),
    ["beta"],
  );
});

test("Executor goes to every bot that isn't on the list of the ones that don't", () => {
  const bots = [{ slug: "atlas" }, { slug: "dev" }, { slug: "beta" }];
  assert.deepEqual(executorBots(bots, []), bots);
  assert.deepEqual(
    executorBots(bots, ["dev"]).map((bot) => bot.slug),
    ["atlas", "beta"],
  );
  assert.deepEqual(executorBots(bots, ["gone"]), bots, "a bot that no longer exists changes nothing");
});

const server = (existing: FoundServer["existing"], keys = 0): FoundServer => ({
  key: "k",
  name: "n",
  original: "n",
  transport: "stdio",
  summary: "x",
  disabled: false,
  warnings: [],
  argSecrets: [],
  risks: [],
  fingerprint: "fp",
  existing,
  variables: Array.from({ length: keys }, (_, index) => ({
    name: `KEY_${index}`,
    secret: true,
    reference: false,
    missing: false,
    value: null,
  })),
});

test("the add dialog counts what is new, and says how many keys stay behind", () => {
  const source = {
    id: "codex",
    label: "Codex",
    shown: "x",
    found: true,
    servers: [server(null), server("same"), server("name", 1), server(null, 2)],
  } as never;
  assert.equal((importable(source) as unknown[]).length, 2, "only what isn't added already");
  assert.equal(keysLine(server(null)), null);
  assert.equal(keysLine(server(null, 1)), "1 key");
  assert.equal(keysLine(server(null, 2)), "2 keys");
});

test("only a real exception gets a note on a row", () => {
  assert.equal(compatNote("lost", [{ name: "lost" }]), "Not in Codex: command not found");
  assert.equal(compatNote("fine", [{ name: "lost" }]), null);
  assert.equal(compatNote("fine", []), null);
});

test("Codex's note says why: command not found, or a key in the command", () => {
  const unresolved = [
    { name: "lost", reason: "command" as const },
    { name: "slack", reason: "key-in-args" as const },
    { name: "older" },
  ];
  assert.equal(compatNote("lost", unresolved), "Not in Codex: command not found");
  assert.equal(compatNote("slack", unresolved), "Not in Codex: it has a key in its command");
  assert.equal(compatNote("older", unresolved), "Not in Codex: command not found", "a gateway that sends no reason");
  assert.equal(compatNote("fine", unresolved), null);
});
