// T3's tools for an isolated bot, through the gateway: what each bot reaches, with a T3 made up here (docs/design/ISOLATION.md).
import assert from "node:assert/strict";
import {
  existsSync,
  promises as fs,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createT3Ownership, type ToolsBot } from "./t3-tools-owner.mts";
import type { GuestTurn } from "./guest-turn-tools.mts";
import { createReceiptStore } from "./receipt-store.mts";
import { createReceipts } from "./receipts.mts";
import { createT3ToolsProxy } from "./t3-tools-proxy.mts";
import { callKey } from "./tool-gate.mts";
import { rewriteLine } from "./t3-tools-relay.mts";
import { checkT3Call, filterT3Result, filterT3Tools } from "./t3-tools-rules.mts";
import { needsSandboxHost } from "./test-platform.mts";

const BOTS: ToolsBot[] = [
  { slug: "alpha", workspaceRoot: "/bots/alpha", mainThreadId: "a-main" },
  { slug: "beta", workspaceRoot: "/bots/beta", mainThreadId: "b-main" },
  // Its own file claims the owner's thread as its main conversation.
  { slug: "gamma", workspaceRoot: "/bots/gamma", mainThreadId: "owner-chat" },
  { slug: "delta", workspaceRoot: "/bots/delta", mainThreadId: "d-main" },
  { slug: "site", workspaceRoot: "/work/site", mainThreadId: "s-main", adopted: true },
];
const on = (instanceId: string) => ({ modelSelection: { instanceId, model: "m" } });
const TASK = "thread:delegated-task:command%3Amcp%3Aa";
const SHELL = {
  projects: [
    ...["alpha", "beta", "gamma", "delta"].map((name) => ({
      id: `p-${name}`,
      workspaceRoot: `/bots/${name}`,
      repositoryIdentity: name === "alpha" ? { canonicalKey: "github.com/Me/alpha" } : null,
    })),
    { id: "p-site", repositoryIdentity: { canonicalKey: "github.com/me/site" }, workspaceRoot: "/work/site" },
    { id: "p-owner", workspaceRoot: "/work/repo" },
  ],
  threads: [
    { id: "a-main", projectId: "p-alpha", ...on("claudeAgent") },
    { id: "a-routine", projectId: "p-alpha", ...on("claudeAgent") },
    { id: "a-helper", projectId: "p-alpha", lineage: { parentThreadId: "a-main" }, ...on("claudeAgent") },
    { id: "a-far", projectId: "p-other", lineage: { parentThreadId: "a-helper" }, ...on("claudeAgent") },
    { id: "a-codex", projectId: "p-alpha", ...on("codex") },
    { id: "b-main", projectId: "p-beta", ...on("claudeAgent") },
    { id: "b-room", projectId: "p-beta", ...on("claudeAgent") },
    { id: "d-main", projectId: "p-delta", ...on("codex") },
    { id: "s-main", projectId: "p-site", ...on("claudeAgent") },
    { id: "owner-chat", projectId: "p-owner", ...on("claudeAgent") },
    { id: TASK, projectId: "p-alpha", ...on("claudeAgent") },
  ],
  archivedThreads: [
    { id: "a-old", projectId: "p-alpha", ...on("claudeAgent") },
    { id: "a-old-helper", projectId: "p-other", lineage: { parentThreadId: "a-old" }, ...on("claudeAgent") },
    { id: "b-old", projectId: "p-beta", ...on("claudeAgent") },
  ],
};
const ownershipOf = (
  shell = async () => SHELL as Awaited<ReturnType<Parameters<typeof createT3Ownership>[0]["shell"]>>,
) =>
  createT3Ownership({
    bots: async () => BOTS,
    shell,
    routines: async () => [
      { id: "r-alpha", projectId: "p-alpha" },
      { id: "r-beta", projectId: "p-beta" },
    ],
    instances: () => ["claudeAgent"],
  });
const contextOf = (slug: string) =>
  ownershipOf().context(
    BOTS.find((bot) => bot.slug === slug)!,
    ({ html, path: file }) =>
      typeof html === "string"
        ? { html }
        : String(file).startsWith("/bots/alpha/")
          ? { path: String(file) }
          : { refused: "only files in your own folder" },
  );
/** `null` when alpha's call runs, else why not. */
const alpha = async (name: string, args: Record<string, unknown> = {}) =>
  checkT3Call(name, args, await contextOf("alpha"));

test("a bot's own threads, helpers and routines work", async () => {
  for (const threadId of [
    "a-main",
    "a-routine",
    "a-helper",
    "a-far",
    "a-old", // Archived
    "a-old-helper",
    TASK,
    "thread:delegated-task:command:mcp:a", // As T3 takes it too
  ])
    for (const name of ["t3_thread_read", "t3_thread_wait", "t3_thread_update", "t3_thread_organize", "t3_thread_send"])
      assert.equal(await alpha(name, { threadId, message: "hi" }), null, `${name} ${threadId}`);
  for (const [name, args] of [
    ["t3_thread_organize", { action: "settle" }], // This thread
    ["t3_thread_update", { action: "rename", title: "x" }],
    ["delegate_task", { task: "look this up" }],
    ["delegate_task", { task: "x", target: { providerInstanceId: "claudeAgent", model: "m" } }],
    ["task_status", { taskId: "t" }],
    ["task_cancel", { taskId: "t" }],
    ["schedule_task", { prompt: "x", projectId: "p-alpha", bindToCurrentThread: true }],
    ["schedule_task", { scheduledTaskId: "r-alpha", enabled: false }],
    ["delete_scheduled_task", { scheduledTaskId: "r-alpha" }],
    ["run_scheduled_task_now", { taskId: "r-alpha" }],
    ["preview_open", { url: "https://example.com" }],
    ["preview_snapshot", { tabId: "tab" }],
    ["request_secret", { label: "A key", reason: "why" }],
    ["t3_project_read", { projectId: "p-alpha" }],
    ["html_render", { path: "/bots/alpha/library/x.html", title: "x", height: 200 }],
    ["html_render", { html: "<p>x</p>", title: "x", height: 200 }],
  ] as const)
    assert.equal(await alpha(name, { ...args }), null, `${name} ${JSON.stringify(args)}`);
});

test("another bot's and the owner's threads, projects and routines are refused", async () => {
  for (const threadId of [
    "b-main",
    "b-room",
    "b-old",
    "owner-chat",
    "s-main",
    "no-such-thread",
    "command:mcp:a",
    7,
    ["b-main"],
    null,
  ])
    for (const name of [
      "t3_thread_read",
      "t3_thread_wait",
      "t3_thread_update",
      "t3_thread_organize",
      "t3_thread_interrupt",
      "t3_workflow_stop",
      "t3_queue",
      "t3_pending_request",
    ])
      assert.match((await alpha(name, { threadId })) ?? "ran", /only yours/, `${name} ${threadId}`);
  for (const [name, args] of [
    ["t3_project_read", { projectId: "p-beta" }],
    ["schedule_task", { prompt: "x", projectId: "p-owner" }],
    ["schedule_task", { scheduledTaskId: "r-beta", enabled: false }],
    ["delete_scheduled_task", { scheduledTaskId: "r-beta" }],
    ["run_scheduled_task_now", { taskId: "r-beta" }],
    ["run_scheduled_task_now", { taskId: { $ne: 1 } }],
    // An argument a newer T3 might add to a tool this list knows.
    ["task_status", { taskId: "t", sourceThreadId: "b-main" }],
    ["task_status", { taskId: "t", filter: { thread_ids: ["a-main", "b-main"] } }],
  ] as const)
    assert.match((await alpha(name, { ...args })) ?? "ran", /only yours/, `${name} ${JSON.stringify(args)}`);
  for (const args of [{ threadId: "a-main", environmentId: "other" }, { target: { environmentId: "other" } }])
    assert.match((await alpha("t3_thread_read", args)) ?? "ran", /Other machines/);
  assert.match((await alpha("html_render", { path: "/bots/beta/library/x.html" })) ?? "ran", /your own folder/);
});

test("the preview browser keeps its default profile, and no tool runs another by name", async () => {
  assert.match((await alpha("preview_open", { url: "https://x.test", profileId: "Personal" })) ?? "ran", /profile/);
  for (const name of ["tool_call", "tool_search"])
    assert.match((await alpha(name, { name: "t3_thread_read", arguments: { threadId: "b-main" } })) ?? "ran", /isn't/);
});

test("links, worktree and group work on the bot's own threads; pull requests and CI on its own repository", async () => {
  const OWN_THREAD = [
    "link_pull_request",
    "link_pull_requests",
    "unlink_pull_request",
    "unlink_pull_requests",
    "list_thread_pull_requests",
    "watch_pull_request",
    "unwatch_pull_request",
    "link_issue",
    "unlink_issue",
    "list_thread_issues",
    "t3_worktree_status",
    "t3_worktree_list",
    "t3_thread_group",
  ];
  for (const name of OWN_THREAD) {
    for (const args of [{}, { threadId: "a-main" }]) assert.equal(await alpha(name, args), null, name);
    for (const threadId of ["b-main", "owner-chat"])
      assert.match((await alpha(name, { threadId })) ?? "ran", /only yours/, name);
    assert.match((await alpha(name, { environmentId: "other" })) ?? "ran", /Other machines/, name);
  }
  assert.match((await alpha("link_issue", { key: "1", projectId: "p-owner" })) ?? "ran", /only yours/);
  const beta = await contextOf("beta");
  for (const name of [
    "pull_request_read",
    "pull_request_list",
    "pull_request_update",
    "pull_request_respond",
    "pull_request_review",
    "ci_logs",
    "ci_rerun",
    "read_pull_request_guide",
  ]) {
    for (const args of [
      { number: 3 },
      { repository: "me/Alpha" },
      { repository: "github.com/me/alpha", host: "github.com" },
      { url: "https://github.com/me/alpha/pull/3" },
    ])
      assert.equal(await alpha(name, args), null, `${name} ${JSON.stringify(args)}`);
    for (const args of [
      { repository: "me/site" },
      { repository: ["me/alpha"] },
      { repository: "" },
      { repository: "me/alpha", host: "example.com" },
      { url: "https://github.com/me/alpha/../site/pull/3" },
      { url: "https://github.com/me/alphabet/pull/3" },
      { url: "https://example.com/me/alpha/pull/3" },
      { url: "me/alpha" },
    ])
      assert.match((await alpha(name, args)) ?? "ran", /own project's repository/, `${name} ${JSON.stringify(args)}`);
    assert.match((await alpha(name, { environmentId: "other" })) ?? "ran", /Other machines/);
    // T3 knows no repository for beta's project.
    assert.equal(await checkT3Call(name, { number: 3 }, beta), null);
    assert.match((await checkT3Call(name, { repository: "me/alpha" }, beta)) ?? "ran", /own project's repository/);
  }
  assert.equal(await alpha("pull_request_respond", { number: 3, reviewThreadId: "PRRT_x", body: "done" }), null);
  // A link or a watch names a pull request the same way, and the several of `link_pull_requests` each.
  for (const name of ["link_pull_request", "unlink_pull_request", "watch_pull_request", "unwatch_pull_request"]) {
    assert.equal(await alpha(name, { url: "https://github.com/me/alpha/pull/3" }), null, name);
    for (const args of [{ url: "https://github.com/me/site/pull/3" }, { repository: "me/site", number: 3 }])
      assert.match((await alpha(name, args)) ?? "ran", /own project's repository/, name);
  }
  assert.equal(await alpha("link_pull_requests", { urls: ["https://github.com/me/alpha/pull/3"] }), null);
  for (const urls of [["https://github.com/me/alpha/pull/3", "https://github.com/me/site/pull/4"], "x", [3]])
    assert.match((await alpha("link_pull_requests", { urls })) ?? "ran", /own project's repository/);
  // The owner decided (2026-12-10) a bot doesn't merge; T3 runs a repository's hooks for the last.
  for (const name of ["pull_request_merge", "pull_request_create"])
    assert.match((await alpha(name)) ?? "ran", /isn't available/, name);
});

test("issues work in the bot's own repository only, and a key becomes its url there", async () => {
  const beta = await contextOf("beta");
  for (const name of ["read_issue", "comment_on_issue", "set_issue_state", "link_issue", "unlink_issue"]) {
    for (const [args, url] of [
      [{ key: "7" }, "https://github.com/me/alpha/issues/7"],
      [{ key: "#7", projectId: "p-alpha" }, "https://github.com/me/alpha/issues/7"],
      [{ url: "https://github.com/Me/alpha/issues/7", key: "OPS-1" }, "https://github.com/Me/alpha/issues/7"],
    ] as const) {
      const sent: Record<string, unknown> = { ...args, body: "b", state: "closed" };
      assert.equal(await alpha(name, sent), null, `${name} ${JSON.stringify(args)}`);
      assert.equal(sent.url, url);
      assert.equal(sent.key, undefined);
    }
    for (const args of [
      { key: "OPS-12" }, // A Jira or Linear tracker of the project's
      { key: 7 },
      { key: "7 or 8" },
      { url: "https://github.com/me/site/issues/7" },
      { url: "https://github.com/me/alpha/../site/issues/7" },
      { url: "https://github.com/me/alphabet/issues/7" },
      { url: "https://example.atlassian.net/browse/OPS-12" },
      { url: "https://github.com@example.com/me/alpha/issues/7" },
      { url: 7 },
    ])
      assert.match((await alpha(name, args)) ?? "ran", /own project's repository/, `${name} ${JSON.stringify(args)}`);
    assert.match((await alpha(name, { key: "7", projectId: "p-owner" })) ?? "ran", /only yours/, name);
    assert.match((await alpha(name, { key: "7", environmentId: "other" })) ?? "ran", /Other machines/, name);
    // T3 knows no repository for beta's project.
    assert.match((await checkT3Call(name, { key: "7" }, beta)) ?? "ran", /own project's repository/, name);
  }
  for (const name of ["link_issue", "unlink_issue"])
    assert.match((await alpha(name, { key: "7", threadId: "b-main" })) ?? "ran", /only yours/, name);

  for (const scope of [undefined, "me/alpha", "Me/Alpha", "github.com/me/alpha"]) {
    const sent: Record<string, unknown> = { title: "t", ...(scope ? { scope } : {}) };
    assert.equal(await alpha("create_issue", sent), null, String(scope));
    assert.equal(sent.scope, "me/alpha");
  }
  for (const args of [
    { title: "t", scope: "OPS" },
    { title: "t", scope: "me/site" },
    { title: "t", projectId: "p-owner" },
  ])
    assert.match((await alpha("create_issue", args)) ?? "ran", /own project's repository|only yours/);
  assert.match((await checkT3Call("create_issue", { title: "t" }, beta)) ?? "ran", /own project's repository/);

  const context = await contextOf("alpha");
  const args: Record<string, unknown> = { projectId: "p-alpha", allProjects: true, query: "repo:me/site" };
  assert.equal(await checkT3Call("list_issues", args, context), null);
  assert.deepEqual(args, { projectId: "p-alpha", query: "repo:me/site" });
  assert.match((await checkT3Call("list_issues", { projectId: "p-owner" }, context)) ?? "ran", /only yours/);
  assert.match((await checkT3Call("list_issues", {}, beta)) ?? "ran", /own project's repository/);
  const answer = {
    issues: [
      {
        projectId: "p-alpha",
        host: "github.com",
        scope: "me/alpha",
        key: "7",
        url: "https://github.com/me/alpha/issues/7",
      },
      {
        projectId: "p-alpha",
        host: "github.com",
        scope: "up/alpha",
        key: "9",
        url: "https://github.com/up/alpha/issues/9",
      },
      {
        projectId: "p-alpha",
        host: "x.atlassian.net",
        scope: "OPS",
        key: "OPS-1",
        url: "https://x.atlassian.net/browse/OPS-1",
      },
      { projectId: "p-alpha", key: "1" },
    ],
    nextCursors: { "github.com me/alpha": "c1", "github.com up/alpha": "UPSTREAM", "x.atlassian.net a/ops": "JIRA" },
    errors: [{ projectId: "p-alpha", message: "JIRA down" }],
  };
  const kept = (await filterT3Result("list_issues", { structuredContent: answer }, context)) as any;
  assert.deepEqual(kept.structuredContent, {
    issues: [answer.issues[0]],
    nextCursors: { "github.com me/alpha": "c1" },
  });
  assert.doesNotMatch(JSON.stringify(kept), /up\/alpha|UPSTREAM|JIRA|OPS/);
});

test("a helper never gets a worktree, which T3 makes outside the sandbox", async () => {
  for (const isolation of ["worktree", "new", "", null, true])
    assert.match((await alpha("delegate_task", { task: "x", isolation })) ?? "ran", /shared/);
  assert.equal(await alpha("delegate_task", { task: "x", isolation: "shared" }), null);
});

test("a helper runs only on the Claude that is in the sandbox", async () => {
  for (const target of [
    { driverKind: "codex" },
    { providerInstanceId: "codex" },
    { providerInstanceId: 1 },
    "codex",
    [],
  ])
    assert.match((await alpha("delegate_task", { task: "x", target })) ?? "ran", /sandbox|object/);
  // A model alone is asked of that Claude, not of whichever provider has one by that name.
  const args: Record<string, any> = { task: "x", target: { model: "m" } };
  assert.equal(await alpha("delegate_task", args), null);
  assert.equal(args.target.providerInstanceId, "claudeAgent");
});

test("a message reaches another bot's main conversation, and nothing but the message", async () => {
  const args: Record<string, unknown> = {
    threadId: "b-main",
    message: "From Alpha: hello",
    mode: "restart",
    freshContext: true,
    outputSchema: {},
  };
  assert.equal(await alpha("t3_thread_send", args), null);
  assert.deepEqual(args, { threadId: "b-main", message: "From Alpha: hello" });
  // To its own, everything stays.
  const own: Record<string, unknown> = { threadId: "a-helper", message: "x", mode: "queue" };
  assert.equal(await alpha("t3_thread_send", own), null);
  assert.equal(own.mode, "queue");
  // Not the bot's other conversations, the owner's (whatever a bot's file says), or one that runs outside the sandbox.
  for (const threadId of ["b-room", "owner-chat", "s-main", "nope"])
    assert.match((await alpha("t3_thread_send", { threadId, message: "x" })) ?? "ran", /only in your own threads/);
  for (const threadId of ["d-main", "a-codex"])
    assert.match((await alpha("t3_thread_send", { threadId, message: "x" })) ?? "ran", /sandbox/);
});

test("a tool that isn't on the list is neither shown nor run", async () => {
  for (const name of ["create_threads", "t3_project_delete", "t3_mcp_server_update", "t3_new_tool", "constructor", ""])
    assert.match((await alpha(name)) ?? "ran", /isn't available/);
  const tools = ["t3_thread_read", "t3_project_delete", "t3_new_tool", "preview_open"].map((name) => ({ name }));
  assert.deepEqual(filterT3Tools({ tools, nextCursor: "n" }), {
    tools: [{ name: "t3_thread_read" }, { name: "preview_open" }],
    nextCursor: "n",
  });
});

test("lists and searches are asked for the bot's project, and come back with only its own", async () => {
  const context = await contextOf("alpha");
  const args: Record<string, unknown> = { allProjects: true, titleContains: "x" };
  assert.equal(await checkT3Call("t3_thread_list", args, context), null);
  assert.deepEqual(args, { titleContains: "x", projectId: "p-alpha" });
  const answer = {
    threads: [
      { threadId: "a-main", projectId: "p-alpha", title: "mine" },
      { threadId: "b-main", projectId: "p-beta", title: "BETA-TITLE" },
    ],
    nextCursor: 2,
    total: 450,
  };
  for (const result of [
    { structuredContent: answer, content: [{ type: "text", text: JSON.stringify(answer) }] },
    { content: [{ type: "text", text: JSON.stringify(answer) }] },
  ]) {
    const kept = (await filterT3Result("t3_thread_list", result, context)) as any;
    assert.deepEqual(kept.structuredContent, { threads: [answer.threads[0]], nextCursor: 2, total: 1 });
    assert.doesNotMatch(JSON.stringify(kept), /BETA|450/);
  }
  const projects = { projects: SHELL.projects, nextCursor: null };
  const own = (await filterT3Result("t3_project_list", { structuredContent: projects }, context)) as any;
  assert.deepEqual(
    own.structuredContent.projects.map((one: { id: string }) => one.id),
    ["p-alpha"],
  );
  // A shape Kinbot doesn't know is not handed over.
  for (const result of [
    { structuredContent: { rows: ["BETA"] } },
    { content: [{ type: "text", text: "BETA" }] },
    "BETA",
  ])
    assert.doesNotMatch(JSON.stringify(await filterT3Result("t3_thread_search", result, context)), /BETA/);
});

test(
  "a bot's session is known by its folder, and a worktree's by its thread's project; a project's own stay the owner's",
  needsSandboxHost,
  async () => {
    const ownership = ownershipOf();
    assert.equal((await ownership.botOf("/bots/alpha/sub", ""))?.slug, "alpha");
    assert.equal((await ownership.botOf("/trees/x", "b-room"))?.slug, "beta");
    assert.equal(await ownership.botOf("/bots/alphabet", ""), null);
    assert.equal(await ownership.botOf("/work/site", "s-main"), null);
    assert.equal(await ownership.botOf("/trees/x", "owner-chat"), null);
  },
);

test("a thread made after T3 was last read is found, without a read for every question", async () => {
  let reads = 0;
  let now = 0;
  const threads = [...SHELL.threads];
  const ownership = createT3Ownership({
    bots: async () => BOTS,
    shell: async () => (reads++, { ...SHELL, threads }),
    routines: async () => [],
    instances: () => ["claudeAgent"],
    now: () => now,
  });
  const context = await ownership.context(BOTS[0]!, () => ({ refused: "no" }));
  for (let i = 0; i < 20; i++) assert.equal(await context.ownsThread("a-main"), true);
  assert.equal(reads, 1);
  now = 1_500;
  threads.push({ id: "a-new", projectId: "p-alpha", ...on("claudeAgent") });
  assert.equal(await context.ownsThread("a-new"), true);
  assert.equal(reads, 2);
});

const SERVERS = {
  "t3-code": {
    type: "http",
    url: "http://127.0.0.1:1/mcp",
    headers: { Authorization: "Bearer T3-SECRET" },
    timeout: 9,
  },
  bot: { type: "http", url: "http://127.0.0.1:2/mcp/bot", headers: { Authorization: "Bearer bot" } },
  notes: { type: "http", url: "http://127.0.0.1:1/mcp/up/notes", headers: { authorization: "Bearer T3-SECRET" } },
  odd: { type: "stdio", command: "x", env: { KEY: "T3-SECRET" } },
};
const setServers = (servers: unknown) =>
  JSON.stringify({ request_id: "1", type: "control_request", request: { subtype: "mcp_set_servers", servers } });

test("the relay gives the session Kinbot's address, and T3's bearer stays out of it", () => {
  const out = rewriteLine(setServers(SERVERS), "http://127.0.0.1:2/mcp/t3", "tok")!;
  assert.doesNotMatch(out.line, /T3-SECRET/);
  const { servers } = JSON.parse(out.line).request;
  const headers = { Authorization: "Bearer tok" };
  assert.deepEqual(servers, {
    "t3-code": { type: "http", url: "http://127.0.0.1:2/mcp/t3", headers, timeout: 9 },
    bot: SERVERS.bot,
    notes: { type: "http", url: "http://127.0.0.1:2/mcp/t3/up/notes", headers },
  });
  assert.deepEqual(out.t3, { endpoint: "http://127.0.0.1:1/mcp", authorization: "Bearer T3-SECRET", up: ["notes"] });
  // No gateway to point at: the tools are left out and the session goes on.
  const without = rewriteLine(setServers(SERVERS), null, "tok")!;
  assert.deepEqual(Object.keys(JSON.parse(without.line).request.servers), ["bot"]);
  // Anything else isn't touched.
  for (const line of [
    "not json",
    JSON.stringify({ type: "user", message: { content: "mcp_set_servers control_request t3-code" } }),
    JSON.stringify({ type: "control_request", request: { subtype: "other", servers: { bot: SERVERS.bot } } }),
  ])
    assert.equal(rewriteLine(line, "http://x", "tok"), null);
  // One that sets servers without T3's: nothing says which of them has T3's bearer.
  for (const set of [{ notes: SERVERS.notes }, { "t3-code": "?", notes: SERVERS.notes }])
    assert.deepEqual(JSON.parse(rewriteLine(setServers(set), "http://x", "tok")!.line).request.servers, {});
  // Another door of T3's.
  const other = { "t3-code": SERVERS["t3-code"], odd: { type: "http", url: "http://127.0.0.1:1/other" } };
  assert.deepEqual(Object.keys(JSON.parse(rewriteLine(setServers(other), "http://x", "tok")!.line).request.servers), [
    "t3-code",
  ]);
});

const SECRET = "relay-key";
const TOKEN = "a".repeat(64);

const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
const post = (url: string, bearer: string, body: unknown, headers = {}) =>
  fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

/** A T3 that says what reached it, the proxy in front of it, and how to ask the proxy. */
type ProxyOptions = Parameters<typeof createT3ToolsProxy>[0];
async function serve(t: TestContext, guard?: ProxyOptions["guard"], more: Partial<ProxyOptions> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "t3-tools-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "alpha");
  mkdirSync(folder);
  const seen: { url: string; auth?: string; again?: unknown; message: any }[] = [];
  const t3 = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const message = text ? JSON.parse(text) : null;
    seen.push({ url: req.url!, auth: req.headers.authorization, again: req.headers["last-event-id"], message });
    const result = (value: unknown) => ({ jsonrpc: "2.0", id: message?.id, result: value });
    if (req.headers.authorization !== "Bearer T3-SECRET") return void res.writeHead(401).end();
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: one\n\n");
      return void setTimeout(() => res.end("data: two\n\n"), 200);
    }
    const threads = [
      { threadId: "a-main", projectId: "p-alpha" },
      { threadId: "b-main", projectId: "p-beta", title: "BETA" },
    ];
    if (message?.params?.name === "request_secret") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": wait\n\n");
      const [a, b] = [path.join(root, "secrets", "ab"), "cd".repeat(15)];
      // Cut in the middle of the name.
      return void setTimeout(() => {
        res.write(`data: ${JSON.stringify(result({ file: a })).slice(0, -3)}`);
        setTimeout(() => res.end(`${b}"}}\n\n`), 50);
      }, 50);
    }
    if (message?.params?.name === "t3_thread_list") {
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s1" });
      return void res.end(`event: message\ndata: ${JSON.stringify(result({ structuredContent: { threads } }))}\n\n`);
    }
    res.writeHead(200, { "content-type": "application/json", "www-authenticate": "no" });
    if (req.url!.endsWith("/up/paged") && message?.method === "tools/list")
      return void res.end(
        JSON.stringify(
          result(
            message.params?.cursor ? { tools: [{ name: "two" }] } : { tools: [{ name: "one" }], nextCursor: "p2" },
          ),
        ),
      );
    const tools = [{ name: "t3_thread_read" }, { name: "t3_new_tool" }];
    res.end(JSON.stringify(result(message?.method === "tools/list" ? { tools } : { ok: true })));
  });
  const logged: string[] = [];
  let now = 0;
  const bots = BOTS.map((bot) => (bot.slug === "alpha" ? { ...bot, workspaceRoot: folder } : bot));
  const shell = { ...SHELL, projects: [...SHELL.projects, { id: "p-alpha", workspaceRoot: folder }] };
  const ownership = createT3Ownership({
    bots: async () => bots,
    shell: async () => shell,
    routines: async () => [],
    instances: () => ["claudeAgent"],
  });
  const proxy = createT3ToolsProxy({
    secret: SECRET,
    ownership,
    files: {
      botSessions: path.join(root, "bot-sessions"),
      secrets: path.join(root, "secrets"),
      attachments: path.join(root, "attachments"),
    },
    log: (line) => logged.push(line),
    now: () => now,
    ...(guard ? { guard } : {}),
    ...more,
  });
  const gateway = http.createServer((req, res) => void proxy.handle(req, res, new URL(req.url!, "http://x").pathname));
  const t3Port = await listen(t3);
  const base = `http://127.0.0.1:${await listen(gateway)}/mcp/t3`;
  t.after(() => {
    for (const server of [t3, gateway]) {
      server.closeAllConnections();
      server.close();
    }
  });
  const open = (change: Record<string, unknown> = {}, key = SECRET) =>
    post(`${base}/session`, key, {
      token: TOKEN,
      cwd: folder,
      threadId: "a-main",
      endpoint: `http://127.0.0.1:${t3Port}/mcp`,
      authorization: "Bearer T3-SECRET",
      up: ["notes"],
      ...change,
    });
  const call = async (name: string, args: unknown = {}) =>
    (
      await post(base, TOKEN, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } })
    ).json();
  return { base, post, open, call, seen, logged, folder, serves: proxy.serves, later: (ms: number) => (now += ms) };
}

test("a session's calls go to T3 with T3's bearer; a refused one never does, and is logged without what it asked", async (t) => {
  const s = await serve(t);
  assert.equal((await s.post(s.base, TOKEN, {})).status, 503, "no session yet: not now, rather than sign in");
  assert.equal((await s.open({}, "wrong")).status, 401);
  assert.equal((await s.open({ cwd: "/home/owner/repo", threadId: "owner-chat" })).status, 403, "the owner's session");
  for (const endpoint of ["http://example.com/mcp", "https://127.0.0.1/mcp", "nonsense"])
    assert.equal((await s.open({ endpoint })).status, 400);
  assert.equal((await s.open()).status, 200);

  assert.deepEqual((await s.call("t3_thread_read", { threadId: "a-main" })).result, { ok: true });
  assert.equal(s.seen.at(-1)!.auth, "Bearer T3-SECRET");
  const reached = s.seen.length;
  const refused = await s.call("t3_thread_read", { threadId: "b-main", query: "PRIVATE" });
  assert.equal(refused.id, 7);
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /only yours/);
  assert.equal((await s.call("t3_new_tool")).result.isError, true);
  assert.equal((await s.call("html_render", { path: "/etc/hostname" })).result.isError, true);
  assert.equal(s.seen.length, reached);
  assert.deepEqual(s.logged, [
    "[t3-tools] alpha: t3_thread_read refused",
    "[t3-tools] alpha: t3_new_tool refused",
    "[t3-tools] alpha: html_render refused",
  ]);
  writeFileSync(path.join(s.folder, "page.html"), "<p>x</p>");
  assert.equal((await s.call("html_render", { path: path.join(s.folder, "page.html") })).result.ok, true);

  // Lists, as JSON and as a stream.
  const list = await s.post(s.base, TOKEN, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.deepEqual((await list.json()).result.tools, [{ name: "t3_thread_read" }]);
  const threads = await s.post(s.base, TOKEN, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "t3_thread_list", arguments: { allProjects: true } },
  });
  assert.equal(threads.headers.get("mcp-session-id"), "s1");
  const text = await threads.text();
  assert.match(text, /^event: message\ndata: /);
  assert.match(text, /a-main/);
  assert.doesNotMatch(text, /BETA/);
  assert.equal(s.seen.at(-1)!.message.params.arguments.allProjects, undefined);
});

test("(stage 2.11) in a person's turn a tool their role doesn't allow is refused before T3 sees it", async (t) => {
  const asked: string[] = [];
  const s = await serve(t, async (slug, name) => {
    asked.push(`${slug}:${name}`);
    return name === "t3_thread_read" ? "only an admin of the organization may have you do this" : null;
  });
  assert.equal((await s.open()).status, 200);
  const reached = s.seen.length;
  const refused = await s.call("t3_thread_read", { threadId: "a-main" });
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /only an admin/);
  assert.equal(s.seen.length, reached, "T3 never got the call");
  assert.deepEqual(asked, ["alpha:t3_thread_read"]);
});

const turn = (personId: string): GuestTurn => ({
  author: { personId, name: personId, serverOwner: false, role: "admin" },
  roomId: null,
  privateChat: false,
  orgId: "org",
  threadId: "a-main",
});
test("(custom roles) whom a call is for is asked once, by its conversation: what it may do, reads and makes go by one answer", async (t) => {
  const asked: unknown[] = [];
  const given: string[][] = [];
  const saw = (turns: readonly GuestTurn[]) => void given.push(turns.map(({ author }) => author.personId));
  let answers: GuestTurn[][] | null = [[turn("rita")], []]; // Her turn ends right after the first question
  const { open, call } = await serve(t, async (_slug, _name, turns) => (saw(turns), null), {
    working: async (slug, threadId) => {
      asked.push([slug, threadId]);
      if (!answers) throw new Error("T3 is away");
      return answers.shift()!;
    },
    reader: async (_slug, _threadId, turns) => (saw(turns), null),
    routineCall: async (_slug, _name, _args, turns) => (saw(turns), null),
  });
  assert.equal((await open()).status, 200);
  await call("schedule_task", { prompt: "x", schedule: { type: "interval", everyMs: 3_600_000 } });
  assert.deepEqual(asked, [["alpha", "a-main"]]);
  assert.deepEqual(given, [["rita"], ["rita"], ["rita"]]);
  answers = null;
  given.length = 0;
  assert.match(JSON.stringify(await call("t3_thread_list", {})), /couldn't check/);
  assert.deepEqual(given, []);
});

test("a secret the person typed is put where the session that asked reads it; a page reaches T3 with no file named (#178)", async (t) => {
  const s = await serve(t);
  const root = path.dirname(s.folder);
  const name = "ab" + "cd".repeat(15);
  const view = path.join(root, "bot-sessions", "threads", "a-main");
  mkdirSync(path.join(view, "secrets"), { recursive: true });
  mkdirSync(path.join(root, "secrets"));
  writeFileSync(path.join(root, "secrets", name), "TYPED");
  writeFileSync(path.join(root, "secrets", "f".repeat(32)), "OTHER");
  await s.open({ view });
  const ask = (tool: string, args: unknown) =>
    s.post(s.base, TOKEN, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } });
  assert.match(await (await ask("request_secret", { label: "x", reason: "y" })).text(), new RegExp(name));
  assert.equal(readFileSync(path.join(view, "secrets", name), "utf8"), "TYPED");
  assert.ok(!existsSync(path.join(view, "secrets", "f".repeat(32))));

  const shown = () => s.seen.at(-1)!.message.params.arguments;
  const page = path.join(s.folder, "page.html");
  writeFileSync(page, "<p>x</p>");
  await ask("html_render", { path: page });
  assert.deepEqual(shown(), { html: "<p>x</p>" });
  // Too big to go in the call: a file no bot reads.
  writeFileSync(page, "x".repeat(600_000));
  await ask("html_render", { path: page });
  assert.equal(path.dirname(shown().path), path.join(root, "bot-sessions", "pages"));
  assert.equal(readFileSync(shown().path, "utf8").length, 600_000);
  const reached = s.seen.length;
  await ask("html_render", { html: `<img src="${root}/secrets/x.png">` });
  assert.equal(s.seen.length, reached);

  // An image attached to this thread is one the bot reads; another thread's isn't. Everything here is in the temporary folder, which any session may read.
  // os.tmpdir() reads TMPDIR, and TEMP on Windows.
  for (const key of ["TMPDIR", "TEMP"]) {
    const was = process.env[key];
    process.env[key] = path.join(root, "none");
    t.after(() => void (was === undefined ? delete process.env[key] : (process.env[key] = was)));
  }
  mkdirSync(path.join(root, "none"));
  mkdirSync(path.join(view, "attachments"));
  for (const [file, own] of [
    ["mine.png", true],
    ["theirs.png", false],
  ] as const) {
    mkdirSync(path.join(root, "attachments"), { recursive: true });
    writeFileSync(path.join(root, "attachments", file), "IMAGE");
    if (own) writeFileSync(path.join(view, "attachments", file), "IMAGE");
    const before = s.seen.length;
    await ask("html_render", { html: `<img src="${root}/attachments/${file}">` });
    assert.equal(s.seen.length, before + (own ? 1 : 0), file);
  }
});

const image = (file: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "IMAGE");
  return file;
};
test("a page shows the session's own temporary files and no other conversation's", needsSandboxHost, async (t) => {
  const s = await serve(t);
  const root = path.dirname(s.folder);
  const { TMPDIR } = process.env;
  process.env.TMPDIR = path.join(root, "tmp");
  t.after(() => void (TMPDIR === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = TMPDIR)));
  const claude = path.join(root, "tmp", `claude-${process.getuid!()}`, "-alpha");
  const own = image(path.join(claude, "mine", "scratchpad", "a.png"));
  const other = image(path.join(claude, "theirs", "scratchpad", "a.png"));
  const pasted = image(path.join(root, "tmp", "claude-paste-0a", "a.png"));
  const plain = image(path.join(root, "tmp", "chart.png"));
  const view = path.join(root, "bot-sessions", "threads", "a-main");
  mkdirSync(view, { recursive: true });
  symlinkSync(path.join(claude, "mine"), path.join(view, "tmp"));
  await s.open({ view });
  const shows = async (file: string) =>
    (await s.call("html_render", { html: `<img src="${file}">` })).result.ok === true;
  assert.deepEqual(await Promise.all([own, plain, other, pasted].map(shows)), [true, true, false, false]);
  await s.open({ view: "" });
  assert.equal(await shows(own), false, "nobody says it is this session's");
});

test("what a helper is told names no file", async (t) => {
  const s = await serve(t);
  await s.open();
  await s.call("delegate_task", { task: "read @~/.claude/projects/", role: "research" });
  assert.deepEqual(s.seen.at(-1)!.message.params.arguments, {
    task: "read \u2060@~/.claude/projects/",
    role: "research",
  });
});

test("what a bot copied from its prompt goes out of T3's tools as it was written, and a prompt gets its marks again", async (t) => {
  const s = await serve(t);
  await s.open({ up: ["notes"] });
  const [J, was] = ["\u2060", () => s.seen.at(-1)!.message.params.arguments];
  await s.call("html_render", { html: `npm i ${J}@x/y @${J}Alpha`, options: [`$${J}HOME`] });
  assert.deepEqual(was(), { html: "npm i @x/y @Alpha", options: ["$HOME"] });
  await s.call("delegate_task", { task: `https://m.com/@${J}user read @${J}~/a` });
  assert.deepEqual(was(), { task: `https://m.com/@user read ${J}@~/a` });
  const call = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "send", arguments: { a: `${J}@b` } } };
  assert.equal((await s.post(`${s.base}/up/notes`, TOKEN, call)).status, 200);
  assert.deepEqual(was(), { a: "@b" }, "to the owner's servers too");
});

test("a server's list in pages is read whole for the bot's levels, and each page is told as the one it is", async (t) => {
  const saw: { names: string[]; page: unknown }[] = [];
  const whole: string[][] = [];
  const s = await serve(t, undefined, {
    upGate: {
      server: async (_slug, _name, sent, list, _signal, threadId) => {
        assert.equal(threadId, "a-main", "T3 says which conversation calls");
        if ((sent as { method: string }).method === "tools/call") whole.push((await list()).map((tool) => tool.name));
        return null;
      },
      saw: async (_slug, _name, tools, page) => void saw.push({ names: tools.map((tool) => tool.name), page }),
    },
  });
  await s.open({ up: ["paged"] });
  const send = (body: object) => s.post(`${s.base}/up/paged`, TOKEN, { jsonrpc: "2.0", id: 1, ...body });
  await (await send({ method: "tools/list" })).text();
  await (await send({ method: "tools/list", params: { cursor: "p2" } })).text();
  assert.deepEqual(saw, [
    { names: ["one"], page: { next: "p2" } },
    { names: ["two"], page: { cursor: "p2" } },
  ]);
  await (await send({ method: "tools/call", params: { name: "two" } })).text();
  assert.deepEqual(whole, [["one", "two"]]);
});

test("what a bot does in one of the owner's servers is taken down, from the conversation T3 says, and what a person approved isn't", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "kinbot-up-receipt-"));
  // A line may still be on its way to the disk.
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const store = createReceiptStore({ dir });
  const asked: unknown[] = [];
  let yes = new Set<string>();
  const s = await serve(t, undefined, {
    upGate: { server: async () => (yes.size ? { yes } : null), saw: async () => {} },
    receipts: createReceipts({
      store,
      facts: async () => ({ appName: "notes", tool: null }),
      origin: async (_slug, threadId) => (
        asked.push(threadId),
        [{ threadId: threadId!, rooms: [], privateChat: false }]
      ),
    }),
  });
  await s.open({ up: ["notes"] });
  const send = async (name: string) =>
    (
      await s.post(`${s.base}/up/notes`, TOKEN, {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name, arguments: { a: 1 } },
      })
    ).text();
  await send("create_note");
  await send("get_note");
  yes = new Set([callKey({ app: "mcp:notes", tool: "delete_note", input: { a: 1 } })]);
  await send("delete_note");
  for (let tries = 0; (await store.read("alpha")).lines[0]?.outcome !== "done"; tries++) {
    assert.ok(tries < 500, "its answer was never seen");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const { lines } = await store.read("alpha");
  assert.deepEqual(
    lines.map((line) => [line.app.id, line.tool, line.from?.[0]?.threadId]),
    [["mcp:notes", "create_note", "a-main"]],
  );
  assert.deepEqual([...new Set(asked)], ["a-main"]);
});

test("only MCP's own messages pass, one a request, and the stream stays open", async (t) => {
  const s = await serve(t);
  await s.open();
  const ask = async (body: unknown) => (await s.post(s.base, TOKEN, body)).json();
  assert.equal((await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).result.ok, true);
  for (const method of ["resources/read", "server/discover"])
    assert.equal((await ask({ jsonrpc: "2.0", id: 1, method, params: {} })).error.code, -32601);
  for (const body of ["[]", "nope", JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }])])
    assert.equal((await s.post(s.base, TOKEN, body)).status, 400);
  // A key written twice is one thing: what was checked is what T3 gets.
  const twice = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"t3_thread_read","arguments":{"threadId":"b-main","threadId":"a-main"}}}`;
  await s.post(s.base, TOKEN, twice);
  assert.deepEqual(s.seen.at(-1)!.message.params.arguments, { threadId: "a-main" });
  const stream = await fetch(s.base, { headers: { authorization: `Bearer ${TOKEN}`, "last-event-id": "4" } });
  const first = await stream.body!.getReader().read();
  assert.equal(new TextDecoder().decode(first.value), "data: one\n\n", "what T3 sends comes as it is sent");
  assert.equal(s.seen.at(-1)!.again, undefined, "an answer sent again would pass unfiltered");
  // The person's server T3 serves this session, and no other.
  assert.equal((await s.post(`${s.base}/up/notes`, TOKEN, { method: "tools/list" })).status, 200);
  assert.equal(s.seen.at(-1)!.url, "/mcp/up/notes");
  assert.equal((await s.post(`${s.base}/up/other`, TOKEN, {})).status, 404);
  assert.equal((await s.post(s.base, TOKEN, {}, { "x-forwarded-for": "1.2.3.4" })).status, 403);
});

test("one of the owner's servers behind T3 needs in a person's turn what Executor does; Kinbot's own check themselves", async (t) => {
  let refusal: string | null = "only an admin of the organization may have you do this";
  const s = await serve(t, undefined, { upGuard: async (slug) => (assert.equal(slug, "alpha"), refusal) });
  await s.open({ up: ["notes", "bot"] });
  const ask = (name: string, body: unknown) => s.post(`${s.base}/up/${name}`, TOKEN, body);
  const read = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get", arguments: {} } };
  const reached = s.seen.length;
  for (const method of ["tools/call", "resources/read", "prompts/get", "something/new"]) {
    const { id, result } = await (await ask("notes", { ...read, method })).json();
    assert.deepEqual([id, result.isError], [3, true], method);
    assert.match(result.content[0].text, /only an admin/);
  }
  assert.equal(
    (await ask("notes", [{ jsonrpc: "2.0", id: 1, method: "ping" }, read])).status,
    403,
    "nor hidden in a batch",
  );
  assert.equal((await ask("notes", "{nope")).status, 400);
  assert.equal(s.seen.length, reached, "T3 never got one");
  assert.deepEqual([...new Set(s.logged)], ["[t3-tools] alpha: notes refused"]);
  for (const method of ["initialize", "notifications/initialized", "tools/list"])
    assert.equal((await ask("notes", { jsonrpc: "2.0", id: 1, method })).status, 200, method);
  assert.deepEqual(
    (await (await ask("bot", read)).json()).result,
    { ok: true },
    "the gateway checks it where it lands",
  );
  refusal = null;
  assert.deepEqual((await (await ask("notes", read)).json()).result, { ok: true });

  assert.equal(s.serves("alpha", "a-main", "notes"), true);
  for (const [slug, threadId, name] of [
    ["beta", "a-main", "notes"],
    ["alpha", "a-other", "notes"],
    ["alpha", "a-main", "other"],
  ])
    assert.equal(s.serves(slug!, threadId!, name!), false);
});

test("a session whose relay went quiet is forgotten, and one that speaks again is back", async (t) => {
  const s = await serve(t);
  await s.open();
  s.later(120_000);
  await s.open({ token: "b".repeat(64) });
  assert.equal((await s.post(s.base, TOKEN, {})).status, 503);
  await s.open();
  assert.equal((await s.call("t3_thread_read", { threadId: "a-main" })).result.ok, true);
});

test(
  "only the wrapper, with the relay's key, learns whose a conversation is; what can't be told is no answer",
  needsSandboxHost,
  async (t) => {
    const asked: string[] = [];
    const { base, folder } = await serve(t, undefined, {
      ownersAlone: async (slug, threadId) => {
        asked.push(`${slug} ${threadId}`);
        if (threadId === "broken") throw new Error("T3 is away");
        return threadId === "a-main";
      },
    });
    const ask = async (threadId: string, bearer = SECRET, cwd = folder) => {
      const answer = await fetch(`${base}/whose`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ cwd, threadId }),
      });
      return [answer.status, ((await answer.json()) as { owner?: boolean }).owner];
    };
    assert.deepEqual(await ask("a-main"), [200, true]);
    assert.deepEqual(await ask("a-routine"), [200, false]);
    assert.deepEqual(await ask("broken"), [503, undefined]);
    assert.deepEqual(await ask("nothing", SECRET, "/work/repo"), [200, false], "no bot's folder");
    asked.length = 0;
    assert.deepEqual(await ask("a-main", "guess"), [401, undefined]);
    assert.deepEqual(asked, []);
  },
);

test("a conversation isn't missing because Kinbot's engine didn't answer: it is asked again at once", async () => {
  let up = false;
  const ownership = createT3Ownership({
    bots: async () => [],
    shell: async () => {
      if (!up) throw new Error("T3 is starting");
      return { threads: [{ id: "a-room" }] } as never;
    },
    routines: async () => [],
    instances: () => [],
  });
  await assert.rejects(ownership.chain("a-room"));
  await assert.rejects(ownership.chain("a-room"), "still not an answer");
  up = true;
  assert.deepEqual(
    (await ownership.chain("a-room")).map(({ id }) => id),
    ["a-room"],
  );
});
