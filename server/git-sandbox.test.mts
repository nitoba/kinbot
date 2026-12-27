// (#116) The gateway's git in a bot's repository while bots are isolated: the sandbox's shape, and the reflog under a bot that loops
// link swaps (git-sandbox-race.mts says how; git-sandbox-refs.test.mts has the refs and the objects).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { check, needsBwrap, race, setup, swapper } from "./git-sandbox-race.mts";
import { gitSandboxArgs } from "./git-sandbox.mts";

test("the sandbox binds only the bot's folder writable, from a handle, with /usr read-only and no network", () => {
  const args = gitSandboxArgs({ botDir: "/b", binds: ["/rt"], runtime: "/rt", runtimeFlags: [], helper: "/h.mts" });
  assert.ok(args.includes("--unshare-all"));
  assert.deepEqual(args.slice(args.indexOf("--bind-fd"), args.indexOf("--bind-fd") + 3), ["--bind-fd", "3", "/b"]);
  assert.ok(!args.includes("--bind"), "nothing else writable");
  assert.ok(!args.some((arg, i) => arg === "--ro-bind" && args[i + 1] === "/"), "not the whole root");
  assert.deepEqual(args.slice(args.indexOf("/usr") - 1, args.indexOf("/usr") + 2), ["--ro-bind", "/usr", "/usr"]);
});

test(
  "a logs/HEAD link swapped in after the checks never makes the reflog write an owner's file",
  needsBwrap,
  async (t) => {
    const { bot, ownerFile } = await setup(t);
    mkdirSync(path.join(bot, ".git", "logs"), { recursive: true });
    writeFileSync(path.join(bot, ".git", "logs", "HEAD"), "");
    const stop = swapper(path.join(bot, ".git", "logs", "HEAD"), ownerFile, "link");
    check("logs/HEAD link", await race(bot, stop, () => readFileSync(ownerFile, "utf8") !== "ORIGINAL\n"), {
      commits: true,
    });
  },
);

test(
  "a logs/HEAD hard link swapped in after the checks never makes the reflog write an owner's file",
  needsBwrap,
  async (t) => {
    const { bot, ownerFile } = await setup(t);
    mkdirSync(path.join(bot, ".git", "logs"), { recursive: true });
    writeFileSync(path.join(bot, ".git", "logs", "HEAD"), "");
    const stop = swapper(path.join(bot, ".git", "logs", "HEAD"), ownerFile, "hardlink");
    check("logs/HEAD hard link", await race(bot, stop, () => readFileSync(ownerFile, "utf8") !== "ORIGINAL\n"), {
      commits: true,
    });
  },
);
