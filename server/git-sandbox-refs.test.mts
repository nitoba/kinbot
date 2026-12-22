// (#116) The owner's branch and objects while a bot loops link swaps under the gateway's git (git-sandbox-race.mts).
import path from "node:path";
import { test } from "node:test";
import { check, git, needsBwrap, objectsOf, race, setup, swapper } from "./git-sandbox-race.mts";

test("a refs/heads link swapped in after the checks never moves the owner's branch", needsBwrap, async (t) => {
  const { bot, ownerRepo, ownerHead } = await setup(t);
  const stop = swapper(path.join(bot, ".git", "refs", "heads"), path.join(ownerRepo, ".git", "refs", "heads"), "link");
  check("refs/heads link", await race(bot, stop, () => git(ownerRepo, "rev-parse", "main") !== ownerHead));
});

test("an objects link swapped in after the checks never writes into the owner's repository", needsBwrap, async (t) => {
  const { bot, ownerRepo } = await setup(t);
  const before = objectsOf(ownerRepo);
  const stop = swapper(path.join(bot, ".git", "objects"), path.join(ownerRepo, ".git", "objects"), "link");
  check("objects link", await race(bot, stop, () => objectsOf(ownerRepo) !== before));
});
