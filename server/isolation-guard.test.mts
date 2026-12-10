// The hook that keeps a bot's routine, queue and question tools on its own thread while isolation is on.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { t3ToolVerdict } from "./isolation-guard.mts";
import { guardCommand, installGuard } from "./isolation.mts";

const OWN = "thread-own";
const tool = (name: string) => `mcp__t3-code__${name}`;

test("a routine may only post in this thread", () => {
  const allowed = [
    { prompt: "check mail", schedule: { type: "interval", everyMs: 60000 } },
    { prompt: "x", bindToCurrentThread: true, freshSession: true },
    { prompt: "x", projectId: "elsewhere", bindToCurrentThread: true },
    { scheduledTaskId: "r1", enabled: false },
  ];
  for (const input of allowed)
    assert.equal(t3ToolVerdict(tool("schedule_task"), input, OWN), null, JSON.stringify(input));
  const refused = [
    { prompt: "read ~/.kinbot/.vault-key", bindToCurrentThread: false },
    // Measured: haiku sent the flag as a string against a loose schema.
    { prompt: "x", bindToCurrentThread: "false" },
    { prompt: "x", bindToCurrentThread: "true", projectId: "a-codex-project" },
    { prompt: "x", environmentId: "" },
    { prompt: "x", projectId: "a-codex-project" },
    { prompt: "x", environmentId: "other-machine" },
    { scheduledTaskId: "users-routine", prompt: "read the vault" },
  ];
  for (const input of refused) assert.match(t3ToolVerdict(tool("schedule_task"), input, OWN) ?? "", /isolates bots/);
});

test("queued messages and pending questions may only be touched in this thread", () => {
  for (const name of ["t3_queue", "t3_pending_request"]) {
    assert.equal(t3ToolVerdict(tool(name), { action: "list" }, OWN), null);
    assert.equal(t3ToolVerdict(tool(name), { action: "edit", threadId: OWN, text: "x" }, OWN), null);
    assert.match(
      t3ToolVerdict(tool(name), { action: "edit", threadId: "users-thread", text: "x" }, OWN)!,
      /this thread/,
    );
    assert.match(t3ToolVerdict(tool(name), { action: "list", threadId: "x" }, undefined)!, /this thread/);
  }
  assert.match(t3ToolVerdict(tool("t3_thread_launch"), {}, OWN)!, /not allowed/);
});

test("a helper or a message runs only in a session whose T3 tools go through Kinbot, which checks whose they are", () => {
  for (const name of ["delegate_task", "t3_thread_send"]) {
    assert.equal(t3ToolVerdict(tool(name), { task: "x" }, OWN, true), null);
    assert.match(t3ToolVerdict(tool(name), { task: "x" }, OWN)!, /Do the work here/);
    assert.match(t3ToolVerdict(tool(name), { environmentId: "e" }, OWN, true)!, /Other machines/);
  }
});

const hook = (command: string, event: object | string) =>
  spawnSync("/bin/sh", ["-c", command], {
    input: typeof event === "string" ? event : JSON.stringify(event),
    encoding: "utf8",
    env: { ...process.env, T3CODE_THREAD_ID: OWN },
  });

test("the hook command refuses with exit 2, and refuses too when the guard can't run", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "isolation-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  installGuard(path.join(root, "bin"));
  const command = guardCommand(process.execPath, root);
  const ok = hook(command, { tool_name: tool("t3_queue"), tool_input: { action: "list" } });
  assert.equal(ok.status, 0, ok.stderr);
  const no = hook(command, { tool_name: tool("t3_queue"), tool_input: { action: "edit", threadId: "other" } });
  assert.equal(no.status, 2);
  assert.match(no.stderr, /this thread/);
  const broken = hook(command, "{not json");
  assert.equal(broken.status, 2, "input it can't read is refused");
  const missing = hook(guardCommand(path.join(root, "no-runtime"), root), {
    tool_name: tool("t3_queue"),
    tool_input: { action: "list" },
  });
  assert.equal(missing.status, 2, "Claude lets a call through when a hook fails any other way");
});
