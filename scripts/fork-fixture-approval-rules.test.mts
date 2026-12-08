// fork: "Always allow" and "Never allow" against the real gateway and the fake T3 (issues #62 and #63). A Never rule makes the
// gateway decline what T3 asks, at Full access too, and leaves other requests to the person; the bot's threads move to the mode
// where T3 asks; a request the rule doesn't cover is not answered; and removing the rule puts the mode back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;

/** Reads until `done` is true (the gateway answers a moment after it is told), or fails with `what`. */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  let last = await read();
  for (let attempt = 0; attempt < 40 && !done(last); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    last = await read();
  }
  assert.ok(done(last), what);
  return last;
}

test(
  "a Never rule declines what a Full access bot asks, by way of the gateway, and nothing else",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "approval-rules" });
    try {
      const t3 = async (): Promise<Json> =>
        (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
      const commands = async (): Promise<Json[]> =>
        (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/commands`)).json()).commands;

      // Beta runs at Full access. Before any rule nothing answers for the person: its request waits.
      const beta = (await fixture.request("/api/bots/beta")).body;
      assert.equal(beta.accessLevel, "full-access");
      assert.deepEqual((await t3()).calls, []);

      // Beta's chats ask, in Codex's prompt format (the command, `cwd …`, `network …`). A Never rule for `rm -rf` is saved: the bot now runs
      // where T3 asks, and the gateway answers what was waiting, at Full access, where T3 itself would never have asked.
      const rule = await fixture.request("/api/bots/beta/approval-rules", "POST", {
        effect: "never",
        scope: { type: "command", prefix: "rm -rf" },
      });
      assert.equal(rule.status, 201);
      await until(
        commands,
        (list) =>
          list.some(
            (c) =>
              c.type === "thread.runtime-mode.set" &&
              c.threadId === "thread-chat-temp" &&
              c.runtimeMode === "approval-required",
          ),
        "Beta's chat is moved to the mode where T3 asks",
      );
      const answered = await until(
        t3,
        (state) =>
          ["thread-chat-temp", "thread-chat-shell", "thread-chat-ls"].every((id) =>
            state.calls.some((call: Json) => call.threadId === id),
          ),
        "the plain and the declined requests are answered",
      );
      const decision = (id: string) => answered.calls.find((call: Json) => call.threadId === id)?.decision;
      assert.equal(
        decision("thread-chat-temp"),
        "decline",
        "`rm -rf ./tmp-old` with a `cwd` line: the command is read, not the prompt",
      );
      assert.equal(decision("thread-chat-shell"), "decline", "`bash -lc 'rm -rf ./cache'` is `rm -rf` behind a shell");
      assert.equal(
        decision("thread-chat-ls"),
        "accept",
        "a plain command no rule covers: Full access still never asks the person",
      );
      // What the gateway can't read with certainty, and what T3 asks the person for even in Full access, is the person's: never an automatic yes.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const calls = (await t3()).calls as Json[];
      for (const id of ["thread-chat-find", "thread-chat-net", "thread-chat-perms", "thread-chat-own"])
        assert.equal(
          calls.some((call) => call.threadId === id),
          false,
          `${id} waits for the person`,
        );
      const listed = (await fixture.request("/api/approval-rules")).body.rules;
      assert.deepEqual(Object.keys(listed), ["beta"]);

      // Alpha asks first and has no rules: its requests reach the person, untouched.
      assert.equal(
        (await t3()).calls.some((call: Json) => call.threadId === "thread-alpha"),
        false,
      );

      // Removing every Never rule puts Beta back at Full access.
      for (const entry of listed.beta) await fixture.request(`/api/bots/beta/approval-rules/${entry.id}`, "DELETE");
      await until(
        commands,
        (list) =>
          list.filter((c) => c.type === "thread.runtime-mode.set" && c.threadId === "thread-chat-temp").at(-1)
            ?.runtimeMode === "full-access",
        "Beta is back at Full access when no Never rule is left",
      );
    } finally {
      await fixture.close();
    }
  },
);

test("a Never rule declines a request that was already waiting when it was saved", { timeout: 90000 }, async () => {
  const fixture = await createFixture({ scenario: "approval-rules" });
  try {
    const t3 = async (): Promise<Json> =>
      (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
    // Alpha's "Production server" chat waits on `git revert ... && deploy --hot prod`: a Never rule for `deploy` covers the second part of the line.
    const saved = await fixture.request("/api/bots/alpha/approval-rules", "POST", {
      effect: "never",
      scope: { type: "command", prefix: "deploy" },
    });
    assert.equal(saved.status, 201);
    let calls: Json[] = [];
    for (let attempt = 0; attempt < 40 && !calls.some((call) => call.threadId === "thread-alpha"); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      calls = (await t3()).calls;
    }
    const answered = calls.find((call) => call.threadId === "thread-alpha");
    assert.equal(answered?.decision, "decline", "the chained line is declined: Never looks inside it");
    const decisions = (await fixture.request("/api/approval-decisions")).body.decisions;
    assert.equal(decisions["request-thread-alpha"].effect, "never");
    assert.deepEqual(decisions["request-thread-alpha"].scope, { type: "command", prefix: "deploy" });
    // The other alpha requests were not covered and are still waiting for the person.
    assert.equal(
      calls.some((call) => call.threadId === "thread-chat-backups"),
      false,
    );
    assert.equal(
      calls.some((call) => call.threadId === "thread-chat-release"),
      false,
    );
  } finally {
    await fixture.close();
  }
});

test(
  "an install that kept its access levels in .botapp has them moved to the keys' folder once, and the old file goes",
  { timeout: 90000 },
  async () => {
    // The per-bot-access fixture seeds `bots/.botapp/access-levels.json` the way an older version wrote it.
    const fixture = await createFixture({ scenario: "per-bot-access" });
    try {
      const alpha = (await fixture.request("/api/bots/alpha")).body;
      const beta = (await fixture.request("/api/bots/beta")).body;
      assert.equal(alpha.accessLevel, "ask-first", "the person's level survived the move");
      assert.equal(beta.accessLevel, "full-access");
      const { existsSync, readdirSync, readFileSync } = await import("node:fs");
      const path = await import("node:path");
      assert.equal(
        existsSync(path.join(fixture.root, "bots", ".botapp", "access-levels.json")),
        false,
        "the old file was removed",
      );
      const keysRoot = path.join(fixture.root, "home", ".config", "kinbot", "keys");
      const [install] = readdirSync(keysRoot).filter((name) => !name.startsWith("."));
      const moved = JSON.parse(readFileSync(path.join(keysRoot, install, "access-levels.json"), "utf8"));
      assert.equal(moved.alpha, "ask-first");
      assert.equal(moved.beta, "full-access");
    } finally {
      await fixture.close();
    }
  },
);
