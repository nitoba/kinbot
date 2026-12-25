import assert from "node:assert/strict";
import { homedir } from "node:os";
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

test("(#280) a bot's main conversation never moves to that machine's home folder, and nothing is touched", async () => {
  const projects = [
    { id: "p-home", title: "Home", workspaceRoot: "/home/ana", matching: true },
    { id: "p-app", title: "App", workspaceRoot: "/home/ana/app" },
    { id: "p-silent", title: "No folder" },
  ];
  const calls: string[] = [];
  const service = createHandoffService({
    pool: {
      adapter: () =>
        ({
          threadHandoffOptions: async () => ({ options: [{ environmentId: "env-m5", label: "M5", projects }] }),
          threadHandoffStart: async ({ projectId }: { projectId?: string }) => {
            calls.push(`start:${projectId}`);
            return { state: "moved", targetProjectId: projectId, targetThreadId: "t2" };
          },
        }) as any,
    },
    getBot: async () => sampleBot,
    saveBot: async (_slug, patch) => ({ ...sampleBot, ...patch }),
    localEnvironmentId: async () => "env-nas",
    commitLocalBot: async () => Boolean(calls.push("commit")),
  });
  const move = (projectId?: string, threadId = "thread-nas") =>
    service.start({ threadId, targetEnvironmentId: "env-m5", botSlug: "scout", ...(projectId ? { projectId } : {}) });
  for (const projectId of ["p-home", undefined])
    await assert.rejects(
      move(projectId),
      (error: any) => error.status === 409 && /looks like your home/.test(error.message),
    );
  assert.deepEqual(calls, []);
  // A folder inside it, one T3 doesn't tell, and a conversation that isn't the bot's main one, go on.
  await move("p-app");
  await move("p-silent");
  await move("p-home", "thread-side");
  assert.deepEqual(
    calls.filter((call) => call !== "commit"),
    ["start:p-app", "start:p-silent", "start:p-home"],
  );
});

test("(#280) a bot that comes back to this machine is judged by the folder on its disk", async () => {
  const service = createHandoffService({
    pool: {
      adapter: () =>
        ({
          threadHandoffOptions: async () => ({
            options: [
              {
                environmentId: "env-nas",
                label: "NAS",
                projects: [{ id: "p", title: "H", workspaceRoot: homedir(), matching: true }],
              },
            ],
          }),
          threadHandoffStart: async () => assert.fail("never asked"),
        }) as any,
    },
    getBot: async () => ({ ...sampleBot, activeEnvironmentId: "env-m5" }),
    saveBot: async () => assert.fail("never saved"),
    localEnvironmentId: async () => "env-nas",
  });
  await assert.rejects(
    service.start({ threadId: "thread-nas", targetEnvironmentId: "env-nas", botSlug: "scout" }),
    /is your home folder/,
  );
});
