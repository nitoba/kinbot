// (organizations stage 3, front 1) The admin's switches are kept, survive a restart, and an unreadable file is "everything on".
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createPrivateChatRules } from "./private-chat-rules.mts";
import { testDir } from "./testdirs.mts";

test("a switch is kept across a restart, with who set it and when", async () => {
  const file = path.join(testDir("rules-"), "rules.json");
  const changed: string[][] = [];
  const first = createPrivateChatRules({
    file,
    now: () => "2026-12-20T10:00:00.000Z",
    onChange: ({ rooms }) => void changed.push(rooms),
  });
  await first.load();
  await first.setBot("alpha", true, { personId: "adm", name: "Bruno\nAdmin" });
  await first.setRoom("roomA1", true, { personId: "adm", name: "Bruno" });
  await first.setMembersApprove("roomA1", true);
  assert.deepEqual(changed, [[], [], ["roomA1"]]);
  const second = createPrivateChatRules({ file });
  await second.load();
  assert.deepEqual(
    second.botOff("alpha"),
    { scope: "bot", by: "Bruno Admin", at: "2026-12-20T10:00:00.000Z" },
    "a name is one clean line",
  );
  assert.equal(second.roomOff("roomA1")?.scope, "room");
  assert.equal(second.membersApprove("roomA1"), true);
  assert.equal(second.membersApprove("roomA2"), false);
  await second.setBot("alpha", false, { personId: "adm", name: "Bruno" });
  await second.setMembersApprove("roomA1", false);
  assert.deepEqual(second.snapshot().bots, {});
  assert.deepEqual(second.snapshot().membersApprove, []);
  if (process.platform !== "win32") assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
});

test("a file with nonsense in it keeps only what is a switch; a missing or unreadable one has none", async () => {
  const dir = testDir("rules-");
  const file = path.join(dir, "rules.json");
  await fs.writeFile(
    file,
    JSON.stringify({
      bots: { alpha: { scope: "bot", by: "Bruno", at: "x" }, "Bad Slug": { scope: "bot", at: "x" }, beta: "yes" },
      rooms: { "../x": { scope: "room", at: "x" } },
      membersApprove: ["roomA1", 7, "a/b"],
    }),
  );
  const rules = createPrivateChatRules({ file });
  await rules.load();
  assert.deepEqual(Object.keys(rules.snapshot().bots), ["alpha"]);
  assert.deepEqual(rules.snapshot().rooms, {});
  assert.deepEqual(rules.snapshot().membersApprove, ["roomA1"]);
  const none = createPrivateChatRules({ file: path.join(dir, "missing.json") });
  await none.load();
  assert.equal(none.botOff("alpha"), null);
  await assert.rejects(none.setBot("../etc", true, { personId: "x", name: "x" }));
});

test("a deleted room or bot leaves no switch behind", async () => {
  const rules = createPrivateChatRules({ file: path.join(testDir("rules-"), "rules.json") });
  await rules.load();
  await rules.setRoom("roomA1", true, { personId: "a", name: "A" });
  await rules.setMembersApprove("roomA1", true);
  await rules.setBot("alpha", true, { personId: "a", name: "A" });
  await rules.forgetRoom("roomA1");
  await rules.forgetBot("alpha");
  assert.deepEqual(rules.snapshot(), { bots: {}, rooms: {}, membersApprove: [] });
});
