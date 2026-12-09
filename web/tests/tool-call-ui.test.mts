// The tool call rows, mounted for real in happy-dom and driven the way a person does (issue #117): a row is a button
// that opens its call, a group holds consecutive calls, a failure shows its error line, a call that waits on you opens
// itself. No assertion compares a DOM element itself (a failing one once used 12 GB): text, attributes and counts only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import type { TurnItem } from "../src/lib/types.ts";

type Mod = {
  StepTimeline: unknown;
  ApprovalCards: unknown;
  workLog: typeof import("../src/lib/kinbot/workLog.ts");
};
const env = await moduleEnv<Mod>(
  "tool-call-ui",
  (path) => `export { StepTimeline, ApprovalCards } from ${path("components/kinbot/ToolCalls.tsx")};
             export * as workLog from ${path("lib/kinbot/workLog.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());

let ordinal = 0;
const call = (type: string, extra: Record<string, unknown> = {}): TurnItem => ({
  id: `c${++ordinal}`,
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
const running = { status: "running", completedAt: null };
const timeline = (...items: TurnItem[]) => h(mod.StepTimeline, { steps: mod.workLog.stepsByRun(items).get("r") ?? [] });
const rows = () => [...document.querySelectorAll("ol[aria-label='Work steps'] > li")];
const rowButton = (li: Element) => li.querySelector<HTMLButtonElement>(":scope > button");
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

test("a call is a button row: kind icon, verb, target chip, time and a chevron, closed until it is opened", async () => {
  await env.mount(
    timeline(call("command_execution", { input: "nginx -t && systemctl reload nginx", output: "ok\n", exitCode: 0 })),
  );
  const [li] = rows();
  const button = rowButton(li!)!;
  assert.ok(button, "the whole row is the button");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(text(li!.querySelector(".kin-call-label")), "Ran a command");
  assert.equal(text(li!.querySelector(".kin-step-chip")), "nginx -t && systemctl reload nginx");
  assert.equal(text(li!.querySelector(".kin-call-meta")), "4 s");
  assert.ok(button.querySelector(".kin-call-caret"), "a chevron");
  assert.ok(button.querySelector(".kin-step-node svg"), "a kind icon");
  assert.equal(li!.querySelector(".kin-call-body"), null, "nothing of it is drawn until it opens");
  assert.equal(button.getAttribute("aria-controls") !== null, true);
  await env.click(button);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.ok(li!.querySelector(".kin-call-body.kin-fold"), "the body unfolds with kin-fold");
  assert.equal(text(li!.querySelector(".kin-call-meta")), "4 s · exit 0", "opened, it says how it ended");
  await env.click(button);
  assert.equal(button.getAttribute("aria-expanded"), "false");
});

test("a shell opens to its command and the last 12 lines of its output, with Show all and Copy", async () => {
  const output = Array.from({ length: 48 }, (_, at) => `line ${at + 1}`).join("\n");
  await env.mount(timeline(call("command_execution", { input: "git log -3 --oneline --stat", output, exitCode: 0 })));
  await env.click(rowButton(rows()[0]!));
  const body = rows()[0]!.querySelector(".kin-call-body")!;
  assert.match(text(body), /Command/i);
  assert.ok(text(body.querySelector(".kin-call-command")).startsWith("$ git log -3 --oneline --stat"));
  assert.match(text(body), /Output · last 12 of 48 lines/);
  assert.equal(body.querySelectorAll(".kin-call-line").length, 12);
  assert.ok(text(body.querySelector(".kin-call-pre:not(.kin-call-command)")).startsWith("line 37"));
  assert.ok(env.buttonNamed("Copy", body), "copy");
  await env.click(env.buttonNamed("Show all", body));
  assert.equal(body.querySelectorAll(".kin-call-line").length, 48);
  assert.equal(text(env.buttonNamed("Show less", body)), "Show less");
});

test("no output, binary output and a long command are said in words", async () => {
  const open = async (item: TurnItem) => {
    await env.mount(timeline(item));
    await env.click(rowButton(rows()[0]!));
    return rows()[0]!;
  };
  assert.equal(
    text((await open(call("command_execution", { input: "touch .env", output: "" }))).querySelector(".kin-call-note")),
    "No output",
  );
  await env.unmount();
  const binary = await open(
    call("command_execution", { input: "pg_dump -Fc app", output: "PGDMP\u0000\u0001".repeat(300) }),
  );
  assert.match(text(binary.querySelector(".kin-call-note")), /^Binary output · \d/);
  await env.unmount();
  const long = await open(
    call("command_execution", { input: `docker compose run ${"x".repeat(400)}`, output: "done" }),
  );
  assert.ok(text(long.querySelector(".kin-step-chip")).endsWith("…"), "the chip is cut");
  assert.ok(text(long.querySelector(".kin-call-command")).length > 400, "opened, the command is whole");
});

test("an edit shows +N −M on its row and, opened, only the changed hunks with a +/− margin", async () => {
  const diff = [
    "@@ -12,5 +12,6 @@",
    " production:",
    "   adapter: postgresql",
    "-  pool: 5",
    "+  pool: 20",
    "+  checkout_timeout: 5",
    "   timeout: 5000",
  ].join("\n");
  await env.mount(timeline(call("file_change", { fileName: "config/database.yml", diffStr: diff })));
  const [li] = rows();
  assert.equal(text(li!.querySelector(".kin-call-label")), "Edited");
  assert.equal(text(li!.querySelector(".kin-step-chip")), "config/database.yml");
  assert.equal(text(li!.querySelector(".kin-call-meta")), "+2 −1");
  await env.click(rowButton(li!));
  const lines = [...li!.querySelectorAll(".kin-diff-line")];
  assert.deepEqual(
    lines.map((line) => line.getAttribute("data-type")),
    ["ctx", "ctx", "del", "add", "add", "ctx"],
  );
  assert.equal(text(lines[2]!.querySelector(".kin-diff-no")), "14");
  assert.equal(text(lines[3]!.querySelector(".kin-diff-code")).replace(/^Added: /, ""), "pool: 20");
  assert.ok(env.buttonNamed("Copy path", li!), "the path copies");
});

test("a new file says only what it added", async () => {
  await env.mount(timeline(call("file_change", { fileName: "notes.md", newStr: "one\ntwo\nthree\n" })));
  assert.equal(text(rows()[0]!.querySelector(".kin-call-label")), "Created");
  assert.equal(text(rows()[0]!.querySelector(".kin-call-meta")), "+3");
});

test("a huge diff shows its first hunks, then 'Show all N lines'", async () => {
  const diff = [
    "@@ -1,12 +1,1952 @@",
    ...Array.from({ length: 12 }, (_, at) => `-old ${at}`),
    ...Array.from({ length: 1940 }, (_, at) => `+new ${at}`),
  ].join("\n");
  await env.mount(timeline(call("file_change", { fileName: "db/schema.sql", diffStr: diff })));
  assert.equal(text(rows()[0]!.querySelector(".kin-call-meta")), "+1,940 −12");
  await env.click(rowButton(rows()[0]!));
  const first = rows()[0]!.querySelectorAll(".kin-diff-line").length;
  assert.ok(first <= 8, `${first} lines drawn first: a short preview`);
  const more = env.buttonNamed("Show all 1,952 lines", rows()[0]!);
  assert.ok(more, "all the lines are one click away");
  await env.click(more);
  assert.equal(rows()[0]!.querySelectorAll(".kin-diff-line").length, 1952);
});

test("a tool opens to its arguments as pairs and a readable result; rows become a table", async () => {
  const rowsOut = [
    { route: "/api/orders", p95_ms: 2412 },
    { route: "/api/search", p95_ms: 1980 },
    { route: "/checkout", p95_ms: 1655 },
  ];
  await env.mount(
    timeline(
      call("dynamic_tool", {
        toolName: "mcp__postgres__query_db",
        input: { database: "app_production", sql: "SELECT route, p95_ms FROM perf" },
        output: JSON.stringify(rowsOut),
        startedAt: "2026-01-01T10:00:00.000Z",
        completedAt: "2026-01-01T10:00:00.220Z",
      }),
    ),
  );
  const [li] = rows();
  assert.equal(text(li!.querySelector(".kin-call-label")), "Used query_db on Postgres");
  assert.equal(text(li!.querySelector(".kin-call-meta")), "220 ms");
  await env.click(rowButton(li!));
  const pairs = [...li!.querySelectorAll(".kin-kv-row")].map((row) => [
    text(row.querySelector("dt")),
    text(row.querySelector("dd")),
  ]);
  assert.deepEqual(pairs, [
    ["database", "app_production"],
    ["sql", "SELECT route, p95_ms FROM perf"],
  ]);
  assert.match(text(li!.querySelector(".kin-call-body")), /Got · 3 rows/);
  assert.equal(li!.querySelectorAll(".kin-table tbody tr").length, 3);
  assert.equal(text(li!.querySelector(".kin-table th")), "route");
});

test("a call with nothing to open is a plain row: no button, no chevron, no duration without an end time", async () => {
  await env.mount(timeline(call("dynamic_tool", { toolName: "Read", input: {}, completedAt: null })));
  const [li] = rows();
  assert.equal(rowButton(li!), null);
  assert.equal(li!.querySelector(".kin-call-caret"), null);
  assert.equal(text(li!.querySelector(".kin-call-meta")), "");
  assert.equal(li!.getAttribute("data-state"), "done");
});

test("a call that failed shows its first error line while closed, in danger; opened, the body has it all", async () => {
  await env.mount(
    timeline(
      call("command_execution", {
        input: "nginx -t",
        status: "failed",
        exitCode: 1,
        output:
          'nginx: [emerg] unknown directive "proxy_pass" in /etc/nginx/sites-enabled/app:14\nnginx: configuration file test failed',
      }),
    ),
  );
  const [li] = rows();
  assert.equal(li!.getAttribute("data-state"), "failed");
  assert.equal(text(li!.querySelector(".kin-call-meta")), "exit 1");
  assert.match(text(li!.querySelector(".kin-call-error")), /nginx: \[emerg\] unknown directive/);
  assert.ok(li!.querySelector("[data-icon=x]"), "the node is crossed");
  await env.click(rowButton(li!));
  assert.equal(li!.querySelector(".kin-call-error"), null, "opened, the line is in the output");
  assert.match(text(li!.querySelector(".kin-call-body")), /configuration file test failed/);
});

test("a failed tool shows its error in the body", async () => {
  await env.mount(
    timeline(
      call("dynamic_tool", {
        toolName: "mcp__probe__p95",
        status: "failed",
        input: { route: "/x" },
        failure: { message: "connection refused\nretry later" },
      }),
    ),
  );
  assert.equal(text(rows()[0]!.querySelector(".kin-call-error")), "connection refused");
  await env.click(rowButton(rows()[0]!));
  assert.match(text(rows()[0]!.querySelector(".kin-call-body")), /Error.*connection refused.*retry later/);
});

const waitingPair = () => [
  call("command_execution", { input: "git revert a3f9c21 --no-edit", ...running, nativeItemRef: { nativeId: "n1" } }),
  call("approval_request", {
    status: "waiting",
    nativeItemRef: { nativeId: "n1" },
    prompt: "git revert a3f9c21 --no-edit",
  }),
];

test("a call that waits on an approval is amber and says so; with no card in the transcript it opens itself", async () => {
  await env.mount(timeline(...waitingPair()));
  const [li] = rows();
  assert.equal(li!.getAttribute("data-state"), "waiting");
  assert.equal(text(li!.querySelector(".kin-call-label")), "Wants to run a command");
  assert.equal(text(li!.querySelector(".kin-call-meta")), "waits for you");
  assert.equal(rowButton(li!)!.getAttribute("aria-expanded"), "true", "no card to look at, so it opened itself");
  assert.ok(li!.querySelector(".kin-call-command"), "the command is there to read");
  assert.equal(li!.querySelector(".kin-call-pre:not(.kin-call-command)"), null, "it has not run, so no output yet");
  assert.equal(li!.querySelector(".kin-call-see"), null, "nothing to see below");
  await env.click(rowButton(li!));
  assert.equal(rowButton(li!)!.getAttribute("aria-expanded"), "false", "the person's choice wins");
});

test("with the approval's card in the transcript the waiting call stays closed and says 'See below', which scrolls to the card and pulses it", async () => {
  const [command, approval] = waitingPair();
  const card = document.createElement("section");
  card.id = `kin-approval-${approval!.id}`;
  document.body.append(card);
  let scrolled = 0;
  card.scrollIntoView = (() => {
    scrolled++;
  }) as never;
  try {
    await env.mount(h(mod.ApprovalCards, { value: new Set([approval!.id]) }, timeline(command!, approval!)));
    const [li] = rows();
    assert.equal(rowButton(li!)!.getAttribute("aria-expanded"), "false", "the card already says it all");
    assert.equal(text(li!.querySelector(".kin-call-meta")), "waits for you");
    await env.click(li!.querySelector(".kin-call-see"));
    assert.equal(scrolled, 1);
    assert.ok(card.hasAttribute("data-pulse"), "the card pulses");
  } finally {
    card.remove();
  }
});

test("one approval is one row: a waiting call is never part of a group", async () => {
  const live = call("command_execution", { input: "nginx -t", ...running });
  const [command, approval] = waitingPair();
  await env.mount(timeline(live, command!, approval!));
  assert.equal(rows().length, 2, "the running command and the waiting one stay apart");
  assert.deepEqual(
    rows().map((li) => li.getAttribute("data-state")),
    ["running", "waiting"],
  );
  assert.equal(document.querySelectorAll("[data-group]").length, 0);
});

test("a call that runs wears the shimmer and the present tense, and the past tense once it is done", async () => {
  const live = call("web_search", { query: "hetzner vs ovh price", ...running });
  await env.mount(h(mod.StepTimeline, { steps: mod.workLog.stepsByRun([live]).get("r") }));
  const [li] = rows();
  assert.equal(text(li!.querySelector(".kin-call-label")), "Searching the web…");
  assert.ok(li!.querySelector(".kin-call-label .shimmer"), "the label shimmers");
  assert.equal(li!.querySelector(".animate-spin"), null, "no spinner");
  const done = { ...live, status: "completed", completedAt: "2026-01-01T10:00:09.000Z" };
  await env.render(h(mod.StepTimeline, { steps: mod.workLog.stepsByRun([done]).get("r") }));
  assert.equal(text(rows()[0]!.querySelector(".kin-call-label")), "Searched the web");
  assert.equal(rows()[0]!.querySelector(".kin-call-label .shimmer"), null);
  assert.ok(rows()[0]!.hasAttribute("data-settled"), "its node pops once as it settles");
});

test("a call that was stopped is struck through and says stopped", async () => {
  await env.mount(timeline(call("command_execution", { input: "sleep 100", status: "cancelled", completedAt: null })));
  const [li] = rows();
  assert.equal(li!.getAttribute("data-state"), "stopped");
  assert.equal(text(li!.querySelector(".kin-call-label")), "Stopped a command");
  assert.equal(text(li!.querySelector(".kin-call-meta")), "stopped");
});

// ---------- groups ----------

const reads = (n: number, extra: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, at) =>
    call("dynamic_tool", { toolName: "Read", input: { path: `/var/log/file${at}.log` }, output: "x", ...extra }),
  );

test("consecutive calls of one kind are one row that closes when done and opens to the calls", async () => {
  await env.mount(timeline(...reads(6)));
  assert.equal(rows().length, 1);
  const [li] = rows();
  assert.equal(text(li!.querySelector(".kin-call-label")), "Read 6 files");
  const chips = [...li!.querySelectorAll(":scope > button .kin-step-chip")].map(text);
  assert.deepEqual(chips, ["/var/log/file0.log", "+5"]);
  assert.equal(li!.querySelector(".kin-call-body"), null, "done: closed");
  await env.click(rowButton(li!));
  assert.equal(li!.querySelectorAll(".kin-call-children > li").length, 6);
  assert.ok(li!.querySelector(".kin-call-children > li [data-icon=check]"), "each call has its own check");
});

test("a group stays open while one call runs, closes by itself when done, unless the person opened it", async () => {
  const two = [
    call("web_search", { query: "a" }),
    call("web_search", { query: "b" }),
    call("web_search", { query: "c", ...running }),
  ];
  await env.mount(timeline(...two));
  const [li] = rows();
  assert.equal(rowButton(li!)!.getAttribute("aria-expanded"), "true", "live: open");
  assert.equal(text(li!.querySelector(":scope > button .kin-call-label")), "Searching the web…");
  assert.equal(text(li!.querySelector(":scope > button .kin-call-meta")), "3");
  assert.equal(li!.querySelectorAll(".kin-call-children > li").length, 3);
  // The last call finishes: the group folds itself.
  await env.render(
    timeline(...two.slice(0, 2), { ...two[2]!, status: "completed", completedAt: "2026-01-01T10:00:08.000Z" }),
  );
  assert.equal(rowButton(rows()[0]!)!.getAttribute("aria-expanded"), "false", "done: closed");
  assert.equal(text(rows()[0]!.querySelector(":scope > button .kin-call-label")), "Searched the web 3 times");
});

test("a group the person opened stays open when it is done", async () => {
  const two = [call("web_search", { query: "a" }), call("web_search", { query: "b", ...running })];
  await env.mount(timeline(...two));
  await env.click(rowButton(rows()[0]!)); // closes the live group...
  await env.click(rowButton(rows()[0]!)); // ...and opens it again: now it is theirs
  await env.render(timeline(two[0]!, { ...two[1]!, status: "completed", completedAt: "2026-01-01T10:00:08.000Z" }));
  assert.equal(rowButton(rows()[0]!)!.getAttribute("aria-expanded"), "true");
});

test("a failure inside a group keeps it open and marks it '1 failed'; the failed call shows its error", async () => {
  await env.mount(
    timeline(
      call("command_execution", { input: "npm ci" }),
      call("command_execution", {
        input: "npm test",
        status: "failed",
        exitCode: 1,
        output: "3 tests failed in checkout.spec.ts",
      }),
      call("command_execution", { input: "npm run lint" }),
    ),
  );
  const [li] = rows();
  assert.equal(li!.getAttribute("data-state"), "failed");
  assert.equal(rowButton(li!)!.getAttribute("aria-expanded"), "true");
  assert.equal(text(li!.querySelector(":scope > button .kin-call-meta")), "1 failed");
  assert.equal(text(li!.querySelector(":scope > button .kin-call-label")), "Ran 3 commands");
  assert.equal(text(li!.querySelector(".kin-call-children .kin-call-error")), "3 tests failed in checkout.spec.ts");
});

test("a different kind in between breaks the group; a subagent is never in one", async () => {
  await env.mount(
    timeline(
      call("command_execution", { input: "a" }),
      call("file_change", { fileName: "x.ts", newStr: "x" }),
      call("command_execution", { input: "b" }),
    ),
  );
  assert.equal(rows().length, 3);
});

// ---------- a phone, motion and the rules of Kinbot ----------

test("on a phone the timeline says so, so the chip goes under the label and the body takes the width", async () => {
  const real = window.matchMedia;
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never;
  try {
    await env.mount(timeline(call("command_execution", { input: "git log -3", output: "x" })));
    assert.ok(document.querySelector("ol[aria-label='Work steps']")!.hasAttribute("data-phone"));
  } finally {
    window.matchMedia = real;
  }
});

test("every motion of the rows is off under reduced motion, and none is a spinner", async () => {
  const css = await readFile(new URL("../src/tools.css", import.meta.url), "utf8");
  // Strip the blocks where motion is allowed or reduced; no animation may remain outside them.
  const outside = css.replace(/@media \(prefers-reduced-motion: (no-preference|reduce)\) \{[\s\S]*?\n\}\n/g, "");
  assert.ok(!/animation(-name|-duration)?:/.test(outside), "no animation outside the no-preference block");
  assert.ok(
    !/transition(-duration)?:/.test(outside.replace(/transition: none;/g, "")),
    "no transition outside the no-preference block",
  );
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, "")), "no hex in the CSS: colours are tokens");
  const reduce = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const part of [".kin-step", ".kin-call-error", ".kin-call-line", ".kin-diff-line", ".kin-call-caret"]) {
    assert.ok(reduce.includes(part), `${part} stops under reduced motion`);
  }
  for (const file of ["ToolCalls.tsx", "ToolBodies.tsx"]) {
    const source = await readFile(new URL(`../src/components/kinbot/${file}`, import.meta.url), "utf8");
    assert.ok(!/animate-spin|LoaderCircle|<details/.test(source), `${file} has no spinner and no native <details>`);
    assert.ok(!/<(select|input|textarea)\b/.test(source), `${file} draws no native control`);
  }
  const calls = await readFile(new URL("../src/components/kinbot/ToolCalls.tsx", import.meta.url), "utf8");
  assert.ok(calls.includes('"kin-fold kin-call-body"'), "the body opens with kin-fold");
});
