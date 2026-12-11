// An access level travels with a bot to another machine (server/access-levels.mts reaches that machine's T3 through the
// environment pool). The real gateway, with a second machine (a fake T3 paired by environments.json), shows it:
//   - a bot made or adopted there starts at the mode its level, or the default, stands for;
//   - a level saved for it, and a change of the default, are written to its threads on that machine;
//   - a machine that is down leaves the bot pending and the level lands when it is back.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
  // Inside the fixture's folder: the gateway judges a project's folder before adopting it, on another machine too (#89), and it
  // reads nothing outside that folder here. On a real second machine the folder is just missing on this one.
  const peerRoot = await mkdtemp(path.join(fixture.root, "peer-"));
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

const until = async (check: () => Promise<boolean>, what: string) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await check()) return;
    await wait(100);
  }
  assert.fail(`never happened: ${what}`);
};

test(
  "a level and a change of the default reach a bot adopted on another machine, and the level goes back with null",
  { timeout: 120_000 },
  async () => {
    await withPeer(async ({ fixture, peerMode }) => {
      const setDefault = async (autoReview: boolean) => {
        const confirmedBots = (await fixture.request("/api/bots")).body.bots.map((bot: { slug: string }) => bot.slug);
        return fixture.request("/api/settings", "PUT", { autoReview, confirmFullAccess: true, confirmedBots });
      };
      // Adopted with the default at Full access: its main thread there is made at full-access, not at a fixed mode.
      assert.equal((await setDefault(false)).status, 200);
      const adopted = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-alpha",
        environmentId: PEER,
      });
      assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
      const { slug, mainThreadId } = adopted.body;
      assert.equal(await peerMode(mainThreadId), "full-access");
      // The default changes: the bot lives on another machine and follows it, so the other machine's thread follows too,
      // and the app is told nothing is held back.
      const changed = await setDefault(true);
      assert.equal(changed.body.remoteAccessWarning, undefined, "no warning any more");
      await until(async () => (await peerMode(mainThreadId)) === "auto", "the new default on the other machine");
      // A level of its own is accepted (it was a 409) and written there.
      const set = await fixture.request(`/api/bots/${slug}/access`, "PUT", { level: "ask-first" });
      assert.equal(set.status, 200, JSON.stringify(set.body));
      assert.equal(await peerMode(mainThreadId), "approval-required");
      const listed = (await fixture.request("/api/bots")).body.bots.find((bot: Json) => bot.slug === slug);
      assert.equal(listed.accessLevel, "ask-first");
      assert.equal(listed.accessPending, undefined, "nothing waits");
      // The default no longer matters for it; back to following the default.
      assert.equal((await setDefault(false)).status, 200);
      await wait(300);
      assert.equal(await peerMode(mainThreadId), "approval-required", "its own level holds");
      assert.equal(
        (await fixture.request(`/api/bots/${slug}/access`, "PUT", { level: null, confirmFullAccess: true })).status,
        200,
      );
      assert.equal(await peerMode(mainThreadId), "full-access", "the default again");
    });
  },
);

test(
  "a bot made or adopted on another machine starts at the default's mode of the moment",
  { timeout: 120_000 },
  async () => {
    await withPeer(async ({ fixture, peerMode }) => {
      const setDefault = async (autoReview: boolean) => {
        const confirmedBots = (await fixture.request("/api/bots")).body.bots.map((bot: { slug: string }) => bot.slug);
        return fixture.request("/api/settings", "PUT", { autoReview, confirmFullAccess: true, confirmedBots });
      };
      assert.equal((await setDefault(true)).status, 200);
      const beta = await fixture.request("/api/bots/adopt", "POST", { projectId: "project-beta", environmentId: PEER });
      assert.equal(beta.status, 200, JSON.stringify(beta.body));
      assert.equal(await peerMode(beta.body.mainThreadId), "auto");
      assert.equal((await setDefault(false)).status, 200);
      const made = await fixture.request("/api/bots", "POST", { name: "Remote Scout", environmentId: PEER });
      assert.equal(made.status, 200, JSON.stringify(made.body));
      assert.equal(await peerMode(made.body.mainThreadId), "full-access");
      // Both follow the default, whichever way it moves.
      assert.equal((await setDefault(true)).status, 200);
      await until(
        async () =>
          (await peerMode(beta.body.mainThreadId)) === "auto" && (await peerMode(made.body.mainThreadId)) === "auto",
        "both bots follow the default on the other machine",
      );
    });
  },
);
