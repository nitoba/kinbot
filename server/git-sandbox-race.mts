// The race of git-sandbox.test.mts and git-sandbox-refs.test.mts: two files, so that neither nears the runner's limit for one
// (scripts/test-file-limit.mts) on a slow machine.
// (#116) a bot that loops link swaps in its `.git` wins the race between the gateway's checks and its git. The
// reviewer's probes, bounded: a `logs/HEAD` link (or hard link) had the reflog append to one of the owner's files, a `refs/heads` link
// moved the owner's branch, an `objects` link left a blob in the owner's repository. With bots isolated, git runs in the bot's own
// bubblewrap sandbox, where the owner's files aren't there: none of them may change in `ROUNDS` commits. `KINBOT_RACE_CONTROL=1` runs
// the same swaps against the gateway's own process instead (what isolation off still does), to show they hit there. The two of
// `logs/HEAD` don't, in or out of the sandbox, since Kinbot writes the ref itself and no reflog (safe-git.mts, `moveHead`): they are there
// for the day git's `update-ref` does it again.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { ensureBotGitRepo } from "./bot-git.mts";
import { commitRounds } from "./git-sandbox-race-run.mts";
import { runInGitSandbox, useBotGitSandbox } from "./git-sandbox.mts";
import { bwrapStatus } from "./isolation.mts";

const status = bwrapStatus();
const bwrap = status.ok ? status.bwrap : null;
const control = process.env.KINBOT_RACE_CONTROL === "1";
const ROUNDS = Number(process.env.KINBOT_RACE_ROUNDS ?? 150);
/** The commits with a sandbox of their own, as the gateway makes them. */
const OWN_STARTS = 5;

export function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** The owner's file and repository, and a bot's repository with a commit, in a fresh folder. */
export async function setup(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "git-race-"));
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
  if (!control) sandboxed();
  t.after(() => useBotGitSandbox(null));
  return { root, bot, ownerFile, ownerRepo, ownerHead: git(ownerRepo, "rev-parse", "main") };
}

/**
 * A bot's loop: `target` (in the bot's `.git`) and a link (or hard link) to `aim` beside it trade places atomically
 * (`mv --exchange`, renameat2), over and over, until stopped by its PID: half the time the link is there.
 */
export function swapper(target: string, aim: string, how: "link" | "hardlink") {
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

/** The sandbox as the gateway has it; `helper`: what runs in it in place of the gateway's own. */
const sandboxed = (helper?: string) =>
  useBotGitSandbox({ isolated: () => true, bwrap: () => bwrap, ...(helper ? { helper } : {}) });

/**
 * `ROUNDS` commits while the swaps go on, and the round `hit` was true at. What was changed of the owner's stays changed. In the sandbox a few
 * go through the gateway's own way, a sandbox for each commit, and the rest are made in one: the same code in the same sandbox, and nearly
 * all the time was its start.
 */
export async function race(bot: string, stop: () => Promise<void>, hit: () => boolean) {
  try {
    if (control) return await commitRounds(bot, ROUNDS, hit);
    const own = await commitRounds(bot, Math.min(ROUNDS, OWN_STARTS), hit);
    if (own.first !== null || ROUNDS <= OWN_STARTS) return own;
    sandboxed(fileURLToPath(new URL("./git-sandbox-race-run.mts", import.meta.url)));
    const left = await runInGitSandbox<number>({ op: "rounds", dir: bot, args: [ROUNDS - OWN_STARTS] });
    return { first: hit() ? ROUNDS : null, committed: own.committed + left };
  } finally {
    await stop();
  }
}

export const objectsOf = (repo: string) =>
  readdirSync(path.join(repo, ".git", "objects"), { recursive: true }).filter((name) => String(name).length > 3).length;

/** `commits`: the swaps let some commits through, so with none nothing was raced. */
export const check = (
  name: string,
  { first, committed }: { first: number | null; committed: number },
  { commits = false }: { commits?: boolean } = {},
) => {
  const where = control ? "in-process" : "sandbox";
  console.log(
    `[race] ${where} ${name}: ${first === null ? `no hit in ${ROUNDS} rounds` : `hit at round ${first}`}, ${committed} commit(s)`,
  );
  if (control) assert.notEqual(first, null, `${name}: the swaps should hit outside the sandbox`);
  else assert.equal(first, null, `${name}: the owner's files changed`);
  if (commits) assert.ok(committed > OWN_STARTS, `${name}: only ${committed} commits were made in ${ROUNDS} rounds`);
};

/** The options of a race: skipped where there is no bubblewrap to run it in. */
export const needsBwrap = { skip: !bwrap && !control && "no bubblewrap" };
