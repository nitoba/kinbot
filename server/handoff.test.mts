import assert from "node:assert/strict";
import { test } from "node:test";
import { createHandoffService } from "./handoff.mts";
import type { Bot } from "./main-bot.mts";

const sampleBot: Bot = {
  slug: "scout",
  workspaceRoot: "/tmp/bots/scout",
  name: "Scout",
  label: "Researcher",
  shape: "circle",
  color: "#5b8def",
  section: null,
  pinned: false,
  hidden: false,
  primary: false,
  creator: false,
  notifications: true,
  projectId: "proj-nas",
  mainThreadId: "thread-nas",
  createdAt: "2026-12-01T00:00:00Z",
  adopted: false,
  environmentId: "local",
  dataDir: "/tmp/bots/scout",
};

test("handoff commits local Bot workspace, invokes ConversationHandoff.start, and records new placement", async () => {
  const calls: Array<{ env: string | null | undefined; op: string; arg: unknown }> = [];
  let committed = false;
  let savedPatch: Record<string, unknown> | null = null;

  const service = createHandoffService({
    pool: {
      adapter: (env) =>
        ({
          threadHandoffOptions: async (threadId: string) => {
            calls.push({ env, op: "options", arg: threadId });
            return { options: [{ environmentId: "env-m5", label: "Air M5", reachable: true }] };
          },
          threadHandoffStart: async (input: unknown) => {
            calls.push({ env, op: "start", arg: input });
            return {
              state: "moved",
              targetEnvironmentId: "env-m5",
              targetProjectId: "proj-m5",
              targetThreadId: "thread-m5",
            };
          },
          threadHandoffCancel: async (input: unknown) => {
            calls.push({ env, op: "cancel", arg: input });
            return {};
          },
          threadHandoffAdopt: async (threadId: string) => {
            calls.push({ env, op: "adopt", arg: threadId });
            return {};
          },
        }) as any,
    },
    getBot: async (slug) => (slug === "scout" ? sampleBot : null),
    saveBot: async (_slug, patch) => {
      savedPatch = patch;
      return { ...sampleBot, ...patch };
    },
    localEnvironmentId: async () => "env-nas",
    commitLocalBot: async () => {
      committed = true;
      return true;
    },
    now: () => "2026-12-06T22:00:00.000Z",
  });

  const opts = await service.options({ environmentId: "env-nas", threadId: "thread-nas" });
  assert.equal(opts.supported, true);
  assert.equal(opts.options.length, 1);

  const moved = await service.start({
    sourceEnvironmentId: "env-nas",
    threadId: "thread-nas",
    targetEnvironmentId: "env-m5",
    botSlug: "scout",
  });
  assert.equal(committed, true);
  assert.equal(moved.handoff.targetThreadId, "thread-m5");
  assert.equal((savedPatch as any)?.activeEnvironmentId, "env-m5");
  assert.equal((savedPatch as any)?.mainThreadId, "thread-m5");
  assert.equal((savedPatch as any)?.placementEpoch, 1);
  assert.equal((savedPatch as any)?.placements["env-nas"].role, "moved_away");
  assert.equal((savedPatch as any)?.placements["env-m5"].role, "active");

  await service.adopt({ environmentId: "env-m5", threadId: "thread-m5" });
  assert.equal(calls.at(-1)?.op, "adopt");
});

// a bot's level travels with it, so "Move to machine…" doesn't refuse a bot with a level of its own; once its
// placement is saved the gateway applies the level on the machine it is on now (`afterMove`).
function movingService({ localId = "env-nas" }: { localId?: string | null } = {}) {
  const calls: string[] = [];
  const saved: unknown[] = [];
  const service = createHandoffService({
    pool: {
      adapter: () =>
        ({
          threadHandoffStart: async (input: { environmentId: string }) => {
            calls.push(`start:${input.environmentId}`);
            return {
              state: "moved",
              targetEnvironmentId: input.environmentId,
              targetProjectId: "p2",
              targetThreadId: "t2",
            };
          },
        }) as any,
    },
    getBot: async (slug) =>
      slug === "scout"
        ? { ...sampleBot, accessLevel: "ask-first" }
        : slug === "plain"
          ? { ...sampleBot, slug: "plain", accessLevel: undefined }
          : null,
    saveBot: async (_slug, patch) => {
      saved.push(patch);
      return { ...sampleBot, ...patch };
    },
    localEnvironmentId: async () => localId,
    afterMove: (bot) => {
      calls.push(`after:${bot.mainThreadId}`);
    },
    commitLocalBot: async () => {
      calls.push("commit");
      return true;
    },
    now: () => "2026-12-06T22:00:00.000Z",
  });
  return { service, calls, saved };
}

test("a bot with a level of its own moves to another machine, and its level is applied there once the move is saved", async () => {
  const { service, calls, saved } = movingService();
  const { handoff } = await service.start({ threadId: "thread-nas", targetEnvironmentId: "env-m5", botSlug: "scout" });
  assert.equal(handoff.state, "moved");
  assert.deepEqual(
    calls,
    ["commit", "start:env-m5", "after:t2"],
    "the new main thread is the one that follows the level",
  );
  assert.equal(saved.length, 1, "the placement is recorded");
});

test("a move that isn't of a bot's main thread, or goes nowhere, doesn't apply a level", async () => {
  const thread = movingService();
  await thread.service.start({ threadId: "some-chat", targetEnvironmentId: "env-m5" });
  assert.deepEqual(thread.calls, ["start:env-m5"]);
  const other = movingService();
  await other.service.start({ threadId: "some-chat", targetEnvironmentId: "env-m5", botSlug: "plain" });
  assert.deepEqual(other.calls, ["commit", "start:env-m5"], "a side chat of the bot isn't its main thread");
});
