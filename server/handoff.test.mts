import assert from "node:assert/strict";
import { test } from "node:test";
import { createHandoffService } from "./handoff.mts";
import { assertRemoteAllowed } from "./fork-remote-access.mts";
import type { Bot } from "./main-bot.mts";

const sampleBot: Bot = {
  slug: "scout", workspaceRoot: "/tmp/bots/scout", name: "Scout", label: "Researcher",
  shape: "circle", color: "#5b8def", section: null, pinned: false, hidden: false,
  primary: false, creator: false, notifications: true,
  projectId: "proj-nas", mainThreadId: "thread-nas", createdAt: "2026-12-01T00:00:00Z",
  adopted: false, environmentId: "local", dataDir: "/tmp/bots/scout",
};

test("handoff commits local Bot workspace, invokes T3 threadHandoff.start, and records new placement", async () => {
  const calls: Array<{ env: string | null | undefined; op: string; arg: unknown }> = [];
  let committed = false;
  let savedPatch: Record<string, unknown> | null = null;

  const service = createHandoffService({
    pool: {
      adapter: (env) => ({
        threadHandoffOptions: async (threadId: string) => {
          calls.push({ env, op: "options", arg: threadId });
          return { options: [{ environmentId: "env-m5", label: "Air M5", reachable: true }] };
        },
        threadHandoffStart: async (input: unknown) => {
          calls.push({ env, op: "start", arg: input });
          return { state: "moved", targetEnvironmentId: "env-m5", targetProjectId: "proj-m5", targetThreadId: "thread-m5" };
        },
        threadHandoffCancel: async (input: unknown) => { calls.push({ env, op: "cancel", arg: input }); return {}; },
        threadHandoffAdopt: async (threadId: string) => { calls.push({ env, op: "adopt", arg: threadId }); return {}; },
      }) as any,
    },
    getBot: async (slug) => (slug === "scout" ? sampleBot : null),
    saveBot: async (_slug, patch) => { savedPatch = patch; return { ...sampleBot, ...patch }; },
    localEnvironmentId: async () => "env-nas",
    commitLocalBot: async () => { committed = true; return true; },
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

// fork: a bot's access level only reaches this machine's T3, so "Move to machine…" must not put a bot with a level of its own on another one.
function movingService({ localId = "env-nas", settings = { autoReview: true } }: { localId?: string | null; settings?: { autoReview?: boolean } } = {}) {
  const calls: string[] = [];
  const saved: unknown[] = [];
  const service = createHandoffService({
    pool: { adapter: () => ({ threadHandoffStart: async (input: { environmentId: string }) => { calls.push(`start:${input.environmentId}`); return { state: "moved", targetEnvironmentId: input.environmentId, targetProjectId: "p2", targetThreadId: "t2" }; } }) as any },
    getBot: async (slug) => (slug === "scout" ? { ...sampleBot, accessLevel: "ask-first" } : slug === "plain" ? { ...sampleBot, slug: "plain", accessLevel: undefined } : null),
    saveBot: async (_slug, patch) => { saved.push(patch); return { ...sampleBot, ...patch }; },
    localEnvironmentId: async () => localId,
    assertMove: (bot) => assertRemoteAllowed(bot, settings),
    commitLocalBot: async () => { calls.push("commit"); return true; },
    now: () => "2026-12-06T22:00:00.000Z",
  });
  return { service, calls, saved };
}

test("a bot with a level of its own isn't moved to another machine: 409, before anything is committed, moved or saved", async () => {
  const { service, calls, saved } = movingService();
  await assert.rejects(
    service.start({ threadId: "thread-nas", targetEnvironmentId: "env-m5", botSlug: "scout" }),
    (error: Error & { status?: number; code?: string }) => error.status === 409 && error.code === "remote-access-level" && /Set it to the default first/.test(error.message),
  );
  assert.deepEqual(calls, [], "no snapshot commit and no handoff on either machine");
  assert.deepEqual(saved, [], "the placement isn't recorded");
});

test("a bot the default's mode already suits moves, and so does a bot going back to this machine", async () => {
  const plain = movingService();
  assert.equal((await plain.service.start({ threadId: "thread-nas", targetEnvironmentId: "env-m5", botSlug: "plain" })).handoff.state, "moved");
  assert.deepEqual(plain.calls, ["commit", "start:env-m5"]);
  // A bot with a level can always come back: nothing asks this machine's T3 for less than it has here.
  for (const target of ["local", "env-nas"]) {
    const home = movingService();
    await home.service.start({ sourceEnvironmentId: "env-m5", threadId: "thread-nas", targetEnvironmentId: target, botSlug: "scout" });
    assert.deepEqual(home.calls, [`start:${target}`], `to ${target}`);
  }
  // With no bot named, it is a plain thread move and no level is involved.
  const thread = movingService();
  await thread.service.start({ threadId: "some-chat", targetEnvironmentId: "env-m5" });
  assert.deepEqual(thread.calls, ["start:env-m5"]);
});

test("while this machine's id is unknown, a move to another machine is still checked", async () => {
  const { service, calls } = movingService({ localId: null });
  await assert.rejects(service.start({ threadId: "thread-nas", targetEnvironmentId: "env-m5", botSlug: "scout" }), (error: Error & { status?: number }) => error.status === 409);
  assert.deepEqual(calls, []);
});
