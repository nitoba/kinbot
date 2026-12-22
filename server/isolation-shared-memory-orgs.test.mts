// (#306 stage 1.6) With two organizations or more, a bot's session finds no shared memory file in `.botapp`: the wrapper and
// the macOS profile can't tell which organization the bot is in, and the `<memory>` block carries its own. With one, as before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { writableFolders } from "./access-view.mts";
import { macProfile } from "./isolation-macos.mts";
import { isolationPlan, renderWrapper, type IsolationPaths } from "./isolation.mts";
import { needsSandboxHost } from "./test-platform.mts";

const paths = (apart: boolean): IsolationPaths => ({
  home: "/home/me",
  kinbotHome: "/home/me/.kinbot",
  botsRoot: "/home/me/.kinbot/bots",
  vaultFile: "/home/me/.kinbot/vault.enc",
  vaultKeyFile: "/home/me/.kinbot/.vault-key",
  sharedMemoryApart: () => apart,
});

test("one organization: the session reads the shared memory in `.botapp`, as before", needsSandboxHost, () => {
  const plan = isolationPlan(paths(false));
  assert.deepEqual(plan.botAppFiles, [
    "/home/me/.kinbot/bots/.botapp/shared-memory.md",
    "/home/me/.kinbot/bots/.botapp/shared-memory.md.tombstones.json",
  ]);
  const script = renderWrapper({ bwrap: "/usr/bin/bwrap", claude: "/usr/bin/claude", plan });
  assert.ok(script.includes("shared-memory.md"));
  const folders = writableFolders(plan, { workspaceRoot: "/home/me/.kinbot/bots/atlas" });
  assert.ok(folders.some((folder) => folder.kind === "shared"));
});

test("two organizations: `.botapp` is an empty folder in every session, on Linux and on macOS", () => {
  const plan = isolationPlan(paths(true));
  assert.deepEqual(plan.botAppFiles, []);
  const script = renderWrapper({ bwrap: "/usr/bin/bwrap", claude: "/usr/bin/claude", plan });
  assert.ok(!script.includes("shared-memory.md"), "no shared file is bound");
  assert.ok(script.includes(`set -- --tmpfs "$a" "$@"`), "`.botapp` is still emptied");
  assert.ok(!macProfile(plan).includes("shared-memory.md"));
  const folders = writableFolders(plan, { workspaceRoot: "/home/me/.kinbot/bots/atlas" });
  assert.ok(!folders.some((folder) => folder.kind === "shared"), "the Access view doesn't list one");
});
