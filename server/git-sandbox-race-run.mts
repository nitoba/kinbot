// The rounds of git-sandbox-race.mts, many in one start: what the gateway's helper (git-sandbox-run.mts) does for one commit, over and over
// inside the same sandbox. Starting the sandbox and the runtime is nearly all the time one commit takes, and none of what is raced.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commitBotState } from "./bot-git.mts";

export async function commitRounds(bot: string, rounds: number, hit: () => boolean = () => false) {
  let committed = 0;
  for (let round = 0; round < rounds; round++) {
    writeFileSync(path.join(bot, "work.txt"), `${Date.now()} round ${round}\n`);
    if (await commitBotState(bot, `round ${round}`).catch(() => false)) committed++;
    if (hit()) return { first: round, committed };
  }
  return { first: null, committed };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  const { dir, args } = JSON.parse(input) as { dir: string; args: [number] };
  const { committed } = await commitRounds(dir, args[0]);
  process.stdout.write(`\n${JSON.stringify({ ok: true, value: committed })}\n`);
}
