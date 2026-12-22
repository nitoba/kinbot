// The hook that lets a bot call only the T3 tools it lists, each on the bot's own thread, while isolation is on.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  DIRECT_ONLY_T3_TOOLS,
  DIRECT_T3_TOOLS,
  RELAYED_T3_TOOLS,
  T3_TOOL_MATCHER,
  t3ToolVerdict,
} from "./isolation-guard.mts";
import { guardCommand, installGuard, T3_ESCAPE_TOOLS } from "./isolation.mts";
import { T3_TOOL_RULES } from "./t3-tools-rules.mts";
import { needsSandboxHost } from "./test-platform.mts";

const OWN = "thread-own";
const tool = (name: string) => `mcp__t3-code__${name}`;

test("a routine may only post in this thread", () => {
  const made = [
    { prompt: "check mail", schedule: { type: "interval", everyMs: 60000 } },
    { prompt: "x", bindToCurrentThread: true, freshSession: true },
  ];
  // The gateway checks whose the routine and the project are.
  const relayedOnly = [
    { prompt: "x", projectId: "elsewhere", bindToCurrentThread: true },
    { scheduledTaskId: "r1", enabled: false },
  ];
  for (const relayed of [false, true])
    for (const input of [...made, ...(relayed ? relayedOnly : [])])
      assert.equal(t3ToolVerdict(tool("schedule_task"), input, OWN, relayed), null, JSON.stringify(input));
  // Without it, nothing says whose they are: a routine is only made, bound to this thread.
  for (const input of [
    ...relayedOnly,
    { scheduledTaskId: "owners-routine", enabled: false },
    { scheduledTaskId: "owners-routine", schedule: { type: "interval", everyMs: 1000 } },
    { scheduledTaskId: "owners-routine", bindToCurrentThread: true },
    { prompt: "x", projectId: "this-very-project", bindToCurrentThread: true },
    { prompt: "x", bindToCurrentThread: true, target: { threadId: "owners-chat" } },
  ])
    assert.match(t3ToolVerdict(tool("schedule_task"), input, OWN) ?? "ran", /isolates bots/, JSON.stringify(input));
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
  for (const relayed of [false, true])
    for (const input of refused)
      assert.match(t3ToolVerdict(tool("schedule_task"), input, OWN, relayed) ?? "", /isolates bots/);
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

const hook = (command: string, event: object | string, relayed = false) =>
  spawnSync("/bin/sh", ["-c", command], {
    input: typeof event === "string" ? event : JSON.stringify(event),
    encoding: "utf8",
    env: { ...process.env, T3CODE_THREAD_ID: OWN, KINBOT_T3_TOOLS: relayed ? "1" : "" },
  });

test("the hook command refuses with exit 2, and refuses too when the guard can't run", needsSandboxHost, (t) => {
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

/** T3's tools as T3 0.1.16-nightly lists them, and a few a newer one might add. */
const T3_TOOLS = [
  ...RELAYED_T3_TOOLS,
  ...T3_ESCAPE_TOOLS,
  "t3_project_delete",
  "t3_environment_links",
  "t3_environment_read",
  "t3_mcp_servers_read",
  "t3_attachment_prepare_upload",
  "t3_attachment_discard",
  "t3_theme_read",
  "t3_theme_set",
  "write_pull_request_guides",
  "pull_request_create",
  "pull_request_merge",
  "device_open",
  "device_list",
  "device_screenshot",
  "device_close",
  "t3_new_tool",
];

test("the guard's list for a session through the gateway is the gateway's", () => {
  assert.deepEqual(RELAYED_T3_TOOLS.toSorted(), Object.keys(T3_TOOL_RULES).toSorted());
  for (const name of DIRECT_T3_TOOLS)
    if (!DIRECT_ONLY_T3_TOOLS.includes(name))
      assert.ok(RELAYED_T3_TOOLS.includes(name), `${name} is one the gateway knows`);
  for (const name of DIRECT_ONLY_T3_TOOLS) assert.ok(!RELAYED_T3_TOOLS.includes(name), name);
});

test("a tool off the list is refused, a newer T3's too, by whatever name it comes", () => {
  for (const relayed of [false, true]) {
    const listed = relayed ? RELAYED_T3_TOOLS : DIRECT_T3_TOOLS;
    for (const name of T3_TOOLS.filter((known) => !listed.includes(known)))
      assert.ok(t3ToolVerdict(tool(name), {}, OWN, relayed), `${name} (relayed: ${relayed})`);
    const tricks = [
      "t3_thread_read", // no server
      "MCP__t3-code__t3_thread_read",
      "mcp__T3-code__t3_thread_read",
      "mcp__t3_code__t3_thread_read",
      "mcp__t3-code__T3_THREAD_READ",
      "mcp__t3-code__t3_thread_read ",
      " mcp__t3-code__t3_thread_read",
      "mcp__t3-code__mcp__t3-code__t3_thread_read",
      "mcp__t3-code__t3_thread_read\u0000",
      "mcp__bot__t3_thread_read",
      tool(""),
      tool("constructor"),
      tool("__proto__"),
      tool("hasOwnProperty"),
      "",
    ];
    for (const name of tricks)
      assert.match(t3ToolVerdict(name, { threadId: OWN }, OWN, relayed) ?? "ran", /not allowed/, JSON.stringify(name));
    // T3 runs any of its tools by name through these two.
    for (const name of ["tool_call", "tool_search"])
      assert.match(
        t3ToolVerdict(tool(name), { name: "t3_thread_launch", arguments: {} }, OWN, relayed) ?? "ran",
        /not allowed/,
      );
  }
  for (const name of ["tool_call", "tool_search"])
    assert.ok(T3_ESCAPE_TOOLS.includes(name), `${name} is denied by name too`);
});

test("the hook's matcher sends every one of T3's tools to the guard, and nothing else", () => {
  const matcher = new RegExp(T3_TOOL_MATCHER);
  for (const name of T3_TOOLS) assert.match(tool(name), matcher);
  for (const name of [
    "Bash",
    "Read",
    "mcp__bot__vault_list",
    "mcp__executor__run",
    "mcp__t3-codex__x",
    "t3_thread_read",
  ])
    assert.doesNotMatch(name, matcher);
});

test("without the gateway, a thread tool reaches only this thread, and nothing names a project or machine", () => {
  const threadTools = [
    "t3_thread_read",
    "t3_thread_wait",
    "t3_thread_update",
    "t3_thread_organize",
    "t3_thread_interrupt",
    "t3_worktree_status",
    "unlink_pull_requests",
    "list_thread_pull_requests",
    "list_thread_issues",
  ];
  for (const name of threadTools) {
    assert.equal(t3ToolVerdict(tool(name), { threadId: OWN, action: "x" }, OWN), null, name);
    for (const threadId of ["another-bots-thread", "owners-chat", [OWN, "other"], [OWN], 7, null, ""])
      if (!Array.isArray(threadId) || threadId.length > 1)
        assert.match(
          t3ToolVerdict(tool(name), { threadId }, OWN) ?? "ran",
          /only this conversation/,
          `${name} ${threadId}`,
        );
    assert.match(t3ToolVerdict(tool(name), { threadId: OWN }, undefined) ?? "ran", /only this conversation/);
    assert.match(t3ToolVerdict(tool(name), { projectId: "p" }, OWN) ?? "ran", /only this conversation/);
    assert.match(t3ToolVerdict(tool(name), { environmentId: "e" }, OWN) ?? "ran", /Other machines/);
  }
  // "Omit threadId for this thread."
  assert.equal(t3ToolVerdict(tool("t3_thread_organize"), { action: "snooze", snoozedUntil: "x" }, OWN), null);
  assert.equal(t3ToolVerdict(tool("t3_thread_update"), { action: "rename", title: "x" }, OWN), null);
  // Checked at every depth, and by the argument's name, as one a newer T3 adds.
  for (const input of [
    { taskId: "t", sourceThreadId: "other" },
    { taskId: "t", filter: { thread_ids: [OWN, "other"] } },
    { taskId: "t", where: [{ project_id: "p" }] },
    { taskId: "t", target: { environmentId: "e" } },
  ])
    assert.ok(t3ToolVerdict(tool("task_status"), input, OWN), JSON.stringify(input));
  assert.equal(t3ToolVerdict(tool("task_status"), { taskId: "t" }, OWN), null);
  // Listing and reading what isn't this thread's runs only through the gateway, which can tell whose it is.
  for (const [name, input] of [
    ["t3_thread_list", { allProjects: true }],
    ["t3_thread_search", { query: "vault" }],
    ["t3_project_list", {}],
    ["t3_project_read", {}],
    ["t3_worktree_list", {}],
    ["t3_thread_group", { threadIds: [OWN] }],
    ["delete_scheduled_task", { scheduledTaskId: "owners" }],
    ["run_scheduled_task_now", { taskId: "owners" }],
    ["t3_workflow_stop", {}],
    ["read_issue", { key: "1" }],
    ["list_issues", {}],
    ["create_issue", { title: "x" }],
  ] as const) {
    assert.match(t3ToolVerdict(tool(name), { ...input }, OWN) ?? "ran", /not allowed/, name);
    assert.equal(t3ToolVerdict(tool(name), { ...input }, OWN, true), null, `${name} goes to the gateway`);
  }
  assert.equal(t3ToolVerdict(tool("list_scheduled_tasks"), {}, OWN), null);
  assert.match(t3ToolVerdict(tool("list_scheduled_tasks"), { projectId: "p" }, OWN) ?? "ran", /only this/);
  assert.match(t3ToolVerdict(tool("list_scheduled_tasks"), { scheduledTaskId: "r" }, OWN) ?? "ran", /leave/);
});

test("without the gateway, a page names no file on this machine, and pull requests stay in this repository", () => {
  for (const html of [
    "<p>x</p>",
    '<img src="https://example.com/a.png">',
    '<img src="//cdn.example.com/a.png">',
    '<img src="data:image/png;base64,AAAA">',
    "<p>a/b.png</p>",
    '<a href="/docs">Docs</a> <a href="/">home</a>',
    "<script>const sep = '/'; const root = \"/\"; const tpl = `/${sep}`;</script>",
    '<link rel="stylesheet" href="/style.css"><script src="/app.js"></script>',
    '<a href="/docs">x</a><img src="logo.png">',
    "<img src=\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>\">",
    '<div style="background:url(data:image/png;base64,AAAA)"></div>',
  ])
    for (const name of ["html_preview", "html_render"])
      assert.equal(t3ToolVerdict(tool(name), { html, title: "x", height: 100 }, OWN), null, html);
  for (const input of [
    { path: "/home/me/.config/kinbot/keys/page.html" },
    { html: "<p>x</p>", path: "/tmp/x.html" },
    { html: '<img src="/home/me/.config/kinbot/keys/k.png">' },
    { html: "<img src='/k.png'>" },
    { html: '<div style="background:url( /k.png)"></div>' },
    { html: "<img src=`C:\\k.png`>" },
    { html: "<img src='c:/k.png'>" },
    { html: "<img src=/home/u/x.png>" },
    { html: "<img src = /home/u/x.png alt=x>" },
    { html: '<img src="/home/u/my pics/x.PNG#frag">' },
    { html: "<div style='background:URL(/k.webp)'></div>" },
    { html: '<iframe src="file:///home/u/.config/kinbot/keys/page.html"></iframe>' },
    { html: "<img src=FILE:///k>" },
    { html: '<p>see</p><img src="/x <!-- " a --> .png">' },
    { html: 7 },
    {},
  ])
    for (const name of ["html_preview", "html_render"])
      assert.match(t3ToolVerdict(tool(name), input, OWN) ?? "ran", /no file/, JSON.stringify(input));
  assert.equal(t3ToolVerdict(tool("pull_request_read"), { number: 3 }, OWN), null);
  for (const input of [
    { repository: "owner/other" },
    { host: "github.com" },
    { url: "https://github.com/o/r/pull/1" },
    { urls: [] },
  ])
    for (const name of ["pull_request_read", "pull_request_create"])
      assert.match(t3ToolVerdict(tool(name), input, OWN) ?? "ran", /repository/, name);
});

test("a pull request is opened from this thread's repository only where T3 is reached directly", () => {
  const input = { title: "Fix", body: "x", base: "main" };
  assert.equal(t3ToolVerdict(tool("pull_request_create"), input, OWN), null);
  assert.match(t3ToolVerdict(tool("pull_request_create"), { ...input, threadId: "owners-chat" }, OWN)!, /only this/);
  // The gateway leaves it out: T3's push can run the repository's hooks outside the sandbox.
  assert.match(t3ToolVerdict(tool("pull_request_create"), input, OWN, true)!, /not allowed/);
  assert.match(t3ToolVerdict(tool("pull_request_merge"), input, OWN)!, /not allowed/);
});

test("the preview browser opens only in its default profile", () => {
  for (const relayed of [false, true]) {
    assert.equal(t3ToolVerdict(tool("preview_open"), { url: "https://x.test" }, OWN, relayed), null);
    assert.match(
      t3ToolVerdict(tool("preview_open"), { url: "https://x.test", profileId: "Personal" }, OWN, relayed) ?? "ran",
      /default profile/,
    );
  }
});

test(
  "the hook runs the list: refused off it, own thread passes, and through the gateway its own list",
  needsSandboxHost,
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "isolation-guard-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    installGuard(path.join(root, "bin"));
    const command = guardCommand(process.execPath, root);
    const call = (name: string, input: object, relayed = false) =>
      hook(command, { tool_name: tool(name), tool_input: input }, relayed);
    assert.equal(call("t3_thread_read", { threadId: OWN }).status, 0);
    const other = call("t3_thread_read", { threadId: "another-bots-thread" });
    assert.equal(other.status, 2);
    assert.match(other.stderr, /only this conversation/);
    assert.equal(call("t3_thread_list", {}).status, 2);
    assert.equal(call("t3_thread_list", {}, true).status, 0, "the gateway lists only the bot's own");
    for (const relayed of [false, true]) {
      assert.equal(call("tool_call", { name: "t3_thread_read" }, relayed).status, 2);
      assert.equal(call("t3_new_tool", {}, relayed).status, 2);
    }
  },
);
