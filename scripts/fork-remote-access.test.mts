// fork: an access level only reaches this machine's T3 (server/fork-remote-access.mts). The real gateway, with a second
// machine (a fake T3 paired by environments.json), shows what that means where a bot is put on, or made on, another machine:
//   - "Move to machine…" and failover refuse a bot with a level of its own (409), and leave nothing changed;
//   - a bot made or adopted there starts at the mode its level, or the default, stands for;
//   - changing the default says which bots on other machines it doesn't reach.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { createFixture } from "./fixture.mts";
import { startFakeT3 } from "./fixture-t3.mts";

type Json = any;
const PEER = "fixture-peer";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A gateway whose local T3 has bots with levels (alpha: Ask first, beta: Full access, gamma: none), and a paired peer. */
async function withPeer(
  run: (ctx: {
    fixture: Awaited<ReturnType<typeof createFixture>>;
    peerMode: (threadId: string) => Promise<string>;
  }) => Promise<void>,
) {
  const fixture = await createFixture({ scenario: "per-bot-access" });
  const peerRoot = await mkdtemp(path.join(tmpdir(), "fork-peer-"));
  const peer = await startFakeT3(peerRoot, 0, { scenario: "rooms", environmentId: PEER });
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${peer.port}`, token: "fixture-only" });
  try {
    await writeFile(path.join(fixture.root, "peer-token"), "fixture-only", { mode: 0o600 });
    await writeFile(
      path.join(fixture.root, "environments.json"),
      JSON.stringify({
        [PEER]: { baseUrl: `http://127.0.0.1:${peer.port}`, tokenFile: path.join(fixture.root, "peer-token") },
      }),
      { mode: 0o600 },
    );
    await fixture.restart();
    // The gateway looks at its machines every second; the peer has to be online and directly paired before anything moves.
    for (let attempt = 0; attempt < 60; attempt++) {
      const machines = (await fixture.request("/api/machines")).body?.machines ?? [];
      if (
        machines.some(
          (machine: Json) =>
            machine.environmentId === PEER && machine.status === "online" && machine.route === "direct",
        )
      )
        break;
      await wait(250);
      assert.ok(attempt < 59, `the peer never came online: ${JSON.stringify(machines)}`);
    }
    await rpc.connect();
    const peerMode = async (threadId: string) =>
      (await rpc.call("orchestration.getThreadProjection", { threadId })).thread.runtimeMode as string;
    await run({ fixture, peerMode });
  } finally {
    rpc.close();
    await peer.close();
    await fixture.close();
    await rm(peerRoot, { recursive: true, force: true });
  }
}

test(
  "a bot with a level of its own isn't moved to another machine, by handoff or by failover, and nothing is changed",
  { timeout: 90_000 },
  async () => {
    await withPeer(async ({ fixture }) => {
      const before = (await fixture.request("/api/bots")).body.bots.find((bot: Json) => bot.slug === "alpha");
      assert.equal(before.accessLevel, "ask-first");
      for (const slug of ["alpha", "beta"]) {
        const bot = (await fixture.request("/api/bots")).body.bots.find((entry: Json) => entry.slug === slug);
        const handoff = await fixture.request("/api/handoff/start", "POST", {
          threadId: bot.mainThreadId,
          targetEnvironmentId: PEER,
          botSlug: slug,
        });
        assert.equal(handoff.status, 409, `${slug}: Move to machine…`);
        assert.match(handoff.body.error, /Set it to the default first, or keep it here/);
        const failover = await fixture.request(`/api/bots/${slug}/failover`, "POST", { targetEnvironmentId: PEER });
        assert.equal(failover.status, 409, `${slug}: failover`);
        assert.match(failover.body.error, /Set it to the default first, or keep it here/);
      }
      const after = (await fixture.request("/api/bots")).body.bots.find((bot: Json) => bot.slug === "alpha");
      assert.equal(after.mainThreadId, before.mainThreadId, "the main thread didn't move");
      assert.equal(
        after.activeEnvironmentId ?? null,
        before.activeEnvironmentId ?? null,
        "and the placement didn't change",
      );
      assert.equal(after.accessLevel, "ask-first");
      // A bot with no level of its own isn't refused for that reason (this fixture's T3 has no handoff to run, so it fails for another one).
      const gamma = (await fixture.request("/api/bots")).body.bots.find((bot: Json) => bot.slug === "gamma");
      const open = await fixture.request("/api/handoff/start", "POST", {
        threadId: gamma.mainThreadId,
        targetEnvironmentId: PEER,
        botSlug: "gamma",
      });
      assert.doesNotMatch(String(open.body.error ?? ""), /access level/);
      // And a bot with a level can come back to this machine.
      const home = await fixture.request("/api/handoff/start", "POST", {
        threadId: before.mainThreadId,
        targetEnvironmentId: "local",
        botSlug: "alpha",
      });
      assert.doesNotMatch(String(home.body.error ?? ""), /access level/);
    });
  },
);

test(
  "a bot adopted or made on another machine starts at the default's mode, and changing the default names the bots it doesn't reach",
  { timeout: 120_000 },
  async () => {
    await withPeer(async ({ fixture, peerMode }) => {
      const setDefault = (autoReview: boolean) => fixture.request("/api/settings", "PUT", { autoReview });
      // No bot is on another machine yet: nothing to warn about.
      assert.equal((await setDefault(false)).body.remoteAccessWarning, undefined);

      // Adopted with the default at Full access: its main thread there is made at full-access, not at a fixed mode.
      const alpha = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-alpha",
        environmentId: PEER,
      });
      assert.equal(alpha.status, 200, JSON.stringify(alpha.body));
      assert.equal(await peerMode(alpha.body.mainThreadId), "full-access");

      // The default changes: that bot lives on another machine, so the app is told it keeps the old mode there.
      const changed = await setDefault(true);
      assert.match(
        changed.body.remoteAccessWarning,
        /^Alpha runs on another machine, so the new access default doesn't reach it/,
      );
      assert.match(changed.body.remoteAccessWarning, /until it is moved back to this machine/);
      assert.equal(
        await peerMode(alpha.body.mainThreadId),
        "full-access",
        "and it does: nothing reached the other machine",
      );
      assert.equal(
        (await setDefault(true)).body.remoteAccessWarning,
        undefined,
        "a save that changes no mode warns of nothing",
      );

      // Adopted with the default at Auto-review: made at auto.
      const beta = await fixture.request("/api/bots/adopt", "POST", { projectId: "project-beta", environmentId: PEER });
      assert.equal(beta.status, 200, JSON.stringify(beta.body));
      assert.equal(await peerMode(beta.body.mainThreadId), "auto");

      // Made there: the same, at the default of the moment.
      assert.match((await setDefault(false)).body.remoteAccessWarning, /^Alpha and Beta run on other machines/);
      const made = await fixture.request("/api/bots", "POST", { name: "Remote Scout", environmentId: PEER });
      assert.equal(made.status, 200, JSON.stringify(made.body));
      assert.equal(await peerMode(made.body.mainThreadId), "full-access");
      assert.match((await setDefault(true)).body.remoteAccessWarning, /^Alpha, Beta and 1 more run on other machines/);
    });
  },
);
