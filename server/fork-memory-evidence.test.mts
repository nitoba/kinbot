// Where a memory came from, from what the gateway can see of the turns (issue #66): the bot's own words about it are never read.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  combineEvidence,
  createEvidenceProvider,
  outsideOfItem,
  readThreadEvidence,
  sourceFromEvidence,
  UNREADABLE,
} from "./fork-memory-evidence.mts";

const NOW = Date.parse("2026-12-08T12:00:00Z");

test("fetching, searching, mail, browsers and downloads are outside content; the bot's own files are not", () => {
  const kind = (item: Record<string, unknown>) => outsideOfItem(item)?.outside ?? null;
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
  const quiet = readThreadEvidence(
    projection([
      {
        type: "user_message",
        runId: "r2",
        messageId: "m2",
        text: "Please never deploy to prod before 6 PM.",
        startedAt: "2026-12-08T11:59:00Z",
      },
    ]),
    { now: NOW },
  )!;
  assert.equal(quiet.readable, true);
  assert.deepEqual(quiet.outside, []);
  assert.deepEqual(
    { kind: quiet.origin?.kind, label: quiet.origin?.label, id: quiet.origin?.messageId, quote: quiet.origin?.quote },
    { kind: "chat", label: "Compare VPS providers", id: "m2", quote: "Please never deploy to prod before 6 PM." },
  );
  assert.deepEqual(sourceFromEvidence(combineEvidence([quiet]), "now").kind, "chat");

  const read = readThreadEvidence(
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
    { now: NOW },
  )!;
  const source = sourceFromEvidence(combineEvidence([read]), "now");
  assert.equal(source.kind, "outside");
  assert.equal(source.outside, "web");
  assert.equal(source.label, "hetzner.com");
  assert.equal(source.url, "https://www.hetzner.com/cloud/dedicated-vcpu-limits");
  assert.equal(source.threadId, "t1");
  assert.equal(source.quote, "while in “Compare VPS providers”");
});

test("what the turn before read still counts, an old thread doesn't, a routine is a routine", () => {
  const carried = readThreadEvidence(
    projection(
      [
        { type: "web_search", runId: "r1", query: "x", results: [{ url: "https://a.test/p" }] },
        { type: "user_message", runId: "r2", messageId: "m2", text: "ok keep that in mind" },
      ],
      [
        { id: "r1", status: "completed", requestedAt: "2026-12-08T11:50:00Z", completedAt: "2026-12-08T11:51:00Z" },
        { id: "r2", userMessageId: "m2", status: "running", requestedAt: "2026-12-08T11:59:00Z" },
      ],
    ),
    { now: NOW },
  )!;
  assert.equal(carried.outside.length, 1, "it is in the bot's context for the next turn");

  const twoBack = readThreadEvidence(
    projection(
      [
        { type: "web_search", runId: "r1", query: "x" },
        { type: "user_message", runId: "r3", messageId: "m3", text: "hi" },
      ],
      [
        { id: "r1", status: "completed", requestedAt: "2026-12-08T11:40:00Z" },
        { id: "r2", status: "completed", requestedAt: "2026-12-08T11:45:00Z" },
        { id: "r3", userMessageId: "m3", status: "running", requestedAt: "2026-12-08T11:59:00Z" },
      ],
    ),
    { now: NOW },
  )!;
  assert.deepEqual(twoBack.outside, []);

  assert.equal(
    readThreadEvidence(
      projection(
        [],
        [{ id: "r1", status: "completed", requestedAt: "2026-12-07T09:00:00Z", completedAt: "2026-12-07T09:01:00Z" }],
      ),
      { now: NOW },
    ),
    null,
    "a day-old thread says nothing",
  );

  const routine = readThreadEvidence(
    projection([
      {
        type: "user_message",
        runId: "r2",
        messageId: "m2",
        text: "Run the weekly finance check",
        scheduledTaskId: "task-9",
      },
    ]),
    { now: NOW, routineTitle: (id) => (id === "task-9" ? "Weekly finance check" : null) },
  )!;
  assert.deepEqual(
    { kind: routine.origin?.kind, label: routine.origin?.label },
    { kind: "routine", label: "Weekly finance check" },
  );
});

test("a file handed to the turn and another bot's message are outside content too", () => {
  const found = readThreadEvidence(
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
    { now: NOW },
  )!;
  assert.deepEqual(found.outside.map((item) => `${item.outside}:${item.label}`).sort(), [
    "file:contract.pdf",
    "other:another bot",
  ]);
});

test("every running thread counts, so a bot can't say it is in the other chat; an unreadable one asks", async () => {
  const clean = projection([{ type: "user_message", runId: "r2", messageId: "m2", text: "hello" }]);
  const dirty = {
    thread: { id: "t2" },
    runs: [{ id: "r9", status: "running", requestedAt: "2026-12-08T11:58:00Z" }],
    turnItems: [{ type: "web_search", runId: "r9", query: "x" }],
  };
  const provider = (map: Record<string, unknown>) =>
    createEvidenceProvider({
      threadsOf: async () => Object.keys(map).map((id) => ({ id, title: id })),
      projection: async (id) => map[id] as never,
      now: () => NOW,
    });
  const both = await provider({ t1: clean, t2: dirty })("atlas");
  assert.equal(both.readable, true);
  assert.equal(both.outside.length, 1);
  assert.equal((await provider({ t1: clean })("atlas")).outside.length, 0);
  assert.deepEqual(await provider({ t1: clean, t2: null })("atlas"), UNREADABLE);
  assert.deepEqual(
    await createEvidenceProvider({
      threadsOf: async () => {
        throw new Error("T3 is away");
      },
      projection: async () => null,
    })("atlas"),
    UNREADABLE,
  );
});
