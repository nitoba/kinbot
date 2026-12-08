// fork: the Browser view's action line and timeline are built from the run's `preview_*` items (#119). T3's own
// actionTimeline only reaches the agent, so what Kinbot shows is what these items carry: the verb, the element's name
// (from the snapshot before it), a count for typed text and never the text.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  browserActions,
  browserRuns,
  clock,
  domainOf,
  isBrowserItem,
  looksSecret,
  refNames,
  safePath,
} from "../src/lib/fork/browserActions.ts";
import { groupCalls, summarize } from "../src/lib/fork/toolGroups.ts";
import { stepsByRun } from "../src/lib/fork/workLog.ts";
import type { TurnItem } from "../src/lib/types.ts";

let ordinal = 0;
const call = (tool: string, input: Record<string, unknown>, extra: Partial<TurnItem> = {}): TurnItem => ({
  id: `item-${++ordinal}`,
  threadId: "thread",
  runId: "run-1",
  ordinal,
  status: "completed",
  title: null,
  type: "dynamic_tool",
  toolName: `mcp__t3-code__preview_${tool}`,
  input,
  startedAt: `2026-12-08T10:44:${String(ordinal).padStart(2, "0")}.000Z`,
  completedAt: null,
  updatedAt: "2026-12-08T10:45:00.000Z",
  parentItemId: null,
  ...extra,
});
const SNAPSHOT = `{"accessibilityTree":"- main\\n  - textbox \\"Valor (R$)\\" [ref=e7]\\n  - button \\"Emitir nota\\" [ref=e12]\\n  - link \\"Nova NFS-e\\" [ref=e3]"}`;
const run = () => {
  ordinal = 0;
  return [
    call(
      "navigate",
      { url: "https://www.nfse.gov.br/EmissorNacional" },
      { output: { toolIcon: { _tag: "website", pageUrl: "https://www.nfse.gov.br/EmissorNacional" } } },
    ),
    call("snapshot", {}, { output: SNAPSHOT }),
    call("act", { action: "click", locator: "aria-ref=e3" }),
    call("navigate", { url: "https://www.nfse.gov.br/EmissorNacional/Notas/Emitir" }),
    call("act", { action: "type", locator: "aria-ref=e7", text: "12.500,00 super-secret" }),
    call("act", { action: "scroll", deltaY: 400 }),
    call("act", { action: "scroll", deltaY: 400 }),
    call("act", { action: "scroll", deltaY: 400 }),
    call("act", { action: "click", locator: "aria-ref=e12" }, { status: "running" }),
  ];
};

test("each call reads as a sentence in its tense, with the element's name from the snapshot before it", () => {
  const lines = browserActions(run()).map((action) => action.text);
  assert.deepEqual(lines, [
    "Opened nfse.gov.br",
    "Looked at the page",
    "Clicked “Nova NFS-e”",
    "Went to Notas › Emitir",
    "Typed 22 characters in “Valor (R$)”",
    "Scrolled down ×3",
    "Clicking “Emitir nota”",
  ]);
});

test("what the Bot typed is a count: not one character of it reaches the line", () => {
  const items = run();
  const all = JSON.stringify(browserActions(items));
  assert.ok(!all.includes("super-secret") && !all.includes("12.500"), "the typed text is not in any action");
  assert.equal(browserActions([call("act", { action: "type", text: "a" })])[0]!.text, "Typed 1 character");
});

test("a failed call says it could not, and the first call of the group's state is the last one's", () => {
  const failed = call("act", { action: "click", x: 10, y: 20 }, { status: "failed" });
  assert.equal(browserActions([failed])[0]!.text, "Couldn’t click on the page".replace("’", "'"));
  assert.equal(browserActions([failed])[0]!.state, "failed");
});

test("upload says how many files, never their paths; keys and chords read as keys", () => {
  assert.equal(
    browserActions([call("act", { action: "upload", paths: ["/home/me/secret.pdf", "/tmp/b.pdf"] })])[0]!.text,
    "Sent 2 files",
  );
  assert.equal(
    browserActions([call("act", { action: "press", key: "k", modifiers: ["Control"] })])[0]!.text,
    "Pressed a key",
  );
  assert.equal(browserActions([call("act", { action: "press", key: "Enter" })])[0]!.text, "Pressed Enter");
});

test("T3's own tools that are not a step (status, list) are skipped, and other tools are not the browser's", () => {
  assert.equal(isBrowserItem(call("status", {})), false);
  assert.equal(isBrowserItem(call("list", {})), false);
  assert.equal(isBrowserItem({ ...call("act", {}), toolName: "mcp__t3-code__html_render" }), false);
  assert.equal(isBrowserItem({ ...call("act", {}), type: "command_execution" }), false);
});

test("a snapshot with a picture keeps it, and is not folded into the one before", () => {
  ordinal = 0;
  const first = call("snapshot", {});
  const second = call("snapshot", {}, { outputImages: [{ path: "/x.png" }] });
  const actions = browserActions([first, second]);
  assert.equal(actions.length, 2);
  assert.equal(actions[1]!.picture?.id, second.id);
});

test("one summary per run: the first call is the card's place, the last line is what it says", () => {
  const items = [...run(), { ...call("act", { action: "click", x: 1, y: 1 }), runId: "run-2" }];
  const runs = browserRuns(items);
  assert.deepEqual(
    runs.map((entry) => [entry.runId, entry.count]),
    [
      ["run-1", 9],
      ["run-2", 1],
    ],
  );
  assert.equal(runs[0]!.line, "Clicking “Emitir nota”");
  assert.equal(runs[0]!.lineState, "running");
  assert.equal(runs[0]!.domain, "nfse.gov.br");
  assert.equal(runs[0]!.recordingSince, null);
});

test("a recording that has not stopped is the run's recording", () => {
  ordinal = 0;
  const started = call("recording_start", {});
  assert.equal(browserRuns([started])[0]!.recordingSince, started.startedAt);
  assert.equal(browserRuns([started, call("recording_stop", {})])[0]!.recordingSince, null);
});

test("snapshot refs, domains and the clock", () => {
  assert.equal(refNames(SNAPSHOT).get("e12"), "Emitir nota");
  assert.equal(refNames({ tree: 'link [ref=e5] "Entrar"' }).get("e5"), "Entrar");
  assert.equal(domainOf("https://www.example.com/a?b=1"), "example.com");
  assert.equal(domainOf("::::"), null);
  assert.match(clock("2026-12-08T10:44:51.000Z", "en-GB"), /^\d\d:\d\d:\d\d$/);
  assert.equal(clock(null), "");
});

const press = (key: string, modifiers: string[] = []) =>
  browserActions([call("act", { action: "press", key, modifiers })])[0]!.text;
test("a key is named only when it is a named key: letters and digits could be a password", () => {
  assert.equal(press("Enter"), "Pressed Enter");
  assert.equal(press("Escape"), "Pressed Esc");
  assert.equal(press("ArrowDown"), "Pressed ↓");
  assert.equal(press("F5"), "Pressed F5");
  assert.equal(press("Enter", ["Control"]), "Pressed Ctrl+Enter");
  for (const key of ["a", "Z", "7", " ", "hunter2", "Control"]) assert.equal(press(key), "Pressed a key", key);
  assert.equal(press("k", ["Control"]), "Pressed a key");
});

test("a page's path hides what looks like a token, an id or a one-time link; the query never shows", () => {
  assert.equal(safePath("https://x.test/reset/Zk3j9QpL2mNx8VbT"), "/reset/…");
  assert.equal(safePath("https://x.test/invite/ab12"), "/invite/…");
  assert.equal(safePath("https://x.test/auth/callback?code=abc123&state=zzz#frag"), "/auth/callback");
  assert.equal(safePath("https://x.test/auth/9f8e7d6c5b4a"), "/auth/…");
  assert.equal(safePath("https://x.test/files/550e8400-e29b-41d4-a716-446655440000/view"), "/files/…/view");
  assert.equal(safePath("https://x.test/s/aGVsbG8gd29ybGQgdGhpcyBpcyBhIHRva2Vu"), "/s/…");
  assert.equal(safePath("https://x.test/Notas/Emitir"), "/Notas/Emitir");
  assert.equal(safePath("https://x.test/login"), "/login");
  assert.equal(looksSecret("notas"), false);
  assert.equal(looksSecret("2026-03"), false);
  assert.equal(looksSecret("a1B2c3D4e5F6"), true);
  ordinal = 0;
  const before = call("navigate", { url: "https://www.x.test/home" });
  const go = call("navigate", { url: "https://www.x.test/app/reset/Zk3j9QpL2mNx8VbT" });
  assert.deepEqual(
    browserActions([before, go]).map((action) => action.text),
    ["Opened x.test", "Went to reset › …"],
  );
  const deeper = call("navigate", { url: "https://www.x.test/reset/Zk3j9QpL2mNx8VbT" });
  assert.equal(browserActions([before, deeper])[1]!.text, "Went to reset › …");
  assert.ok(!JSON.stringify(browserActions([before, go])).includes("Zk3j9"), "no token in any action");
});

test("the conversation's steps keep a page opening as “Opened”, and the rest of the browser calls are the card's timeline", () => {
  const steps = stepsByRun(run()).get("run-1")!;
  assert.deepEqual(
    steps.map((step) => [step.label, step.chip]),
    [
      ["Opened", "nfse.gov.br/EmissorNacional"],
      ["Opened", "nfse.gov.br/EmissorNacional/Notas/Emitir"],
    ],
  );
  ordinal = 0;
  const secret = [call("navigate", { url: "https://www.x.test/reset/Zk3j9QpL2mNx8VbT?code=123456" })];
  const chip = stepsByRun(secret).get("run-1")![0]!.chip;
  assert.equal(chip, "x.test/reset/…");
});

test("opening pages is “Opened N pages”, never “Searched the web”: it does not group with a web search", () => {
  ordinal = 0;
  const navigates = [call("navigate", { url: "https://a.test/one" }), call("navigate", { url: "https://a.test/two" })];
  const search = { ...call("act", {}), toolName: "web_search", type: "web_search", query: "invoices" } as TurnItem;
  const items = [...navigates, search];
  const groups = groupCalls(stepsByRun(items).get("run-1")!);
  assert.deepEqual(
    groups.map((group) => group.map((step) => step.kind)),
    [["fetch", "fetch"], ["web"]],
  );
  const labels = groups.map((group) => summarize(group, (ms) => `${ms} ms`).label);
  assert.deepEqual(labels, ["Opened 2 pages", "Searched the web 1 times"]);
  assert.equal(
    summarize(
      groupCalls(stepsByRun([call("navigate", { url: "https://a.test/x" }, { status: "running" })]).get("run-1")!)[0]!,
      (ms) => `${ms}`,
    ).label,
    "Opening pages…",
  );
});
