// fork (#116 review, round 3): a bot that loops link swaps in its `.git` wins the race between the gateway's checks and its git. The
// reviewer's probes, bounded: a `logs/HEAD` link (or hard link) had the reflog append to one of the owner's files, a `refs/heads` link
// moved the owner's branch, an `objects` link left a blob in the owner's repository. With bots isolated, git runs in the bot's own
// bubblewrap sandbox, where the owner's files aren't there: none of them may change in `ROUNDS` commits. `KINBOT_RACE_CONTROL=1` runs
// the same swaps against the gateway's own process instead (what isolation off still does), to show they hit there.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { commitBotState, ensureBotGitRepo } from "./bot-git.mts";
import { gitSandboxArgs, useBotGitSandbox } from "./fork-git-sandbox.mts";
import { bwrapStatus } from "./fork-isolation.mts";

const status = bwrapStatus();
const bwrap = status.ok ? status.bwrap : null;
const control = process.env.KINBOT_RACE_CONTROL === "1";
const ROUNDS = Number(process.env.KINBOT_RACE_ROUNDS ?? 150);

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** The owner's file and repository, and a bot's repository with a commit, in a fresh folder. */
async function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-git-race-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bot = path.join(root, "bots", "b");
  const ownerRepo = path.join(root, "owner-repo");
  mkdirSync(bot, { recursive: true });
  mkdirSync(ownerRepo);
  const ownerFile = path.join(root, "owner-file.txt");
  writeFileSync(ownerFile, "ORIGINAL\n");
  writeFileSync(path.join(ownerRepo, "a"), "1");
  git(ownerRepo, "init", "-q", "-b", "main");
  git(ownerRepo, "add", "-A");
  git(ownerRepo, "commit", "-q", "-m", "owner's");
  useBotGitSandbox(null);
  await ensureBotGitRepo(bot);
  if (!control) useBotGitSandbox({ isolated: () => true, bwrap: () => bwrap });
  t.after(() => useBotGitSandbox(null));
  return { root, bot, ownerFile, ownerRepo, ownerHead: git(ownerRepo, "rev-parse", "main") };
}

/**
 * A bot's loop: `target` (in the bot's `.git`) and a link (or hard link) to `aim` beside it trade places atomically
 * (`mv --exchange`, renameat2), over and over, until stopped by its PID: half the time the link is there.
 */
function swapper(target: string, aim: string, how: "link" | "hardlink") {
  // Outside the bot's `.git` (and its folder), so the walk sees only what is at `target` when it looks.
  const other = path.join(
    path.dirname(path.dirname(path.dirname(path.dirname(target)))),
    `swap-${path.basename(target)}`,
  );
  if (how === "hardlink") linkSync(aim, other);
  else symlinkSync(aim, other);
  const child = spawn(
    "sh",
    ["-c", 'while :; do mv -T --exchange -- "$1" "$2" 2>/dev/null; done', "swap", target, other],
    // Its own process group, so an `mv` still running goes with the loop.
    { stdio: "ignore", detached: true },
  );
  const exited = new Promise((resolve) => child.once("exit", resolve));
  return async () => {
    process.kill(-child.pid!, "SIGKILL"); // the group, by the loop's PID
    await exited;
    await new Promise((resolve) => setTimeout(resolve, 50));
  };
}

/** `ROUNDS` commits while `hit` is watched: the rounds it returned true. */
async function race(bot: string, stop: () => Promise<void>, hit: () => boolean) {
  let first: number | null = null;
  let committed = 0;
  try {
    for (let round = 0; round < ROUNDS && first === null; round++) {
      writeFileSync(path.join(bot, "work.txt"), `round ${round}\n`);
      if (await commitBotState(bot, `round ${round}`).catch(() => false)) committed++;
      if (hit()) first = round;
    }
  } finally {
    await stop();
  }
  return { first, committed };
}

const objectsOf = (repo: string) =>
  readdirSync(path.join(repo, ".git", "objects"), { recursive: true }).filter((name) => String(name).length > 3).length;

const check = (name: string, { first, committed }: { first: number | null; committed: number }) => {
  const where = control ? "in-process" : "sandbox";
  console.log(
    `[race] ${where} ${name}: ${first === null ? `no hit in ${ROUNDS} rounds` : `hit at round ${first}`}, ${committed} commit(s)`,
  );
  if (control) assert.notEqual(first, null, `${name}: the swaps should hit outside the sandbox`);
  else assert.equal(first, null, `${name}: the owner's files changed`);
};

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
  { skip: !bwrap && !control && "no bubblewrap" },
  async (t) => {
    const { bot, ownerFile } = await setup(t);
    mkdirSync(path.join(bot, ".git", "logs"), { recursive: true });
    writeFileSync(path.join(bot, ".git", "logs", "HEAD"), "");
    const stop = swapper(path.join(bot, ".git", "logs", "HEAD"), ownerFile, "link");
    check("logs/HEAD link", await race(bot, stop, () => readFileSync(ownerFile, "utf8") !== "ORIGINAL\n"));
  },
);

test(
  "a logs/HEAD hard link swapped in after the checks never makes the reflog write an owner's file",
  { skip: !bwrap && !control && "no bubblewrap" },
  async (t) => {
    const { bot, ownerFile } = await setup(t);
    mkdirSync(path.join(bot, ".git", "logs"), { recursive: true });
    writeFileSync(path.join(bot, ".git", "logs", "HEAD"), "");
    const stop = swapper(path.join(bot, ".git", "logs", "HEAD"), ownerFile, "hardlink");
    check("logs/HEAD hard link", await race(bot, stop, () => readFileSync(ownerFile, "utf8") !== "ORIGINAL\n"));
  },
);

test(
  "a refs/heads link swapped in after the checks never moves the owner's branch",
  { skip: !bwrap && !control && "no bubblewrap" },
  async (t) => {
    const { bot, ownerRepo, ownerHead } = await setup(t);
    const stop = swapper(
      path.join(bot, ".git", "refs", "heads"),
      path.join(ownerRepo, ".git", "refs", "heads"),
      "link",
    );
    check("refs/heads link", await race(bot, stop, () => git(ownerRepo, "rev-parse", "main") !== ownerHead));
  },
);

test(
  "an objects link swapped in after the checks never writes into the owner's repository",
  { skip: !bwrap && !control && "no bubblewrap" },
  async (t) => {
    const { bot, ownerRepo } = await setup(t);
    const before = objectsOf(ownerRepo);
    const stop = swapper(path.join(bot, ".git", "objects"), path.join(ownerRepo, ".git", "objects"), "link");
    check("objects link", await race(bot, stop, () => objectsOf(ownerRepo) !== before));
  },
);
