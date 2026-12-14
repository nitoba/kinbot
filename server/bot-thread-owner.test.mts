import test from "node:test";
import assert from "node:assert/strict";
import { createThreadOwnerFinder } from "./bot-thread-owner.mts";

const CHAT = ["kinbot:chat"];
const scout = { slug: "scout", projectId: "p-scout", mainThreadId: "m-scout" };
const ledger = { slug: "ledger", projectId: "p-ledger", mainThreadId: "m-ledger" };
const adopted = { slug: "repo", projectId: "p-repo", mainThreadId: "m-repo", adopted: true };
const far = { slug: "far", projectId: "p-far", mainThreadId: "m-far" };

type Thread = Awaited<ReturnType<Parameters<typeof createThreadOwnerFinder>[0]["threadsOn"]>>[number];
const threads: Record<string, Thread[]> = {
  local: [
    { id: "m-scout", projectId: "p-scout" },
    { id: "chat-2", projectId: "p-scout", tags: CHAT },
    { id: "helper", projectId: "p-scout", lineage: { parentThreadId: "chat-2" } },
    { id: "side", projectId: "p-scout", lineage: { parentThreadId: "chat-2", sideChat: true } },
    { id: "ledger-chat", projectId: "p-ledger", tags: CHAT },
    { id: "repo-chat", projectId: "p-repo", tags: CHAT },
    { id: "owners-own", projectId: "p-repo" },
    { id: "room-t", projectId: "p-rooms" },
    { id: "nobodys", projectId: "p-person" },
  ],
  "env-9": [{ id: "far-chat", projectId: "p-far", tags: CHAT }],
};

function finder() {
  const reads: string[] = [];
  const find = createThreadOwnerFinder({
    botsByEnvironment: async () =>
      new Map([
        ["local", [scout, ledger, adopted]],
        ["env-9", [far]],
      ]),
    threadsOn: async (environmentId) => {
      reads.push(environmentId);
      return threads[environmentId] ?? [];
    },
    rooms: async () => [{ members: [{ slug: "scout", threadId: "room-t" }] }],
  });
  return { find, reads };
}

const owner = async (find: ReturnType<typeof finder>["find"], id: string) => {
  const found = await find(id);
  return found && `${found.bot.slug}@${found.environmentId}`;
};

test("any of a bot's conversations is the bot's: main, a second chat, what it started, a room thread", async () => {
  const { find, reads } = finder();
  assert.equal(await owner(find, "m-scout"), "scout@local");
  assert.deepEqual(reads, [], "a main conversation is known without asking T3");
  assert.equal(await owner(find, "chat-2"), "scout@local");
  assert.equal(await owner(find, "helper"), "scout@local");
  assert.equal(await owner(find, "room-t"), "scout@local");
  assert.equal(await owner(find, "far-chat"), "far@env-9", "a bot on another machine: its machine is said");
  assert.equal(await owner(find, "m-far"), "far@env-9");
});

test("another bot's, the person's own, a side chat and an unknown thread are not the caller's", async () => {
  const { find } = finder();
  assert.equal(await owner(find, "ledger-chat"), "ledger@local", "another bot's chat is that bot's");
  assert.equal(await owner(find, "repo-chat"), "repo@local", "an adopted bot's own chat is its");
  assert.equal(await owner(find, "owners-own"), null, "the person's conversation in an adopted bot's project");
  assert.equal(await owner(find, "nobodys"), null);
  assert.equal(await owner(find, "side"), null);
  assert.equal(await owner(find, "no-such-thread"), null);
});

test("a machine that doesn't answer is skipped, not a failure", async () => {
  const find = createThreadOwnerFinder({
    botsByEnvironment: async () =>
      new Map([
        ["env-9", [far]],
        ["local", [scout]],
      ]),
    threadsOn: async (environmentId) => {
      if (environmentId === "env-9") throw new Error("offline");
      return threads.local;
    },
    rooms: async () => [],
  });
  assert.equal((await find("chat-2"))?.bot.slug, "scout");
});
