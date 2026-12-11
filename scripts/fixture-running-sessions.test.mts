// (#160) The bot sessions with another isolation setup than the one now, through the real gateway: read from a process table (the
// fixture's made-up one), listed under their bot, and ended with T3's own command. Isolation turned on, off, a bot's containers allowed,
// a wrapper rewritten, and the gateway restarted.
import assert from "node:assert/strict";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

const BWRAP = "/usr/bin/bwrap";
const NOW = "0123456789abcdef";

test(
  "what a session started with is compared with the setup now, and a restart ends only the bot's",
  { timeout: 120_000, skip: process.platform !== "linux" },
  async () => {
    const fixture = await createFixture({ scenario: "basic" });
    try {
      const proc = path.join(fixture.root, "proc");
      const bin = path.join(fixture.root, "home", ".kinbot", "bin");
      const add = async (
        pid: number,
        name: string,
        { ppid = 1, cmd = [name], thread, exe }: { ppid?: number; cmd?: string[]; thread?: string; exe?: string } = {},
      ) => {
        const dir = path.join(proc, String(pid));
        await mkdir(dir, { recursive: true });
        const uid = process.getuid!();
        await writeFile(
          path.join(dir, "status"),
          `Name:\t${name}\nPPid:\t${ppid}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nNSpid:\t${pid}\n`,
        );
        await writeFile(path.join(dir, "cmdline"), cmd.join("\0") + "\0");
        await writeFile(path.join(dir, "environ"), thread ? `T3CODE_THREAD_ID=${thread}\0` : "X=1\0");
        if (exe) await symlink(exe, path.join(dir, "exe"));
      };
      /** A session of `thread`, under Kinbot's wrapper when `setup` says with which. */
      const session = async (pid: number, thread: string, setup?: string) => {
        if (setup !== undefined)
          await add(pid, "bwrap", {
            ppid: 100,
            thread,
            exe: BWRAP,
            cmd: ["bwrap", "--setenv", "KINBOT_ISOLATED", "1", "--setenv", "KINBOT_SETUP", setup, "--", "claude"],
          });
        await add(pid + 1, "claude", { ppid: setup === undefined ? 100 : pid, thread });
      };
      const isolate = async (enabled: boolean, setup = NOW) => {
        await mkdir(bin, { recursive: true });
        await writeFile(path.join(bin, "kinbot-claude"), `#!/bin/sh\nBWRAP='${BWRAP}'\nSETUP='${setup}'\n`);
        const wrapper = path.join(bin, "kinbot-claude");
        const state = {
          enabled,
          previous: { fixture: null, claudeAgent: null },
          wrappers: { claudeAgent: { wrapper, claude: "/opt/claude" } },
        };
        await writeFile(path.join(bin, "isolation-state.json"), JSON.stringify(state));
      };
      let cookie = "";
      let key = ""; // (#245) The key the session's page keeps, sent with its cookie as the page does.
      const ask = async (route: string, method = "GET", body?: unknown) => {
        const response = await fetch(fixture.url + route, {
          method,
          signal: AbortSignal.timeout(30_000),
          headers: {
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
            ...(key ? { "x-kinbot-key": key } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
        key = response.headers.get("x-kinbot-key") ?? key;
        return { status: response.status, body: (await response.json()) as any };
      };
      const listed = async () => {
        const { body } = await ask("/api/isolation/sessions");
        assert.equal(body.checked, true);
        return body.sessions.map(({ threadId, reason }: any) => [threadId, reason]);
      };
      assert.equal((await ask("/api/access/password", "PUT", { password: "fixture-password-1" })).status, 200);

      await add(100, "t3code");
      await session(200, "thread-alpha");
      await session(300, "thread-beta", `${NOW}/bot/hidden`);
      await session(400, "thread-of-the-owner");
      await isolate(false);
      assert.deepEqual(await listed(), [["thread-beta", "still-isolated"]], "isolation off");
      await isolate(true);
      assert.deepEqual(await listed(), [["thread-alpha", "open"]], "isolation on");

      const allow = { allowed: true, confirmed: true };
      assert.equal((await ask("/api/bots/beta/containers", "PUT", allow)).status, 200);
      assert.deepEqual((await listed())[1], ["thread-beta", "no-containers"]);
      assert.equal((await ask("/api/bots/beta/containers", "PUT", { allowed: false })).status, 200);
      await isolate(true, "fedcba9876543210");
      assert.deepEqual((await listed())[1], ["thread-beta", "older"], "a wrapper an update rewrote");

      const all = [
        ["thread-alpha", "open"],
        ["thread-beta", "older"],
      ];
      await fixture.restart();
      assert.deepEqual(await listed(), all, "Kinbot restarted");

      const restart = (threads: unknown) => ask("/api/isolation/sessions/restart", "POST", { threads });
      const refused = await fetch(fixture.url + "/api/isolation/sessions/restart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threads: [{ id: "thread-alpha" }] }),
      });
      assert.equal(refused.status, 401, "a program a bot starts, with no session");
      const mine = await restart([{ id: "thread-of-the-owner", stop: true }]);
      assert.equal(mine.body.results["thread-of-the-owner"], "gone");
      assert.deepEqual(await listed(), all);
      const done = await restart([
        { id: "thread-alpha", stop: true },
        { id: "thread-beta", stop: true },
      ]);
      assert.deepEqual(done.body.results, { "thread-alpha": "ended", "thread-beta": "ended" });
      assert.deepEqual(done.body.sessions, []);

      await rm(proc, { recursive: true }); // what can't be read is not "nothing to restart"
      assert.deepEqual((await ask("/api/isolation/sessions")).body, { checked: false, sessions: [] });
    } finally {
      await fixture.close();
    }
  },
);
