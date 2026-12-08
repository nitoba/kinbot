// fork: "Clear cookies and cache" (#119). T3 keys a profile's folder by its id alone, so clearing `default` signs out T3 Code and
// every Bot that shares it. The gateway's route is two steps: what would be cleared (and that it is shared), then a single-use
// token and, for a shared profile, its name typed back. The tab's own profile comes from T3's list, never from the page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPreviewGate } from "./fork-preview-gate.mts";
import { createProfileClear } from "./fork-preview-clear.mts";

function setup(
  profiles: Record<string, string | null> = { "tab-1": "default", "tab-2": "work", "tab-3": "incognito" },
) {
  const cleared: string[] = [];
  let clock = 1000;
  let owned = true;
  const gate = createPreviewGate({
    ownsThread: async (_e, thread) => owned && thread === "bot",
    serverTabs: async () => Object.keys(profiles),
  });
  const route = createProfileClear({
    gate,
    now: () => clock,
    ttlMs: 60_000,
    tabProfile: async (_e, _thread, tab) => profiles[tab] ?? null,
    clear: async (_e, profile) => {
      cleared.push(profile);
    },
  });
  return {
    route,
    cleared,
    profiles,
    tick: (ms: number) => {
      clock += ms;
    },
    revoke: () => {
      owned = false;
    },
  };
}
const prepare = (fx: ReturnType<typeof setup>, tabId: string, thread = "bot") =>
  fx.route.handle({ step: "prepare", threadId: thread, tabId });

test("the shared profile says it is shared and needs its name typed back; nothing is cleared before that", async () => {
  const fx = setup();
  const first = await prepare(fx, "tab-1");
  assert.deepEqual([first.status, first.body.profileId, first.body.shared], [200, "default", true]);
  const token = first.body.token as string;
  const bare = await fx.route.handle({ step: "confirm", threadId: "bot", tabId: "tab-1", token });
  assert.equal(bare.status, 400);
  assert.deepEqual(fx.cleared, []);
  const spent = await fx.route.handle({ step: "confirm", threadId: "bot", tabId: "tab-1", token, typed: "default" });
  assert.equal(spent.status, 409, "a token is single use, even after a refusal");
  const again = await prepare(fx, "tab-1");
  const done = await fx.route.handle({
    step: "confirm",
    threadId: "bot",
    tabId: "tab-1",
    token: again.body.token,
    typed: "default",
  });
  assert.deepEqual([done.status, fx.cleared], [200, ["default"]]);
  assert.equal(
    (
      await fx.route.handle({
        step: "confirm",
        threadId: "bot",
        tabId: "tab-1",
        token: again.body.token,
        typed: "default",
      })
    ).status,
    409,
  );
});

test("a profile of the Bot's own needs only the confirmation token, and a private tab has nothing to clear", async () => {
  const fx = setup();
  const work = await prepare(fx, "tab-2");
  assert.deepEqual([work.body.profileId, work.body.shared], ["work", false]);
  assert.equal(
    (await fx.route.handle({ step: "confirm", threadId: "bot", tabId: "tab-2", token: work.body.token })).status,
    200,
  );
  assert.deepEqual(fx.cleared, ["work"]);
  assert.equal((await prepare(fx, "tab-3")).status, 400);
});

test("the token belongs to one tab, expires, and the gate and the profile are checked again at the second step", async () => {
  const fx = setup();
  const one = await prepare(fx, "tab-2");
  assert.equal(
    (await fx.route.handle({ step: "confirm", threadId: "bot", tabId: "tab-1", token: one.body.token })).status,
    409,
    "another tab",
  );
  const two = await prepare(fx, "tab-2");
  fx.tick(61_000);
  assert.equal(
    (await fx.route.handle({ step: "confirm", threadId: "bot", tabId: "tab-2", token: two.body.token })).status,
    409,
    "expired",
  );
  const three = await prepare(fx, "tab-2");
  fx.profiles["tab-2"] = "default";
  assert.equal(
    (await fx.route.handle({ step: "confirm", threadId: "bot", tabId: "tab-2", token: three.body.token })).status,
    409,
    "the tab moved to another profile",
  );
  const four = await prepare(fx, "tab-2");
  fx.revoke();
  assert.equal(
    (
      await fx.route.handle({
        step: "confirm",
        threadId: "bot",
        tabId: "tab-2",
        token: four.body.token,
        typed: "default",
      })
    ).status,
    403,
  );
  assert.deepEqual(fx.cleared, []);
});

test("another thread or a missing tab is refused at the first step, and a request with no thread, token or step is 400", async () => {
  const fx = setup();
  assert.equal((await prepare(fx, "tab-1", "not-a-bot")).status, 403);
  assert.equal((await prepare(fx, "tab-404")).status, 404);
  assert.equal((await fx.route.handle({ step: "prepare" })).status, 400);
  assert.equal((await fx.route.handle({ step: "confirm", threadId: "bot", tabId: "tab-1" })).status, 409);
  assert.equal((await fx.route.handle({ step: "wipe" })).status, 400);
  assert.equal(
    (await fx.route.handle({ step: "prepare", threadId: "bot", tabId: "tab-1", environmentId: 7 })).status,
    400,
  );
});

test("a token is its session's own: another session can neither spend it nor burn it", async () => {
  const fx = setup();
  const mine = await fx.route.handle({ step: "prepare", threadId: "bot", tabId: "tab-2" }, "session-a");
  const theirs = await fx.route.handle(
    { step: "confirm", threadId: "bot", tabId: "tab-2", token: mine.body.token },
    "session-b",
  );
  assert.equal(theirs.status, 409);
  assert.deepEqual(fx.cleared, []);
  const done = await fx.route.handle(
    { step: "confirm", threadId: "bot", tabId: "tab-2", token: mine.body.token },
    "session-a",
  );
  assert.equal(done.status, 200, "the owner's own token still works after the other session's try");
  assert.deepEqual(fx.cleared, ["work"]);
});

test("a session keeps a few tokens and asks a few times a minute; another session's room is its own", async () => {
  const fx = setup();
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await fx.route.handle({ step: "prepare", threadId: "bot", tabId: "tab-2" }, "session-a")).status,
      200,
    );
  assert.equal(
    (await fx.route.handle({ step: "prepare", threadId: "bot", tabId: "tab-2" }, "session-a")).status,
    429,
    "too many waiting",
  );
  assert.equal(
    (await fx.route.handle({ step: "prepare", threadId: "bot", tabId: "tab-2" }, "session-b")).status,
    200,
    "another session is not affected",
  );
  const rate = setup();
  const limited = createProfileClear({
    gate: createPreviewGate({ ownsThread: async () => true, serverTabs: async () => ["tab-2"] }),
    now: () => 1000,
    perSession: 100,
    prepareLimit: 3,
    tabProfile: async () => "work",
    clear: async () => undefined,
  });
  for (let i = 0; i < 3; i++)
    assert.equal((await limited.handle({ step: "prepare", threadId: "bot", tabId: "tab-2" }, "s")).status, 200);
  assert.equal(
    (await limited.handle({ step: "prepare", threadId: "bot", tabId: "tab-2" }, "s")).status,
    429,
    "a minute's asks",
  );
  assert.equal(rate.cleared.length, 0);
});
