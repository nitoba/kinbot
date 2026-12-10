// (#116) Runs inside the bot's git sandbox (`git-sandbox.mts`). Reads one call as JSON on stdin, runs that
// function of `bot-git.mts` in this process (the sandbox is never turned on here), and prints the answer as the last line.
import * as botGit from "./bot-git.mts";
import type { BotGitAnswer, BotGitCall } from "./git-sandbox.mts";
import { UnsafeRepository } from "./safe-git.mts";

const OPS: Record<string, (dir: string, ...args: never[]) => Promise<unknown>> = {
  isGitRepo: botGit.isGitRepo,
  hasCommits: botGit.hasCommits,
  ensureBotGitRepo: botGit.ensureBotGitRepo,
  commitBotState: botGit.commitBotState,
  commitFiles: botGit.commitFiles,
  untrackToolFiles: botGit.untrackToolFiles,
  oldExecutorTokens: botGit.oldExecutorTokens,
};

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
let answer: BotGitAnswer;
try {
  const call = JSON.parse(input) as BotGitCall;
  const run = OPS[call.op];
  if (!run) throw new Error(`No such git operation: ${call.op}`);
  answer = { ok: true, value: (await run(call.dir, ...(call.args as never[]))) ?? null };
} catch (error) {
  answer = {
    ok: false,
    unsafe: error instanceof UnsafeRepository,
    message: error instanceof Error ? error.message : String(error),
  };
}
process.stdout.write(`\n${JSON.stringify(answer)}\n`);
