// fork: what a tool call says about itself (issue #117): its kind, its words in each state, its target and how it ended, the
// pieces of its opened body (a shell's last lines, a diff's changed hunks, a result's rows) and how consecutive calls group.
// Pure functions only; the rows themselves are fork-tool-call-ui.test.mts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  byteSize,
  cutLines,
  diffStrings,
  editDiff,
  isBinary,
  outputLines,
  parseDiff,
  readResult,
  SHOWN_LINES,
} from "../src/lib/fork/toolBody.ts";
import {
  callTime,
  describeCall,
  elideMiddle,
  firstErrorLine,
  splitTool,
  waitingCalls,
  wordsFor,
} from "../src/lib/fork/toolCall.ts";
import { groupCalls, summarize } from "../src/lib/fork/toolGroups.ts";
import { elapsed, stepsByRun } from "../src/lib/fork/workLog.ts";
import type { TurnItem } from "../src/lib/types.ts";

let ordinal = 0;
const item = (type: string, extra: Record<string, unknown> = {}): TurnItem => ({
  id: `i${++ordinal}`,
  threadId: "t",
  runId: "r",
  ordinal,
  status: "completed",
  title: null,
  type,
  startedAt: "2026-01-01T10:00:00.000Z",
  completedAt: "2026-01-01T10:00:04.000Z",
  updatedAt: "2026-01-01T10:00:04.000Z",
  parentItemId: null,
  ...extra,
});

test("a command is 'Ran a command' once done, 'Running a command…' while it runs and 'Wants to run a command' while it waits", () => {
  const call = describeCall(item("command_execution", { input: "nginx -t", output: "ok\n", exitCode: 0 }))!;
  assert.equal(call.kind, "command");
  assert.equal(call.target, "nginx -t");
  assert.deepEqual(
    (["done", "running", "waiting", "stopped"] as const).map((state) => wordsFor(call.words, state)),
    ["Ran a command", "Running a command…", "Wants to run a command", "Stopped a command"],
  );
  // A title the bot wrote is kept in every tense: it cannot be conjugated.
  const named = describeCall(item("command_execution", { title: "Compared 3 commits", input: "git log -3" }))!;
  assert.equal(wordsFor(named.words, "done"), "Compared 3 commits");
  assert.equal(describeCall(item("command_execution", { title: "Workspace ready", input: "true" })), null);
});

const state = (status: string, extra: object = {}) =>
  stepsByRun([item("command_execution", { input: "x", status, ...extra })]).get("r")![0]!.state;

test("T3's statuses become the states of a row: failed, stopped, running, done", () => {
  assert.deepEqual(
    ["completed", "failed", "running", "inProgress", "cancelled", "interrupted"].map((status) => state(status)),
    ["done", "failed", "running", "running", "stopped", "stopped"],
  );
  assert.equal(state("completed", { toolNonExecutionKind: "declined" }), "stopped");
});

test("a command that failed shows the error line: the one that names an error, else the last", () => {
  assert.equal(
    firstErrorLine(
      'nginx: configuration file test failed\nnginx: [emerg] unknown directive "proxy_pass" in /etc/nginx/app:14\n',
    ),
    "nginx: configuration file test failed",
  );
  assert.equal(firstErrorLine("one\ntwo\n\n"), "two");
  assert.equal(firstErrorLine("   \n"), null);
  const failed = describeCall(
    item("command_execution", {
      input: "npm test",
      status: "failed",
      exitCode: 1,
      output: "ran 4\n3 tests failed in checkout.spec.ts",
    }),
  )!;
  assert.equal(failed.error, "3 tests failed in checkout.spec.ts");
  assert.equal(failed.exitCode, 1);
});

test("an edit says what it changed: +N −M from the diff, from T3's own counts, or from the new text", () => {
  const diff = [
    "--- a/config/database.yml",
    "+++ b/config/database.yml",
    "@@ -12,5 +12,6 @@",
    "   production:",
    "-    pool: 5",
    "+    pool: 20",
    "+    checkout_timeout: 5",
    "   timeout: 5000",
  ].join("\n");
  assert.deepEqual(describeCall(item("file_change", { fileName: "config/database.yml", diffStr: diff }))!.changes, {
    added: 2,
    removed: 1,
  });
  assert.deepEqual(describeCall(item("file_change", { fileName: "a.ts", additions: 7, deletions: 3 }))!.changes, {
    added: 7,
    removed: 3,
  });
  const created = describeCall(item("file_change", { fileName: "notes.md", newStr: "one\ntwo\nthree\n" }))!;
  assert.deepEqual(created.changes, { added: 3, removed: 0 });
  assert.equal(created.words.done, "Created");
  assert.equal(
    wordsFor(describeCall(item("file_change", { fileName: "a.ts", diffStr: diff }))!.words, "running"),
    "Editing…",
  );
});

test("tools: the name is read as a server and a tool, whatever form it is in; unknown ones keep their name", () => {
  assert.deepEqual(splitTool("mcp__postgres__query_db"), { server: "postgres", tool: "query_db" });
  assert.deepEqual(splitTool("postgres.query_db"), { server: "postgres", tool: "query_db" });
  assert.deepEqual(splitTool("fetch_weather_v2"), { server: "", tool: "fetch_weather_v2" });
  const query = describeCall(
    item("dynamic_tool", { toolName: "mcp__postgres__query_db", input: { database: "app", sql: "SELECT 1" } }),
  )!;
  assert.equal(query.words.done, "Used query_db on Postgres");
  assert.equal(query.target, "SELECT 1", "the chip is the argument that says what it is about");
  assert.equal(query.kind, "tool");
  // T3 names the server too when it knows it.
  assert.equal(
    describeCall(item("dynamic_tool", { toolName: "pg.q", toolSource: { name: "Postgres prod" } }))!.words.done,
    "Used q on Postgres prod",
  );
  const unknown = describeCall(item("dynamic_tool", { toolName: "fetch_weather_v2", input: { city: "Rio" } }))!;
  assert.equal(unknown.words.done, "Used fetch_weather_v2");
  assert.equal(unknown.target, "Rio");
  assert.equal(
    describeCall(item("dynamic_tool", { toolName: "Read", input: { path: "/etc/nginx.conf" } }))!.kind,
    "read",
  );
  assert.equal(describeCall(item("dynamic_tool", { toolName: "mcp__executor__gmail_send" }))!.kind, "app");
});

test("a page that was opened reads 'Opened', a search 'Searched the web'; results turn into lines", () => {
  const search = describeCall(item("web_search", { query: "hetzner cx32 price" }))!;
  assert.equal(search.kind, "web");
  assert.equal(wordsFor(search.words, "running"), "Searching the web…");
  const fetched = describeCall(
    item("web_search", {
      patterns: ["https://www.hetzner.com/cloud/pricing"],
      results: [{ url: "https://www.hetzner.com/cloud/pricing", snippet: "CX32 from €6.80" }],
    }),
  )!;
  assert.equal(fetched.kind, "fetch");
  assert.equal(fetched.target, "hetzner.com…");
  const files = describeCall(
    item("file_search", { pattern: "TODO", results: [{ fileName: "a.ts", preview: "// TODO" }, { fileName: "b.ts" }] }),
  )!;
  assert.equal(files.found, "2 matches");
});

test("an approval makes the call it is for 'waiting': by T3's id for the call, else by the same command in the run", () => {
  const byId = item("command_execution", {
    input: "deploy",
    status: "running",
    completedAt: null,
    nativeItemRef: { nativeId: "call-1" },
  });
  const other = item("command_execution", { input: "ls", status: "running", completedAt: null });
  const approval = item("approval_request", {
    status: "waiting",
    nativeItemRef: { nativeId: "call-1" },
    prompt: "deploy",
  });
  assert.deepEqual([...waitingCalls([byId, other, approval])], [[byId.id, approval.id]]);
  const plain = item("command_execution", { input: "git revert x", status: "running", completedAt: null });
  const byText = item("approval_request", { status: "waiting", prompt: "git revert x" });
  assert.deepEqual([...waitingCalls([plain, other, byText])], [[plain.id, byText.id]]);
  assert.deepEqual(
    [...waitingCalls([plain, item("approval_request", { status: "completed", prompt: "git revert x" })])],
    [],
  );
  assert.equal(stepsByRun([plain, byText]).get("r")![0]!.state, "waiting");
  assert.equal(stepsByRun([plain]).get("r")![0]!.state, "running", "no approval, no waiting");
});

test("a long path loses its middle, a long command is cut at the end of the chip, a short time shows tenths", () => {
  assert.equal(elideMiddle("src/app/features/checkout/PaymentForm.tsx"), "src/…/checkout/PaymentForm.tsx");
  assert.equal(elideMiddle("config/database.yml"), "config/database.yml");
  assert.equal(elideMiddle("/srv/app/very/deep/tree/with/many/parts/server.conf", 26), "/srv/…/parts/server.conf");
  assert.match(elideMiddle("a".repeat(90)), /^a+…a+$/);
  const long = describeCall(
    item("command_execution", { input: `docker compose -f deploy/prod.yml run --rm ${"x".repeat(380)}` }),
  )!;
  assert.ok(long.target!.length > 400, "opened, the command is whole");
  const step = stepsByRun([item("command_execution", { input: long.target })]).get("r")![0]!;
  assert.ok(step.chip!.length <= 64 && step.chip!.endsWith("…"), "the chip is cut");
  assert.deepEqual(
    [220, 340, 1200, 4000, 12_000, 120_000].map((ms) => callTime(ms, elapsed)),
    ["220 ms", "340 ms", "1.2 s", "4 s", "12 s", "2 min"],
  );
});

test("a call with no end time has no duration; one with nothing to say has no body", () => {
  const open = stepsByRun([item("dynamic_tool", { toolName: "Read", input: {}, completedAt: null })]).get("r")![0]!;
  assert.equal(open.ms, null);
  assert.equal(open.body, null, "nothing to open: no chevron");
});

// ---------- bodies ----------

test("a shell's output is its last 12 lines first, and all of them on request; colour codes and carriage returns are gone", () => {
  const lines = outputLines(Array.from({ length: 48 }, (_, at) => `line ${at + 1}`).join("\r\n") + "\n");
  assert.equal(lines.length, 48);
  const last = cutLines(lines, false, "end");
  assert.deepEqual([last.shown.length, last.shown[0], last.cut], [SHOWN_LINES, "line 37", true]);
  assert.equal(cutLines(lines, true, "end").shown.length, 48);
  assert.equal(cutLines(lines.slice(0, 5), false, "end").cut, false);
  assert.equal(cutLines(lines, false, "start").shown[0], "line 1", "a result starts at its first line");
  assert.deepEqual(outputLines("\x1b[31mred\x1b[0m\n"), ["red"]);
  assert.deepEqual(outputLines(""), []);
});

test("binary output is named, not printed", () => {
  assert.equal(isBinary("PGDMP\u0000\u0001\u0002"), true);
  assert.equal(isBinary("plain\ttext\nwith lines\n"), false);
  assert.equal(isBinary(""), false);
  assert.equal(byteSize("x".repeat(2_200_000)), "2.1 MB");
  assert.equal(byteSize("abc"), "3 B");
});

test("a diff keeps only the changed hunks, numbered, with two lines of context", () => {
  const diff = [
    "diff --git a/c.yml b/c.yml",
    "index 1..2 100644",
    "--- a/c.yml",
    "+++ b/c.yml",
    "@@ -1,9 +1,9 @@",
    " a",
    " b",
    " c",
    " d",
    " e",
    "-f",
    "+F",
    " g",
    " h",
    " i",
    " j",
    "@@ -40,3 +40,4 @@",
    " x",
    "+y",
    " z",
  ].join("\n");
  const parsed = parseDiff(diff)!;
  assert.deepEqual([parsed.added, parsed.removed], [2, 1]);
  assert.deepEqual(
    parsed.lines.map((line) => `${line.type}:${line.text}:${line.old ?? ""}/${line.next ?? ""}`),
    [
      "ctx:d:4/4",
      "ctx:e:5/5",
      "del:f:6/",
      "add:F:/6",
      "ctx:g:7/7",
      "ctx:h:8/8",
      "gap::/",
      "ctx:x:40/40",
      "add:y:/41",
      "ctx:z:41/42",
    ],
  );
  assert.equal(parseDiff("just some text\nno marks"), null);
});

test("an edit with only the old and new text still gets a diff; a new file is all additions", () => {
  const diff = diffStrings("one\ntwo\nthree\nfour", "one\n2\nthree\nfour");
  assert.deepEqual([diff.added, diff.removed], [1, 1]);
  assert.deepEqual(
    diff.lines.map((line) => line.type),
    ["ctx", "del", "add", "ctx", "ctx"],
  );
  const fromStrings = editDiff({ diff: "", oldStr: "a\nb", newStr: "a\nc", created: false })!;
  assert.deepEqual([fromStrings.added, fromStrings.removed], [1, 1]);
  assert.equal(editDiff({ diff: "not a diff", oldStr: "", newStr: "", created: false }), null);
});

test("a huge diff counts all its lines", () => {
  const lines = [
    "@@ -1,12 +1,1952 @@",
    ...Array.from({ length: 12 }, (_, at) => `-old ${at}`),
    ...Array.from({ length: 1940 }, (_, at) => `+new ${at}`),
  ];
  const parsed = parseDiff(lines.join("\n"))!;
  assert.deepEqual([parsed.added, parsed.removed, parsed.added + parsed.removed], [1940, 12, 1952]);
});

test("a result of flat rows is a table, text is lines, JSON text is read as JSON, an empty result is nothing", () => {
  const rows = [
    { route: "/api/orders", p95_ms: 2412 },
    { route: "/api/search", p95_ms: 1980 },
  ];
  const table = readResult(rows);
  assert.deepEqual(table, {
    kind: "table",
    columns: ["route", "p95_ms"],
    rows: [
      ["/api/orders", "2412"],
      ["/api/search", "1980"],
    ],
    total: 2,
  });
  assert.deepEqual(readResult(JSON.stringify(rows)), table);
  assert.deepEqual(readResult({ content: [{ type: "text", text: JSON.stringify({ rows }) }] }), table);
  assert.deepEqual(readResult("a\nb"), { kind: "text", lines: ["a", "b"] });
  assert.deepEqual(readResult({ ok: true }), { kind: "text", lines: ["{", '  "ok": true', "}"] });
  assert.equal(readResult(""), null);
  assert.equal(readResult(undefined), null);
  assert.equal(readResult([]), null);
});

// ---------- groups ----------

const stepsOf = (...items: TurnItem[]) => stepsByRun(items).get("r")!;

test("consecutive calls of one kind are one group; a different kind, or a subagent, breaks it", () => {
  const steps = stepsOf(
    item("command_execution", { input: "a" }),
    item("command_execution", { input: "b" }),
    item("file_change", { fileName: "x.ts" }),
    item("command_execution", { input: "c" }),
    item("subagent", { title: "Helper" }),
    item("subagent", { title: "Helper 2" }),
  );
  assert.deepEqual(
    groupCalls(steps).map((group) => group.map((step) => step.id).length),
    [2, 1, 1, 1, 1],
  );
});

test("a call waiting on an approval is never in a group: one approval, one row", () => {
  const live = item("command_execution", { input: "nginx -t", status: "running", completedAt: null });
  const held = item("command_execution", {
    input: "deploy",
    status: "running",
    completedAt: null,
    nativeItemRef: { nativeId: "n" },
  });
  const approval = item("approval_request", { status: "waiting", nativeItemRef: { nativeId: "n" } });
  const steps = stepsOf(live, held, approval);
  assert.deepEqual(
    groupCalls(steps).map((group) => group.map((step) => step.state)),
    [["running"], ["waiting"]],
  );
  assert.equal(steps[1]!.approvalId, approval.id);
});

test("a group says how many, the first target and '+N'; while it runs it names the current call; a failure is counted", () => {
  const done = stepsOf(
    ...["error.log", "b.log", "c.log", "d.log", "e.log", "f.log"].map((path, at) =>
      item("dynamic_tool", {
        toolName: "Read",
        input: { path },
        startedAt: `2026-01-01T10:00:0${at}.000Z`,
        completedAt: `2026-01-01T10:00:0${at}.200Z`,
      }),
    ),
  );
  const closed = summarize(done, elapsed);
  assert.deepEqual(
    [closed.state, closed.label, closed.chip, closed.more, closed.meta],
    ["done", "Read 6 files", "error.log", 5, "5.2 s"],
  );

  const live = stepsOf(
    item("web_search", { query: "hetzner cx32 monthly" }),
    item("web_search", { query: "ovh vps-2 price eu" }),
    item("web_search", { query: "hetzner vs ovh price", status: "running", completedAt: null }),
  );
  const going = summarize(live, elapsed);
  assert.deepEqual(
    [going.state, going.label, going.chip, going.more, going.meta],
    ["running", "Searching the web…", "hetzner vs ovh price", 2, "3"],
  );

  const failing = stepsOf(
    item("command_execution", { input: "npm ci" }),
    item("command_execution", { input: "npm test", status: "failed", exitCode: 1 }),
    item("command_execution", { input: "npm run lint" }),
  );
  const broke = summarize(failing, elapsed);
  assert.deepEqual([broke.state, broke.label, broke.failed, broke.meta], ["failed", "Ran 3 commands", 1, "1 failed"]);
});
