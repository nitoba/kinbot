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
  refNames,
} from "../src/lib/fork/browserActions.ts";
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
    "Pressed Ctrl+K",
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

test("the conversation's steps keep a page opening as “Opened”, and the rest of the browser calls are the card's timeline", () => {
  const steps = stepsByRun(run()).get("run-1")!;
  assert.deepEqual(
    steps.map((step) => [step.label, step.chip]),
    [
      ["Opened", "nfse.gov.br/EmissorNacional"],
      ["Opened", "nfse.gov.br/EmissorNacional/Notas/Emitir"],
    ],
  );
});
