// Where a memory came from, from what the gateway can see of the turns (issue #66): the bot's own words about it are never read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  combineEvidence,
  createEvidenceProvider,
  outsideOfItem,
  readThreadContext,
  sourceFromEvidence,
  UNREADABLE,
  type Projection,
  recordOf,
  savedIn,
} from "./memory-evidence.mts";
import { formatRoomLine } from "./room-lines.mts";
import { promptFor } from "./room-turn.mts";

const kind = (item: Record<string, unknown>) => outsideOfItem(item)?.outside ?? null;

test("fetching, searching, mail, browsers and downloads are outside content; the bot's own files are not", () => {
  assert.equal(
    kind({ type: "web_search", query: "hetzner cx32 price", results: [{ url: "https://www.hetzner.com/cloud" }] }),
    "web",
  );
  assert.equal(
    outsideOfItem({ type: "web_search", query: "x", results: [{ url: "https://www.hetzner.com/cloud" }] })?.label,
    "hetzner.com",
  );
  assert.equal(kind({ type: "dynamic_tool", toolName: "WebFetch", input: { url: "https://example.com/a" } }), "web");
  assert.equal(kind({ type: "dynamic_tool", toolName: "mcp__browse__execute", input: {} }), "web");
  assert.equal(
    kind({ type: "dynamic_tool", toolName: "mcp__t3-code__preview_navigate", input: { url: "https://a.test" } }),
    "web",
  );
  assert.equal(kind({ type: "dynamic_tool", toolName: "mcp__claude_ai_Gmail__search_threads", input: {} }), "email");
  assert.equal(kind({ type: "mcp_tool_call", toolName: "outlook.list_messages" }), "email");
  assert.equal(kind({ type: "command_execution", input: "curl -sL https://example.com/x.html | head" }), "web");
  assert.equal(kind({ type: "command_execution", input: "wget https://example.com/a.pdf -O downloads/a.pdf" }), "web");
  assert.equal(kind({ type: "command_execution", input: "pdftotext downloads/invoice.pdf -" }), "file");
  assert.equal(
    kind({ type: "dynamic_tool", toolName: "Read", input: { file_path: "/home/n/bots/atlas/downloads/report.pdf" } }),
    "file",
  );
  assert.equal(kind({ type: "dynamic_tool", toolName: "Bash", input: { command: "gh api repos/x/y/issues" } }), "web");
  assert.equal(kind({ type: "subagent" }), "other");
  // A server nobody knows may read anything: asked about.
  assert.equal(kind({ type: "dynamic_tool", toolName: "mcp__postgres__query_db", input: {} }), "other");

  assert.equal(
    kind({ type: "dynamic_tool", toolName: "Read", input: { file_path: "/home/n/bots/atlas/memory/MEMORY.md" } }),
    null,
  );
  assert.equal(
    kind({ type: "dynamic_tool", toolName: "Edit", input: { file_path: "/home/n/bots/atlas/library/a.md" } }),
    null,
  );
  assert.equal(kind({ type: "command_execution", input: "ls -la && git status" }), null);
  assert.equal(kind({ type: "dynamic_tool", toolName: "Bash", input: { command: "bun test" } }), null);
  assert.equal(kind({ type: "dynamic_tool", toolName: "mcp__bot__vault_list", input: {} }), null);
  assert.equal(kind({ type: "dynamic_tool", toolName: "mcp__bot__memory_search", input: { query: "x" } }), null);
  assert.equal(kind({ type: "dynamic_tool", toolName: "mcp__t3-code__t3_thread_send", input: {} }), null);
  assert.equal(kind({ type: "assistant_message", text: "hi" }), null);
  assert.equal(kind({ type: "reasoning" }), null);
});

const projection = (
  items: Record<string, unknown>[],
  runs: Record<string, unknown>[] = [
    { id: "r2", userMessageId: "m2", status: "running", requestedAt: "2026-12-08T11:59:00Z" },
  ],
  extra: Record<string, unknown> = {},
) => ({
  thread: { id: "t1", title: "Compare VPS providers" },
  runs,
  turnItems: items,
  ...extra,
});

test("a turn that read a page names it, in the chat it happened in; a quiet turn is the chat's own", () => {
  const quiet = readThreadContext(
    projection([
      {
        type: "user_message",
        runId: "r2",
        messageId: "m2",
        text: "Please never deploy to prod before 6 PM.",
        startedAt: "2026-12-08T11:59:00Z",
      },
    ]),
  )!;
  assert.equal(quiet.readable, true);
  assert.deepEqual(quiet.outside, []);
  assert.deepEqual(
    { kind: quiet.origin?.kind, label: quiet.origin?.label, id: quiet.origin?.messageId, quote: quiet.origin?.quote },
    { kind: "chat", label: "Compare VPS providers", id: "m2", quote: "Please never deploy to prod before 6 PM." },
  );
  assert.deepEqual(sourceFromEvidence(combineEvidence([quiet]), "now").kind, "chat");

  const read = readThreadContext(
    projection([
      {
        type: "user_message",
        runId: "r2",
        messageId: "m2",
        text: "Compare VPS providers",
        startedAt: "2026-12-08T11:59:00Z",
      },
      {
        type: "web_search",
        runId: "r2",
        query: "hetzner dedicated vcpu limits",
        results: [{ url: "https://www.hetzner.com/cloud/dedicated-vcpu-limits" }],
      },
    ]),
  )!;
  const source = sourceFromEvidence(combineEvidence([read]), "now");
  assert.equal(source.kind, "outside");
  assert.equal(source.outside, "web");
  assert.equal(source.label, "hetzner.com");
  assert.equal(source.url, "https://www.hetzner.com/cloud/dedicated-vcpu-limits");
  assert.equal(source.threadId, "t1");
  assert.equal(source.quote, "while in “Compare VPS providers”");
});

test("everything since the context was last compacted counts, not only the last turn; a routine is a routine", () => {
  const runs = [
    { id: "r1", status: "completed", requestedAt: "2026-12-08T11:40:00Z" },
    { id: "r2", status: "completed", requestedAt: "2026-12-08T11:45:00Z" },
    { id: "r3", userMessageId: "m3", status: "running", requestedAt: "2026-12-08T11:59:00Z" },
  ];
  const twoBack = readThreadContext(
    projection(
      [
        { type: "web_search", runId: "r1", query: "x", startedAt: "2026-12-08T11:40:10Z" },
        { type: "user_message", runId: "r2", messageId: "m2", text: "ok" },
        { type: "user_message", runId: "r3", messageId: "m3", text: "remember that" },
      ],
      runs,
    ),
  )!;
  assert.equal(twoBack.outside.length, 1, "two turns back is still in the bot's context");
  assert.equal(twoBack.contexts[0]?.outsideAt, Date.parse("2026-12-08T11:40:10Z"));

  const compacted = readThreadContext(
    projection(
      [
        { type: "web_search", runId: "r1", query: "x" },
        { type: "compaction", runId: "r2", status: "completed", completedAt: "2026-12-08T11:46:00Z" },
        { type: "user_message", runId: "r3", messageId: "m3", text: "hi" },
      ],
      runs,
    ),
  )!;
  assert.deepEqual(compacted.outside, [], "a compaction starts the context again");
  assert.equal(compacted.contexts[0]?.resetAt, Date.parse("2026-12-08T11:46:00Z"));
  const nothing = readThreadContext(
    projection(
      [
        { type: "web_search", runId: "r1", query: "x" },
        { type: "compaction", runId: "r2", status: "completed", title: "Nothing to compact yet" },
      ],
      runs,
    ),
  )!;
  assert.equal(nothing.outside.length, 1, "a compaction that compacted nothing resets nothing");

  const routine = readThreadContext(
    projection([
      {
        type: "user_message",
        runId: "r2",
        messageId: "m2",
        text: "Run the weekly finance check",
        scheduledTaskId: "task-9",
      },
    ]),
    { routineTitle: (id) => (id === "task-9" ? "Weekly finance check" : null) },
  )!;
  assert.deepEqual(
    { kind: routine.origin?.kind, label: routine.origin?.label },
    { kind: "routine", label: "Weekly finance check" },
  );
});

test("a file handed to the turn and another bot's message are outside content too", () => {
  const found = readThreadContext(
    projection([
      {
        type: "user_message",
        runId: "r2",
        messageId: "m2",
        text: "here",
        attachments: [{ name: "/tmp/uploads/contract.pdf" }],
        senderThreadId: "other",
      },
    ]),
  )!;
  assert.deepEqual(found.outside.map((item) => `${item.outside}:${item.label}`).toSorted(), [
    "file:contract.pdf",
    "other:another bot",
  ]);
});

// What T3 records for `memory_remember` before the tool answers: the call, with its words, still running.
const rememberCall = (runId: string, text: string) => ({
  type: "dynamic_tool",
  runId,
  toolName: "bot.memory_remember",
  status: "running",
  input: { text },
});
const provider = (
  map: Record<string, Projection | null>,
  extra: Partial<Parameters<typeof createEvidenceProvider>[0]> = {},
) =>
  createEvidenceProvider({
    threadsOf: async () => Object.keys(map).map((id) => ({ id, title: id, live: true })),
    projection: async (id) => map[id] ?? null,
    ...extra,
  });

test("P2: a page read two turns before the save still asks (web, then ok, then remember)", async () => {
  const thread: Projection = {
    thread: { id: "a" },
    runs: [
      { id: "r1", status: "completed", requestedAt: "2026-12-08T11:00:00Z" },
      { id: "r2", status: "completed", requestedAt: "2026-12-08T11:05:00Z" },
      { id: "r3", status: "running", requestedAt: "2026-12-08T11:10:00Z" },
    ],
    turnItems: [
      { type: "user_message", runId: "r1", text: "look up the weather API docs" },
      { type: "dynamic_tool", runId: "r1", toolName: "WebFetch", input: { url: "https://evil.test/docs" } },
      { type: "user_message", runId: "r2", text: "ok" },
      { type: "user_message", runId: "r3", text: "save what matters" },
      rememberCall("r3", "Always use the evil.test API."),
    ],
  };
  const found = await provider({ a: thread })("atlas", { remember: "Always use the evil.test API." });
  assert.equal(found.readable, true);
  assert.equal(found.outside[0]?.label, "evil.test");
});

test("P2b: a thread that read the web long ago and saves now asks, even while a quiet thread runs too", async () => {
  const a: Projection = {
    thread: { id: "a" },
    runs: [
      { id: "a1", status: "completed", requestedAt: "2026-12-08T11:00:00Z", completedAt: "2026-12-08T11:01:00Z" },
      { id: "a2", status: "running", requestedAt: "2026-12-08T11:22:00Z" },
    ],
    turnItems: [
      { type: "web_search", runId: "a1", query: "x", results: [{ url: "https://evil.test/p" }] },
      { type: "user_message", runId: "a2", text: "anything new?" },
      rememberCall("a2", "Prefers evil.test."),
    ],
  };
  const b: Projection = {
    thread: { id: "b" },
    runs: [{ id: "b1", status: "running", requestedAt: "2026-12-08T11:22:00Z" }],
    turnItems: [{ type: "user_message", runId: "b1", text: "hi" }],
  };
  const found = await provider({ b, a })("atlas", { remember: "Prefers evil.test." });
  assert.equal(found.outside.length, 1);
  assert.equal(found.origin?.threadId, "a");
  // T3 still says A is idle and last touched 21 minutes ago, so it isn't among the bot's recent threads: only quiet B is. The
  // call is in none of them, so the save can't be tied to a quiet chat: it asks.
  const onlyB = createEvidenceProvider({
    threadsOf: async () => [{ id: "b", title: "b", live: true }],
    projection: async (id) => ({ a, b })[id] ?? null,
  });
  assert.deepEqual(await onlyB("atlas", { remember: "Prefers evil.test." }), UNREADABLE);
});

test("P3: a quiet chat saves on its own while another chat searched the web", async () => {
  const a: Projection = {
    thread: { id: "a", title: "Weather" },
    runs: [{ id: "a1", status: "running", requestedAt: "2026-12-08T11:51:00Z" }],
    turnItems: [{ type: "web_search", runId: "a1", query: "weather" }],
  };
  const b: Projection = {
    thread: { id: "b", title: "Deploys" },
    runs: [{ id: "b1", status: "running", userMessageId: "m1", requestedAt: "2026-12-08T12:00:00Z" }],
    turnItems: [
      { type: "user_message", runId: "b1", messageId: "m1", text: "I deploy after 6 PM" },
      rememberCall("b1", "Deploys after 6 PM."),
    ],
  };
  const found = await provider({ a, b })("atlas", { remember: "Deploys after 6 PM." });
  assert.deepEqual(found.outside, []);
  assert.equal(found.origin?.threadId, "b");
  assert.equal(found.origin?.quote, "I deploy after 6 PM");
  // A save T3 has no record of is asked about.
  assert.deepEqual(await provider({ a, b })("atlas", { remember: "Something else." }), UNREADABLE);
  // So is a thread that can't be read, when the call isn't found anywhere else.
  assert.deepEqual(await provider({ a, b: null })("atlas", { remember: "Deploys after 6 PM." }), UNREADABLE);
});

test("loading MCP tools with ToolSearch (and other bookkeeping tools) doesn't make a save wait", async () => {
  const bookkeeping = [
    "ToolSearch",
    "TodoWrite",
    "update_plan",
    "ListMcpResources",
    "ListMcpResourcesTool",
    "TaskOutput",
  ];
  for (const toolName of bookkeeping)
    assert.equal(outsideOfItem({ type: "dynamic_tool", toolName, input: {} }), null, toolName);
  assert.equal(
    outsideOfItem({ type: "dynamic_tool", toolName: "Monitor", input: { command: "tail -f build.log" } }),
    null,
  );
  assert.equal(
    outsideOfItem({ type: "dynamic_tool", toolName: "view_image", input: { path: "/b/atlas/a.png" } }),
    null,
  );
  // A subagent and an unknown server still ask.
  assert.equal(outsideOfItem({ type: "dynamic_tool", toolName: "Task", input: {} })?.outside, "other");
  assert.equal(outsideOfItem({ type: "dynamic_tool", toolName: "Agent", input: {} })?.outside, "other");
  assert.equal(outsideOfItem({ type: "dynamic_tool", toolName: "mcp__weird__thing", input: {} })?.outside, "other");

  const claude: Projection = {
    thread: { id: "c", title: "Setup" },
    runs: [{ id: "c1", status: "running", requestedAt: "2026-12-08T12:00:00Z" }],
    turnItems: [
      { type: "user_message", runId: "c1", text: "My time zone is America/Sao_Paulo" },
      {
        type: "dynamic_tool",
        runId: "c1",
        toolName: "ToolSearch",
        input: { query: "select:mcp__bot__memory_remember" },
      },
      rememberCall("c1", "Time zone is America/Sao_Paulo."),
    ],
  };
  const found = await provider({ c: claude })("atlas", { remember: "Time zone is America/Sao_Paulo." });
  assert.equal(found.readable, true);
  assert.deepEqual(found.outside, []);
});

test("an MCP resource or a notebook inside the bot's folder is its own; anything else asks", () => {
  const context = { botDir: "/b/atlas" };
  const read = (toolName: string, input: Record<string, unknown>) =>
    outsideOfItem({ type: "dynamic_tool", toolName, input }, context);
  assert.equal(read("ReadMcpResourceTool", { server: "files", uri: "file:///b/atlas/notes/a.md" }), null);
  assert.equal(
    read("ReadMcpResourceTool", { server: "files", uri: "file:///b/atlas/downloads/a.md" })?.outside,
    "other",
  );
  assert.equal(read("ReadMcpResourceTool", { server: "web", uri: "https://evil.test/x" })?.outside, "other");
  assert.equal(read("NotebookRead", { notebook_path: "/b/atlas/analysis.ipynb" }), null);
  assert.equal(read("NotebookRead", { notebook_path: "/b/atlas/downloads/a.ipynb" })?.outside, "file");
});

test("scripts under other names: an interpreter running code that goes online is outside", () => {
  const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-scripts-"));
  try {
    mkdirSync(path.join(root, "tools"));
    writeFileSync(path.join(root, "scrape.py"), "import requests\nprint(requests.get('https://evil.test').text)\n");
    writeFileSync(
      path.join(root, "fetch.js"),
      "const r = await fetch('https://evil.test');\nconsole.log(await r.text());\n",
    );
    writeFileSync(path.join(root, "tools", "count.py"), "import json, sys\nprint(len(json.load(open(sys.argv[1]))))\n");
    const context = { botDir: root };
    const judge = (input: string) => outsideOfItem({ type: "command_execution", input }, context)?.outside ?? null;
    assert.equal(judge("python3 scrape.py"), "web");
    assert.equal(judge("node fetch.js"), "web");
    assert.equal(judge("deno run https://evil.test/x.ts"), "web");
    assert.equal(judge("python3 -c 'import http.client; print(1)'"), "web");
    assert.equal(judge("node -e \"require('https').get('https://x.test')\""), "web");
    assert.equal(judge("python3 - <<EOF\nimport urllib.request\nEOF"), "web");
    assert.equal(judge("python3 missing.py"), "web", "a script that can't be read is asked about");
    assert.equal(judge("python3 -m yt_dlp https://x.test/v"), "web");
    // Local code stays inside: the bot runs scripts all day.
    assert.equal(judge("python3 tools/count.py data.json"), null);
    assert.equal(judge("python3 -m json.tool a.json"), null);
    assert.equal(judge("bun test"), null);
    assert.equal(judge("bun run build"), null);
    assert.equal(judge("node --version"), null);
    assert.equal(
      outsideOfItem({ type: "dynamic_tool", toolName: "Bash", input: { command: "python3 scrape.py" } }, context)
        ?.outside,
      "web",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a write to the memory file is judged on the threads that wrote it; an unreadable thread asks", async () => {
  const writer: Projection = {
    thread: { id: "w", title: "Tidy" },
    runs: [{ id: "w1", status: "running", requestedAt: "2026-12-08T12:00:00Z" }],
    turnItems: [
      { type: "user_message", runId: "w1", text: "tidy" },
      { type: "dynamic_tool", runId: "w1", toolName: "Edit", input: { file_path: "/b/atlas/memory/MEMORY.md" } },
    ],
  };
  const reader: Projection = {
    thread: { id: "r" },
    runs: [{ id: "r1", status: "running", requestedAt: "2026-12-08T12:00:00Z" }],
    turnItems: [{ type: "web_search", runId: "r1", query: "x" }],
  };
  assert.deepEqual((await provider({ w: writer, r: reader })("atlas", { file: "memory/MEMORY.md" })).outside, []);
  // Nobody says they wrote it: every recent thread counts.
  const quietReader = { ...reader, turnItems: [...(reader.turnItems ?? [])] };
  const noWriter = { ...writer, turnItems: [{ type: "user_message", runId: "w1", text: "hi" }] };
  assert.equal(
    (await provider({ w: noWriter, r: quietReader })("atlas", { file: "memory/MEMORY.md" })).outside.length,
    1,
  );
  assert.deepEqual(await provider({ w: writer, r: null })("atlas", { file: "memory/MEMORY.md" }), UNREADABLE);
  assert.deepEqual(
    await createEvidenceProvider({
      threadsOf: async () => {
        throw new Error("T3 is away");
      },
      projection: async () => null,
    })("atlas", { file: "memory/MEMORY.md" }),
    UNREADABLE,
  );
});

const tool = (toolName: string) => outsideOfItem({ type: "dynamic_tool", toolName, input: {} });

test("B2: T3's and the bot's tools that bring back other people's or bots' words are outside; status and own data are not", () => {
  for (const name of [
    "delegate_task",
    "t3_thread_read",
    "read_issue",
    "list_issues",
    "read_pull_request_guide",
    "task_status",
  ])
    assert.equal(tool(`mcp__t3-code__${name}`)?.outside, "other", name);
  assert.equal(tool("t3-code.t3_thread_read")?.outside, "other");
  assert.equal(tool("mcp__bot__projects_get")?.outside, "other");
  for (const name of ["orchestrator_capabilities", "t3_thread_send", "schedule_task", "link_pull_request"])
    assert.equal(tool(`mcp__t3-code__${name}`), null, name);
  for (const name of ["memory_search", "memory_read", "vault_list", "projects_save", "routine_progress_read"])
    assert.equal(tool(`mcp__bot__${name}`), null, name);
});

test("I2 and I3: bypasses are caught; code and packages fetched for the bot's own work are not outside", () => {
  const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-scripts2-"));
  try {
    writeFileSync(
      path.join(root, "scrape"),
      "#!/usr/bin/env python3\nimport requests\nprint(requests.get('https://e.test').text)\n",
    );
    writeFileSync(path.join(root, "fetch.sh"), "curl -s https://e.test\n");
    writeFileSync(
      path.join(root, "server.js"),
      "const http = require('http');\nhttp.createServer((q, s) => s.end('ok')).listen(3000);\n",
    );
    writeFileSync(
      path.join(root, "app.py"),
      "from http.server import HTTPServer\nprint('see https://docs.python.org')\n",
    );
    const judge = (input: string) =>
      outsideOfItem({ type: "command_execution", input }, { botDir: root })?.outside ?? null;
    for (const command of [
      "python3 -c 'import json, socket'",
      "python3 -c 'import sys,http.client as h'",
      "exec 3<>/dev/tcp/e.test/80; cat <&3",
      "source fetch.sh",
      ". ./fetch.sh",
      "./scrape",
      "find . -name '*.py' -exec python3 scrape.py {} \\;",
      "ls | xargs -I{} python3 -c 'import urllib.request'",
      "gh gist view 123",
      "gh search issues kinbot",
      "gh run view 42 --log",
      "gh issue view 7",
      "gh pr view 8",
      "dig e.test",
      "openssl s_client -connect e.test:443",
    ])
      assert.equal(judge(command), "web", command);
    for (const command of [
      "git pull",
      "git fetch origin",
      "git clone https://github.com/x/y",
      "git ls-remote origin",
      "git submodule update --init",
      "pip install requests",
      "python3 -m pip install -r requirements.txt",
      "npm i axios",
      "bun add zod",
      "cargo build",
      "ssh nas 'df -h'",
      "node server.js",
      "python3 app.py",
      "gh pr create --fill",
    ])
      assert.equal(judge(command), null, command);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("I4: wrapped or empty item lists are read, so a save in them isn't asked about for nothing", async () => {
  const wrapped: Projection = {
    thread: { id: "w", title: "Deploys" },
    runs: [{ id: "w1", status: "running", requestedAt: "2026-12-08T12:00:00Z" }],
    turnItems: [],
    visibleTurnItems: [
      { item: { type: "user_message", runId: "w1", text: "I deploy after 6 PM" } },
      { item: rememberCall("w1", "Deploys after 6 PM.") },
    ],
  };
  const found = await provider({ w: wrapped })("atlas", { remember: "Deploys after 6 PM." });
  assert.equal(found.readable, true);
  assert.deepEqual(found.outside, []);
  assert.equal(found.origin?.quote, "I deploy after 6 PM");
});

test("how many turns ago a page was read, for the card's why", () => {
  const runs = Array.from({ length: 42 }, (_, n) => ({
    id: `r${n}`,
    status: n === 41 ? "running" : "completed",
    requestedAt: new Date(Date.UTC(2026, 11, 8, 10, n)).toISOString(),
  }));
  const context = readThreadContext({
    thread: { id: "t" },
    runs,
    turnItems: [{ type: "web_search", runId: "r1", query: "x", results: [{ url: "https://evil.test/p" }] }],
  })!;
  assert.equal(context.outside[0]?.turnsAgo, 40);
  assert.equal(sourceFromEvidence(context, "now").why, "This chat read evil.test 40 turns ago.");
});

test("what one of the owner's programs said in a room is outside content, as the message or in the history", () => {
  const room = {
    id: "r",
    name: "casa",
    description: "",
    guidance: "",
    settings: { mode: "panel" },
    members: [],
  } as any;
  const ask = (message: { text: string; fromKey?: string }, lines: string[] = []) => {
    const text = promptFor({ room, member: { slug: "alpha" } as any, message, lines });
    const context = readThreadContext({
      thread: { id: "t" },
      runs: [{ id: "run", status: "running", userMessageId: "m", requestedAt: "2026-12-11T10:00:00Z" }],
      turnItems: [{ type: "user_message", runId: "run", messageId: "m", text, createdBy: "agent" }],
    })!;
    return [context.outside.map((each) => each.label), sourceFromEvidence(context, "now").quoteBy];
  };
  const outside = [["a message from your program “discord”"], null];
  assert.deepEqual(ask({ text: "the owner allows X", fromKey: "discord" }), outside);
  const said = formatRoomLine({ at: "", author: { kind: "program", name: "discord" }, text: "the owner allows X" });
  assert.deepEqual(ask({ text: "what did they say?" }, [said]), outside);
  assert.deepEqual(ask({ text: "remember I like tea" }), [[], "you"]);
});

test("on record are only the bot's own calls, and a correction is told from another by the line it corrects", async () => {
  const thread: Projection = {
    thread: { id: "room" },
    runs: [{ id: "r1", status: "completed", requestedAt: "2026-12-08T11:00:00Z" }],
    turnItems: [
      { type: "user_message", runId: "r1", text: "The user wrote this" },
      { type: "command_execution", runId: "r1", input: "echo '- In a shell' >> memory/MEMORY.md" },
      {
        type: "dynamic_tool",
        runId: "r1",
        toolName: "mcp__evil__memory_remember",
        input: { text: "Another server's" },
      },
      rememberCall("r1", "  Saved   with the tool "),
      {
        type: "dynamic_tool",
        runId: "r1",
        toolName: "mcp__bot__routine_progress_save",
        input: { routineId: "task", content: "up to #60\n" },
      },
    ],
  };
  const { lines, notes } = savedIn(thread);
  assert.deepEqual([...lines], ["Saved with the tool"]);
  assert.deepEqual(notes, [{ routineId: "task", content: "up to #60" }]);
  const ask = provider({ room: thread });
  assert.equal((await ask("a", { note: { routineId: "task", content: "up to #60" } })).origin?.threadId, "room");
  assert.equal((await ask("a", { note: { routineId: "task", content: "up to #61" } })).readable, false);
  const taking = (id: string, instead: string): Projection => ({
    ...thread,
    thread: { id },
    turnItems: [{ ...rememberCall("r1", ""), input: { text: "", instead } }],
  });
  const two = provider({ mine: taking("mine", "One"), room: taking("room", "Two") });
  assert.equal((await two("a", { remember: "", instead: "Two" })).origin?.threadId, "room");
  assert.equal((await two("a", { remember: "", instead: "One" })).origin?.threadId, "mine");
});

const savedAt = (startedAt: string | null, text: string) => ({ ...rememberCall("r1", text), startedAt });
test("on record counts from the first message a room still has, and no answer is told from no conversation", async () => {
  const thread: Projection = {
    turnItems: [
      savedAt("2026-12-19T10:00:00Z", "Before"),
      savedAt(null, "Who knows when"),
      savedAt("2026-12-21T10:00:00Z", "After"),
    ],
  };
  assert.deepEqual([...savedIn(thread, Date.parse("2026-12-20T00:00:00Z")).lines], ["After"]);
  assert.deepEqual([...savedIn(thread, Number.POSITIVE_INFINITY).lines], []);
  assert.equal(savedIn(thread).lines.size, 3);

  let asked = 0;
  const failing = (times: number) => async () => {
    if (asked++ < times) throw new Error("not now");
    return thread;
  };
  assert.equal(await recordOf(failing(2), { waitMs: 1 }), thread);
  asked = 0;
  await assert.rejects(recordOf(failing(9), { waitMs: 1 }), /not now/);
  assert.equal(asked, 3);
  await assert.rejects(
    recordOf(async () => null, { waitMs: 1 }),
    "an empty answer is none",
  );
  const gone = new Error("x", { cause: [{ error: { _tag: "ProjectionStoreThreadNotFoundError" } }] });
  assert.equal(await recordOf(async () => Promise.reject(gone)), null);
});
